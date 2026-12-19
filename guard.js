// Opensky-style guard for dsh-opensky, ported from Opensky 0.9.2
// app/controls/guard.js & review.js (MIT) and adapted to DSH's approval service.
// - classifies each step with cost.js before it runs
// - asks the person (DSH approval UI) for sensitive or unnamed steps
// - re-reads the screen after a step that should change it and reports whether it did
// - stops a batch when an action had no visible effect or was repeated after that
import { setTimeout as delay } from 'node:timers/promises'
import { cost, needsHand } from './cost.js'

const CHANGED_PIXELS = 3
const NUMBERS_TTL = 20000
const MAP_TTL = 5000
const TREE_TTL = 4000
const OCR_TTL = 2500

function normalizeLabel(text) {
  return String(text || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？]+$/u, '')
    .trim()
}

export class Guard {
  constructor({
    driver,
    bounds,
    approve = async () => 'unavailable',
    platform = 'win32',
    review = 'matters',
    settle = 420,
    now = () => performance.now(),
  }) {
    this.driver = driver
    this.bounds = bounds
    this.approve = approve
    this.platform = platform
    this.review = review === true ? 'matters' : review || 'matters'
    this.settle = settle
    this.now = now
    this.lastFrame = null
    this.observation = null
    this.ocr = null
    this.numbers = null
    this.attempts = new Map()
    this.unverified = false
    this.focusBefore = null
    // "You took control" baseline: where our own last input left the pointer, and when.
    this.lastOwnAt = null
    this.ownCursor = null
    this.ownCursorAt = 0
    this.lastCrop = null
  }

  reset() {
    this.observation = null
    this.ocr = null
    this.numbers = null
    this.attempts.clear()
    this.unverified = false
    this.focusBefore = null
    this.lastOwnAt = null
    this.ownCursor = null
    this.ownCursorAt = 0
    this.lastCrop = null
  }

  // Remember our own input so a later gap in input activity can be attributed to the person.
  async ownInput() {
    this.lastOwnAt = this.now()
    this.ownCursorAt = this.lastOwnAt
    if (typeof this.driver.activity === 'function') {
      try {
        const act = await this.driver.activity()
        if (act?.cursor) this.ownCursor = act.cursor
      } catch {}
    }
  }

  // Opensky: "Paused · You took control" when the person moved the pointer or
  // used mouse/keyboard after Opensky's own last input.
  async checkTakeover() {
    if (this.lastOwnAt == null) return
    if (typeof this.driver.activity !== 'function') return
    let act
    try {
      act = await this.driver.activity()
    } catch {
      return
    }
    const elapsed = this.now() - this.lastOwnAt
    if (typeof act?.idle === 'number' && act.idle + 180 < elapsed) throw Error('Paused · You took control')
    if (this.ownCursor && act?.cursor && this.now() - this.ownCursorAt > 200) {
      const moved = Math.hypot(act.cursor.x - this.ownCursor.x, act.cursor.y - this.ownCursor.y)
      if (moved > 60) throw Error('Paused · You took control')
    }
  }

  // ---- geometry ----
  toStep(px, py) {
    const b = this.bounds
    const x = Math.round(((px - b.x) / b.width) * 1000)
    const y = Math.round(((py - b.y) / b.height) * 1000)
    const clamp = (n) => Math.max(0, Math.min(1000, n))
    return { x: clamp(x), y: clamp(y), clamped: x < 0 || x > 1000 || y < 0 || y > 1000 }
  }

  toPx(x, y) {
    const b = this.bounds
    return {
      x: Math.round(b.x + (Math.max(0, Math.min(1000, x)) / 1000) * b.width),
      y: Math.round(b.y + (Math.max(0, Math.min(1000, y)) / 1000) * b.height),
    }
  }

