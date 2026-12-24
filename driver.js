// Windows desktop driver for dsh-opensky: wraps a long-lived PowerShell host
// (scripts/win-host.ps1) with JSON-lines RPC. No native npm dependencies.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import { folders, programs, windowsApps, normalizeShortcut } from './commands.js'
import { powershellPath } from './ui.js'
import { isOpenPath } from './cost.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const hostScript = join(__dirname, 'scripts', 'win-host.ps1')

const VK = {
  enter: 0x0d, tab: 0x09, space: 0x20, escape: 0x1b, backspace: 0x08, delete: 0x2e,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, home: 0x24, end: 0x23,
  pageup: 0x21, pagedown: 0x22,
  insert: 0x2d, printscreen: 0x2c, pause: 0x13, capslock: 0x14, numlock: 0x90, scrolllock: 0x91, menu: 0x5d,
  ',': 0xbc, '.': 0xbe, '/': 0xbf, '[': 0xdb, ']': 0xdd, '=': 0xbb, '-': 0xbd,
  ';': 0xba, "'": 0xde, '`': 0xc0, '\\': 0xdc,
}
const MODIFIERS = { primary: 0x11, ctrl: 0x11, shift: 0x10, alt: 0x12, meta: 0x5b }
const BORROW_CLEANUP_GRACE_MS = 500
for (let i = 0; i < 26; i++) VK[String.fromCharCode(97 + i)] = 0x41 + i
for (let i = 0; i < 10; i++) VK[String(i)] = 0x30 + i
for (let i = 1; i <= 24; i++) VK['f' + i] = 0x6f + i // F1 = 0x70

export function virtualKeys(chord) {
  const parts = normalizeShortcut(String(chord)).split('+')
  const out = []
  // A lone modifier is itself a key: "meta"/"win" opens the Start menu.
  if (parts.length === 1 && Object.hasOwn(MODIFIERS, parts[0])) return [MODIFIERS[parts[0]]]
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (i < parts.length - 1) {
      if (!Object.hasOwn(MODIFIERS, part)) throw Error('Unsupported shortcut')
      out.push(MODIFIERS[part])
    } else {
      if (!Object.hasOwn(VK, part)) throw Error('Unsupported shortcut')
      out.push(VK[part])
    }
  }
  return out
}

const winApps = {
  edge: { start: 'msedge.exe' },
  word: { paths: ['Microsoft Office/root/Office16/WINWORD.EXE', 'Microsoft Office/Office16/WINWORD.EXE'] },
  excel: { paths: ['Microsoft Office/root/Office16/EXCEL.EXE', 'Microsoft Office/Office16/EXCEL.EXE'] },
  vscode: {
    paths: ['Microsoft VS Code/Code.exe'],
    user: 'Programs/Microsoft VS Code/Code.exe',
  },
  whatsapp: { appId: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
  teams: { appId: 'MSTeams_8wekyb3d8bbwe!MSTeams' },
  doubao: {
    paths: ['Doubao/Doubao.exe'],
    extra: ['D:/豆包/Doubao/Doubao.exe'],
    user: 'Programs/Doubao/Doubao.exe',
  },
}

const SHELL_FOLDERS = {
  desktop: 'shell:Desktop',
  downloads: 'shell:Downloads',
  documents: 'shell:Personal',
  pictures: 'shell:My Pictures',
  videos: 'shell:My Video',
}

function folderPath(name) {
  const home = process.env.USERPROFILE || ''
  const oneDrive = process.env.OneDrive || join(home, 'OneDrive')
  const map = {
    desktop: 'Desktop',
    downloads: 'Downloads',
    documents: 'Documents',
    pictures: 'Pictures',
    videos: 'Videos',
  }
  const label = map[name]
  if (!label) return ''
  const candidates = [join(home, label), join(oneDrive, label)]
  return candidates.find((p) => p && existsSync(p)) || candidates[0]
}

function spawnDetached(file, args, spawnImpl = spawn, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(file, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false, ...options })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

// Locate the 豆包 (Doubao) desktop app without relying on PATH.
function doubaoPath() {
  const candidates = []
  const local = process.env.LOCALAPPDATA
  const home = process.env.USERPROFILE
  if (local) candidates.push(join(local, 'Programs', 'Doubao', 'Doubao.exe'), join(local, 'Doubao', 'Doubao.exe'))
  for (const root of [process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)']]) {
    if (root) candidates.push(join(root, 'Doubao', 'Doubao.exe'))
  }
  for (const drive of [home?.slice(0, 2), 'D:', 'C:', 'E:'].filter(Boolean)) {
    candidates.push(drive + '\\豆包\\Doubao\\Doubao.exe', drive + '\\Doubao\\Doubao.exe')
  }
  try {
    for (const dir of [join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'), join(process.env.ProgramData || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs')]) {
      for (const f of readdirSync(dir).filter((n) => /豆包|doubao/i.test(n) && n.endsWith('.lnk'))) {
        candidates.push(join(dir, f))
      }
    }
  } catch {}
  const hit = candidates.find((p) => p && existsSync(p))
  return hit || null
}

export class WindowsDriver {
  constructor({ dataDir, slow = false, platform = process.platform, spawnImpl = spawn } = {}) {
    this.dataDir = dataDir
    this.spawnImpl = spawnImpl
    this.framesDir = join(dataDir, 'frames')
    this.slow = slow
    this.platform = platform
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.stderr = ''
    this.frameSeq = 0
    this.infoCache = null
    this.jpegCache = new Map()
    this.cancelled = false
    this.cancelReason = null
    this.suppressBorrow = false
    this.borrowed = false
    this.borrowPending = false
    this.inlineBorrowPending = 0
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.borrowAbortTimer = null
    this.borrowCleanupGraceMs = BORROW_CLEANUP_GRACE_MS
    this.shortcutScan = null
  }

