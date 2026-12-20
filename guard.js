// Opensky-style guard for dsh-opensky, ported from Opensky 0.9.2
// app/controls/guard.js & review.js (MIT) and adapted to DSH's approval service.
// - classifies each step with cost.js before it runs
// - asks the person (DSH approval UI) for sensitive or unnamed steps
// - re-reads the screen after a step that should change it and reports whether it did
// - stops a batch when an action had no visible effect or was repeated after that
import { setTimeout as delay } from 'node:timers/promises'
import { cost, needsHand } from './cost.js'
import {
  evaluatePolicy, normalizeSecurityConfig, isSensitiveControl, safeControlName,
  isSafePasswordKey, SENSITIVE_FIELD_MESSAGE,
} from './policy.js'

const CHANGED_PIXELS = 3
const NUMBERS_TTL = 20000
const MAP_TTL = 5000
const TREE_TTL = 4000
const OCR_TTL = 2500
const DEFAULT_OBS_TTL = 8000
const RECT_TOLERANCE = 2

function configuredObsTtl(value) {
  const raw = value ?? process.env.DSH_OPENSKY_OBS_TTL_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 500 && n <= 60000 ? Math.round(n) : DEFAULT_OBS_TTL
}

// ---- lightweight batch reflection helpers --------------------------------
// Failure detection runs once per batch (not once per step) to keep the live
// loop fast: an in-memory before mark, a fresh foreground/focus/UIA summary
// after the batch, and a structured verdict for the next model round.
const REFLECT_WINDOW_MS = 30000
const DIALOG_OK = ['确定', '保存', 'ok', '是', 'yes']
const DIALOG_CANCEL = ['取消', 'cancel', '否', 'no']
const DIALOG_WORDS = /(?:是否保存|是否删除|确认退出|确认删除|用户账户控制|另存为|save changes|are you sure|confirm (?:delete|exit|save)|user account control|dialog|对话框|提示|警告|错误)/i

function hashText(text) {
  let h = 0x811c9dc5
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

function sameArray(a, b, tol = 2) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((v, i) => Math.abs(Number(v) - Number(b[i])) <= tol)
}

function sameFocus(a, b) {
  if (!a && !b) return true
  if (!a || !b) return false
  if (a.id !== b.id || a.name !== b.name) return false
  if (a.rect == null && b.rect == null) return true
  return sameArray(a.rect, b.rect)
}

function foregroundOf(fg) {
  return {
    hwnd: fg?.hwnd != null ? String(fg.hwnd) : '',
    title: String(fg?.title ?? ''),
    process: String(fg?.process ?? ''),
    pid: fg?.pid ?? null,
    rect: Array.isArray(fg?.rect) ? fg.rect : null,
  }
}

function sigOfControls(controls) {
  const rows = (controls || []).map((it) =>
    `${it.role}|${it.name}|${Math.round((Number(it.x) || 0) / 4)}|${Math.round((Number(it.y) || 0) / 4)}|${it.focused ? 1 : 0}`)
  rows.sort()
  return hashText(rows.join('\n'))
}

export function normalizeLabel(text) {
  return String(text || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？]+$/u, '')
    .trim()
}

function sameRect(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((v, i) => Math.abs(Number(v) - Number(b[i])) <= RECT_TOLERANCE)
}

function staleObsError(reason) {
  const err = Error(`StaleObservation: ${reason}. Re-observe the screen using the fresh screenshot and its new observation_id.`)
  err.code = 'STALE_OBSERVATION'
  return err
}

// Redact sensitive/password fields before they reach the model or observation
// cache. The host also marks IsPassword, but we enforce it again here so older
// helpers / test drivers cannot leak a raw Name or allow type into the field.
function itemSecurityFields(it) {
  const sensitive = isSensitiveControl(it)
  if (!sensitive) return { name: String(it?.name ?? '').slice(0, 96), sensitive: false }
  return { name: safeControlName(it), sensitive: true, isPassword: true }
}

