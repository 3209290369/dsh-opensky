// Execution engine for dsh-opensky: runs validated step batches through the
// Opensky-style guard and Windows driver; also serves the local fast path.
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { LocalCommands, programs, validate } from './commands.js'
import { workflow, isWorkflow } from './workflows.js'
import { showOverlay } from './ui.js'

const appLabels = {
  edge: 'Microsoft Edge', word: 'Word', excel: 'Excel', vscode: 'VS Code',
  whatsapp: 'WhatsApp', teams: 'Teams', doubao: '豆包',
}
const cap = (s) => s[0].toUpperCase() + s.slice(1)

export class Engine {
  constructor({ driver, guard, signal, platform = 'win32', dataDir, overlay = showOverlay }) {
    this.driver = driver
    this.guard = guard
    this.signal = signal
    this.platform = platform
    this.dataDir = dataDir
    this.overlay = overlay
    this.local = new LocalCommands(guard.now ?? (() => performance.now()))
    this.lock = Promise.resolve()
  }

  videosDir() {
    return join(process.env.USERPROFILE || homedir(), 'Videos')
  }

  // Screen-pixel marks for the overlay, matching Opensky overlay.js coordinates.
  markPx(step) {
    const toPx = (v) => Math.round((v / 1000) * this.guard.bounds.width) + this.guard.bounds.x
    const toPy = (v) => Math.round((v / 1000) * this.guard.bounds.height) + this.guard.bounds.y
    if (step.action === 'label') return { action: 'label', x: toPx(step.x ?? 500), y: toPy(step.y ?? 400), text: step.text }
    return {
      action: step.action,
      x: toPx(step.x ?? 0), y: toPy(step.y ?? 0),
      w: Math.round(((step.w ?? 0) / 1000) * this.guard.bounds.width),
      h: Math.round(((step.h ?? 0) / 1000) * this.guard.bounds.height),
      ...(step.text ? { text: step.text } : {}),
    }
  }

  // Serialize every desktop batch so two tool calls never interleave input.
  exclusive(fn) {
    const run = this.lock.then(fn, fn)
    this.lock = run.catch(() => {})
    return run
  }

  check() {
    this.signal?.throwIfAborted?.()
  }

  toPx(step) {
    return this.guard.toPx(step.x ?? 0, step.y ?? 0)
  }