  clearBorrowAbortTimer() {
    if (!this.borrowAbortTimer) return
    clearTimeout(this.borrowAbortTimer)
    this.borrowAbortTimer = null
  }

  // Kill and settle a one-shot background shortcut scan (if any).
  cancelShortcutScan() {
    const scan = this.shortcutScan
    if (!scan) return
    this.shortcutScan = null
    try { scan.child?.kill() } catch {}
    try { scan.finish(null) } catch {}
  }

  async start() {
    if (this.child) return
    this.cancelled = false
    this.cancelReason = null
    this.suppressBorrow = false
    this.borrowed = false
    this.borrowPending = false
    this.inlineBorrowPending = 0
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.clearBorrowAbortTimer()
    this.stderr = ''
    this.infoCache = null
    mkdirSync(this.framesDir, { recursive: true })
    const child = this.spawnImpl(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', hostScript],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    this.child = child
    // A spawn failure (powershell missing / permission denied) emits 'error' on
    // the ChildProcess. Without this listener Node would crash the whole DSH
    // process; treat it like a dead host so start() rejects and can be retried.
    child.on('error', (err) => {
      if (this.child !== child) return
      this.abortHost(`desktop helper error: ${err?.message || err}`)
    })
    // Never let an EPIPE/EPIPE-like stdin error surface as an uncaught exception;
    // treat it like a dead host so the next call cold-starts a new helper.
    child.stdin?.on('error', (err) => {
      if (this.child !== child) return
      this.abortHost(`desktop helper stdin error: ${err?.message || err}`)
    })
    const stderrDecoder = new StringDecoder('utf8')
    child.stderr.on('data', (chunk) => {
      const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk)
      this.stderr = (this.stderr + text).slice(-4000)
    })
    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) return
      let message
      try {
        message = JSON.parse(trimmed)
      } catch {
        return
      }
      const waiter = this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      if (message.ok) waiter.resolve(message.result)
      else waiter.reject(Error(message.error || 'desktop helper failed'))
    })
    child.on('exit', (code) => {
      // A stale child that was already replaced (stop()/abortHost() followed by
      // a cold start) must never fail waiters that belong to the new helper.
      if (this.child !== child) return
      this.child = null
      const reason = `desktop helper exited (${code}) ${this.stderr.trim().slice(-400)}`
      // A crash or external kill leaves the host unusable; ensureDriver() must
      // cold-start a new helper instead of reusing a dead handle.
      this.cancelled = true
      this.cancelReason = reason
      const waiters = [...this.pending.values()]
      this.pending.clear()
      for (const waiter of waiters) {
        try { waiter.reject(Error(reason)) } catch {}
      }
    })
    try {
      await this.info({ fresh: true })
    } catch (e) {
      // Startup handshake failed (RPC error, timeout or spawn error): never
      // leave the spawned PowerShell host running orphaned behind this crash.
      const msg = String(e?.message || e)
      if (!this.cancelled) this.abortHost(`desktop helper init failed: ${msg}`)
      else if (this.child) this.stop()
      throw (e instanceof Error ? e : Error(msg))
    }
  }

  stop() {
    this.cancelShortcutScan()
    this.clearBorrowAbortTimer()
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.borrowed = false
    this.borrowPending = false
    this.inlineBorrowPending = 0
    const child = this.child
    this.child = null
    // A restarted helper must re-read monitor layout/DPI: never serve the
    // dead helper's 4-second info cache after stop/abort.
    this.infoCache = null
    // A direct stop (dispose / restart) must also mark the driver dead;
    // otherwise ensureDriver() keeps reusing the cached bounds with no helper.
    // abortHost() already set its own reason/cancelled flag before calling us.
    if (!this.cancelled) {
      this.cancelled = true
      this.cancelReason = 'desktop helper stopped'
    }
    if (child) {
      // stop() can be called directly (plugin dispose / restart). Reject and
      // clear waiters here because the exit event of a detached child ignores
      // stale children and would otherwise leave these promises pending.
      const waiters = [...this.pending.values()]
      this.pending.clear()
      const err = Error('desktop helper stopped')
      for (const waiter of waiters) {
        try { waiter.reject(err) } catch {}
      }
    }
    try { child?.stdin?.end() } catch {}
    try { child?.kill() } catch {}
  }

  // Mark the current PowerShell host dead, kill it immediately and fail every
  // queued RPC. The next ensureDriver() sees driver.cancelled and cold-starts.
  abortHost(reason = 'desktop helper aborted') {
    const msg = String(reason || 'desktop helper aborted')
    this.clearBorrowAbortTimer()
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.cancelled = true
    this.cancelReason = msg
    const waiters = [...this.pending.values()]
    this.pending.clear()
    this.stop()
    const err = Error(msg)
    for (const waiter of waiters) {
      try { waiter.reject(err) } catch {}
    }
  }

  // Abort every in-flight RPC immediately (used by the independent HUD/Esc
  // emergency stop so a slow or stuck win-host call cannot keep the live run
  // alive or chain further actions).
  cancelPending(reason = 'Cancelled') {
    const msg = String(reason || 'Cancelled')
    this.cancelShortcutScan()
    const err = Error(msg)
    const waiters = [...this.pending.values()]
    const isBorrowCleanup = (w) => w.borrowCleanup === true || w.action === 'borrow_end' || w.action === 'borrow_release' || w.action === 'borrow_reset'
    const onlyBorrowCleanup = waiters.length > 0 && waiters.every(isBorrowCleanup)
    if (onlyBorrowCleanup) {
      // Cleanup is already running: let borrow_end / borrow_release finish so
      // the host can restore the user's foreground window and cursor. Keep the
      // waiter pending and allow only borrowCleanup RPCs during the grace
      // window; a stuck cleanup is still killed when the timer fires.
      this.cancelPendingActive = true
      this.suppressBorrow = false
      this.pendingCancelReason = msg
      this.clearBorrowAbortTimer()
      const timer = setTimeout(() => {
        this.borrowAbortTimer = null
        if (!this.cancelPendingActive) return
        this.abortHost(msg)
      }, Math.max(0, Number(this.borrowCleanupGraceMs) || 0))
      timer.unref?.()
      this.borrowAbortTimer = timer
      return
    }
    this.pending.clear()
    // The PowerShell host is single-threaded: cancelling while any RPC is in
    // flight may leave it stuck on that request (InvokePattern, UIA, ...).
    // Mark it for restart so the next call gets a fresh helper instead of
    // hanging until the next RPC timeout. When a borrow is active, keep the
    // helper alive for a short grace window so withBorrow()'s finally block
    // can send borrow_end and restore the foreground/cursor first; only
    // borrow cleanup RPCs are allowed during that window, and a helper that
    // stays stuck is still killed when the grace timer fires.
    if (waiters.length) {
      if ((this.borrowed || this.borrowPending || this.inlineBorrowPending > 0) && !onlyBorrowCleanup) {
        this.cancelPendingActive = true
        this.suppressBorrow = false
        this.pendingCancelReason = msg
        this.clearBorrowAbortTimer()
        const timer = setTimeout(() => {
          this.borrowAbortTimer = null
          if (!this.cancelPendingActive) return
          this.abortHost(msg)
        }, Math.max(0, Number(this.borrowCleanupGraceMs) || 0))
        timer.unref?.()
        this.borrowAbortTimer = timer
      } else {
        this.suppressBorrow = true
        this.abortHost(msg)
      }
    }
    for (const waiter of waiters) {
      try { waiter.reject(err) } catch {}
    }
  }

  call(action, args = {}, timeoutMs = 30000, { borrowCleanup = false } = {}) {
    if (this.cancelled) return Promise.reject(Error(this.cancelReason || 'Cancelled'))
    if (this.cancelPendingActive && !borrowCleanup) {
      return Promise.reject(Error(this.pendingCancelReason || 'Cancelled'))
    }
    if (!this.child) return Promise.reject(Error('desktop helper is not running'))
    const id = this.nextId++
    const payload = JSON.stringify({ ...(args && typeof args === 'object' ? args : {}), id, action })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        // The PowerShell host processes stdin synchronously on one thread: a
        // timed-out RPC (hung InvokePattern/UIA scan) can block every later call
        // forever. Mark the host dead, kill it and fail all waiters so the next
        // ensureDriver() cold-starts a fresh helper.
        this.abortHost(`desktop helper timed out: ${action} — restarting helper`)
      }, timeoutMs)
      this.pending.set(id, {
        action,
        borrowCleanup,
        startedAt: Date.now(),
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      try {
        this.child.stdin.write(payload + '\n')
      } catch (e) {
        // Write failed synchronously (binary already dead / stdin closed):
        // remove our waiter + timer and fail the host so nothing is left behind.
        this.pending.delete(id)
        clearTimeout(timer)
        const reason = `desktop helper write failed (${action}): ${e?.message || e}`
        this.abortHost(reason)
        reject(Error(this.cancelReason || reason))
      }
    })
  }

  async info({ fresh = false } = {}) {
    if (this.cancelled) throw Error(this.cancelReason || 'desktop helper stopped')
    if (!fresh && this.infoCache && Date.now() - this.infoCache.at < 4000) return this.infoCache.value
    const value = await this.call('info')
    this.infoCache = { at: Date.now(), value }
    return value
  }

  async bounds() {
    const { screen } = await this.info()
    return { x: screen.left, y: screen.top, width: screen.width, height: screen.height }
  }

  async cursor() {
    return this.call('cursor')
  }

  async foreground() {
    return this.call('foreground')
  }

  // Top-level root window handle under a screen coordinate, ignoring
  // click-through overlays/cloaked/minimized windows. Used before OS pointer
  // actions to verify the actual target window instead of trusting a window
  // rectangle.
  async windowAt(x, y) {
    const nx = Number(x), ny = Number(y)
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw Error('windowAt requires finite screen coordinates')
    return this.call('windowat', { x: Math.round(nx), y: Math.round(ny) })
  }

  // One-shot lightweight state for batch reflection: optional in-memory mark,
  // foreground/focus, and optionally a fresh UIA scan (skipped when the caller
  // reuses the observation from the latest screenshot).
  async state({ verifyForeground = false, mark = false, uia = true, maxItems = 64, maxNodes = 320, markRect = null } = {}) {
    const r = markRect
    const mr = Array.isArray(r) ? r : (r && typeof r === 'object' ? [r.x, r.y, r.width, r.height] : null)
    return this.call('state', { ...(verifyForeground ? { verifyForeground } : {}), mark, uia, maxItems, maxNodes, ...(mr ? { markRect: mr.map((n) => Math.round(Number(n) || 0)) } : {}) }, 20000)
  }

  // Validate a target window by HWND / PID / title. Returns
  // {exists, visible, iconic, foreground, hwnd, pid, title, process, exe, exePath, rect, dpi}.
  async window(target = {}) {
    const spec = (target && typeof target === 'object') ? target : { hwnd: target }
    const payload = {}
    if (spec.hwnd != null && String(spec.hwnd).trim() !== '') payload.hwnd = String(spec.hwnd).trim()
    if (spec.pid != null && Number(spec.pid) > 0) payload.pid = Math.trunc(Number(spec.pid))
    if (spec.title != null && String(spec.title).trim() !== '') payload.title = String(spec.title).trim()
    if (!payload.hwnd && !payload.pid && !payload.title) {
      return { exists: false, visible: false, iconic: false, foreground: false, hwnd: '0', title: '', pid: 0, process: '', exe: '', exePath: '', rect: [0, 0, 0, 0], dpi: 0, reason: 'empty-target' }
    }
    return this.call('window', payload, 5000)
  }

  // After launching an app/URL, wait until a different window (or a new title)
  // comes to the foreground, up to timeoutMs. Returns the new foreground or null.
  async waitForForegroundChange(prev, timeoutMs = 5000, check = null) {
    const until = performance.now() + timeoutMs
    while (performance.now() < until) {
      check?.()
      let fg = null
      try { fg = await this.foreground() } catch {}
      if (fg && fg.hwnd && (!prev || String(fg.hwnd) !== String(prev.hwnd) || fg.title !== prev.title)) return fg
      check?.()
      const left = until - performance.now()
      if (left <= 0) break
      await delay(Math.min(120, left))
    }
    return null
  }

  async focus() {
    return this.call('focus')
  }

  async uia({ maxItems = 48, maxNodes = 400, hwnd } = {}) {
    const out = await this.call('uia', { maxItems, maxNodes, ...(hwnd ? { hwnd: String(hwnd) } : {}) })
    return Array.isArray(out?.items) ? out.items : out?.items ? [out.items] : []
  }

  // Bounded UIA menu/ribbon accelerator scan for the foreground window. Runs in
  // its own one-shot PowerShell process: expanding menus can take up to 1.5s and
  // must never sit in front of snapshots/input in the single-threaded RPC host.
  // Resolves null on failure/cancellation so callers keep the static card.
  shortcuts({ maxItems = 160, maxNodes = 600, maxMs = 1500, hwnd } = {}) {
    if (this.cancelled) return Promise.resolve(null)
    const clamp = (v, lo, hi, fallback) => {
      const n = Number(v)
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback
    }
    const scanMs = clamp(maxMs, 100, 5000, 1500)
    this.cancelShortcutScan()
    return new Promise((resolve) => {
      let settled = false
      let outBuf = ''
      let timer = null
      let child = null
      const decoder = new StringDecoder('utf8')
      const finish = (value) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        if (this.shortcutScan?.finish === finish) this.shortcutScan = null
        resolve(value)
      }
      try {
        child = this.spawnImpl(
          powershellPath(),
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', hostScript, '-Shortcuts'],
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
        )
      } catch {
        finish(null)
        return
      }
      if (!child) { finish(null); return }
      this.shortcutScan = { child, finish }
      timer = setTimeout(() => {
        try { child.kill() } catch {}
        finish(null)
      }, Math.max(5000, scanMs + 3500))
      timer.unref?.()
      child.stdout?.on?.('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
        outBuf = (outBuf + text).slice(-200000)
      })
      child.stderr?.on?.('data', () => {})
      child.stdin?.on?.('error', () => {})
      child.on?.('error', () => finish(null))
      child.on?.('close', () => {
        outBuf += decoder.end()
        const lines = outBuf.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).reverse()
        let out = null
        for (const line of lines) {
          if (!line.startsWith('{')) continue
          try { out = JSON.parse(line); break } catch {}
        }
        if (!out) { finish(null); return }
        const shortcuts = Array.isArray(out.shortcuts) ? out.shortcuts : out.shortcuts ? [out.shortcuts] : []
        finish({
          shortcuts,
          scanned: Number(out.scanned) || 0,
          expanded: Number(out.expanded) || 0,
          truncated: out.truncated === true,
          stale: out.stale === true,
          ms: Number(out.ms) || 0,
        })
      })
      try {
        child.stdin?.write(JSON.stringify({
          maxItems: clamp(maxItems, 1, 500, 160),
          maxNodes: clamp(maxNodes, 20, 2000, 600),
          maxMs: scanMs,
          ...(hwnd ? { hwnd: String(hwnd) } : {}),
        }) + '\n')
        child.stdin?.end()
      } catch {
        try { child.kill() } catch {}
        finish(null)
      }
    })
  }

  // Trigger a button/hyperlink/tab directly through UI Automation InvokePattern
  // instead of moving the mouse. Resolves true when invoked, false when the
  // handle is stale/unusable (caller falls back to a normal mouse click).
  // borrow:true asks the host to put the user's foreground window back if the
  // framework raised the target window during Invoke (never moves the cursor).
  async invoke(iid, { borrow = false, targetHwnd = null } = {}) {
    if (!iid) return false
    if (borrow) this.inlineBorrowPending += 1
    try {
      return (await this.call('invoke', {
        iid: String(iid),
        ...(borrow ? { borrow: true } : {}),
        ...(targetHwnd ? { targetHwnd: String(targetHwnd) } : {}),
      }, 8000)) === true
    } catch (e) {
      // A cancelled helper-side borrow finishes RestoreAfterBackground itself,
      // but may still be sleeping inside the RPC. During the grace window send
      // borrow_end to wait for that cleanup and then restart the helper; if the
      // helper is stuck, the grace timer still kills it.
      if (borrow && this.cancelPendingActive) {
        try { await this.borrowEnd() } catch {}
      }
      const msg = String(e?.message || '')
      // Timeout means the app may still be processing the invoke: do NOT let
      // the caller fall back to a mouse click (that could double-activate).
      if (/timed out/i.test(msg)) return null
      // Only failures that prove the pattern never ran are safe to downgrade
      // to a normal mouse click. Transport / helper / cancellation errors are
      // ambiguous and must propagate so the engine never clicks twice.
      if (/that control handle is stale|no InvokePattern|no longer exists|not available|element.*gone/i.test(msg)) return false
      throw e
    } finally {
      if (borrow) this.inlineBorrowPending = Math.max(0, this.inlineBorrowPending - 1)
    }
  }

  // Fill an edit/document control through UI Automation ValuePattern without
  // focusing it or sending keystrokes. Returns true when set, false when the
  // control cannot be set that way (caller may click + type instead), null on
  // timeout (the app may still apply it).
  async setValue(iid, text, { borrow = false, targetHwnd = null } = {}) {
    if (!iid) return false
    if (borrow) this.inlineBorrowPending += 1
    try {
      return (await this.call('setvalue', {
        iid: String(iid),
        text: String(text ?? ''),
        ...(borrow ? { borrow: true } : {}),
        ...(targetHwnd ? { targetHwnd: String(targetHwnd) } : {}),
      }, 8000)) === true
    } catch (e) {
      if (borrow && this.cancelPendingActive) {
        try { await this.borrowEnd() } catch {}
      }
      const msg = String(e?.message || '')
      if (/timed out/i.test(msg)) return null
      if (/password|sensitive/i.test(msg)) throw Error(msg)
      // A stale handle or removed element definitely did not receive a value;
      // other thrown errors (helper closed, write failed, cancelled) are
      // ambiguous after a possible SetValue and must not invite a retype.
      if (/that control handle is stale|no ValuePattern|no longer exists|not available|element.*gone/i.test(msg)) return false
      throw e
    } finally {
      if (borrow) this.inlineBorrowPending = Math.max(0, this.inlineBorrowPending - 1)
    }
  }

  // Low-disruption borrow: remember the user's foreground window and cursor
  // before physical input, then put them back after the step (unless a menu,
  // dialog or new window opened and needs to stay in front).
  async borrowBegin(targetHwnd = null) {
    this.suppressBorrow = false
    this.borrowPending = true
    try {
      const res = await this.call('borrow_begin', targetHwnd ? { targetHwnd: String(targetHwnd) } : {}, 8000)
      this.borrowed = res?.ok !== false
      return res
    } finally {
      this.borrowPending = false
    }
  }

  async borrowEnd() {
    if (this.cancelled || this.suppressBorrow) return null
    try {
      const res = await this.call('borrow_end', {}, 8000, { borrowCleanup: true })
      this.borrowed = false
      return res
    } catch {
      return null
    } finally {
      if (this.cancelPendingActive) {
        const reason = this.pendingCancelReason || 'Cancelled'
        this.abortHost(reason)
      }
    }
  }

  async borrowRelease() {
    if (this.cancelled || this.suppressBorrow) return null
    try {
      const res = await this.call('borrow_release', {}, 8000, { borrowCleanup: true })
      this.borrowed = false
      return res
    } catch {
      return null
    } finally {
      if (this.cancelPendingActive) {
        const reason = this.pendingCancelReason || 'Cancelled'
        this.abortHost(reason)
      }
    }
  }

  // Drop cached borrow state after cancellation / user takeover without
  // restoring an old foreground window or cursor (the user is in control now).
  async borrowReset() {
    if (this.cancelled || this.suppressBorrow) return null
    try {
      const res = await this.call('borrow_reset', {}, 5000, { borrowCleanup: true })
      this.borrowed = false
      return res
    } catch {
      return null
    } finally {
      if (this.cancelPendingActive) {
        const reason = this.pendingCancelReason || 'Cancelled'
        this.abortHost(reason)
      }
    }
  }

  // Windows built-in OCR of a screen rectangle (absolute desktop pixels).
  // Returns physical-pixel line boxes {lines:[{text,x,y,w,h}], screen:{...}} or null.
  async ocr({ maxEdge = 1024, rect = null } = {}) {
    try {
      const r = rect && typeof rect === 'object'
        ? { rect: [Math.round(rect.x ?? rect.left ?? 0), Math.round(rect.y ?? rect.top ?? 0), Math.round(rect.width ?? rect.w ?? 0), Math.round(rect.height ?? rect.h ?? 0)] }
        : {}
      const out = await this.call('ocr', { maxEdge, ...r }, 15000)
      if (!out || !Array.isArray(out.lines)) return null
      return out
    } catch {
      return null
    }
  }

  async move(x, y) {
    await this.call('move', { x: Math.round(x), y: Math.round(y) })
  }

  async click({ x, y, button = 'left', count = 1 }) {
    await this.call('click', {
      ...(x != null && y != null ? { x: Math.round(x), y: Math.round(y) } : {}),
      right: button === 'right',
      count,
    })
  }

  async scroll(dy, at) {
    await this.call('scroll', {
      dy: Math.round(dy),
      ...(at && at.x != null && at.y != null ? { x: Math.round(at.x), y: Math.round(at.y) } : {}),
    })
  }

  async press(chord, { repeat = 1, hold = 0 } = {}) {
    const vks = virtualKeys(chord)
    const reps = Math.max(1, Math.trunc(Number(repeat) || 1))
    const holdMs = Math.max(0, Number(hold) || 0)
    // Host KeyChordEx is synchronous: per repeat it sleeps 8 ms per key down,
    // holdMs, 8 ms per key up, plus 50 ms between repeats. Keep the RPC timeout
    // above the worst valid repeat=20 / hold=2000 combination so a valid chord
    // is never killed while a key is still held down.
    const expectedMs = reps * (vks.length * 16 + holdMs) + Math.max(0, reps - 1) * 50
    const timeoutMs = Math.max(30000, Math.ceil(expectedMs) + 5000)
    await this.call('press', { vks, repeat: reps, hold: holdMs }, timeoutMs)
  }

  // Press at one point, glide with the primary button held, release at the other.
  async drag(from, to) {
    await this.call('drag', {
      x1: Math.round(from.x), y1: Math.round(from.y),
      x2: Math.round(to.x), y2: Math.round(to.y),
    })
  }

  // { cursor: {x,y}, idle } — idle is ms since the last user mouse/keyboard input.
  async activity() {
    return this.call('activity')
  }

  async settleSample(monitor, crop = null) {
    const sample = await this.call('settleSample', { monitor, ...(crop ? { crop: String(crop) } : {}) })
    if (typeof sample !== 'string' || !sample) throw Error('Missing settle sample')
    return sample
  }

  async activate(hwnd) {
    try {
      return await this.call('activate', { hwnd: String(hwnd) })
    } catch {
      return false
    }
  }

  // Grab a desktop rectangle (absolute physical pixels) into the helper's memory.
  async markScreen({ rect = null, monitor = null } = {}) {
    const payload = {}
    if (rect && typeof rect === 'object') {
      payload.rect = [rect.x ?? rect.left ?? 0, rect.y ?? rect.top ?? 0, rect.width ?? rect.w ?? 0, rect.height ?? rect.h ?? 0].map((n) => Math.round(Number(n) || 0))
    } else if (monitor != null) payload.monitor = monitor
    return this.call('mark', payload, 15000)
  }

  async diffMark(rect) {
    const out = await this.call('diffmark', rect ? { rect: [rect.x, rect.y, rect.w, rect.h] } : {}, 15000)
    if (out?.nomark) return undefined
    const total = out.total ?? 1
    const changed = out.changed ?? 1
    return { mismatch: !!out.mismatch, changed, total, ratio: total ? changed / total : 1 }
  }

  // Whole view + target-region diff in a single host round-trip (one capture).
  async diffMarkPair(rect) {
    const out = await this.call('diffmark2', rect ? { rect: [rect.x, rect.y, rect.w, rect.h] } : {}, 15000)
    if (out?.nomark) return undefined
    const total = out.total ?? 1
    const changed = out.changed ?? 1
    const t = out.target || {}
    const tt = t.total ?? 1
    const tc = t.changed ?? 1
    return {
      mismatch: !!out.mismatch, changed, total, ratio: total ? changed / total : 1,
      target: { mismatch: !!t.mismatch, changed: tc, total: tt, ratio: tt ? tc / tt : 1 },
    }
  }

  // Live-mode snapshot: in-memory downscaled JPEG (no disk write).
  // monitor: "auto" (foreground window's monitor), "primary", "all" (virtual
  // desktop) or a 1-based monitor index; null keeps the host default (primary).
  // numbers:true asks the host to scan UIA and draw numbered Set-of-Mark badges
  // for the first ≤30 actionable controls, returning the items alongside the JPEG.
  async snap({ maxEdge = 1024, quality = 68, numbers = false, crop = null, rect = null, prevItems = null, reuse = null, reuseSample = false, monitor = null } = {}) {
    const payload = { maxEdge, quality }
    if (numbers) payload.numbers = true
    if (crop) payload.crop = crop
    if (reuseSample) payload.reuseSample = true
    if (rect && typeof rect === 'object') {
      payload.rect = [rect.x ?? rect.left ?? 0, rect.y ?? rect.top ?? 0, rect.width ?? rect.w ?? 0, rect.height ?? rect.h ?? 0]
        .map((n) => Math.round(Number(n) || 0))
    }
    if (monitor != null && String(monitor).trim() !== '') payload.monitor = String(monitor).trim()
    if (Array.isArray(prevItems) && prevItems.length) {
      payload.prevItems = prevItems.slice(0, 60).map((it) => ({
        id: it.id, name: it.name, role: it.role,
        x: it.x, y: it.y, w: it.w, h: it.h,
        focused: it.focused === true,
        invoke: it.invoke === true,
        settable: it.settable === true,
        sensitive: it.sensitive === true,
        isPassword: it.isPassword === true,
        ...(it.automationId ? { automationId: it.automationId } : {}),
        ...(it.iid ? { iid: it.iid } : {}),
        ...(it.source ? { source: it.source } : {}),
      }))
    }
    if (reuse && typeof reuse === 'object') payload.reuse = reuse
    const out = await this.call('snap', payload, 20000)
    return {
      jpeg: out.jpeg ? Buffer.from(out.jpeg, 'base64') : null,
      ...(typeof out.jpeg === 'string' && out.jpeg ? { jpegBase64: out.jpeg } : {}),
      unchanged: out.unchanged === true,
      bytes: out.bytes,
      ...(Array.isArray(out.items) ? { items: out.items } : {}),
      ...(out.itemsSig ? { itemsSig: out.itemsSig } : {}),
      ...(out.visualHash ? { visualHash: out.visualHash } : {}),
      ...(out.pixelHash ? { pixelHash: out.pixelHash } : {}),
      ...(out.capture ? { capture: out.capture } : {}),
      ...(out.screen ? { screen: out.screen } : {}),
      ...(out.monitor ? { monitor: out.monitor } : {}),
      ...(Array.isArray(out.monitors) ? { monitors: out.monitors } : {}),
      ...(out.virtualScreen ? { virtualScreen: out.virtualScreen } : {}),
      ...(out.scaled ? { scaledWidth: out.scaled.width, scaledHeight: out.scaled.height } : {}),
      ...(out.foreground ? { foreground: out.foreground } : {}),
    }
  }

  async crop(png, rectPx, out) {
    return this.call('crop', { png, out, x: rectPx.x, y: rectPx.y, w: rectPx.w, h: rectPx.h })
  }

  // Enlarged JPEG of one screen rectangle (absolute desktop physical pixels, any monitor),
  // returned in memory so the live loop can show small text/controls up close.
  async zoom({ rect, maxEdge = 1024, quality = 88 } = {}) {
    const r = rect || {}
    const out = await this.call('zoom', {
      rect: [Math.round(r.x || 0), Math.round(r.y || 0), Math.round(r.w || 0), Math.round(r.h || 0)],
      maxEdge, quality,
    }, 20000)
    return {
      jpeg: Buffer.from(out.jpeg, 'base64'),
      bytes: out.bytes,
      width: out.width,
      height: out.height,
    }
  }

  // Silent screen recording to an animated GIF. Blocks for `seconds`.
  async record({ seconds, out, fps = 4, maxEdge = 1024 }) {
    return this.call('record', { seconds, out, fps, maxEdge }, Math.max(30000, seconds * 1000 + 20000))
  }

  async type(text) {
    const value = text == null ? '' : String(text)
    if (!value) return
    // Send in bounded chunks so a huge string never overflows the helper pipe
    // line. Never cut a UTF-16 surrogate pair across chunk boundaries.
    for (let i = 0; i < value.length;) {
      let end = Math.min(i + 4000, value.length)
      if (end < value.length) {
        const code = value.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end -= 1
      }
      if (end <= i) end = Math.min(i + 4002, value.length)
      await this.call('type', { text: value.slice(i, end) }, 60000)
      i = end
    }
  }

  async captureFrame({ rect = null, monitor = null } = {}) {
    const file = join(this.framesDir, `frame-${Date.now()}-${this.frameSeq++}.png`)
    const payload = { file }
    if (rect && typeof rect === 'object') {
      payload.rect = [rect.x ?? rect.left ?? 0, rect.y ?? rect.top ?? 0, rect.width ?? rect.w ?? 0, rect.height ?? rect.h ?? 0].map((n) => Math.round(Number(n) || 0))
    } else if (monitor != null) payload.monitor = monitor
    const out = await this.call('capture', payload, 30000)
    this.pruneFrames()
    return { png: file, left: out.left, top: out.top, width: out.width, height: out.height, at: performance.now() }
  }

  pruneFrames() {
    try {
      // Frame names are frame-<timestamp>-<seq>.png/.jpg. Group both extensions
      // under one frame base so a frame is kept or deleted as a unit, and sort
      // by the numeric (timestamp, seq) tuple (seq is not zero-padded).
      const frameRe = /^frame-(\d+)-(\d+)\.(?:png|jpg)$/i
      const order = (f) => {
        const m = frameRe.exec(f)
        return m ? [Number(m[1]), Number(m[2])] : [0, 0]
      }
      const baseOf = (f) => {
        const m = frameRe.exec(f)
        return m ? `frame-${m[1]}-${m[2]}` : basename(f).replace(/\.(?:png|jpg)$/i, '')
      }
      const files = readdirSync(this.framesDir)
        .filter((f) => f.startsWith('frame-') && /\.(?:png|jpg)$/i.test(f))
      const groups = new Map()
      for (const f of files) {
        const base = baseOf(f)
        if (!groups.has(base)) groups.set(base, { base, order: order(f) })
      }
      const sorted = [...groups.values()].sort((a, b) => (b.order[0] - a.order[0]) || (b.order[1] - a.order[1]))
      const keptBases = new Set(sorted.slice(0, 40).map((g) => g.base))
      for (const old of files) {
        if (keptBases.has(baseOf(old))) continue
        rmSync(join(this.framesDir, old), { force: true })
      }
      // Drop cache entries whose PNG or converted JPEG no longer exists.
      for (const [png, jpg] of [...this.jpegCache]) {
        if (!existsSync(png) || !existsSync(jpg)) this.jpegCache.delete(png)
      }
    } catch {}
  }

  // Model-facing screenshot: JPEG, long edge at most 1440, quality 78 (same as Opensky).
  async jpegFor(png) {
    const cached = this.jpegCache.get(png)
    if (cached) {
      if (existsSync(cached)) return cached
      this.jpegCache.delete(png)
    }
    const out = png.replace(/\.png$/i, '.jpg')
    await this.call('jpeg', { png, out, maxEdge: 1440, quality: 78 })
    this.jpegCache.set(png, out)
    return out
  }

  // Pixel diff. rect is in frame pixels: {x,y,w,h}; omit to compare the whole frame.
  async compare(aPng, bPng, rect) {
    if (!aPng || !bPng || aPng === bPng) return { changed: 0, total: 1, ratio: 0, mismatch: false }
    const args = { a: aPng, b: bPng }
    if (rect) args.rect = [rect.x, rect.y, rect.w, rect.h]
    const out = await this.call('compare', args, 30000)
    const ratio = out.total > 0 ? out.changed / out.total : 0
    return { changed: out.changed, total: out.total, ratio, mismatch: !!out.mismatch }
  }

  async clipboardImage(frame, rectPx) {
    await this.call('clipboard', { png: frame.png, x: rectPx.x, y: rectPx.y, w: rectPx.w, h: rectPx.h })
  }

  async openVerified(name, prev, check) {
    const calculator = name === 'calculator'
    const resume = name === 'resume notepad'
    // Ctrl+N can create a different top-level editor than the one launched.
    // Remember the window actually being left; resume rechecks class, exe and PID.
    const leavingEditor = calculator && prev?.pid > 0 && prev.hwnd && !prev.secureDesktop &&
      /^notepad$/i.test(prev.process) && /^notepad[.]exe$/i.test(prev.exe)
    const saved = resume && this.lastEditor
    const existing = new Set((await this.call('appwindows', { calculator })).handles.map(String))
    check?.()
    if (resume && (saved ? !existing.has(saved.hwnd) : existing.size !== 1)) throw Error('Previous Notepad window not identified. Ask the user to select it.')
    if (!resume && !(calculator && existing.size === 1)) await this.openProgram(name)
    const start = performance.now()
    let attempted = false
    while (performance.now() - start < 3000) {
      check?.()
      const state = await this.call('appwindows', { calculator, includeForeground: true })
      check?.()
      const handles = state.handles.map(String)
      const fg = state.foreground
      if (fg?.secureDesktop) throw Error('Cannot activate an app on a protected desktop.')
      const fresh = handles.filter(h => !existing.has(h))
      const target = resume ? (saved?.hwnd || [...existing][0]) : fresh.length === 1 ? fresh[0] : handles.length === 1 ? handles[0] : null
      const elapsed = performance.now() - start
      const active = String(fg?.hwnd)
      if (handles.includes(active) && (resume ? active === target && (!saved || saved.pid === fg.pid) : calculator || fresh.includes(active) || (!fresh.length && elapsed >= 600))) {
        if (leavingEditor) this.lastEditor = { hwnd: String(prev.hwnd), pid: prev.pid }
        if (!calculator && !resume && existing.has(active)) {
          if (existing.size > 1 && String(prev?.hwnd) === active && prev.title === fg.title) {
            throw Error('Multiple Notepad windows; the original window is still active. Verify the document; do not relaunch or type.')
          }
          this.lastEditor = { hwnd: active, pid: fg.pid }
          return { ...fg, existingEditor: true }
        }
        if (!calculator) this.lastEditor = { hwnd: active, pid: fg.pid }
        return fg
      }
      if (target && handles.includes(target) && !attempted && elapsed >= (resume || calculator ? 0 : fresh.length ? 180 : 900) && prev?.hwnd && String(fg?.hwnd) === String(prev.hwnd)) {
        const info = await this.window({ hwnd: target })
        if (!info.pid || (saved && saved.pid !== info.pid)) break
        check?.()
        attempted = true
        if (!prev.pid || prev.pid !== fg.pid) break
        const status = await this.call('focusapp', {
          hwnd: target, pid: info.pid, calculator, source: active, sourcePid: fg.pid,
        })
        if (status === 'changed' || status === 'lost') throw Error('StaleObservation: window changed before activation. Check the foreground before continuing.')
        // Verify successful activation immediately instead of waiting a polling interval.
        if (status === 'activated') continue
      }
      await delay(90)
    }
    throw Error('Foreground not verified. Ask the user to select the app; do not retry or use Alt+Tab.')
  }

  async openProgram(name) {
    const launch = (file, args) => spawnDetached(file, args, this.spawnImpl)
    // Pass the target through an environment variable instead of embedding it
    // in the `cmd /c` text. cmd expands `%VAR%` inside quotes, and Node's CRT
    // argument quoting mangles manual quotes around `&`/spaces; keeping the
    // command line constant and reading the value from the environment makes
    // URLs such as `?a=1&b=2` and `%20` / `%PATH%` survive verbatim.
    const shellOpen = (target) => spawnDetached(
      'cmd.exe',
      ['/d', '/v:off', '/c', 'start "" "%DSH_OPENSKY_OPEN_TARGET%"'],
      this.spawnImpl,
      {
        windowsVerbatimArguments: true,
        env: { ...process.env, DSH_OPENSKY_OPEN_TARGET: target },
      },
    )
    // URLs and absolute paths are opened directly.
    if (/^https?:\/\//i.test(name)) {
      // Defense in depth: this goes through the shell as a quoted argument.
      if (/[\u0000-\u001f\u007f"]/.test(name)) throw Error('Refusing to open a URL containing quotes or control characters.')
      await shellOpen(name)
      return
    }
    if (isOpenPath(name)) {
      if (/[\u0000-\u001f\u007f"]/.test(name)) throw Error('Refusing to open a path containing quotes or control characters.')
      if (!existsSync(name)) throw Error('That path does not exist: ' + name)
      let isDir = false
      let stat = null
      try { stat = statSync(name); isDir = stat.isDirectory() } catch {}
      // CreateProcess can only launch executables directly. Launching a folder,
      // document (.txt/.pdf/.docx/...) or shortcut with spawn(file) fails with
      // ENOENT/EINVAL, so hand those to the shell exactly like a double-click.
      if (!isDir && stat?.isFile() && /\.(?:exe|com)$/i.test(name)) await launch(name, [])
      else if (isDir) await launch('explorer.exe', [name])
      else await shellOpen(name)
      return
    }
    if (name === 'browser') {
      await shellOpen('https://www.google.com')
      return
    }
    if (name === 'doubao') {
      const exe = process.env.DOUBAO_PATH || doubaoPath()
      if (!exe) throw Error('豆包 (Doubao) was not found on this computer. Open https://www.doubao.com/chat/ in the browser instead.')
      if (exe.toLowerCase().endsWith('.lnk')) {
        if (/[\u0000-\u001f\u007f"]/.test(exe)) throw Error('Refusing to open a shortcut path containing quotes or control characters.')
        await shellOpen(exe)
      }
      else await launch(exe, [])
      return
    }
    if (folders.includes(name)) {
      const dir = folderPath(name)
      // OneDrive / policy-redirected known folders (Desktop, Documents…) may
      // not live under %USERPROFILE%\<Name>. Fall back to the Explorer shell
      // namespace so "open desktop/documents" still works instead of failing.
      if (dir && existsSync(dir)) await launch('explorer.exe', [dir])
      else if (SHELL_FOLDERS[name]) await launch('explorer.exe', [SHELL_FOLDERS[name]])
      else throw Error('Could not open the ' + name + ' folder.')
      return
    }
    if (windowsApps.includes(name)) {
      const app = winApps[name]
      if (app.start) {
        await shellOpen(app.start)
        return
      }
      if (app.appId) {
        await launch('explorer.exe', ['shell:AppsFolder\\' + app.appId])
        return
      }
      const roots = new Set([process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)']].filter(Boolean))
      const candidates = []
      for (const root of roots) for (const rel of app.paths || []) candidates.push(join(root, ...rel.split('/')))
      if (app.user && process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, ...app.user.split('/')))
      const file = candidates.find((p) => existsSync(p))
      if (!file) throw Error(name[0].toUpperCase() + name.slice(1) + ' was not found in a standard Windows installation.')
      await launch(file, [])
      return
    }
    const target = programs[name]?.[1]
    if (!target) throw Error('Unsupported app')
    if (/^[a-z]+:/i.test(target) && !target.endsWith('.exe')) {
      await shellOpen(target)
      return
    }
    await shellOpen(target)
  }

  async pause(ms) {
    await delay(ms)
  }
}

export { delay }