  regionPx(step, frame) {
    const left = frame?.left ?? this.bounds.x
    const top = frame?.top ?? this.bounds.y
    const width = frame?.width ?? this.bounds.width
    const height = frame?.height ?? this.bounds.height
    const clampRect = (x, y, w, h) => {
      const x1 = Math.max(left, Math.min(left + width, Math.round(x)))
      const y1 = Math.max(top, Math.min(top + height, Math.round(y)))
      const x2 = Math.max(x1, Math.min(left + width, Math.round(x + w)))
      const y2 = Math.max(y1, Math.min(top + height, Math.round(y + h)))
      return { x: x1 - left, y: y1 - top, w: x2 - x1, h: y2 - y1 }
    }
    if (step.action === 'scroll') return { x: 0, y: Math.round(height * 0.25), w: width, h: Math.round(height * 0.5) }
    if (step.action === 'box' || step.action === 'line' || step.action === 'copy_region') {
      const a = this.toPx(step.x, step.y)
      const b = this.toPx((step.x ?? 0) + (step.w ?? 0), (step.y ?? 0) + (step.h ?? 0))
      return clampRect(a.x, a.y, b.x - a.x, b.y - a.y)
    }
    if (['click', 'double_click', 'right_click', 'move'].includes(step.action) && step.x != null) {
      const p = this.toPx(step.x, step.y)
      const pad = 110
      return clampRect(p.x - pad, p.y - pad, pad * 2, pad * 2)
    }
    if (step.action === 'drag' && step.x != null && step.w != null) {
      const a = this.toPx(step.x, step.y)
      const b = this.toPx(step.w, step.h)
      const pad = 110
      return clampRect(Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.abs(b.x - a.x) + pad * 2, Math.abs(b.y - a.y) + pad * 2)
    }
    return null
  }

  // ---- frames ----
  async freshFrame() {
    const frame = await this.driver.captureFrame()
    this.lastFrame = frame
    return frame
  }

  async peekFrame(maxAgeMs = 900) {
    if (this.lastFrame && this.now() - this.lastFrame.at <= maxAgeMs) return this.lastFrame
    return this.freshFrame()
  }

  // ---- numbered controls / UIA map ----
  async map({ fresh = true } = {}) {
    if (!fresh && this.observation && this.now() - this.observation.at < MAP_TTL) return this.observation
    const frame = typeof this.driver.markScreen === 'function'
      ? null // fast path: steps capture the screen in-memory (mark) instead of a PNG
      : await this.freshFrame()
    await this.refreshItems()
    this.observation.frame = frame
    return this.observation
  }

  // UIA items only (no screenshot / frame capture). A scan is reused across
  // rounds while the same window stays in front and the list is younger than
  // TREE_TTL (e.g. after typing, when the control tree did not change); any
  // click/press/open clears observation and forces a fresh scan next time.
  async refreshItems({ force = false } = {}) {
    const fg = await this.driver.foreground()
    const prev = this.observation
    if (
      !force && prev?.itemsScanned && Array.isArray(prev.items) &&
      prev.window === fg.hwnd && prev.title === fg.title &&
      this.now() - prev.itemsAt < TREE_TTL
    ) {
      prev.app = fg
      return prev
    }
    const raw = await this.driver.uia({ maxItems: 40, maxNodes: 300 })
    const items = []
    for (const it of raw) {
      const a = this.toStep(it.x + it.w / 2, it.y + it.h / 2)
      const tl = this.toStep(it.x, it.y)
      const br = this.toStep(it.x + it.w, it.y + it.h)
      if (a.clamped) continue
      const w = Math.max(1, br.x - tl.x)
      const h = Math.max(1, br.y - tl.y)
      items.push({
        name: String(it.name).slice(0, 96),
        role: it.role,
        focused: it.focused === true,
        x: Math.max(0, Math.min(1000, Math.round(tl.x + w / 2))),
        y: Math.max(0, Math.min(1000, Math.round(tl.y + h / 2))),
        w,
        h,
        target: { window: fg.hwnd },
        invoke: it.invoke === true && !!it.iid,
        iid: it.iid ? String(it.iid) : null,
        source: 'uia',
      })
    }
    const at = this.now()
    this.observation = {
      frame: prev?.frame ?? null,
      items,
      window: fg.hwnd,
      title: fg.title,
      app: fg,
      at,
      itemsAt: at,
      itemsScanned: true,
    }
    return this.observation
  }