  // A click on a send/submit/search style button right after typing in the
  // same batch is almost always just "send the message"; the keyboard does
  // the same thing faster and without pixel aiming, so perform Enter instead.
  static isSendLike(label) {
    const cleaned = String(label ?? '')
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[（(][^）)]*[)）]/g, '')
      .toLowerCase()
    return /^(发送|發送|发送消息|send|sendmessage|sendnow|submit|提交|搜索|search|查询|reply|回复|发布|post|share|分享)$/.test(cleaned)
  }

  async runSteps(steps, { skipReview = false, verify = true, check = () => this.check() } = {}) {
    const beforeReview = this.guard.review
    if (skipReview) this.guard.review = 'never'
    const lines = []
    const notes = []
    const marks = []
    const overlayMarks = []
    this.guard.lastCrop = null
    let justTyped = false
    try {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        check()
        if (step.action === 'wait') {
          // Honour "seconds" (0–15 s). Waiting 400 ms made the model re-check
          // chat replies in several extra 3–5 s rounds instead of one wait.
          const secs = Number.isFinite(step.seconds) ? Math.max(0, Math.min(15, step.seconds)) : 0.4
          const until = performance.now() + secs * 1000
          for (;;) {
            check()
            const left = until - performance.now()
            if (left <= 0) break
            await delay(Math.min(200, left))
          }
          lines.push(step.seconds !== undefined && secs > 0 ? `Waited ${secs}s` : 'Waited')
          continue
        }
        if (['label', 'box', 'line'].includes(step.action)) {
          marks.push({
            action: step.action, x: step.x, y: step.y,
            ...(step.w != null ? { w: step.w, h: step.h } : {}),
            ...(step.text ? { text: step.text } : {}),
          })
          overlayMarks.push(this.markPx(step))
          // Opensky keeps marks up for 7 seconds (mark() + clearMarks).
          try { this.overlay(overlayMarks, 7000) } catch {}
          if (step.text) lines.push(`${step.action}: ${step.text}`)
          continue
        }
        let current = step
        // Keyboard-first: typing then clicking Send/发送/搜索 in one batch becomes Enter.
        if (current.action === 'click' && justTyped && current.text && Engine.isSendLike(current.text)) {
          notes.push(`Used Enter instead of clicking "${String(current.text).slice(0, 40)}"`)
          current = { action: 'press', text: 'enter', effect: current.effect || 'send' }
        }
        // "click <label>" inside a workflow/numbered click carries an item.
        if (!current.item && current.text && current.action === 'click') {
          await this.guard.map({ fresh: true })
          let item = this.guard.findLabel(current.text)
          if (!item && typeof this.guard.refreshItems === 'function') {
            try {
              await this.guard.refreshItems({ force: true })
              item = this.guard.findLabel(current.text)
            } catch {}
          }
          // No UIA match: fall back to OCR text on screen (canvas/non-UIA apps).
          if (!item && typeof this.guard.refreshOcr === 'function') {
            try {
              await this.guard.refreshOcr({ force: true })
              item = this.guard.findLabel(current.text)
            } catch {}
          }
          if (!item) {
            this.guard.observation = null
            throw Error(`No control named "${String(current.text).slice(0, 60)}" in the active window. Use pixel x,y or an exact name from the Controls list.`)
          }
          current = { action: 'click', x: item.x, y: item.y, text: current.text, effect: current.effect || 'none', item }
        }
        if (current.action === 'click' && justTyped) {
          let label = current.item?.name || ''
          if (!label && current.x != null && typeof this.guard.map === 'function' && typeof this.guard.hit === 'function') {
            try {
              await this.guard.map({ fresh: true })
              const p = this.toPx(current)
              label = this.guard.hit(p.x, p.y)?.name || ''
            } catch {}
          }
          if (Engine.isSendLike(label)) {
            notes.push(`Used Enter instead of clicking "${String(label).slice(0, 40)}"`)
            current = { action: 'press', text: 'enter', effect: current.effect || 'send' }
          }
        }
        const before = skipReview
          ? { frame: null, item: current.item || null, kind: null, app: null }
          : await this.guard.before(current, { check, light: !verify })
        check()
        const actedAt = performance.now()
        const result = await this.perform(current, check)
        justTyped = step.action === 'type'
        // UI may have changed: never reuse the cached control list after these.
        // Typing into a field does not change the control tree, so keep the UIA
        // cache across type (refreshItems still expires it after TREE_TTL).
        if (['click', 'double_click', 'right_click', 'press', 'open', 'scroll'].includes(current.action)) {
          this.guard.observation = null
        }
        // Screen text may change after any input (typed text, new page, ...).
        if (['click', 'double_click', 'right_click', 'press', 'open', 'scroll', 'type'].includes(current.action)) {
          this.guard.ocr = null
        }
        if (result) lines.push(result)
        if (skipReview || !verify) {
          // Local commands / live fast path take no per-step verification
          // screenshot: the next round's fresh screenshot shows the outcome,
          // and skipping the in-memory mark + diff saves ~0.3–0.5 s per step.
          this.guard.lastFrame = null
          continue
        }
        const outcome = await this.guard.after(current, before, {
          more: i < steps.length - 1,
          actedAt,
          check,
        })
        if (outcome.message) notes.push(outcome.message)
        if (outcome.stop) {
          notes.push(`Remaining ${Math.max(0, steps.length - i - 1)} action(s) were skipped.`)
          break
        }
      }
    } finally {
      this.guard.review = beforeReview
    }
    check()
    const summary = lines.length ? lines.join('; ') : 'Done'
    return { result: summary, notes, marks }
  }

  // Zero-cost click assist: reuse the UIA list that controlsHint already
