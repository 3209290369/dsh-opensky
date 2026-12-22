// Independent takeover / HUD helper lifecycle for dsh-opensky.
//
// The actual UI and the low-level keyboard hook live in scripts/takeover.ps1,
// a separate PowerShell + WinForms process. Node talks to it through tiny JSON
// files (state / stop / resolution / close) so a stuck win-host RPC can never
// block Esc or the emergency hotkey.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { powershellPath } from './ui.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const takeoverScript = join(__dirname, 'scripts', 'takeover.ps1')

export const DEFAULT_MESSAGE_WAIT_MS = 6000
export const DEFAULT_HOTKEY = 'Ctrl+Alt+Shift+F12'

function encode(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
}

// Each helper invocation gets its own IPC file scope (runId), so an old
// helper's delayed finish timer can never write/delete the next run's files.
export function takeoverPaths(dataDir, runId = '') {
  const dir = join(dataDir)
  const base = runId ? `takeover-${runId}` : 'takeover'
  const pidBase = runId ? `hud-${runId}` : 'hud'
  return {
    dir,
    state: join(dir, `${base}-state.json`),
    stop: join(dir, `${base}.stop`),
    close: join(dir, `${base}.close`),
    resolution: join(dir, `${base}-resolution.json`),
    pid: join(dir, `${pidBase}.pid`),
    ready: join(dir, `${pidBase}.ready`),
  }
}

const activeHelpers = new Map() // dataDir -> latest TakeoverHelper

function readJson(file) {
  try {
    if (!existsSync(file)) return null
    const raw = readFileSync(file, 'utf8').trim()
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value), 'utf8')
  try {
    renameSync(tmp, file)
  } catch {
    try { writeFileSync(file, JSON.stringify(value), 'utf8') } catch {}
    try { rmSync(tmp, { force: true }) } catch {}
  }
}

function compactText(text, max = 160) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  if (s.length <= max) return s
  return '…' + s.slice(-(max - 1)).trim()
}

/**
 * Translate a LiveRunner onProgress event into HUD state. Mutates `ui` and
 * returns the partial state patch for TakeoverHelper.update(), or null.
 */
export function applyProgress(ui, ev) {
  if (!ui || !ev || typeof ev !== 'object') return null
  if (ev.type === 'waiting' || ev.type === 'thinking' || ev.type === 'verifying') {
    if (Number.isFinite(ev.round)) ui.round = ev.round
    // The HUD lives in another process. Never copy raw reasoning into its IPC files.
    const action = ev.type === 'waiting' ? '等待模型响应…' : ev.type === 'verifying' ? '正在核对操作后的画面…' : '正在分析画面…'
    if (ui.action === action) return null
    ui.action = action
    ui.thought = '可随时点击暂停或接管'
    return { phase: ev.type === 'verifying' ? 'acting' : 'thinking', round: ui.round, thought: ui.thought, action }
  }
  if (ev.type === 'call-start') {
    if (Number.isFinite(ev.round)) ui.round = ev.round
    const steps = Array.isArray(ev.steps) ? ev.steps.filter(Boolean) : []
    const labels = { click: '点击', double_click: '双击', right_click: '右键', press: '按键', type: '输入',
      scroll: '滚动', move: '移动指针', drag: '拖动', open: '打开', setValue: '填写', get_state: '读取状态',
      wait: '等待', waitFor: '等待界面就绪', zoom: '放大', zoomTo: '放大控件', ocr: '识别文字',
      record: '录屏', copy_region: '复制区域', label: '标注', box: '框选', line: '画线' }
    if (steps.length) ui.action = steps.map(s => labels[s] || s).join(' → ')
    return {
      phase: 'acting',
      round: ui.round,
      thought: ui.thought,
      action: ui.action || '执行动作…',
    }
  }
  if (ev.type === 'round') {
    if (Number.isFinite(ev.round)) ui.round = ev.round
    if (ev.say) ui.thought = compactText(ev.say, 160)
    const calls = Array.isArray(ev.calls) ? ev.calls : []
    if (!calls.length) {
      ui.action = '完成'
      return {
        phase: 'done',
        round: ui.round,
        thought: ui.thought,
        action: '完成',
        message: '',
      }
    }
    ui.action = '已收到操作结果，正在检查…'
    return {
      phase: 'thinking',
      round: ui.round,
      thought: ui.thought,
      action: ui.action || '继续',
    }
  }
  return null
}