  // Windows built-in OCR fallback for windows whose accessibility tree is
  // sparse (canvas / game / remote-desktop style UIs). Lines become clickable
  // "items" on the same 0–1000 grid as UIA controls.
  async refreshOcr({ force = false } = {}) {
    if (typeof this.driver.ocr !== 'function') return null
    const fg = await this.driver.foreground()
    if (
      !force && this.ocr && this.ocr.window === fg.hwnd &&
      this.now() - this.ocr.at < OCR_TTL
    ) return this.ocr
    const res = await this.driver.ocr({ maxEdge: 1024 })
    if (!res) return null
    const lines = []
    const seen = new Set()
    for (const ln of res.lines || []) {
      const text = String(ln?.text ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const x0 = Number(ln.x) || 0
      const y0 = Number(ln.y) || 0
      const w0 = Math.max(10, Number(ln.w) || 0)
      const h0 = Math.max(8, Number(ln.h) || 0)
      const c = this.toStep(x0 + w0 / 2, y0 + h0 / 2)
      if (c.clamped) continue
      const key = normalizeLabel(text) + '@' + Math.round(c.x / 20) + ',' + Math.round(c.y / 20)
      if (seen.has(key)) continue
      seen.add(key)
      const tl = this.toStep(x0, y0)
      const br = this.toStep(x0 + w0, y0 + h0)
      lines.push({
        name: text.slice(0, 96),
        role: 'ocr-text',
        focused: false,
        x: c.x,
        y: c.y,
        w: Math.max(1, br.x - tl.x),
        h: Math.max(1, br.y - tl.y),
        target: { window: fg.hwnd },
        source: 'ocr',
      })
    }
    this.ocr = { at: this.now(), window: fg.hwnd, title: fg.title, lines }
    return this.ocr
  }

  // Cached OCR result for the current window, if it was produced recently
  // (e.g. by an explicit ocr action in the last batch).
  ocrHint({ maxAge = 15000 } = {}) {
    const ocr = this.ocr
    if (!ocr?.lines?.length || this.now() - ocr.at > maxAge) return null
    const obs = this.observation
    if (obs && obs.window && ocr.window && obs.window !== ocr.window) return null
    if (obs?.title && ocr?.title && obs.title !== ocr.title) return null
    return ocr
  }

  hit(x, y) {
    const items = this.observation?.items || []
    let best = null
    for (const it of items) {
      if (x < it.x - it.w / 2 || x > it.x + it.w / 2 || y < it.y - it.h / 2 || y > it.y + it.h / 2) continue
      if (!best || it.w * it.h < best.w * best.h) best = it
    }
    return best
  }

  // Like hit(), but only returns controls that can be activated directly with
  // InvokePattern. Needed when a button contains an inner text element: the
  // smaller text child wins hit(), which would otherwise lose the button handle.
  hitInvokable(x, y) {
    const items = this.observation?.items || []
    let best = null
    for (const it of items) {
      if (!it.invoke || !it.iid) continue
      if (x < it.x - it.w / 2 || x > it.x + it.w / 2 || y < it.y - it.h / 2 || y > it.y + it.h / 2) continue
      if (!best || it.w * it.h < best.w * best.h) best = it
    }
    return best
  }

  findLabel(label) {
    const wanted = normalizeLabel(label)
    if (!wanted) return null
    const search = (items) => {
      const exact = items.filter((it) => normalizeLabel(it.name) === wanted)
      const partial = exact.length
        ? exact
        : items.filter((it) => normalizeLabel(it.name).includes(wanted))
      if (!partial.length) return null
      // Same label often appears twice (a Button and its inner Text child).
      // Prefer a control that supports direct InvokePattern activation, then
      // the smallest area as before.
      return partial.sort((a, b) => {
        const ai = a.invoke ? 0 : 1
        const bi = b.invoke ? 0 : 1
        if (ai !== bi) return ai - bi
        return a.w * a.h - b.w * b.h
      })[0]
    }
    const obs = this.observation
    const hit = search(obs?.items || [])
    if (hit) return hit
    // Fallback to OCR text lines (canvas apps / windows without UIA names).
    const ocr = this.ocr
    if (ocr && Array.isArray(ocr.lines) && ocr.lines.length) {
      if (!obs?.window || !ocr.window || ocr.window === obs.window) return search(ocr.lines)
    }
    return null
  }

  async showNumbers() {
    const obs = await this.map({ fresh: true })
    const items = obs.items.slice(0, 48)
    const numbered = items.map((it, i) => ({ ...it, number: i + 1 }))
    obs.items = numbered
    this.numbers = { at: this.now(), window: obs.window, items: numbered }
    return numbered
  }

  numberStep(n) {
    if (!this.numbers || this.now() - this.numbers.at > NUMBERS_TTL) {
      this.numbers = null
      throw Error('The numbers expired. Say "show numbers" again.')
    }
    const item = this.numbers.items.find((it) => it.number === n)
    if (!item) throw Error('No control has that number.')
    return { action: 'click', x: item.x, y: item.y, effect: 'none', number: n, item }
  }

  // ---- review ----
  kindFor(step, appInfo) {
    const item = step.item || this.hit(step.x, step.y)
    const app = appInfo ? { id: String(appInfo.process || '').toLowerCase() } : undefined
    const kind = cost(step, { item, app, platform: this.platform })
    return { item: item || null, kind: kind || null }
  }

  async before(step, { check = () => {}, typed = false, light = false } = {}) {
    check()
    await this.checkTakeover()
    let fg = await this.driver.foreground()
    // Resolve what a click or drag lands on (UIA map) before classifying its risk,
    // mirroring Opensky guard.before(): observation.map ??= this.map().
    let mappedItem = step.item || null
    if (light && this.review === 'never') {
      // Live fast path: no approval and no per-step pixel verification, so neither
      // the UIA risk map (~100 ms) nor the in-memory mark (~110 ms) is needed;
      // only keep the focus guard used while typing/pressing.
      if (['type', 'press'].includes(step.action)) this.focusBefore = await this.driver.focus()
      return { frame: null, mark: null, item: mappedItem, kind: null, app: fg }
    }
    // Risk classification only matters when an approval can be shown. With
    // review=never skip the fresh UIA tree: it costs 0.3–1 s per click and no
    // decision depends on it.
    if (this.review !== 'never' && !mappedItem && (step.action.includes('click') || step.action === 'drag') && step.x != null) {
      try {
        if (!this.observation || this.now() - this.observation.at > MAP_TTL) await this.map({ fresh: true })
        mappedItem = this.hit(step.x, step.y)
      } catch {}
    }
    const { item, kind } = this.kindFor({ ...step, item: mappedItem }, fg)
    const hands = kind !== null ? needsHand(step, kind, item) : false
    const always =
      step.number != null ||
      (step.action === 'click' && step.text != null && !step.item) // click by name (not yet resolved)
    const mutating = !['wait', 'label', 'box', 'line', 'move'].includes(step.action)
    let ask = false
    if (this.review === 'all') ask = mutating
    else if (this.review === 'matters') ask = kind !== null || always
    else if (this.review === 'hand') ask = hands || always
    if (ask) {
      const outcome = await this.approve({
        step,
        item,
        kind: kind || step.effect || 'action',
        app: { title: fg.title, process: fg.process, pid: fg.pid },
        mutating,
      })
      check()
      if (outcome === 'denied' || outcome === 'rejected' || outcome === 'cancelled' || outcome === 'timeout') throw Error('Action cancelled')
      if (outcome !== 'allowed' && outcome !== 'allowed-once')
        throw Error('Approval unavailable, so the action was skipped.')
      // The person just used the panel: that input is not a takeover, and the
      // panel may have taken focus. Hand focus back before the step runs.
      await this.driver.activate?.(fg.hwnd)
      await delay(120)
      this.lastOwnAt = this.now()
      this.ownCursor = null
      this.ownCursorAt = this.lastOwnAt
      try {
        const back = await this.driver.foreground()
        if (back?.hwnd === fg.hwnd) fg = back
      } catch {}
    }
    if (['type', 'press'].includes(step.action)) this.focusBefore = await this.driver.focus()
    let frame = null
    let mark = null
    if (!['move', 'wait', 'label', 'box', 'line'].includes(step.action)) {
      if (typeof this.driver.markScreen === 'function') {
        // In-memory reference frame: ~50 ms instead of PNG capture+encode (~150 ms).
        try { mark = await this.driver.markScreen() } catch { mark = null }
      }
      if (!mark) frame = await this.peekFrame()
    }
    return { frame, mark, item, kind, app: fg }
  }

  // Called between typing chunks; stops if focus left the window we reviewed.
  async stays() {
    if (!this.focusBefore) return
    const fg = await this.driver.foreground()
    if (fg.hwnd !== this.focusBefore.hwnd) throw Error('Paused · The target changed. Ask again.')
  }

  // Should this step visibly change the screen?
  shouldVerify(step) {
    return ['click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'open', 'copy_region'].includes(step.action)
  }

  signature(step, hwnd) {
    return [
      step.action,
      step.text ? step.text.slice(0, 80) : '',
      step.dy ?? '',
      step.x != null ? Math.round(step.x / 10) : '',
      step.y != null ? Math.round(step.y / 10) : '',
      step.w != null ? Math.round(step.w / 10) : '',
      step.h != null ? Math.round(step.h / 10) : '',
      step.repeat ?? '',
      step.hold ?? '',
      hwnd || '',
    ].join('|')
  }

  /**
   * Re-read the screen after a step that should change it.
   * Returns { changed, status, message, stop }.
   *   status: 'changed' | 'nochange' | 'repeat' | 'strayed' | 'skipped'
   */
  async after(step, before, { more = false, actedAt = this.now(), check = () => {} } = {}) {
    if (!this.shouldVerify(step)) return { changed: false, status: 'skipped', message: '', stop: false }
    if (before?.mark && typeof this.driver.diffMark === 'function') {
      return this.afterMark(step, before, { more, actedAt, check })
    }
    const wait = Math.max(0, this.settle - (this.now() - actedAt))
    if (wait > 0) await delay(wait)
    check()
    const afterFrame = await this.freshFrame()
    const fg = await this.driver.foreground()
    this.observation = null

    if (
      this.focusBefore &&
      ['type', 'press'].includes(step.action) &&
      fg.hwnd !== this.focusBefore.hwnd
    ) {
      this.focusBefore = null
      return {
        changed: true,
        status: 'strayed',
        message: 'The target changed mid-action. Inspect the next image. Do not repeat this input or assume it worked.',
        stop: true,
      }
    }
    this.focusBefore = null

    let rect = this.regionPx(step, afterFrame)
    if (['type', 'press'].includes(step.action) && before?.focus?.field?.rect && before.frame) {
      const [fx, fy, fw, fh] = before.focus.field.rect
      const pad = 10
      rect = {
        x: Math.max(0, fx - before.frame.left - pad),
        y: Math.max(0, fy - before.frame.top - pad),
        w: fw + pad * 2,
        h: fh + pad * 2,
      }
    }
    const a = afterFrame
    const b = before.frame
    if (!b) return { changed: false, status: 'skipped', message: '', stop: false }
    const diff = await this.driver.compare(b.png, a.png, rect)
    const windowChanged = before.app && before.app.hwnd !== fg.hwnd
    return this.outcome(step, before, diff.mismatch || windowChanged || diff.changed >= CHANGED_PIXELS, more)
  }

  // Fast verification path: poll an in-memory screen diff after the action and stop as
  // soon as a visible change appears (or the settle window ends). No PNG files involved.
  async afterMark(step, before, { more = false, actedAt = this.now(), check = () => {} } = {}) {
    const m = before.mark
    const frameLike = { left: m.left ?? this.bounds.x, top: m.top ?? this.bounds.y, width: m.width ?? this.bounds.width, height: m.height ?? this.bounds.height }
    let rect = this.regionPx(step, frameLike)
    if (['type', 'press'].includes(step.action) && before?.focus?.field?.rect) {
      const [fx, fy, fw, fh] = before.focus.field.rect
      const pad = 10
      rect = {
        x: Math.max(0, fx - frameLike.left - pad),
        y: Math.max(0, fy - frameLike.top - pad),
        w: fw + pad * 2,
        h: fh + pad * 2,
      }
    }
    const deadline = actedAt + this.settle
    const first = Math.min(45, Math.max(0, deadline - this.now()))
    if (first > 0) await delay(first)
    let changed = false
    let lost = false
    let cost = 120
    for (;;) {
      check()
      const t0 = this.now()
      const d = await this.driver.diffMark(rect || undefined)
      cost = this.now() - t0
      if (!d) { lost = true; break } // helper restarted / no mark: report via fallback below
      if (d.mismatch || d.changed >= CHANGED_PIXELS) { changed = true; break }
      if (this.now() >= deadline || this.now() + cost > deadline) break
      await delay(Math.min(75, Math.max(0, deadline - cost - this.now())))
    }
    const fg = await this.driver.foreground()
    this.observation = null
    if (lost) {
      this.focusBefore = null
      return { changed: false, status: 'skipped', message: '', stop: false }
    }
    if (
      this.focusBefore &&
      ['type', 'press'].includes(step.action) &&
      fg.hwnd !== this.focusBefore.hwnd
    ) {
      this.focusBefore = null
      return {
        changed: true,
        status: 'strayed',
        message: 'The target changed mid-action. Inspect the next image. Do not repeat this input or assume it worked.',
        stop: true,
      }
    }
    this.focusBefore = null
    const windowChanged = before.app && before.app.hwnd !== fg.hwnd
    return this.outcome(step, before, changed || windowChanged, more)
  }

  // Shared tail of after(): maps "did the screen change?" to the Opensky status/message.
  outcome(step, before, changed, more) {
    const sig = this.signature(step, before.app?.hwnd)
    if (changed) {
      this.attempts.delete(sig)
      this.unverified = false
      return {
        changed: true,
        status: 'changed',
        message: 'The screen changed. Check the result in the new image before continuing.',
        stop: false,
      }
    }
    const prior = this.attempts.get(sig)
    const count = (prior && this.now() - prior.at < 30000 ? prior.count : 0) + 1
    this.attempts.set(sig, { count, at: this.now() })
    this.unverified = true
    if (count >= 2) {
      return {
        changed: false,
        status: 'repeat',
        message: 'Paused · That action had no visible effect.',
        stop: true,
      }
    }
    if (more) {
      // Do not abort the rest of a reviewed batch just because the first step
      // produced no pixels yet (e.g. clicking an already-focused text field).
      // Aborting here made the model re-plan the same batch in a new round,
      // which was the main source of wasted 3–5 s rounds.
      return {
        changed: false,
        status: 'nochange',
        message: 'No visible change yet. Continue with the next action if the target is clear; check the next screenshot before repeating this input.',
        stop: false,
      }
    }
    return {
      changed: false,
      status: 'nochange',
      message: 'No visible change. Inspect the next image. Do not repeat this input or assume it worked.',
      stop: false,
    }
  }
}