// captured at the end of the previous round to snap a raw x,y click to the
// control's exact centre. Never performs a UIA round-trip on the hot path: if
// no cached list exists (first round / after an earlier action in this batch)
// the click just uses the given coordinates.
  async aimPoint(step) {
    let p = { x: undefined, y: undefined }
    if (step.x != null && step.y != null) p = this.toPx(step)
    if (step.item || step.x == null || typeof this.guard.hit !== 'function') return p
    try {
      const obs = this.guard.observation
      const cacheOk = obs && Array.isArray(obs.items) && obs.items.length &&
        typeof this.guard.now === 'function' && Math.abs(this.guard.now() - obs.at) < 15000
      if (!cacheOk) return p
      const it = this.guard.hit(step.x, step.y)
      if (it && typeof it.x === 'number' && typeof it.y === 'number') return this.guard.toPx(it.x, it.y)
    } catch {}
    return p
  }

  async perform(step, check = () => this.check()) {
    const { driver } = this
    switch (step.action) {
      case 'open': {
        // Apps take 1–3 s to show their window (豆包 ~1–2 s); wait for the new
        // foreground window before returning so the next screenshot is useful and
        // the post-action pixel check sees the change.
        let prev = null
        try { prev = await driver.foreground() } catch {}
        await driver.openProgram(step.text)
        if (typeof driver.waitForForegroundChange === 'function') {
          await driver.waitForForegroundChange(prev, 5000)
          await delay(250)
        } else {
          await delay(220)
        }
        const label = /^https?:\/\//i.test(step.text)
          ? step.text
          : /^[a-zA-Z]:[\\/]/.test(step.text)
            ? basename(step.text)
            : programs[step.text]?.[0] || appLabels[step.text] || cap(step.text)
        return 'Opened ' + label
      }
      case 'move': {
        const p = this.toPx(step)
        await driver.move(p.x, p.y)
        await this.guard.ownInput()
        return 'Moved the pointer'
      }
      case 'click': {
        // Prefer UI Automation InvokePattern for buttons/links/tabs: it fires the
        // control directly (no cursor travel, no hit-test drift). Only for a
        // single left button click on a control with a live handle; anything
        // that fails falls back to a normal mouse click transparently.
        if (process.env.DSH_OPENSKY_INVOKE !== '0' && typeof driver.invoke === 'function') {
          let item = step.item || null
          if (!item && step.x != null) {
            const obs = this.guard.observation
            if (obs?.items?.length && this.guard.now() - obs.at < 15000) {
              item = typeof this.guard.hitInvokable === 'function'
                ? this.guard.hitInvokable(step.x, step.y)
                : this.guard.hit(step.x, step.y)
            }
          }
          if (item?.invoke && item.iid) {
            const ok = await driver.invoke(item.iid)
            if (ok === true || ok === null) {
              await this.guard.ownInput()
              const name = String(item.name).slice(0, 40)
              if (ok === null) return `Invoked "${name}" (still processing — check the next screenshot)`
              return step.number != null ? `Clicked ${step.number} (invoked "${name}")` : `Invoked "${name}"`
            }
          }
        }
        const p = await this.aimPoint(step)
        if (this.guard.slow && p.x != null) await driver.move(p.x, p.y)
        await driver.click({ ...p, button: 'left', count: 1 })
        await this.guard.ownInput()
        return step.number != null ? 'Clicked ' + step.number : (step.text ? 'Clicked ' + step.text : 'Clicked')
      }
      case 'double_click': {
        await driver.click({ ...(await this.aimPoint(step)), button: 'left', count: 2 })
        await this.guard.ownInput()
        return 'Double-clicked'
      }
      case 'right_click': {
        await driver.click({ ...(await this.aimPoint(step)), button: 'right', count: 1 })
        await this.guard.ownInput()
        return 'Right-clicked'
      }
      case 'drag': {
        const from = this.toPx(step)
        const to = this.guard.toPx(step.w ?? 0, step.h ?? 0)
        await driver.drag(from, to)
        await this.guard.ownInput()
        return 'Dragged'
      }
      case 'scroll': {
        // Scroll under the requested grid point (not wherever the pointer was
        // left). Otherwise the wheel can land on the sidebar / history list and
        // scroll past conversations instead of the current page.
        const at = step.x != null && step.y != null ? this.toPx(step) : undefined
        await driver.scroll(step.dy, at)
        await this.guard.ownInput()
        return 'Scrolled ' + (step.dy < 0 ? 'up ' : 'down ') + Math.abs(step.dy)
      }
      case 'press': {
        const repeat = step.repeat ?? 1
        const hold = step.hold ?? 0
        await driver.press(step.text, { repeat, hold })
        await this.guard.ownInput()
        return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '')
      }
      case 'type': {
        const text = step.text
        for (let i = 0; i < text.length; i += 40) {
          check()
          await driver.type(text.slice(i, i + 40))
          await this.guard.ownInput()
          await this.guard.stays()
        }
        return 'Typed ' + text.length + ' characters'
      }
      case 'copy_region': {
        const frame = await this.guard.freshFrame()
        const a = this.toPx(step)
        const b = this.guard.toPx((step.x ?? 0) + (step.w ?? 0), (step.y ?? 0) + (step.h ?? 0))
        const rect = {
          x: a.x - frame.left, y: a.y - frame.top,
          w: Math.max(1, b.x - a.x), h: Math.max(1, b.y - a.y),
        }
        await driver.clipboardImage(frame, rect)
        // Keep a crop file so the model (and the user) also gets the region as an image.
        try {
          const cropsDir = join(this.dataDir || this.guard.dataDir, 'crops')
          mkdirSync(cropsDir, { recursive: true })
          const cropPath = join(cropsDir, `crop-${Date.now()}.png`)
          if (typeof driver.crop === 'function') {
            await driver.crop(frame.png, rect, cropPath)
            this.guard.lastCrop = cropPath
          }
        } catch {}
        return 'Screenshot copied'
      }
      case 'record': {
        const dir = this.videosDir()
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
        const out = join(dir, `Opensky-${Date.now()}.gif`)
        const info = await driver.record({ seconds: step.seconds ?? 3, out })
        return 'Saved ' + basename(out) + (info?.info ? ` (${info.info})` : '')
      }
      case 'ocr': {
        if (process.env.DSH_OPENSKY_OCR === '0') return 'Screen OCR is disabled (DSH_OPENSKY_OCR=0).'
        if (typeof driver.ocr !== 'function' || typeof this.guard.refreshOcr !== 'function') {
          return 'Screen OCR is not available.'
        }
        const ocr = await this.guard.refreshOcr({ force: true })
        const lines = ocr?.lines || []
        if (!lines.length) return 'Screen OCR found no text.'
        const parts = []
        const seen = new Set()
        for (const ln of lines) {
          const nm = String(ln.name || '').replace(/\s+/g, ' ').trim()
          if (!nm || nm.length > 48) continue
          const key = `${nm.toLowerCase()}@${Math.round(ln.x / 25)},${Math.round(ln.y / 25)}`
          if (seen.has(key)) continue
          seen.add(key)
          parts.push(`${nm} (${ln.x},${ln.y})`)
          if (parts.length >= 28) break
        }
        return `OCR screen text (exact text + 0–1000 grid centre; click accepts the text or its x,y): ${parts.join('; ')}`
      }
      default:
        throw Error('Unsupported action')
    }
  }

  // ---- fast local path ----
  async runCommand(text, { language = 'auto', check = () => this.check() } = {}) {
    const input = String(text ?? '').trim()
    if (!input) return { matched: false, result: 'Empty command.' }
    if (/^(?:show numbers|显示编号|顯示編號)[。.!！]?$/i.test(input)) {
      const items = await this.guard.showNumbers()
      if (!items.length) return { matched: true, result: 'No named controls in the active window.' }
      // Opensky overlay: numbered badges at each control for 20 seconds.
      try {
        const b = this.guard.bounds
        const points = items.map((it) => ({
          x: Math.round(b.x + (it.x / 1000) * b.width),
          y: Math.round(b.y + (it.y / 1000) * b.height),
          n: it.number,
        }))
        this.overlay([{ action: 'numbers', points }], 20000)
      } catch {}
      const list = items
        .map((it) => `${it.number}. ${it.name} (${it.role}, ${it.x},${it.y})`)
        .join('\n')
      return { matched: true, result: `Numbered controls in the active window (say "click N"):\n${list}` }
    }
    const numbered = /^(?:click|点击|點擊)\s*(\d{1,2})[。.!！]?$/i.exec(input)
    if (numbered) {
      const step = this.guard.numberStep(Number(numbered[1]))
      validate([step])
      const out = await this.runSteps([step], { check })
      return { matched: true, ...out }
    }
    if (isWorkflow(input)) {
      const out = await workflow(input, {
        directory: this.guard.dataDir || this.dataDir,
        voice: false,
        guard: this.guard,
        signal: this.signal,
        check,
        runStep: async (step) => {
          const out = await this.runSteps([step], { check, skipReview: false })
          return out
        },
      })
      return { matched: true, result: String(out), notes: [], marks: [] }
    }
    const step = this.local.match(input, language)
    if (!step) return { matched: false }
    validate([step])
    const out = await this.runSteps([step], { skipReview: true, check })
    this.local.completed(step)
    return { matched: true, ...out }
  }
}