function stableSignatureValue(v, seen = new WeakSet()) {
  if (Array.isArray(v)) return v.map((x) => stableSignatureValue(x, seen))
  if (v && typeof v === 'object') {
    if (seen.has(v)) return '[Circular]'
    seen.add(v)
    const out = {}
    for (const k of Object.keys(v).sort()) out[k] = stableSignatureValue(v[k], seen)
    seen.delete(v)
    return out
  }
  return v
}
function windowSignature(w) {
  if (w == null) return ''
  if (typeof w !== 'object') return String(w)
  try { return JSON.stringify(stableSignatureValue(w)) } catch { return String(w) }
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
    observationTtl,
    security = null,
    allowedApps,
    denyApps,
    appPolicies,
  }) {
    this.driver = driver
    this.bounds = bounds
    this.approve = approve
    this.platform = platform
    this.review = review === true ? 'matters' : review || 'matters'
    this.settle = settle
    this.now = now
    this.obsTtl = configuredObsTtl(observationTtl)
    this.security = normalizeSecurityConfig({
      ...(security && typeof security === 'object' ? security : {}),
      ...(allowedApps !== undefined ? { allowedApps } : {}),
      ...(denyApps !== undefined ? { denyApps } : {}),
      ...(appPolicies !== undefined ? { appPolicies } : {}),
    })
    this.obsSeq = 0
    this.reflectSeq = 0
    this.reflection = { noChangeStreak: 0, lastNoChangeAt: 0 }
    this.lastFrame = null
    this.observation = null
    this.numbered = null
    this.ocr = null
    this.numbers = null
    this.attempts = new Map()
    this.unverified = false
    this.focusBefore = null
    // Last input target seen by our own type/setValue/editable click. Used only
    // as a short-lived low-confidence fallback when live focus is unavailable.
    this.lastInput = null
    // "You took control" baseline: where our own last input left the pointer, and when.
    this.lastOwnAt = null
    this.lastTakeoverCheckAt = null
    this.ownCursor = null
    this.ownCursorAt = 0
    this.lastCrop = null
    // Current screenshot/observation surface in absolute desktop pixels.
    // Live snapshots set this to the actual captured rect (monitor or window
    // crop); local commands leave it null and fall back to driver bounds.
    this.surfaceRect = null
    this.surfaceMeta = {}
  }

  // Set the surface (absolute desktop rect) that the current 0-1000 grid maps
  // to. Accepts {x,y,w,h} or {left,top,width,height}.
  setSurface(rect, meta = {}) {
    if (!rect || typeof rect !== 'object') return this.surfaceRect
    const num = (v) => (v == null || typeof v === 'boolean' || (typeof v === 'string' && v.trim() === '') ? NaN : Number(v))
    const x = num(rect.x ?? rect.left)
    const y = num(rect.y ?? rect.top)
    const w = num(rect.width ?? rect.w)
    const h = num(rect.height ?? rect.h)
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return this.surfaceRect
    const next = { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) }
    const prev = this.surfaceRect
    const changed = !prev || ['x', 'y', 'width', 'height'].some((k) => prev[k] !== next[k])
    this.surfaceRect = next
    this.surfaceMeta = { ...(meta && typeof meta === 'object' ? meta : {}) }
    if (changed) this.invalidateSurfaceDerived()
    return this.surfaceRect
  }

  invalidateSurfaceDerived() {
    // Coordinates in the old UIA observation, numbered tokens, OCR lines and
    // frame belong to the previous 0-1000 grid and must not leak across a
    // window resize/move, monitor switch or surface clear.
    this.observation = null
    this.numbered = null
    this.numbers = null
    this.ocr = null
    this.lastFrame = null
  }

  clearSurface() {
    this.surfaceRect = null
    this.surfaceMeta = {}
    this.invalidateSurfaceDerived()
  }

  // Active coordinate surface: current screenshot rect, or driver bounds.
  view() {
    const r = this.surfaceRect || this.bounds || { x: 0, y: 0, width: 1, height: 1 }
    return { x: Number(r.x) || 0, y: Number(r.y) || 0, width: Math.max(1, Number(r.width) || 1), height: Math.max(1, Number(r.height) || 1) }
  }

  reset() {
    this.observation = null
    this.numbered = null
    this.ocr = null
    this.numbers = null
    this.lastFrame = null
    this.surfaceRect = null
    this.surfaceMeta = {}
    this.attempts.clear()
    this.resetReflection()
    this.unverified = false
    this.focusBefore = null
    this.lastInput = null
    this.lastOwnAt = null
    this.lastTakeoverCheckAt = null
    this.ownCursor = null
    this.ownCursorAt = 0
    this.lastCrop = null
  }

  resetReflection() {
    this.attempts.clear()
    this.reflection = { noChangeStreak: 0, lastNoChangeAt: 0 }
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
  async checkTakeover(throttleMs = 0) {
    if (this.lastOwnAt == null) return
    if (typeof this.driver.activity !== 'function') return
    const now = this.now()
    if (throttleMs > 0 && this.lastTakeoverCheckAt != null && now - this.lastTakeoverCheckAt < throttleMs) return
    this.lastTakeoverCheckAt = now
    let act
    try {
      act = await this.driver.activity()
    } catch {
      return
    }
    const elapsed = this.now() - this.lastOwnAt
    if (typeof act?.idle === 'number' && act.idle + 180 < elapsed) {
      this.lastInput = null
      throw Error('Paused · You took control')
    }
    if (this.ownCursor && act?.cursor && this.now() - this.ownCursorAt > 200) {
      const moved = Math.hypot(act.cursor.x - this.ownCursor.x, act.cursor.y - this.ownCursor.y)
      if (moved > 60) {
        this.lastInput = null
        throw Error('Paused · You took control')
      }
    }
  }

  // Record the input target touched by our own recent action. Never stores
  // password fields; expires quickly (TTL checked in stateInfo) and is ignored
  // when the foreground window changed.
  noteLastInput({ kind = 'input', name = '', role = '', x = null, y = null, window = null, automationId = '', sensitive = false, isPassword = false } = {}) {
    // Honor explicit DOM/UIA sensitivity flags and id heuristics too: a password
    // input can carry a harmless-looking label ("Account") while
    // isSensitiveControl({name, role}) alone would still record it.
    if (isSensitiveControl({ name, role, automationId, sensitive, isPassword })) return null
    const now = this.now()
    const w = window != null && window !== '' ? String(window)
      : (this.focusBefore?.hwnd != null ? String(this.focusBefore.hwnd) : (this.observation?.window != null ? String(this.observation.window) : null))
    const coord = (v) => (v != null && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null)
    this.lastInput = {
      kind: String(kind || 'input'),
      name: String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      role: String(role || '').toLowerCase().slice(0, 24),
      x: coord(x),
      y: coord(y),
      window: w,
      at: now,
    }
    return this.lastInput
  }

  // ---- geometry ----
  toStep(px, py) {
    const b = this.view()
    const x = Math.round(((px - b.x) / b.width) * 1000)
    const y = Math.round(((py - b.y) / b.height) * 1000)
    const clamp = (n) => Math.max(0, Math.min(1000, n))
    return { x: clamp(x), y: clamp(y), clamped: x < 0 || x > 1000 || y < 0 || y > 1000 }
  }

  toPx(x, y) {
    const b = this.view()
    return {
      x: Math.round(b.x + (Math.max(0, Math.min(1000, x)) / 1000) * b.width),
      y: Math.round(b.y + (Math.max(0, Math.min(1000, y)) / 1000) * b.height),
    }
  }

  regionPx(step, frame) {
    const v = this.view()
    const left = frame?.left ?? v.x
    const top = frame?.top ?? v.y
    const width = frame?.width ?? v.width
    const height = frame?.height ?? v.height
    const clampRect = (x, y, w, h) => {
      const x1 = Math.max(left, Math.min(left + width, Math.round(x)))
      const y1 = Math.max(top, Math.min(top + height, Math.round(y)))
      const x2 = Math.max(x1, Math.min(left + width, Math.round(x + w)))
      const y2 = Math.max(y1, Math.min(top + height, Math.round(y + h)))
      return { x: x1 - left, y: y1 - top, w: x2 - x1, h: y2 - y1 }
    }
    if (step.action === 'scroll') return { x: 0, y: Math.round(height * 0.25), w: width, h: Math.round(height * 0.5) }
    if (step.action === 'box' || step.action === 'line' || step.action === 'copy_region') {
      const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)
      const sx = num(step.x), sy = num(step.y), sw = num(step.w), sh = num(step.h)
      // Coerce numeric strings before addition; otherwise "100" + "300"
      // concatenates to "100300" and clamps the region to the whole screen.
      const a = this.toPx(sx, sy)
      const b = this.toPx(sx + sw, sy + sh)
      return clampRect(a.x, a.y, b.x - a.x, b.y - a.y)
    }
    if ((['click', 'double_click', 'right_click', 'move'].includes(step.action) && step.x != null && step.y != null) ||
        (step.action === 'setValue' && (step.item?.x ?? step.x) != null && (step.item?.y ?? step.y) != null)) {
      const sx = step.action === 'setValue' ? (step.item?.x ?? step.x) : step.x
      const sy = step.action === 'setValue' ? (step.item?.y ?? step.y) : step.y
      if (!Number.isFinite(Number(sx)) || !Number.isFinite(Number(sy))) return null
      const p = this.toPx(Number(sx), Number(sy))
      const pad = 110
      return clampRect(p.x - pad, p.y - pad, pad * 2, pad * 2)
    }
    if (step.action === 'drag' && step.x != null && step.y != null && step.w != null && step.h != null) {
      const nx = Number(step.x), ny = Number(step.y), nw = Number(step.w), nh = Number(step.h)
      if (![nx, ny, nw, nh].every(Number.isFinite)) return null
      const a = this.toPx(nx, ny)
      const b = this.toPx(nw, nh)
      const pad = 110
      return clampRect(Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.abs(b.x - a.x) + pad * 2, Math.abs(b.y - a.y) + pad * 2)
    }
    return null
  }

  // ---- frames ----
  async freshFrame() {
    const v = this.view()
    const frame = await this.driver.captureFrame({ rect: v })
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
    // fresh:true means callers (workflow replay, click-by-label, show-numbers)
    // need the current control tree, not the TREE_TTL cache from before their
    // last action. Only callers that explicitly ask for fresh:false reuse it.
    await this.refreshItems({ force: fresh })
    if (this.observation) this.observation.frame = frame
    return this.observation
  }

  // UIA items only (no screenshot / frame capture). A scan is reused across
  // rounds while the same window stays in front and the list is younger than
  // TREE_TTL (e.g. after typing, when the control tree did not change); any
  // click/press/open clears observation and forces a fresh scan next time.
  //
  // Every observation gets a fresh id and fresh element tokens. In live mode
  // newObservation:true is used once per returned screenshot, so an id/token
  // from an older round can never be replayed against a newer screen.
  async refreshItems({ force = false, newObservation = false, snapshot = null } = {}) {
    const fg = await this.driver.foreground()
    const prev = this.observation
    const currentView = this.view()
    const sameRect = (a, b) => (
      Array.isArray(a) && Array.isArray(b) && a.length >= 4 && b.length >= 4 &&
      a.slice(0, 4).every((v, i) => Number(v) === Number(b[i]))
    )
    // Item coordinates are captured on the 0-1000 grid of the view at scan
    // time. Reusing them after the window moved/resized (or the captured
    // surface changed) would map every click/type target to the wrong pixel.
    const sameWindowRect = Array.isArray(prev?.rect) || Array.isArray(fg?.rect)
      ? sameRect(prev?.rect, fg?.rect)
      : true
    const sameView = !!prev?.screen && ['x', 'y', 'width', 'height'].every(
      (k) => Number(prev.screen[k]) === Number(currentView[k]),
    )
    const sameDpi = (prev?.dpi == null && fg?.dpi == null) || Number(prev?.dpi) === Number(fg?.dpi)
    const sameTree = !!(
      prev?.itemsScanned && Array.isArray(prev.items) &&
      prev.window != null && fg?.hwnd != null &&
      String(prev.window) === String(fg.hwnd) && prev.title === fg.title &&
      sameWindowRect && sameView && sameDpi &&
      this.now() - prev.itemsAt < TREE_TTL
    )
    if (!force && !newObservation && sameTree) {
      prev.app = fg
      return prev
    }
    let items
    let itemsAt
    let reused = false
    if (!force && newObservation && sameTree) {
      // The UIA tree is recent and belongs to the same window: reuse it, but
      // mint a new observation id + tokens so the old round cannot be replayed.
      items = prev.items.map(({ token, obsId, ...rest }) => ({ ...rest }))
      itemsAt = prev.itemsAt
      reused = true
    } else {
      // Bind the scan to the window whose geometry was just measured: scanning
      // the unnamed foreground would return another window's controls if focus
      // changes between foreground() and uia(), producing clickable controls
      // on the wrong grid/window.
      const raw = await this.driver.uia({ maxItems: 40, maxNodes: 300, ...(fg?.hwnd ? { hwnd: fg.hwnd } : {}) })
      items = []
      for (const it of raw) {
        const a = this.toStep(it.x + it.w / 2, it.y + it.h / 2)
        const tl = this.toStep(it.x, it.y)
        const br = this.toStep(it.x + it.w, it.y + it.h)
        if (a.clamped) continue
        const w = Math.max(1, br.x - tl.x)
        const h = Math.max(1, br.y - tl.y)
        const sec = itemSecurityFields(it)
        items.push({
          name: sec.name,
          role: it.role,
          // Never keep raw automation ids for sensitive fields: an id such as
          // "passwordInput" / "creditCardNumber" is itself sensitive metadata and
          // would otherwise survive in snapshots, control lists and logs.
          ...(it.automationId && !sec.sensitive && !sec.isPassword ? { automationId: String(it.automationId).slice(0, 96) } : {}),
          focused: it.focused === true,
          x: Math.max(0, Math.min(1000, Math.round(tl.x + w / 2))),
          y: Math.max(0, Math.min(1000, Math.round(tl.y + h / 2))),
          w,
          h,
          target: { window: fg.hwnd },
          invoke: it.invoke === true && !!it.iid,
          settable: it.settable === true && !!it.iid,
          sensitive: sec.sensitive,
          ...(sec.isPassword ? { isPassword: true } : {}),
          iid: it.iid ? String(it.iid) : null,
          source: 'uia',
        })
      }
      itemsAt = this.now()
    }
    return this.installObservation({ fg, items, itemsAt, reused, prev, snapshot })
  }

  installObservation({ fg, items, itemsAt, reused = false, prev = null, snapshot = null }) {
    this.obsSeq += 1
    const id = `obs_${this.obsSeq}_${Math.floor(this.now())}`
    const tokened = items.map((it, idx) => ({
      ...it,
      id: (typeof it.id === 'number' || (typeof it.id === 'string' && /^[1-9]\d*$/.test(it.id.trim()))) && Number.isInteger(Number(it.id)) && Number(it.id) > 0 ? Number(it.id) : idx + 1,
      token: `e${this.obsSeq}_${idx + 1}`,
      obsId: id,
    }))
    const at = this.now()
    const obs = {
      id,
      seq: this.obsSeq,
      frame: reused ? (prev?.frame ?? null) : null,
      snapshot: snapshot || (reused ? (prev?.snapshot ?? null) : null),
      items: tokened,
      window: fg.hwnd,
      pid: fg.pid ?? null,
      process: fg.process ?? null,
      rect: Array.isArray(fg.rect) ? fg.rect.slice() : null,
      dpi: fg.dpi ?? null,
      screen: this.view(),
      title: fg.title,
      app: fg,
      at,
      itemsAt,
      itemsScanned: true,
      expiresAt: at + this.obsTtl,
    }
    this.observation = obs
    return obs
  }

  // Attach metadata about the live screenshot that this observation backs
  // (dimensions/physical screen/bytes). Binding dims are informational but are
  // compared in tests and diagnostics; they never trigger a second capture.
  attachSnapshot(obsId, meta) {
    const obs = this.observation
    if (!obs || (obsId && obs.id !== obsId) || !meta) return obs
    obs.snapshot = { ...(obs.snapshot || {}), ...meta }
    return obs
  }

  // Read-only UIA probe used by waitFor/wait conditions: returns mapped items
  // without replacing the current observation (so a polling wait never breaks
  // observation binding). Does not touch observation id/tokens/seq.
  async scanItems() {
    const fg = await this.driver.foreground()
    const raw = await this.driver.uia({ maxItems: 40, maxNodes: 300, ...(fg?.hwnd ? { hwnd: fg.hwnd } : {}) })
    const items = []
    for (let idx = 0; idx < raw.length; idx++) {
      const it = raw[idx]
      const a = this.toStep(it.x + it.w / 2, it.y + it.h / 2)
      const tl = this.toStep(it.x, it.y)
      const br = this.toStep(it.x + it.w, it.y + it.h)
      if (a.clamped) continue
      const w = Math.max(1, br.x - tl.x)
      const h = Math.max(1, br.y - tl.y)
      const sec = itemSecurityFields(it)
      items.push({
        id: idx + 1,
        name: sec.name,
        role: it.role,
        // Never keep raw automation ids for sensitive fields: an id such as
          // "passwordInput" / "creditCardNumber" is itself sensitive metadata and
          // would otherwise survive in snapshots, control lists and logs.
          ...(it.automationId && !sec.sensitive && !sec.isPassword ? { automationId: String(it.automationId).slice(0, 96) } : {}),
        focused: it.focused === true,
        x: Math.max(0, Math.min(1000, Math.round(tl.x + w / 2))),
        y: Math.max(0, Math.min(1000, Math.round(tl.y + h / 2))),
        w,
        h,
        target: { window: fg.hwnd },
        invoke: it.invoke === true && !!it.iid,
        settable: it.settable === true && !!it.iid,
        sensitive: sec.sensitive,
        ...(sec.isPassword ? { isPassword: true } : {}),
        iid: it.iid ? String(it.iid) : null,
        source: 'uia',
      })
    }
    return { items, window: fg.hwnd, title: fg.title, app: fg, at: this.now(), itemsAt: this.now(), itemsScanned: true }
  }

  // Read-only compact state summary for get_state: window attributes, the
  // current live focus (CDP or UIA), a short-lived last-input fallback, and a
  // short list of actionable controls (never the full UIA tree). Uses only
  // read-only probes, so the bound observation / its tokens / observation_id
  // are NOT replaced.
  async stateInfo({ limit = 24, maxChars = 1400, cdpFocus = null } = {}) {
    let probe = { items: [], app: null }
    try { probe = await this.scanItems() } catch {}
    let app = probe.app || null
    if (!app && typeof this.driver.foreground === 'function') {
      try { app = await this.driver.foreground() } catch {}
    }
    app = app || {}
    let focus = null
    try { focus = this.sanitizeFocus(await this.driver.focus()) } catch {}
    const now = this.now()
    const obs = this.observation
    const sameWindow = !!obs && obs.window != null && app.hwnd != null &&
      String(obs.window) === String(app.hwnd) && (obs.title || '') === (app.title || '')
    const out = []
    const rect = Array.isArray(app.rect) ? app.rect.join(',') : (app.rect ? String(app.rect) : '?')
    const exeName = app.exe || app.processName || app.process || '?'
    const className = app.className || app.process || '?'
    out.push(`Window: "${String(app.title || '').slice(0, 120)}" | ${exeName} | class=${className} | pid ${app.pid ?? '?'} | hwnd ${app.hwnd ?? '?'} | rect ${rect} | dpi ${app.dpi ?? '?'}`)
    out.push(obs
      ? (sameWindow
        ? `Observation: unchanged (${obs.id}) — this state still matches the screenshot you are looking at.`
        : `Observation: NOTE — the foreground window differs from the screenshot's observation (${obs.id}); take a fresh screenshot before acting on stale coordinates.`)
      : 'Observation: none yet (no screenshot has been bound in this session).')
    const field = focus?.field
    const rawRole = String(field?.role || '').toLowerCase()
    const rawName = String(field?.name || '').trim()
    const rawClass = String(field?.className || '')
    const klassEditable = /Edit|RichEdit|ProseMirror|tiptap|CodeMirror|monaco|Scintilla|contenteditable/i.test(rawClass)
    const isEditable = field?.editable === true || rawRole === 'edit' || rawRole === 'combobox' ||
      ((rawRole === 'document' || rawRole === 'group' || rawRole === 'custom' || rawRole === 'pane') && klassEditable)
    const containerRole = ['document', 'pane', 'group', 'custom', 'window', 'application'].includes(rawRole)
    const titleMatch = rawName && app.title && rawName.toLowerCase() === String(app.title).trim().toLowerCase()
    const containerOnly = !!field && (
      field.containerOnly === true ||
      (containerRole && !isEditable && (!rawName || titleMatch))
    )
    const cdp = cdpFocus && typeof cdpFocus === 'object' ? cdpFocus : null
    const cdpEditable = cdp ? cdp.editable === true : false
    const cdpSensitive = cdp ? (cdp.sensitive === true || isSensitiveControl({ name: cdp.label || '', role: cdp.role || '' })) : false
    let liveEditable = false
    if (cdp) {
      const cdpNameRaw = String(cdp.label || '').replace(/\s+/g, ' ').trim()
      const cdpName = cdpSensitive ? 'Password field [password field - input blocked]' : (cdpNameRaw || '(unnamed)')
      const cdpKind = cdpEditable
        ? (cdp.contentEditable ? 'contenteditable'
          : (['input', 'textarea'].includes(String(cdp.tag || '').toLowerCase()) ? String(cdp.tag)
            : (cdp.role || cdp.tag || 'element')))
        : String(cdp.role || cdp.tag || 'element')
      const cls = String(cdp.className || '').replace(/\s+/g, ' ').trim().slice(0, 80)
      const clsNote = cls ? ` [class=${cls}]` : ''
      const fnote = cdp.focusedByClass ? ' (focused class)' : ''
      liveEditable = cdpEditable && !cdpSensitive
      out.push(`Focus: ${cdpSensitive ? '[SENSITIVE] ' : ''}${cdpKind} "${cdpName.slice(0, 80)}"${clsNote}${fnote} (${cdpEditable ? 'editable' : 'not editable'}) [source=cdp, confidence=high]${cdpSensitive ? ' — input blocked; ask the user to type it' : ''}`)
    } else if (field && !containerOnly && (field.name || field.role || field.sensitive || field.isPassword)) {
      let at = ''
      const r = field.rect
      if (Array.isArray(r) && r.length >= 4 && r[2] > 0 && r[3] > 0) {
        const c = this.toStep(r[0] + r[2] / 2, r[1] + r[3] / 2)
        if (!c.clamped) at = ` (${Math.round(c.x)},${Math.round(c.y)})`
      }
      const sensitive = field.sensitive || field.isPassword
      const name = String(field.name || '').trim() || (sensitive ? '(sensitive field)' : '(unnamed)')
      const cls = rawClass.replace(/\s+/g, ' ').trim().slice(0, 80)
      const clsNote = cls ? ` [class=${cls}]` : ''
      liveEditable = isEditable && !sensitive
      const conf = isEditable ? 'high' : 'medium'
      out.push(`Focus: ${sensitive ? '[SENSITIVE] ' : ''}${field.role || 'control'} "${name.slice(0, 80)}"${at}${clsNote}${isEditable && !sensitive ? ' (editable)' : ''}${sensitive ? ' — input blocked; ask the user to type it' : ''} [source=uia, confidence=${conf}]`)
    } else if (field && containerOnly) {
      out.push(`Focus: none detected (UIA only returned the document container${rawName ? ` "${rawName.slice(0, 80)}"` : ''} — app is likely Electron/Chromium; try CDP / zoomTo / ocr) [source=uia, confidence=low]`)
    } else {
      out.push('Focus: no focused editable/text control detected [source=none, confidence=low]')
    }
    const li = this.lastInput
    const liFresh = !!li && now - li.at >= 0 && now - li.at <= 10000 &&
      (!li.window || app.hwnd == null || String(li.window) === String(app.hwnd))
    const liveSensitive = cdp ? cdpSensitive : (!!field && !containerOnly && (field.sensitive || field.isPassword))
    if (liFresh && !liveEditable && !liveSensitive) {
      const age = ((now - li.at) / 1000).toFixed(1)
      const pos = li.x != null && li.y != null ? ` (${li.x},${li.y})` : ''
      out.push(`Last input target: ${li.role ? `${li.role} ` : ''}"${li.name || '(unnamed)'}"${pos} — from recent ${li.kind} ${age}s ago (not live focus; derived from last action) [source=last-action, confidence=low]`)
    }
    const items = (probe.items || []).filter((it) => it && (it.name || it.focused))
    const sparseUia = /Chrome_WidgetWin|Electron|ApplicationFrameWindow/i.test(String(app.className || app.process || '')) && items.length <= 5
    if (sparseUia && !cdp && !liveEditable) {
      out.push('Note: UIA sparse (Chromium/Electron); Focus detection may be unavailable — prefer ocr / zoomTo or CDP.')
    }
    const focusedItem = items.find((it) => it.focused)
    if (focusedItem) out.push(`Focused control: ${focusedItem.name || '(unnamed)'} (${focusedItem.x},${focusedItem.y}) [${focusedItem.role || '?'}${focusedItem.invoke ? '/invokable' : ''}${focusedItem.settable ? '/settable' : ''}]`)
    const shown = items.slice(0, limit)
    if (shown.length) {
      const parts = shown.map((it) => {
        const flags = [
          it.role || '?',
          it.invoke ? 'invokable' : '',
          it.settable ? 'settable' : '',
          it.focused ? 'focused' : '',
          (it.sensitive || it.isPassword) ? 'SENSITIVE' : '',
        ].filter(Boolean).join('/')
        return `${String(it.name || '(unnamed)').slice(0, 48)} [${flags}] (${it.x},${it.y})`
      })
      let list = parts.join('; ')
      if (list.length > maxChars) list = `${list.slice(0, maxChars)}…`
      out.push(`Actionable controls (${shown.length}/${items.length} shown; 0–1000 grid centre; compact summary, not a full tree): ${list}`)
    } else {
      out.push('Actionable controls: none named in the foreground window (use ocr or zoom on the screenshot).')
    }
    return { text: out.join('\n'), at: now }
  }

  // Resolve an element token from the observation the model was shown. Tokens
  // are bound to one obs id, so a token from an older screenshot fails closed.
  resolveToken(token, obs = this.observation) {
    const t = String(token ?? '').trim()
    if (!t) throw Error('Unknown element token.')
    if (!obs) throw staleObsError('no active observation')
    // Fail closed even when a caller invokes resolveToken directly (workflow
    // replay / helper paths), not only through verifyObservation().
    if (obs.expiresAt != null && Number.isFinite(Number(obs.expiresAt)) && this.now() > Number(obs.expiresAt)) {
      throw staleObsError(`observation ${obs.id || ''} expired — use a token from the latest screenshot`)
    }
    const item = (obs.items || []).find((it) => it.token === t)
    if (!item) throw staleObsError(`unknown or expired element token "${t.slice(0, 40)}" — use a {token} from the latest Named controls list`)
    return item
  }

  // Validate that an observation is still safe to act on: it is the current
  // observation (not replaced), within TTL, and the foreground window identity
  // (hwnd/pid/title/bounds/class/DPI) has not changed. Throws STALE_OBSERVATION.
  async verifyObservation(obs = this.observation, { id = null, check = () => {}, allowTitleChange = false } = {}) {
    const stale = (reason) => staleObsError(reason)
    check()
    if (!obs) throw stale('no active observation')
    if (id && obs.id !== id) throw stale(`observation ${id} does not match the current observation ${obs.id}`)
    if (this.observation && obs.id !== this.observation.id) throw stale(`observation ${obs.id} has been replaced by ${this.observation.id}`)
    const age = this.now() - obs.at
    if (age > this.obsTtl) throw stale(`observation expired (${Math.round(age)} ms > ${this.obsTtl} ms TTL)`)
    let fg
    try { fg = await this.driver.foreground() } catch { throw stale('the foreground window could not be verified') }
    if (fg?.hwnd == null || String(fg.hwnd) !== String(obs.window)) {
      throw stale(`foreground window changed (${obs.window} -> ${fg?.hwnd ?? 'none'})`)
    }
    if (obs.pid != null && fg?.pid != null && Number(fg.pid) !== Number(obs.pid)) {
      throw stale(`foreground process changed (${obs.pid} -> ${fg.pid})`)
    }
    // The window title often changes as a side effect of our own earlier step
    // (e.g. typing adds "*" in editors). Once a batch has already mutated the
    // UI, same-window keyboard follow-ups must not fail because of that.
    if (!allowTitleChange && obs.title !== (fg?.title ?? '')) {
      throw stale(`window title changed ("${String(obs.title).slice(0, 60)}" -> "${String(fg?.title ?? '').slice(0, 60)}")`)
    }
    if (obs.process && fg?.process && obs.process !== fg.process) {
      throw stale(`window class changed (${obs.process} -> ${fg.process})`)
    }
    if (Array.isArray(obs.rect) && Array.isArray(fg?.rect) && !sameRect(obs.rect, fg.rect)) {
      throw stale(`window bounds changed (${obs.rect.join(',')} -> ${fg.rect.join(',')})`)
    }
    if (obs.dpi != null && fg?.dpi != null && Number(obs.dpi) !== Number(fg.dpi)) {
      throw stale(`window DPI changed (${obs.dpi} -> ${fg.dpi})`)
    }
    return { ok: true, fg }
  }

  // Windows built-in OCR fallback for windows whose accessibility tree is
  // sparse (canvas / game / remote-desktop style UIs). Lines become clickable
  // "items" on the same 0–1000 grid as UIA controls.
  async refreshOcr({ force = false } = {}) {
    if (typeof this.driver.ocr !== 'function') return null
    const fg = await this.driver.foreground()
    const v = this.view()
    const screenKey = `${v.x},${v.y},${v.width},${v.height}`
    if (
      !force && this.ocr && fg?.hwnd != null && this.ocr.window != null &&
      String(this.ocr.window) === String(fg.hwnd) &&
      (this.ocr.title == null || this.ocr.title === fg.title) &&
      this.ocr.screenKey === screenKey && this.now() - this.ocr.at < OCR_TTL
    ) return this.ocr
    const res = await this.driver.ocr({ maxEdge: 1024, rect: v })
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
    this.ocr = { at: this.now(), window: fg.hwnd, title: fg.title, screenKey, lines }
    return this.ocr
  }

  // Adopt the numbered controls that were drawn onto the latest live snapshot.
  // The same items feed controlsHint(), click-by-id and click-by-label so the
  // numbers on the image and the action targets cannot drift apart.
  adoptSnapshot(rawItems, fg, { at = this.now() } = {}) {
    const items = []
    const used = new Set()
    for (const it of Array.isArray(rawItems) ? rawItems : []) {
      if (!it || typeof it !== 'object') continue
      const x0 = Number(it.x) || 0
      const y0 = Number(it.y) || 0
      const w0 = Math.max(1, Number(it.w) || 0)
      const h0 = Math.max(1, Number(it.h) || 0)
      const a = this.toStep(x0 + w0 / 2, y0 + h0 / 2)
      if (a.clamped) continue
      const tl = this.toStep(x0, y0)
      const br = this.toStep(x0 + w0, y0 + h0)
      // Host rows carry integer ids. Reject booleans, empty strings and padded
// strings like " 1 " outright so malformed rows cannot steal a real id.
      const rawId = it.id
      const idNum = typeof rawId === 'number'
        ? rawId
        : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN)
      const id = Number.isInteger(idNum) && idNum > 0 ? idNum : null
      if (id != null) {
        if (used.has(id)) continue
        used.add(id)
      }
      const sec = itemSecurityFields(it)
      items.push({
        id,
        name: sec.name,
        role: it.role,
        // Never keep raw automation ids for sensitive fields: an id such as
          // "passwordInput" / "creditCardNumber" is itself sensitive metadata and
          // would otherwise survive in snapshots, control lists and logs.
          ...(it.automationId && !sec.sensitive && !sec.isPassword ? { automationId: String(it.automationId).slice(0, 96) } : {}),
        focused: it.focused === true,
        x: Math.max(0, Math.min(1000, Math.round(tl.x + Math.max(1, br.x - tl.x) / 2))),
        y: Math.max(0, Math.min(1000, Math.round(tl.y + Math.max(1, br.y - tl.y) / 2))),
        w: Math.max(1, br.x - tl.x),
        h: Math.max(1, br.y - tl.y),
        target: { window: fg?.hwnd },
        invoke: it.invoke === true && !!it.iid,
        settable: it.settable === true && !!it.iid,
        sensitive: sec.sensitive,
        ...(sec.isPassword ? { isPassword: true } : {}),
        iid: it.iid ? String(it.iid) : null,
        source: it.source || 'uia',
      })
    }
    // Assign missing ids the lowest unused positive numbers; this also covers
    // mixed lists where the host numbered some items but left others without
    // an id (otherwise those items could never be clicked by number).
    let nextId = 1
    for (const it of items) {
      if (it.id != null) continue
      while (used.has(nextId)) nextId++
      it.id = nextId
      used.add(nextId)
      nextId++
    }
    this.obsSeq += 1
    const id = `obs_${this.obsSeq}_${Math.floor(at)}`
    const tokened = items.map((it, idx) => ({ ...it, token: `e${this.obsSeq}_${idx + 1}`, obsId: id }))
    const obs = {
      id,
      seq: this.obsSeq,
      frame: null,
      snapshot: null,
      items: tokened,
      window: fg?.hwnd ?? null,
      pid: fg?.pid ?? null,
      process: fg?.process ?? null,
      rect: Array.isArray(fg?.rect) ? fg.rect.slice() : null,
      dpi: fg?.dpi ?? null,
      screen: this.view(),
      title: fg?.title ?? '',
      app: fg || null,
      at,
      itemsAt: at,
      itemsScanned: true,
      expiresAt: at + this.obsTtl,
    }
    this.observation = obs
    this.numbered = tokened.length
      ? { at, id: obs.id, window: obs.window, title: obs.title, items: tokened.slice() }
      : null
    return obs
  }

  // Resolve a numbered control from the latest numbered snapshot. Any action
  // that clears observation (click/press/open/...) or a newer UIA scan makes
  // the old numbers fail closed instead of clicking a moved control.
  resolveId(id, obs = this.observation) {
    const rawId = id
    const n = typeof rawId === 'number'
      ? rawId
      : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId.trim()) ? Number(rawId) : NaN)
    if (!Number.isInteger(n) || n < 1) throw Error(`Unknown control id ${id}. Use a number shown in the latest screenshot.`)
    if (!obs) throw staleObsError(`Numbered observation is stale — Unknown control id ${n}. Use a number shown in the latest screenshot.`)
    if (obs.expiresAt != null && Number.isFinite(Number(obs.expiresAt)) && this.now() > Number(obs.expiresAt)) {
      throw staleObsError(`Numbered observation expired — Unknown control id ${n}. Use a number shown in the latest screenshot.`)
    }
    const item =
      (obs.items || []).find((it) => {
        const rawId = it.id
        const idNum = typeof rawId === 'number' ? rawId : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId.trim()) ? Number(rawId) : NaN)
        return idNum === n
      }) ||
      (this.numbered && this.numbered.id === obs.id ? this.numbered.items.find((it) => it.id === n) : null)
    if (!item) throw staleObsError(`Unknown control id ${n} (or it expired) — use an id/token from the latest screenshot`)
    return item
  }

  // Cached OCR result for the current window, if it was produced recently
  // (e.g. by an explicit ocr action in the last batch).
  ocrHint({ maxAge = 15000 } = {}) {
    const ocr = this.ocr
    const at = Number(ocr?.at)
    if (!ocr?.lines?.length || !Number.isFinite(at) || this.now() - at > maxAge) return null
    const v = this.view()
    if (ocr.screenKey && ocr.screenKey !== `${v.x},${v.y},${v.width},${v.height}`) return null
    const obs = this.observation
    // Without a current observation we cannot prove this OCR pass belongs to
    // the foreground window; never feed stale screen text to the model. Require
    // a positive window match on both sides instead of accepting a missing id.
    if (!obs) return null
    if (!obs.window || !ocr.window || String(obs.window) !== String(ocr.window)) return null
    if (obs?.title && ocr?.title && obs.title !== ocr.title) return null
    return ocr
  }

  hit(x, y, obs = this.observation) {
    const items = obs?.items || []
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
  hitInvokable(x, y, obs = this.observation) {
    const items = obs?.items || []
    let best = null
    for (const it of items) {
      if (!it.invoke || !it.iid) continue
      if (x < it.x - it.w / 2 || x > it.x + it.w / 2 || y < it.y - it.h / 2 || y > it.y + it.h / 2) continue
      if (!best || it.w * it.h < best.w * best.h) best = it
    }
    return best
  }

  findLabel(label, obs = this.observation, { allowOcr = true } = {}) {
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
    const hit = search(obs?.items || [])
    if (hit) return hit
    if (!allowOcr || !obs) return null
    // Fallback to OCR text lines (canvas apps / windows without UIA names).
    // Without a current observation (or when its window/title does not match),
    // a cached OCR line may belong to another foreground window; fail closed.
    // Only trust a recent OCR pass: an old cached line may point at a control
    // that has since moved or disappeared.
    const ocr = this.ocr
    const v = this.view()
    if (ocr && (!ocr.screenKey || ocr.screenKey === `${v.x},${v.y},${v.width},${v.height}`) &&
        (!obs?.title || !ocr.title || obs.title === ocr.title) &&
        Array.isArray(ocr.lines) && ocr.lines.length && this.now() - (Number(ocr.at) || 0) <= 15000) {
      // Require positive window proof from both sides. A missing window id is
      // not evidence that the cached OCR pass belongs to the current window.
      if (obs?.window && ocr.window && String(ocr.window) === String(obs.window)) return search(ocr.lines)
    }
    return null
  }

  async showNumbers() {
    const obs = await this.map({ fresh: true })
    const items = obs.items.slice(0, 48)
    // The overlay badges and the "click N" command use number 1..N; overwrite
    // the ids on the live observation copies too so a later desktop click by
    // id resolves to the same control the badge/list showed.
    const numbered = items.map((it, i) => ({ ...it, id: i + 1, number: i + 1 }))
    obs.items = numbered
    this.numbers = { at: this.now(), window: obs.window, obsId: obs.id, items: numbered }
    return numbered
  }

  numberStep(n) {
    if (!this.numbers || this.now() - this.numbers.at > NUMBERS_TTL) {
      this.numbers = null
      throw Error('The numbers expired. Say "show numbers" again.')
    }
    if (this.numbers.obsId && (!this.observation || this.observation.id !== this.numbers.obsId)) {
      this.numbers = null
      throw Error('The screen changed. Say "show numbers" again.')
    }
    const rawNum = n
    const num = typeof rawNum === 'number'
      ? rawNum
      : (typeof rawNum === 'string' && /^[1-9]\d*$/.test(rawNum.trim()) ? Number(rawNum) : NaN)
    if (!Number.isInteger(num) || num < 1) throw Error('No control has that number.')
    const item = this.numbers.items.find((it) => it.number === num)
    if (!item) throw Error('No control has that number.')
    return { action: 'click', x: item.x, y: item.y, effect: 'none', number: num, item }
  }

  // ---- batch reflection: lightweight failure detection ---------------------
  controlsFromRaw(rawItems) {
    const v = this.view()
    const out = []
    for (const it of Array.isArray(rawItems) ? rawItems : []) {
      const w0 = Math.max(1, Number(it.w) || 0)
      const h0 = Math.max(1, Number(it.h) || 0)
      const c = this.toStep((Number(it.x) || 0) + w0 / 2, (Number(it.y) || 0) + h0 / 2)
      if (c.clamped) continue
      const name = safeControlName({
        name: String(it.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96),
        role: it.role, automationId: it.automationId,
        sensitive: it.sensitive === true, isPassword: it.isPassword === true,
      })
      const role = String(it.role ?? '').toLowerCase().slice(0, 24)
      if (!name && !role) continue
      out.push({
        name, role, x: c.x, y: c.y,
        w: Math.round((w0 / Math.max(1, v.width)) * 1000),
        h: Math.round((h0 / Math.max(1, v.height)) * 1000),
        focused: it.focused === true,
      })
      if (out.length >= 80) break
    }
    return out
  }

  controlsFromGrid(items) {
    return (Array.isArray(items) ? items : []).slice(0, 80).map((it) => ({
      name: safeControlName({
        name: String(it.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96),
        role: it.role, automationId: it.automationId,
        sensitive: it.sensitive === true, isPassword: it.isPassword === true,
      }),
      role: String(it.role ?? '').toLowerCase().slice(0, 24),
      x: Number(it.x) || 0,
      y: Number(it.y) || 0,
      w: Number(it.w) || 0,
      h: Number(it.h) || 0,
      focused: it.focused === true,
    }))
  }

  focusOf(focus) {
    const field = focus?.field || null
    const safe = field && isSensitiveControl(field) ? safeControlName(field) : String(field?.name ?? '')
    return {
      id: field?.id ? String(field.id) : '',
      name: safe,
      rect: Array.isArray(field?.rect) ? field.rect.map((n) => Math.round(Number(n) || 0)) : null,
    }
  }

  // One side of a batch's before/after observation. Never replaces the bound
  // observation / element tokens: token binding and reflection are independent.
  // full:false reuses the latest UIA items from the screenshot shown to the
  // model (saves a UIA scan before the first action); full:true rescans after.
  async captureBatchState({ mark = false, full = true, check = () => {} } = {}) {
    check()
    const now = this.now()
    const view = this.view()
    const viewRect = { x: view.x, y: view.y, width: view.width, height: view.height }
    const reuseObs = !full && this.observation?.itemsScanned && Array.isArray(this.observation.items) &&
      this.now() - this.observation.itemsAt < REFLECT_WINDOW_MS
    let fg = null
    let focus = null
    let raw = null
    let markInfo = null
    let usedState = false
    if (typeof this.driver?.state === 'function') {
      try {
        const st = await this.driver.state({ mark, uia: !reuseObs, maxItems: 64, maxNodes: 320, markRect: viewRect })
        usedState = true
        fg = st?.foreground || null
        focus = st?.focus || null
        if (!reuseObs && Array.isArray(st?.items)) raw = st.items
        if (st?.mark) {
          markInfo = {
            left: Number(st.mark.left) || 0,
            top: Number(st.mark.top) || 0,
            width: Number(st.mark.width) || view.width,
            height: Number(st.mark.height) || view.height,
          }
        }
      } catch {
        usedState = false
      }
    }
    if (!usedState) {
      try { fg = await this.driver.foreground() } catch {}
      try { focus = typeof this.driver.focus === 'function' ? await this.driver.focus() : null } catch {}
      if (!reuseObs) {
        try { raw = await this.driver.uia({ maxItems: 64, maxNodes: 320, ...(fg?.hwnd ? { hwnd: fg.hwnd } : {}) }) } catch { raw = [] }
      }
      if (mark && typeof this.driver.markScreen === 'function') {
        try {
          const m = await this.driver.markScreen({ rect: viewRect })
          if (m) {
            markInfo = {
              left: Number(m.left) || 0,
              top: Number(m.top) || 0,
              width: Number(m.width) || view.width,
              height: Number(m.height) || view.height,
            }
          }
        } catch {}
      }
    }
    if (!fg) {
      try { fg = await this.driver.foreground() } catch {}
    }
    const controls = reuseObs
      ? this.controlsFromGrid(this.observation.items)
      : this.controlsFromRaw(raw || [])
    return {
      obsId: `reflect_${++this.reflectSeq}_${Math.floor(now)}`,
      at: now,
      fg: foregroundOf(fg),
      focus: this.focusOf(focus),
      controls,
      uiaHash: sigOfControls(controls),
      uiaCount: controls.length,
      mark: markInfo,
    }
  }

  batchSignature(steps) {
    const mutating = (Array.isArray(steps) ? steps : []).filter((s) =>
      !['wait', 'waitFor', 'ocr', 'label', 'box', 'line', 'zoom', 'zoomTo', 'get_state', 'move'].includes(s?.action))
    if (!mutating.length) return ''
    const rows = mutating.map((s) => [
      s.action,
      s.text != null ? String(s.text).slice(0, 80).toLowerCase() : '',
      s.dy != null ? String(s.dy) : '',
      s.seconds != null ? String(s.seconds) : '',
      s.x != null ? Math.round(Number(s.x)) : '',
      s.y != null ? Math.round(Number(s.y)) : '',
      s.w != null ? Math.round(Number(s.w)) : '',
      s.h != null ? Math.round(Number(s.h)) : '',
      s.repeat != null ? String(s.repeat) : '',
      s.hold != null ? String(s.hold) : '',
      s.id != null ? `id:${s.id}` : '',
      s.token != null ? `tok:${s.token}` : '',
      (s.browserRef ?? s.browser_ref) != null ? `ref:${s.browserRef ?? s.browser_ref}` : '',
      s.browserText != null || s.browser_text != null ? `btext:${String(s.browserText ?? s.browser_text).slice(0, 80).toLowerCase()}` : '',
      s.browserRole != null || s.browser_role != null ? `brole:${String(s.browserRole ?? s.browser_role).slice(0, 24).toLowerCase()}` : '',
      s.window != null ? `win:${windowSignature(s.window)}` : '',
    ].join('|'))
    return hashText(rows.join('\n'))
  }

  // Bounding rect (in pixels relative to the current capture surface, i.e. the
// same origin as markScreen/diffMark) of the batch's spatial targets.
  // Returns null for whole-screen actions (type/press/no target/large union).
  batchTargetRect(steps) {
    let box = null
    const v = this.view()
    const frame = { left: v.x, top: v.y, width: v.width, height: v.height }
    for (const s of Array.isArray(steps) ? steps : []) {
      if (!s || ['type', 'press', 'wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'open', 'record'].includes(s.action)) continue
      const r = this.regionPx(s, frame)
      if (!r || r.w <= 0 || r.h <= 0) continue
      if (!box) box = { ...r }
      else {
        const x1 = Math.min(box.x, r.x)
        const y1 = Math.min(box.y, r.y)
        const x2 = Math.max(box.x + box.w, r.x + r.w)
        const y2 = Math.max(box.y + box.h, r.y + r.h)
        box = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
      }
    }
    if (!box) return null
    const area = Math.max(1, v.width * v.height)
    return (box.w * box.h) / area <= 0.7 ? box : null
  }

  async diffBatchState(before, targetRect) {
    let whole = null
    let target = null
    if (before?.mark && typeof this.driver.diffMark === 'function') {
      try { whole = await this.driver.diffMark() } catch {}
      if (targetRect && targetRect.w > 0 && targetRect.h > 0) {
        try { target = await this.driver.diffMark(targetRect) } catch {}
      }
    }
    const total = whole?.total ?? 1
    const changed = whole?.changed ?? 0
    const mismatch = whole?.mismatch === true
    return {
      changed,
      total,
      ratio: total > 0 ? changed / total : 0,
      // No markScreen/diffMark result: pixel evidence is unavailable, not "no change".
      pixelAvailable: !!whole,
      pixelChanged: !!whole && (mismatch || changed >= CHANGED_PIXELS),
      targetChanged: target ? (target.mismatch || (target.changed ?? 0) >= CHANGED_PIXELS) : null,
      targetRect: targetRect || null,
    }
  }

  dialogOf(before, after) {
    const beforeNames = new Set(before.controls.map((c) => c.name.toLowerCase()))
    const afterNames = new Set(after.controls.map((c) => c.name.toLowerCase()))
    const beforeKeys = new Set(before.controls.map((c) => `${c.role}|${c.name}`))
    const added = after.controls.filter((c) => !beforeKeys.has(`${c.role}|${c.name}`))
    const addedNames = added.map((c) => c.name).filter(Boolean)
    const native = after.fg.process === '#32770' && (before.fg.process !== '#32770' || String(before.fg.hwnd ?? '') !== String(after.fg.hwnd ?? ''))
    const hasOk = DIALOG_OK.some((n) => afterNames.has(n)) && !DIALOG_OK.some((n) => beforeNames.has(n))
    const hasCancel = DIALOG_CANCEL.some((n) => afterNames.has(n)) && !DIALOG_CANCEL.some((n) => beforeNames.has(n))
    const pair = hasOk && hasCancel
    const strong = added.some((c) =>
      (['window', 'dialog', 'alert', 'pane', 'custom'].includes(c.role) && DIALOG_WORDS.test(c.name)) ||
      (DIALOG_WORDS.test(c.name) && pair))
    const appeared = native || strong || (pair && added.length >= 2 && added.some((c) => c.role === 'window' || c.role === 'dialog'))
    return { appeared, native, title: after.fg.title, added: addedNames.slice(0, 6) }
  }

  noteProgress(sig = '') {
    if (sig) this.attempts.delete(sig)
    this.reflection = { noChangeStreak: 0, lastNoChangeAt: 0 }
  }

  recordNoChange(sig) {
    const now = this.now()
    if (this.reflection.lastNoChangeAt && now - this.reflection.lastNoChangeAt > REFLECT_WINDOW_MS) {
      this.reflection.noChangeStreak = 0
    }
    const prior = this.attempts.get(sig)
    const sameCount = (prior && now - prior.at < REFLECT_WINDOW_MS ? prior.count : 0) + 1
    this.attempts.set(sig, { count: sameCount, at: now })
    this.reflection.noChangeStreak = (this.reflection.noChangeStreak || 0) + 1
    this.reflection.lastNoChangeAt = now
    return { sameCount, streak: this.reflection.noChangeStreak }
  }

  // Compare before/after batch states and produce a structured reflection.
  async reflectBatch(before, after, steps, { more = false, targetRect = null } = {}) {
    const sig = this.batchSignature(steps)
    const pixel = await this.diffBatchState(before, targetRect)
    const uiaChanged = before.uiaHash !== after.uiaHash
    const beforeKeys = new Set(before.controls.map((c) => `${c.role}|${c.name}`))
    const afterKeys = new Set(after.controls.map((c) => `${c.role}|${c.name}`))
    const added = after.controls.filter((c) => !beforeKeys.has(`${c.role}|${c.name}`)).map((c) => c.name).filter(Boolean).slice(0, 6)
    const removed = before.controls.filter((c) => !afterKeys.has(`${c.role}|${c.name}`)).map((c) => c.name).filter(Boolean).slice(0, 6)
    const focusChanged = !sameFocus(before.focus, after.focus)
    const hwndChanged = String(before.fg.hwnd ?? '') !== String(after.fg.hwnd ?? '') || before.fg.process !== after.fg.process
    const titleChanged = before.fg.title !== after.fg.title
    const dialog = this.dialogOf(before, after)

    let classification
    if (dialog.appeared) classification = 'BlockedByDialog'
    else if (hwndChanged) classification = 'WindowChanged'
    else if (pixel.pixelChanged || uiaChanged || focusChanged || titleChanged) classification = 'Changed'
    // Missing pixel evidence (markScreen/diffMark failed) must not turn into a
    // false "NoVisibleChange" that pauses or derails the task.
    else if (!pixel.pixelAvailable) classification = 'Changed'
    else classification = 'NoVisibleChange'

    let action = 'Continue'
    let pause = false
    let stop = false
    let message = ''
    let sameCount = 0
    let streak = this.reflection.noChangeStreak || 0

    if (classification === 'NoVisibleChange') {
      const counts = this.recordNoChange(sig)
      sameCount = counts.sameCount
      streak = counts.streak
      this.unverified = true
      if (streak >= 3) {
        action = 'PauseForHuman'
        pause = true
        stop = true
        message = 'Paused · No visible progress after 3 consecutive actions. Human help needed.'
      } else if (sameCount >= 2) {
        action = 'SwitchStrategy'
        stop = more
        message = `NoVisibleChange: The same action had no visible effect ${sameCount} times. Re-observe the fresh screenshot and switch strategy (use ocr or exact control names / different keys) — do not repeat it.`
      } else if (more) {
        action = 'ObserveAgain'
        message = 'NoVisibleChange: No visible change yet. Continue with the next action if the target is clear; check the next screenshot before repeating this input.'
      } else {
        action = 'ObserveAgain'
        message = 'NoVisibleChange: No visible change. Inspect the next image. Do not repeat this input or assume it worked; re-observe and switch strategy.'
      }
    } else {
      this.noteProgress(sig)
      this.unverified = false
      if (classification === 'BlockedByDialog') {
        action = 'InspectDialog'
        stop = true
        message = `BlockedByDialog: A dialog/alert appeared${dialog.title ? ` ("${String(dialog.title).slice(0, 60)}")` : ''}. Inspect the fresh screenshot and handle it explicitly before continuing.`
      } else if (classification === 'WindowChanged') {
        action = 'InspectNewWindow'
        message = `WindowChanged: Active window changed from "${String(before.fg.title).slice(0, 40)}" to "${String(after.fg.title).slice(0, 40)}". Inspect the new window before continuing.`
      } else {
        const bits = []
        if (pixel.pixelChanged) bits.push(`pixels ${(pixel.ratio * 100).toFixed(1)}%`)
        if (pixel.targetChanged != null) bits.push(pixel.targetChanged ? 'target region changed' : 'target region unchanged')
        if (uiaChanged) bits.push(`UIA ${before.uiaCount}->${after.uiaCount}`)
        if (focusChanged) bits.push(after.focus.name ? `focus "${after.focus.name.slice(0, 30)}"` : 'focus changed')
        if (titleChanged) bits.push('title changed')
        message = `Changed: The screen changed${bits.length ? ` (${bits.join(', ')})` : ''}. Check the result in the new image before continuing.`
      }
    }

    return {
      classification,
      message,
      action,
      pause,
      stop,
      signature: sig,
      sameActionCount: sameCount,
      noChangeStreak: streak,
      reflection: {
        beforeObsId: before.obsId,
        afterObsId: after.obsId,
        classification,
        changed: classification !== 'NoVisibleChange',
        action,
        pause,
        stop,
        message,
        sameActionCount: sameCount,
        noChangeStreak: streak,
        evidence: {
          pixel: {
            changed: pixel.changed,
            total: pixel.total,
            ratio: Number(pixel.ratio.toFixed(6)),
            pixelChanged: pixel.pixelChanged,
            targetChanged: pixel.targetChanged,
            targetRect: pixel.targetRect,
          },
          uia: {
            beforeHash: before.uiaHash,
            afterHash: after.uiaHash,
            changed: uiaChanged,
            beforeCount: before.uiaCount,
            afterCount: after.uiaCount,
            added,
            removed,
          },
          foreground: {
            beforeHwnd: before.fg.hwnd,
            afterHwnd: after.fg.hwnd,
            changed: hwndChanged,
            titleChanged,
            beforeTitle: before.fg.title,
            afterTitle: after.fg.title,
          },
          focus: { before: before.focus, after: after.focus, changed: focusChanged },
          dialog,
        },
      },
    }
  }

  // Lightweight mid-batch probe: did the previous action change the window or
  // screen enough that the next coordinate/token action would be blind?
  async probeTransition(before, { delayMs = 60, check = () => {} } = {}) {
    if (!before) return null
    if (delayMs > 0) await delay(delayMs)
    check()
    let fg = null
    try { fg = await this.driver.foreground() } catch {}
    if (fg) {
      const cls = String(fg.process ?? '')
      if (cls === '#32770' && before.fg.process !== '#32770') {
        return { transition: 'BlockedByDialog', foreground: foregroundOf(fg), detail: 'native dialog appeared' }
      }
      if (String(fg.hwnd ?? '') !== String(before.fg.hwnd ?? '') || cls !== before.fg.process) {
        return { transition: 'WindowChanged', foreground: foregroundOf(fg), detail: 'foreground window changed' }
      }
      // Same HWND but a new title means the page/document navigated in place.
      // Later coordinate actions in this batch were aimed at the old layout.
      if (String(fg.title ?? '') !== String(before.fg.title ?? '')) {
        return { transition: 'WindowChanged', foreground: foregroundOf(fg), detail: 'window title changed in place' }
      }
    }
    if (before.mark && typeof this.driver.diffMark === 'function') {
      try {
        const d = await this.driver.diffMark()
        if (d && (d.mismatch || (d.changed ?? 0) >= CHANGED_PIXELS)) {
          return {
            transition: 'Changed',
            diff: { changed: d.changed, total: d.total, ratio: d.total ? d.changed / d.total : 0 },
            detail: 'screen changed after the previous action',
          }
        }
      } catch {}
    }
    return null
  }

  // ---- review ----
  kindFor(step, appInfo) {
    const item = step.item || this.hit(step.x, step.y)
    // The production host reports the executable in `exe` and the Win32 window
    // class in `process` (e.g. "ConsoleWindowClass", "CabinetWClass"). Risk
    // classification needs the real process name, otherwise Enter in a terminal
    // or explorer is misclassified as an unknown/normal app.
    let appId = ''
    if (appInfo) {
      if (appInfo.exe) appId = String(appInfo.exe)
      else if (appInfo.exePath) appId = String(appInfo.exePath).split(/[\\/]/).pop() || ''
      else appId = String(appInfo.process || appInfo.name || '')
    }
    const app = appInfo ? { id: appId.toLowerCase() } : undefined
    const kind = cost(step, { item, app, platform: this.platform })
    return { item: item || null, kind: kind || null }
  }

  // ---- app-level security policy (password fields / secure desktops / allowlist) ----
  policyFor(fg, step) {
    const result = evaluatePolicy(this.security, fg, step)
    if (!result.allowed) {
      const err = Error(result.message)
      err.code = result.code
      throw err
    }
    return { ...result, fg }
  }

  sanitizeFocus(focus) {
    if (!focus || !focus.field || !isSensitiveControl(focus.field)) return focus
    // Drop sensitive automation ids (e.g. "passwordInput") from the focus
    // object itself, not only from control lists/snapshots.
    const { automationId: _aid, automation_id: _aid2, ...rest } = focus.field
    return {
      ...focus,
      field: { ...rest, name: safeControlName(focus.field), sensitive: true, isPassword: true },
    }
  }

  assertSensitiveInput(step, focus) {
    const field = focus?.field
    if (!field || !isSensitiveControl(field)) return
    if (step.action === 'type' || (step.action === 'press' && !isSafePasswordKey(step.text))) {
      const err = Error(SENSITIVE_FIELD_MESSAGE)
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
  }

  // Used by skipReview local commands: policy checks still apply even when the
  // normal approval/verify path is bypassed.
  async assertAllowed(step, { check = () => {} } = {}) {
    check()
    const fg = await this.driver.foreground()
    const result = this.policyFor(fg, step)
    if (['type', 'press'].includes(step.action)) {
      // Only `type` can be routed through the browser CDP lane; `press` always
      // goes through the OS keyboard lane, so a stray browser field on press
      // must never skip the focused password-field check.
      const browserType = step.action === 'type' &&
        (step.browserRef || step.browser_ref || step.browserText || step.browser_text)
      if (browserType) {
        // Browser-targeted input does not use the OS focus field; clear any
        // focus cached by an earlier OS step so a fallback cannot consult it.
        this.focusBefore = null
      } else {
        this.focusBefore = null
        if (typeof this.driver.focus === 'function') {
          let focus = null
          try { focus = await this.driver.focus() } catch {}
          if (focus) {
            focus = this.sanitizeFocus(focus)
            this.assertSensitiveInput(step, focus)
            this.focusBefore = focus
          }
        }
      }
    } else {
      // A non-keyboard action must not inherit focus cached for a previous type.
      this.focusBefore = null
    }
    return { ...result, fg }
  }

  async before(step, { check = () => {}, typed = false, light = false } = {}) {
    check()
    await this.checkTakeover(light ? 120 : 0)
    let fg = await this.driver.foreground()
    const policy = this.policyFor(fg, step)
    const browserTyped = step.action === 'type' &&
      (step.browserRef || step.browser_ref || step.browserText || step.browser_text)
    let focusInfo = null
    if (['type', 'press'].includes(step.action) && !browserTyped && typeof this.driver.focus === 'function') {
      try { focusInfo = await this.driver.focus() } catch {}
      if (focusInfo) {
        focusInfo = this.sanitizeFocus(focusInfo)
        this.assertSensitiveInput(step, focusInfo)
      }
    }
    // Resolve what a click or drag lands on (UIA map) before classifying its risk,
    // mirroring Opensky guard.before(): observation.map ??= this.map().
    let mappedItem = step.item || null
    if (!['type', 'press'].includes(step.action) || browserTyped) {
      // Never leave OS focus from an earlier step around for browser-targeted
      // input or a non-keyboard action.
      this.focusBefore = null
    }
    if (light && this.review === 'never' && !policy.ask) {
      // Live fast path: no approval and no per-step pixel verification, so neither
      // the UIA risk map (~100 ms) nor the in-memory mark (~110 ms) is needed;
      // only keep the focus guard used while typing/pressing. Clear stale focus
      // from an earlier step/call when the focus probe is unavailable.
      if (['type', 'press'].includes(step.action) && !browserTyped) this.focusBefore = focusInfo
      return { frame: null, mark: null, item: mappedItem, kind: null, app: fg, focus: focusInfo, policy }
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
    const mutating = !['wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'move'].includes(step.action)
    let ask = policy.ask === true
    if (this.review === 'all') ask = ask || mutating
    else if (this.review === 'matters') ask = ask || kind !== null || always
    else if (this.review === 'hand') ask = ask || hands || always
    if (ask) {
      const outcome = await this.approve({
        step,
        item,
        kind: kind || (policy.ask ? 'app-policy' : null) || step.effect || 'action',
        app: { title: fg.title, process: fg.process, exe: fg.exe, exePath: fg.exePath, pid: fg.pid },
        policy: policy.mode,
        policyAsk: policy.ask === true,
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
        // The approval window just closed. If focus did not return to the exact
        // window that was reviewed, stale coordinates/controls must not hit
        // whatever window is now active (e.g. the host app or another dialog).
        if (!back || String(back.hwnd ?? '') !== String(fg.hwnd ?? '')) {
          throw Error('The active window changed while the approval panel was open; nothing was executed. Ask for a fresh screenshot.')
        }
        fg = back
      } catch (e) {
        if (/active window changed while the approval panel/.test(String(e?.message || ''))) throw e
        throw Error('Could not verify the active window after the approval panel closed; nothing was executed. Ask for a fresh screenshot.')
      }
    }
    if (['type', 'press'].includes(step.action) && !browserTyped) {
      if (ask && typeof this.driver.focus === 'function') {
        // The approval panel may have moved focus; re-check before sending input.
        try { focusInfo = await this.driver.focus() } catch { focusInfo = null }
        if (focusInfo) {
          focusInfo = this.sanitizeFocus(focusInfo)
          this.assertSensitiveInput(step, focusInfo)
        }
      }
      this.focusBefore = focusInfo
    }
    let frame = null
    let mark = null
    if (!['move', 'wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line'].includes(step.action)) {
      if (typeof this.driver.markScreen === 'function') {
        // In-memory reference frame: ~50 ms instead of PNG capture+encode (~150 ms).
        try {
          const v = this.view()
          mark = await this.driver.markScreen({ rect: { x: v.x, y: v.y, width: v.width, height: v.height } })
        } catch { mark = null }
      }
      if (!mark) frame = await this.peekFrame()
    }
    return { frame, mark, item, kind, app: fg, focus: focusInfo, policy }
  }

  // Called between typing chunks; stops if focus left the window we reviewed.
  async stays() {
    if (!this.focusBefore) return
    const fg = await this.driver.foreground()
    if (String(fg.hwnd ?? '') !== String(this.focusBefore.hwnd ?? '')) throw Error('Paused · The target changed. Ask again.')
  }

  // Should this step visibly change the screen?
  shouldVerify(step) {
    return ['click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue', 'open', 'copy_region'].includes(step.action)
  }

  signature(step, hwnd) {
    return [
      step.action,
      step.id ?? '',
      step.text ? step.text.slice(0, 80) : '',
      step.dy ?? '',
      step.x != null ? Math.round(step.x / 10) : '',
      step.y != null ? Math.round(step.y / 10) : '',
      step.w != null ? Math.round(step.w / 10) : '',
      step.h != null ? Math.round(step.h / 10) : '',
      step.repeat ?? '',
      step.hold ?? '',
      (step.browserRef ?? step.browser_ref) != null ? `ref:${step.browserRef ?? step.browser_ref}` : '',
      step.browserText != null || step.browser_text != null ? `btext:${String(step.browserText ?? step.browser_text).slice(0, 80).toLowerCase()}` : '',
      step.window != null ? `win:${windowSignature(step.window)}` : '',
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
    // The action may have changed screen text/controls in place while the
    // window title and bounds stayed identical; cached OCR and numbered items
    // from before the action must not be reused as current UI facts.
    this.observation = null
    this.ocr = null
    this.numbered = null
    this.numbers = null

    if (
      this.focusBefore &&
      ['type', 'press'].includes(step.action) &&
      String(fg.hwnd ?? '') !== String(this.focusBefore.hwnd ?? '')
    ) {
      this.focusBefore = null
      this.noteProgress(this.signature(step, before.app?.hwnd))
      return {
        changed: true,
        status: 'strayed',
        classification: 'WindowChanged',
        action: 'InspectNewWindow',
        message: 'WindowChanged: The target changed mid-action. Inspect the next image. Do not repeat this input or assume it worked.',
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
    const windowChanged = before.app && String(before.app.hwnd ?? '') !== String(fg.hwnd ?? '')
    return this.outcome(step, before, diff.mismatch || windowChanged || diff.changed >= CHANGED_PIXELS, more, { windowChanged })
  }

  // Fast verification path: poll an in-memory screen diff after the action and stop as
  // soon as a visible change appears (or the settle window ends). No PNG files involved.
  async afterMark(step, before, { more = false, actedAt = this.now(), check = () => {} } = {}) {
    const m = before.mark
    const v = this.view()
      const frameLike = { left: m.left ?? v.x, top: m.top ?? v.y, width: m.width ?? v.width, height: m.height ?? v.height }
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
    this.ocr = null
    this.numbered = null
    this.numbers = null
    if (
      this.focusBefore &&
      ['type', 'press'].includes(step.action) &&
      String(fg.hwnd ?? '') !== String(this.focusBefore.hwnd ?? '')
    ) {
      this.focusBefore = null
      this.noteProgress(this.signature(step, before.app?.hwnd))
      return {
        changed: true,
        status: 'strayed',
        classification: 'WindowChanged',
        action: 'InspectNewWindow',
        message: 'WindowChanged: The target changed mid-action. Inspect the next image. Do not repeat this input or assume it worked.',
        stop: true,
      }
    }
    if (lost) {
      this.focusBefore = null
      // The in-memory mark was lost (helper restarted or diff unavailable), but
      // the step already executed. Prefer a real before/after frame diff over
      // silently reporting "skipped"; if no before frame exists, mark the step
      // unverified so callers (e.g. workflow replay) do not claim success.
      if (before.frame) {
        try {
          const afterFrame = await this.freshFrame()
          const fgAfter = await this.driver.foreground()
          let fallbackRect = this.regionPx(step, afterFrame)
          if (['type', 'press'].includes(step.action) && before?.focus?.field?.rect) {
            const [fx, fy, fw, fh] = before.focus.field.rect
            const pad = 10
            fallbackRect = {
              x: Math.max(0, fx - before.frame.left - pad),
              y: Math.max(0, fy - before.frame.top - pad),
              w: fw + pad * 2,
              h: fh + pad * 2,
            }
          }
          const diff = await this.driver.compare(before.frame.png, afterFrame.png, fallbackRect)
          const windowChanged = before.app && String(before.app.hwnd ?? '') !== String(fgAfter?.hwnd ?? '')
          return this.outcome(step, before, diff.mismatch || windowChanged || diff.changed >= CHANGED_PIXELS, more, { windowChanged })
        } catch {}
      }
      this.unverified = true
      return { changed: false, status: 'skipped', message: '', stop: false }
    }
    this.focusBefore = null
    const windowChanged = before.app && String(before.app.hwnd ?? '') !== String(fg.hwnd ?? '')
    return this.outcome(step, before, changed || windowChanged, more, { windowChanged })
  }

  // Shared tail of after(): maps "did the screen change?" to a structured
  // classification. Two no-change attempts of the same action require a fresh
  // observation + strategy switch; three consecutive failures pause for a human.
  outcome(step, before, changed, more, meta = {}) {
    const sig = this.signature(step, before.app?.hwnd)
    if (changed) {
      this.noteProgress(sig)
      this.unverified = false
      if (meta.windowChanged) {
        return {
          changed: true,
          status: 'changed',
          classification: 'WindowChanged',
          action: 'InspectNewWindow',
          message: 'WindowChanged: The active window changed. Check the new image/window before continuing.',
          stop: false,
        }
      }
      return {
        changed: true,
        status: 'changed',
        classification: 'Changed',
        action: 'Continue',
        message: 'Changed: The screen changed. Check the result in the new image before continuing.',
        stop: false,
      }
    }
    const { sameCount, streak } = this.recordNoChange(sig)
    this.unverified = true
    if (streak >= 3) {
      return {
        changed: false,
        status: 'repeat',
        classification: 'NoVisibleChange',
        action: 'PauseForHuman',
        pause: true,
        message: 'Paused · No visible progress after 3 consecutive actions. Human help needed.',
        stop: true,
      }
    }
    if (sameCount >= 2) {
      return {
        changed: false,
        status: 'repeat',
        classification: 'NoVisibleChange',
        action: 'SwitchStrategy',
        stop: more,
        message: `NoVisibleChange: The same action had no visible effect ${sameCount} times. Re-observe the fresh screenshot and switch strategy (use ocr or exact control names / different keys) — do not repeat it.`,
      }
    }
    if (more) {
      // Do not abort the rest of a reviewed batch just because the first step
      // produced no pixels yet (e.g. clicking an already-focused text field).
      return {
        changed: false,
        status: 'nochange',
        classification: 'NoVisibleChange',
        action: 'ObserveAgain',
        message: 'NoVisibleChange: No visible change yet. Continue with the next action if the target is clear; check the next screenshot before repeating this input.',
        stop: false,
      }
    }
    return {
      changed: false,
      status: 'nochange',
      classification: 'NoVisibleChange',
      action: 'ObserveAgain',
      message: 'NoVisibleChange: No visible change. Inspect the next image. Do not repeat this input or assume it worked; re-observe and switch strategy.',
      stop: false,
    }
  }
}