export class TakeoverHelper {
  constructor({
    dataDir,
    enabled = true,
    escStops = true,
    platform = process.platform,
    spawnImpl = spawn,
    now = () => Date.now(),
    pollMs = 70,
    scriptPath = takeoverScript,
  } = {}) {
    this.dataDir = dataDir
    this.enabled = enabled !== false && platform === 'win32' && !!dataDir
    this.escStops = escStops !== false
    this.platform = platform
    this.spawnImpl = spawnImpl
    this.now = now
    this.pollMs = pollMs
    this.scriptPath = scriptPath
    this.runId = `${process.pid.toString(36)}-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    this.paths = dataDir ? takeoverPaths(dataDir, this.runId) : null
    this.child = null
    this.started = false
    this.finished = false
    this.state = {
      active: false,
      phase: 'idle',
      round: 0,
      goal: '',
      thought: '',
      action: '',
      message: '',
      startedAt: 0,
      elapsedMs: 0,
      updatedAt: 0,
    }
    this.lastWriteAt = 0
    this.lastStopKey = ''
    this.lastStop = null
    this.stopHandlers = []
    this.pollTimer = null
    this.finishTimer = null
  }

  _cleanupFiles() {
    if (!this.paths) return
    for (const f of [this.paths.state, this.paths.stop, this.paths.close, this.paths.resolution, this.paths.pid, this.paths.ready]) {
      try { rmSync(f, { force: true }) } catch {}
    }
  }

  _writeState(force = true) {
    if (!this.paths) return
    const t = this.now()
    if (!force && t - this.lastWriteAt < 30) return
    this.lastWriteAt = t
    this.state.updatedAt = t
    try { writeJsonAtomic(this.paths.state, this.state) } catch {}
  }

  async start() {
    if (!this.enabled || !this.paths) return false
    if (this.started) return true
    let child = null
    try {
      mkdirSync(this.paths.dir, { recursive: true })
      // One HUD/capture-hook at a time per dataDir: replace the previous run's
      // helper (which may still be in its short final-state hold) immediately.
      const prev = activeHelpers.get(this.paths.dir)
      if (prev && prev !== this) {
        try { prev.stop() } catch {}
      }
      // Remove leftovers from a crashed previous run of this same scope.
      for (const f of [this.paths.state, this.paths.stop, this.paths.close, this.paths.resolution, this.paths.pid, this.paths.ready]) {
        try { rmSync(f, { force: true }) } catch {}
      }
      this.state = {
        active: false,
        phase: 'thinking',
        round: 0,
        goal: '',
        thought: '',
        action: '',
        message: '',
        startedAt: 0,
        elapsedMs: 0,
        updatedAt: this.now(),
      }
      this.lastWriteAt = 0
      this.lastStopKey = ''
      this.lastStop = null
      this.finished = false
      this._writeState(true)
      const payload = encode({
        dataDir: this.paths.dir,
        stateFile: this.paths.state,
        stopFile: this.paths.stop,
        closeFile: this.paths.close,
        resolutionFile: this.paths.resolution,
        pidFile: this.paths.pid,
        readyFile: this.paths.ready,
        parentPid: process.pid,
        escStops: this.escStops,
      })
      const spawned = this.spawnImpl(
        powershellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath, '-Payload', payload],
        { stdio: 'ignore', windowsHide: true },
      )
      child = spawned
      if (!child) throw Error('helper spawn returned no process')
      this.child = child
      const onGone = () => {
        // Spawn failure or an unexpected helper exit: forget the dead helper so
        // later finish/stop calls do not leave timers or IPC files behind.
        if (this.child !== child) return
        this.child = null
        this.started = false
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
        if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null }
        if (this.paths && activeHelpers.get(this.paths.dir) === this) activeHelpers.delete(this.paths.dir)
        this._cleanupFiles()
      }
      child?.on?.('error', onGone)
      child?.on?.('exit', onGone)
      try { child?.unref?.() } catch {}
      this.started = true
      activeHelpers.set(this.paths.dir, this)
      this.pollTimer = setInterval(() => {
        try { this.pollStop() } catch {}
      }, this.pollMs)
      this.pollTimer.unref?.()
      return true
    } catch {
      try { child?.kill?.() } catch {}
      this.child = null
      this.started = false
      if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
      if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null }
      if (this.paths && activeHelpers.get(this.paths.dir) === this) activeHelpers.delete(this.paths.dir)
      this._cleanupFiles()
      return false
    }
  }

  begin(goal) {
    const t = this.now()
    this.startedAt = t
    this.update({
      active: true,
      phase: 'thinking',
      round: 0,
      goal: String(goal ?? '').slice(0, 500),
      thought: '',
      action: '正在观察屏幕…',
      message: '',
      startedAt: t,
      elapsedMs: 0,
    }, true)
  }

  update(patch = {}, force = false) {
    if (!this.paths || !this.started) return
    if (patch.phase && patch.phase !== this.state.phase) force = true
    Object.assign(this.state, patch)
    if (this.state.active && this.state.startedAt) {
      this.state.elapsedMs = Math.max(0, this.now() - this.state.startedAt)
    }
    this._writeState(force)
  }

  onStop(callback) {
    if (typeof callback === 'function') this.stopHandlers.push(callback)
    return () => {
      this.stopHandlers = this.stopHandlers.filter((fn) => fn !== callback)
    }
  }

  // Read/parse the stop file without needing any win-host RPC.
  pollStop() {
    if (!this.paths) return null
    const doc = readJson(this.paths.stop)
    if (!doc || typeof doc !== 'object') return null
    const key = `${doc.at ?? ''}|${doc.source ?? ''}|${doc.reason ?? ''}`
    if (!key || key === this.lastStopKey) return null
    this.lastStopKey = key
    this.lastStop = {
      reason: String(doc.reason || 'Paused · You took control'),
      source: String(doc.source || 'unknown'),
      takeover: doc.takeover === true,
      at: Number(doc.at) || this.now(),
    }
    for (const cb of [...this.stopHandlers]) {
      try { cb(this.lastStop) } catch {}
    }
    return this.lastStop
  }

  wasTakeoverStop() {
    return this.lastStop?.takeover === true
  }

  readResolution() {
    if (!this.paths) return null
    const doc = readJson(this.paths.resolution)
    if (!doc || typeof doc !== 'object') return null
    // Consume once: a resolution belongs to exactly one takeover wait. Without
    // this, a second wait on the same helper would immediately re-read the old
    // action even though the user already answered.
    try { rmSync(this.paths.resolution, { force: true }) } catch {}
    return {
      action: String(doc.action || ''),
      text: String(doc.text || ''),
      source: String(doc.source || ''),
      at: Number(doc.at) || 0,
    }
  }

  async waitForResolution(timeoutMs = DEFAULT_MESSAGE_WAIT_MS, signal = null) {
    const ms = Number(timeoutMs)
    if (!this.paths || !Number.isFinite(ms) || ms <= 0) return null
    const deadline = this.now() + ms
    for (;;) {
      if (signal?.aborted) return null
      const res = this.readResolution()
      if (res && res.action) return res
      if (this.now() >= deadline) return null
      await delay(Math.min(80, Math.max(20, deadline - this.now())))
    }
  }

  // Show the final HUD state for holdMs, then close the helper process.
  // Non-blocking: callers can return the tool result immediately.
  finishAndStop({ phase = 'done', message = '', action = '', elapsedMs, holdMs = 1200 } = {}) {
    if (!this.started || this.finished) return
    this.finished = true
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
    const patch = {
      active: false,
      phase,
      ...(message ? { message: String(message).slice(0, 300) } : {}),
      ...(action ? { action: String(action).slice(0, 200) } : {}),
    }
    if (Number.isFinite(elapsedMs)) patch.elapsedMs = Math.max(0, elapsedMs)
    this.update(patch, true)
    const wait = Math.max(0, Number(holdMs) || 0)
    if (wait <= 0) { this.stop(); return }
    this.finishTimer = setTimeout(() => { this.stop() }, wait)
    this.finishTimer.unref?.()
  }

  // Kill the helper process and remove its IPC files right now.
  stop() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null }
    if (this.paths && activeHelpers.get(this.paths.dir) === this) activeHelpers.delete(this.paths.dir)
    if (!this.started) { this._cleanupFiles(); return }
    this.started = false
    try {
      if (this.paths) writeFileSync(this.paths.close, String(this.now()), 'utf8')
    } catch {}
    try { this.child?.kill?.() } catch {}
    this.child = null
    this._cleanupFiles()
  }
}

// Render HUD and takeover panel to PNG without showing a window (unit test).
export function takeoverSelftest(outputDir) {
  return new Promise((resolve) => {
    try {
      mkdirSync(outputDir, { recursive: true })
      const hud = join(outputDir, 'takeover-hud.png')
      const panel = join(outputDir, 'takeover-panel.png')
      for (const f of [hud, panel]) { try { rmSync(f, { force: true }) } catch {} }
      const payload = encode({ selftest: { hud, panel } })
      const child = spawn(
        powershellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', takeoverScript, '-Payload', payload],
        { stdio: 'ignore', windowsHide: true },
      )
      child.on('error', () => resolve({ ok: false, hud, panel }))
      child.on('exit', (code) => {
        resolve({ ok: code === 0 && existsSync(hud) && existsSync(panel), hud, panel })
      })
    } catch {
      resolve({ ok: false, hud: '', panel: '' })
    }
  })
}
