// Opensky-style guard for dsh-opensky, ported from Opensky 0.9.2
// app/controls/guard.js & review.js (MIT) and adapted to DSH's approval service.
// - classifies each step with cost.js before it runs
// - asks the person (DSH approval UI) for sensitive or unnamed steps
// - re-reads the screen after a step that should change it and reports whether it did
// - stops a batch when an action had no visible effect or was repeated after that
import { setTimeout as delay } from 'node:timers/promises'
import { mapControls, toGrid, fromGrid, sameSurface } from './runtime/observation.js'
import { cost, needsHand } from './cost.js'
import {
  evaluatePolicy, normalizeSecurityConfig, isSensitiveControl, safeControlName,
  isSafePasswordKey, SENSITIVE_FIELD_MESSAGE,
} from './policy.js'

const CHANGED_PIXELS = 3
export const NUMBERS_TTL = 20000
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
    this.defaultBrowser = ''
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
  toStep(px, py) { return toGrid(this.view(), px, py) }

  // A rectangular region has an exclusive right/bottom edge. A physical
  // pointer, unlike that edge, must always stay inside the captured pixels.
  toPx(x, y) { return fromGrid(this.view(), x, y) }
  pointerPx(x, y) { return fromGrid(this.view(), x, y, true) }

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
    if (step.action === 'scroll') {
      // A scroll anchored at an explicit grid point can change only the list
      // or pane under that point (e.g. a bottom/right scroll area). Compare a
      // region around the anchor instead of always checking the screen centre.
      const kw = Math.max(1, Math.round(width * 0.5))
      const kh = Math.max(1, Math.round(height * 0.5))
      if (step.x != null && step.y != null && Number.isFinite(Number(step.x)) && Number.isFinite(Number(step.y))) {
        const p = this.toPx(Number(step.x), Number(step.y))
        const sx = Math.max(left, Math.min(left + width - kw, p.x - kw / 2))
        const sy = Math.max(top, Math.min(top + height - kh, p.y - kh / 2))
        return { x: Math.round(sx - left), y: Math.round(sy - top), w: kw, h: kh }
      }
      return { x: 0, y: Math.round(height * 0.25), w: width, h: Math.round(height * 0.5) }
    }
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
    // Missing rect/DPI must fail closed instead of reusing old grid coordinates.
    const validRect = (a) => (
      Array.isArray(a) && a.length >= 4 &&
      a.slice(0, 4).every((v) => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)))
    )
    const sameWindowRect = validRect(prev?.rect) && validRect(fg?.rect) && sameRect(prev.rect, fg.rect)
    const sameView = sameSurface(prev?.screen, currentView)
    const sameDpi = prev?.dpi != null && fg?.dpi != null &&
      Number.isFinite(Number(prev.dpi)) && Number.isFinite(Number(fg.dpi)) &&
      Number(prev.dpi) === Number(fg.dpi)
    const sameTree = !!(
      prev?.itemsScanned && Array.isArray(prev.items) &&
      prev.window != null && fg?.hwnd != null &&
      String(prev.window) === String(fg.hwnd) && prev.title === fg.title &&
      prev.pid === (fg.pid ?? null) && prev.process === (fg.process ?? null) &&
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
      items = mapControls(raw, fg, currentView)
      itemsAt = this.now()
    }
    return this.installObservation({ fg, items, itemsAt, reused, prev, snapshot })
  }

  installObservation({ fg, items, itemsAt, reused = false, prev = null, snapshot = null, at = this.now() }) {
    this.obsSeq += 1
    const id = `obs_${this.obsSeq}_${Math.floor(at)}`
    const tokened = items.map((it, idx) => ({
      ...it,
      id: (typeof it.id === 'number' || (typeof it.id === 'string' && /^[1-9]\d*$/.test(it.id.trim()))) && Number.isInteger(Number(it.id)) && Number(it.id) > 0 ? Number(it.id) : idx + 1,
      token: `e${this.obsSeq}_${idx + 1}`,
      obsId: id,
    }))
    const obs = {
      id,
      seq: this.obsSeq,
      frame: reused ? (prev?.frame ?? null) : null,
      snapshot: snapshot || (reused ? (prev?.snapshot ?? null) : null),
      items: tokened,
      window: fg?.hwnd ?? null,
      pid: fg?.pid ?? null,
      process: fg?.process ?? null,
      rect: Array.isArray(fg?.rect) ? fg?.rect.slice() : null,
      dpi: fg?.dpi ?? null,
      screen: this.view(),
      title: fg?.title ?? '',
      app: fg || null,
      at,
      itemsAt,
      itemsScanned: true,
      expiresAt: at + this.obsTtl,
    }
    this.numbered = null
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
    const items = mapControls(raw, fg, this.view())
    return { items, window: fg.hwnd, title: fg.title, app: fg, at: this.now(), itemsAt: this.now(), itemsScanned: true }
  }

  // Read-only compact state summary for get_state: window attributes, the
  // current live focus (CDP or UIA), a short-lived last-input fallback, and a
  // short list of actionable controls (never the full UIA tree). Uses only
  // read-only probes, so the bound observation / its tokens / observation_id
  // are NOT replaced.
  async stateInfo({ limit = 24, maxChars = 1400, cdpFocus = null, cdpWindow = null } = {}) {
    let probe = { items: [], app: null }
    let focus = null
    const matches = (a, b) => a?.hwnd != null && b?.hwnd != null &&
      ['hwnd', 'pid', 'process', 'className', 'title', 'dpi'].every(k => String(a[k] ?? '') === String(b[k] ?? '')) &&
      ((!a.rect && !b.rect) || (Array.isArray(a.rect) && Array.isArray(b.rect) &&
        a.rect.length === b.rect.length && a.rect.every((v, i) => v === b.rect[i])))
    if (typeof this.driver.state === 'function') {
      // One HWND-bound scan, then verify the foreground after slow UIA providers return.
      let sample, current
      try {
        sample = await this.driver.state({ verifyForeground: true, mark: false, uia: true, maxItems: 40, maxNodes: 300 })
        current = sample && Object.hasOwn(sample, 'verifiedForeground')
          ? sample.verifiedForeground : await this.driver.foreground()
      } catch {}
      if (!matches(sample?.foreground, current) || (sample.focus?.hwnd != null && String(sample.focus.hwnd) !== String(current.hwnd))) {
        return { text: 'Observation: foreground changed or unavailable during scan. Take a fresh screenshot.', at: this.now(), needsFrame: true }
      }
      probe = { app: current, items: mapControls(sample.items || [], current, this.view()) }
      focus = this.sanitizeFocus(sample.focus)
    } else {
      try { probe = await this.scanItems() } catch {}
      if (!probe.app && typeof this.driver.foreground === 'function') {
        try { probe.app = await this.driver.foreground() } catch {}
      }
      try { focus = this.sanitizeFocus(await this.driver.focus()) } catch {}
    }
    const app = probe.app || {}
    if (cdpWindow && !matches(cdpWindow, app)) cdpFocus = null
    const now = this.now()
    const obs = this.observation
    const sameWindow = !!obs && obs.window != null && app.hwnd != null &&
      String(obs.window) === String(app.hwnd) && (obs.title || '') === (app.title || '') &&
      ['pid', 'process', 'dpi'].every(k => obs[k] == null || String(obs[k]) === String(app[k])) &&
      (!obs.rect || (Array.isArray(app.rect) && obs.rect.every((v, i) => v === app.rect[i]))) &&
      (!obs.screen || sameSurface(obs.screen, this.view())) &&
      (obs.expiresAt == null || now <= obs.expiresAt)
    const out = []
    const rect = Array.isArray(app.rect) ? app.rect.join(',') : (app.rect ? String(app.rect) : '?')
    const exeName = app.exe || app.processName || app.process || '?'
    const className = app.className || app.process || '?'
    out.push(`Window: "${String(app.title || '').slice(0, 120)}" | ${exeName} | class=${className} | pid ${app.pid ?? '?'} | hwnd ${app.hwnd ?? '?'} | rect ${rect} | dpi ${app.dpi ?? '?'}`)
    out.push(obs
      ? (sameWindow
        ? `Observation: unchanged (${obs.id}) — this state still matches the screenshot you are looking at.`
        : `Observation: NOTE — the window changed or the screenshot observation expired (${obs.id}); take a fresh screenshot before acting on stale coordinates.`)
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
    return { text: out.join('\n'), at: now, needsFrame: !sameWindow }
  }

  // Resolve an element token from the observation the model was shown. Tokens
  // are bound to one obs id, so a token from an older screenshot fails closed.
  resolveToken(token, obs = this.observation) {
    const t = String(token ?? '').trim()
    if (!t) throw Error('Unknown element token.')
    if (!obs) throw staleObsError('no active observation')
    // Fail closed even when a caller invokes resolveToken directly (workflow
    // replay / helper paths), not only through verifyObservation().
    if (obs.expiresAt == null || !Number.isFinite(Number(obs.expiresAt))) {
      throw staleObsError(`observation ${obs.id || ''} has no valid expiry — use a token from the latest screenshot`)
    }
    if (this.now() > Number(obs.expiresAt)) {
      throw staleObsError(`observation ${obs.id || ''} expired — use a token from the latest screenshot`)
    }
    const item = (obs.items || []).find((it) => it.token === t)
    if (!item) throw staleObsError(`unknown or expired element token "${t.slice(0, 40)}" — use a {token} from the latest Named controls list`)
    return item
  }

  pointerPointsForStep(step) {
    if (!step || !['click', 'double_click', 'right_click', 'drag', 'scroll', 'move'].includes(step.action)) return []
    const num = (v) => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))
    const hasXY = (x, y) => num(x) && num(y)
    const points = []
    if (step.action === 'drag') {
      if (hasXY(step.x, step.y)) points.push([Number(step.x), Number(step.y)])
      if (hasXY(step.w, step.h)) points.push([Number(step.w), Number(step.h)])
    } else if (step.action === 'scroll') {
      // Mirrors the engine: an explicit x,y anchors the wheel there; otherwise
      // the anchor is the centre of the current capture surface.
      points.push(hasXY(step.x, step.y) ? [Number(step.x), Number(step.y)] : [500, 500])
    } else if (hasXY(step.x, step.y)) {
      points.push([Number(step.x), Number(step.y)])
    }
    return points
  }

  // Validate one target top-level window against its own app identity/policy.
  // Used for pointer hit-test targets and for background UIA targets
  // (setValue / item-bound clicks) so cross-window actions cannot inherit the
  // foreground app's allow/deny decision.
  async checkTargetWindowPolicy(hitHwnd, step, obsWindow, cache = null) {
    const hwnd = String(hitHwnd ?? '').trim()
    if (!hwnd || hwnd === '0' || hwnd === 'NaN') {
      throw staleObsError(`the ${step.action} target could not be mapped to a top-level window. Take a fresh screenshot before acting`)
    }
    if (obsWindow != null && String(obsWindow) === hwnd) return
    if (cache && cache.has(hwnd)) {
      const cached = cache.get(hwnd)
      if (cached) throw cached
      return
    }
    let failure = null
    try {
      if (typeof this.driver?.window !== 'function') {
        throw staleObsError(
          `the ${step.action} target belongs to a different window whose identity cannot be verified. Bring the target window to the foreground before acting`,
        )
      }
      let targetInfo = null
      try { targetInfo = await this.driver.window({ hwnd }) } catch { targetInfo = null }
      if (!targetInfo || targetInfo.exists === false) {
        throw staleObsError(`the ${step.action} target window no longer exists. Take a fresh screenshot before acting`)
      }
      if (targetInfo.visible === false || targetInfo.iconic === true) {
        throw staleObsError(`the ${step.action} target window is hidden or minimized. Take a fresh screenshot before acting`)
      }
      if (targetInfo.hwnd != null && String(targetInfo.hwnd) !== hwnd) {
        throw staleObsError(`the ${step.action} target window changed while verifying it. Take a fresh screenshot before acting`)
      }
      // Custom "ask" targets cannot be approved from this late check, so fail
      // closed and require bringing them to the foreground.
      const policyResult = this.policyFor(targetInfo, step)
      if (policyResult.ask === true) {
        const err = Error(`AppPolicyBlocked: target window "${String(targetInfo.title || targetInfo.exe || targetInfo.process || 'unknown').slice(0, 60)}" requires approval; bring it to the foreground before acting.`)
        err.code = 'APP_POLICY_BLOCKED'
        throw err
      }
    } catch (e) {
      failure = e
    } finally {
      if (cache) cache.set(hwnd, failure)
    }
    if (failure) throw failure
  }

  // Non-strict local commands / workflow replay: apply the same target-window
  // policy to pointer actions and item-bound UIA actions even when there is no
  // bound observation/rect to verify. Mocks/legacy hosts without windowAt keep
  // the historical behavior.
  async assertPointerTargets(step) {
    if (!step || step.browserRef || step.browser_ref) return
    const points = this.pointerPointsForStep(step)
    const canHit = typeof this.driver?.windowAt === 'function'
    const cache = new Map()
    let fgLoaded = false
    let fgHwnd = null
    const foregroundHwnd = async () => {
      if (!fgLoaded) {
        fgLoaded = true
        try { fgHwnd = (await this.driver?.foreground?.())?.hwnd ?? null } catch { fgHwnd = null }
      }
      return fgHwnd
    }
    if (points.length && canHit) {
      const view = this.view()
      const validView = view && [view.x, view.y, view.width, view.height].every(Number.isFinite) && view.width > 0 && view.height > 0
      const fg = await foregroundHwnd()
      for (const [gx, gy] of points) {
        const p = this.pointerPx(gx, gy)
        if (validView && (p.x < view.x || p.x >= view.x + view.width || p.y < view.y || p.y >= view.y + view.height)) {
          throw staleObsError(`the ${step.action} target (${p.x},${p.y}) is outside the current captured screen region. Take a fresh screenshot before acting`)
        }
        let hit = null
        try { hit = await this.driver.windowAt(p.x, p.y) } catch { hit = null }
        const hitHwnd = String(hit?.hwnd ?? hit ?? '').trim()
        await this.checkTargetWindowPolicy(hitHwnd, step, fg, cache)
      }
    }
    const owner = String(step.item?.target?.window ?? '').trim()
    if (owner && owner !== '0' && owner !== 'NaN' && typeof this.driver?.window === 'function') {
      const fg = await foregroundHwnd()
      if (!fg || String(fg) !== owner) await this.checkTargetWindowPolicy(owner, step, fg, cache)
    }
  }

  // Validate that an observation is still safe to act on: it is the current
  // observation (not replaced), within TTL, and the foreground window identity
  // (hwnd/pid/title/bounds/class/DPI) has not changed. Throws STALE_OBSERVATION.
  // Pointer actions must land inside the current captured region and on a
  // verified target window. Explicit monitor/all captures can include windows
  // outside the foreground app, and always-on-top windows can cover part of
  // the foreground window; rectangle containment alone would let a click hit
  // the wrong app while policy only checked the foreground app.
  async assertPointerWithinObservation(step, obs) {
    if (!step || !obs || !Array.isArray(obs.rect) || step.browserRef || step.browser_ref) return
    if (!['click', 'double_click', 'right_click', 'drag', 'scroll', 'move', 'setValue'].includes(step.action)) return
    const rect = obs.rect.map(Number)
    const hasRect = rect.length >= 4 && rect.slice(0, 4).every(Number.isFinite) && rect[2] > 0 && rect[3] > 0
    const points = this.pointerPointsForStep(step)
    const view = this.view()
    const right = view.x + view.width
    const bottom = view.y + view.height
    const canHitTest = typeof this.driver?.windowAt === 'function'
    const cache = new Map()
    for (const [gx, gy] of points) {
      const p = this.pointerPx(gx, gy)
      // Windows RECT right/bottom are exclusive; never accept the boundary
      // pixel itself, which belongs to the area outside the capture.
      if (p.x < view.x || p.x >= right || p.y < view.y || p.y >= bottom) {
        throw staleObsError(
          `the ${step.action} target (${p.x},${p.y}) is outside the current captured screen region. Take a fresh screenshot before acting`,
        )
      }
      if (!canHitTest) {
        // Legacy/mocked host without hit-testing: stay conservative and only
        // allow actions inside the observed foreground window.
        if (!hasRect || p.x < rect[0] || p.x >= rect[0] + rect[2] || p.y < rect[1] || p.y >= rect[1] + rect[3]) {
          throw staleObsError(
            `the ${step.action} target (${p.x},${p.y}) is outside the observed foreground window "${String(obs.title || '').slice(0, 60)}". Use monitor "auto" or bring the target window to the foreground before acting`,
          )
        }
        continue
      }
      let hit = null
      try { hit = await this.driver.windowAt(p.x, p.y) } catch { hit = null }
      const hitHwnd = String(hit?.hwnd ?? hit ?? '').trim()
      await this.checkTargetWindowPolicy(hitHwnd, step, obs.window, cache)
    }
    // Background UIA actions (setValue and item-bound clicks) act on
    // item.target.window even when the pointer is not on that window; validate
    // the item's owning window against its own policy too.
    const owner = String(step.item?.target?.window ?? '').trim()
    if (owner && owner !== '0' && owner !== 'NaN') {
      await this.checkTargetWindowPolicy(owner, step, obs.window, cache)
    }
  }

  async verifyObservation(obs = this.observation, { id = null, check = () => {}, allowTitleChange = false, step = null, ttlMs = null } = {}) {
    const stale = (reason) => staleObsError(reason)
    // Numbered controls ("show numbers" → "click N") are promised for
    // NUMBERS_TTL; callers may pass that budget explicitly so the shorter
    // default observation TTL does not cut the numbered map short.
    const ttl = Number.isFinite(ttlMs) && ttlMs > this.obsTtl ? ttlMs : this.obsTtl
    check()
    if (!obs) throw stale('no active observation')
    if (id && obs.id !== id) throw stale(`observation ${id} does not match the current observation ${obs.id}`)
    if (this.observation && obs.id !== this.observation.id) throw stale(`observation ${obs.id} has been replaced by ${this.observation.id}`)
    if (obs.screen && !sameSurface(obs.screen, this.view())) throw stale('the captured screen area changed')
    const at = Number(obs.at)
    if (!Number.isFinite(at)) throw stale('observation timestamp is invalid')
    const now = this.now()
    const age = now - at
    if (age < 0 || age > ttl) throw stale(`observation expired (${Math.round(age)} ms > ${ttl} ms TTL)`)
    // Fail closed when the observation itself lacks identity fields: a legacy
    // or partial foreground response must not silently disable process/class/
    // bounds/DPI verification for every later input step.
    if (obs.pid == null || !Number.isFinite(Number(obs.pid)) || Number(obs.pid) <= 0) {
      throw stale('observation has no valid process identity (pid)')
    }
    if (typeof obs.process !== 'string' || !obs.process.trim()) {
      throw stale('observation has no valid window class')
    }
    if (
      !Array.isArray(obs.rect) || obs.rect.length !== 4 ||
      !obs.rect.every((v) => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)))
    ) {
      throw stale('observation has no valid window bounds')
    }
    if (obs.dpi == null || !Number.isFinite(Number(obs.dpi)) || Number(obs.dpi) <= 0) {
      throw stale('observation has no valid DPI')
    }
    let fg
    try { fg = await this.driver.foreground() } catch { throw stale('the foreground window could not be verified') }
    check()
    if (this.now() - at > ttl) throw stale('observation expired during foreground verification')
    if (obs.screen && !sameSurface(obs.screen, this.view())) throw stale('the captured screen area changed')
    if (fg?.hwnd == null || String(fg.hwnd) !== String(obs.window)) {
      throw stale(`foreground window changed (${obs.window} -> ${fg?.hwnd ?? 'none'})`)
    }
    if (obs.pid != null) {
      if (fg?.pid == null) throw stale('window process identity could not be verified')
      if (Number(fg.pid) !== Number(obs.pid)) {
        throw stale(`foreground process changed (${obs.pid} -> ${fg.pid})`)
      }
    }
    // The window title often changes as a side effect of our own earlier step
    // (e.g. typing adds "*" in editors). Once a batch has already mutated the
    // UI, same-window keyboard follow-ups must not fail because of that.
    if (!allowTitleChange && obs.title !== (fg?.title ?? '')) {
      throw stale(`window title changed ("${String(obs.title).slice(0, 60)}" -> "${String(fg?.title ?? '').slice(0, 60)}")`)
    }
    if (obs.process) {
      if (!fg?.process) throw stale('window class could not be verified')
      if (obs.process !== fg.process) {
        throw stale(`window class changed (${obs.process} -> ${fg.process})`)
      }
    }
    if (Array.isArray(obs.rect)) {
      if (!Array.isArray(fg?.rect)) throw stale('window bounds could not be verified')
      if (!sameRect(obs.rect, fg.rect)) {
        throw stale(`window bounds changed (${obs.rect.join(',')} -> ${fg.rect.join(',')})`)
      }
    }
    if (obs.dpi != null) {
      if (fg?.dpi == null) throw stale('window DPI could not be verified')
      if (Number(obs.dpi) !== Number(fg.dpi)) {
        throw stale(`window DPI changed (${obs.dpi} -> ${fg.dpi})`)
      }
    }
    if (step) await this.assertPointerWithinObservation(step, obs)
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
      typeof this.ocr.title === 'string' && typeof fg?.title === 'string' &&
      this.ocr.title === fg.title &&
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
    this.ocr = {
      at: this.now(), window: fg.hwnd,
      title: typeof fg?.title === 'string' ? fg.title : null,
      screenKey, lines,
    }
    return this.ocr
  }

  // Adopt the numbered controls that were drawn onto the latest live snapshot.
  // The same items feed controlsHint(), click-by-id and click-by-label so the
  // numbers on the image and the action targets cannot drift apart.
  adoptSnapshot(rawItems, fg, { at = this.now() } = {}) {
    const items = mapControls(rawItems, fg, this.view(), true)
    const obs = this.installObservation({ fg, items, itemsAt: at, at })
    const tokened = obs.items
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
    if (obs.expiresAt == null || !Number.isFinite(Number(obs.expiresAt))) {
      throw staleObsError(`Numbered observation has no valid expiry — Unknown control id ${n}. Use a number shown in the latest screenshot.`)
    }
    if (this.now() > Number(obs.expiresAt)) {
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
    if (typeof obs?.title !== 'string' || typeof ocr?.title !== 'string') return null
    if (obs.title !== ocr.title) return null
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
        typeof obs?.title === 'string' && typeof ocr.title === 'string' && obs.title === ocr.title &&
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
      const hasTarget = !!(targetRect && targetRect.w > 0 && targetRect.h > 0)
      let paired = false
      // One host round-trip captures the screen once and diffs both the whole
      // view and the target region against the mark (~35-50 ms saved per batch).
      if (hasTarget && typeof this.driver.diffMarkPair === 'function') {
        try {
          const pair = await this.driver.diffMarkPair(targetRect)
          paired = true
          if (pair) { whole = pair; target = pair.target || null }
        } catch {}
      }
      if (!paired) {
        try { whole = await this.driver.diffMark() } catch {}
        if (hasTarget) {
          try { target = await this.driver.diffMark(targetRect) } catch {}
        }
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

  // Shared approval predicate for guard.before() and the local fast path.
  // `review` may be passed explicitly so the fast path can ask whether the
  // caller's configured mode (before review was temporarily bypassed) would
  // require approval for this particular step.
  approvalDecision(step, { item = null, kind = null, policy = {}, review = this.review } = {}) {
    const hands = kind !== null ? needsHand(step, kind, item) : false
    const always =
      step.number != null ||
      (step.action === 'click' && step.text != null && !step.item) // click by name (not yet resolved)
    const mutating = !['wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'move', 'copy_region', 'record'].includes(step.action)
    let ask = policy.ask === true
    if (review === 'all') ask = ask || mutating
    else if (review === 'matters') ask = ask || kind !== null || always
    else if (review === 'hand') ask = ask || hands || always
    return { ask, hands, always, mutating }
  }

  // ---- app-level security policy (password fields / secure desktops / allowlist) ----
  policyFor(fg, step) {
    if (fg && typeof fg === 'object' && Object.hasOwn(fg, 'defaultBrowser')) {
      this.defaultBrowser = String(fg.defaultBrowser || '').trim()
    }
    const appForPolicy = fg && typeof fg === 'object'
      ? { ...fg, ...(this.defaultBrowser ? { defaultBrowser: this.defaultBrowser } : {}) }
      : (this.defaultBrowser ? { defaultBrowser: this.defaultBrowser } : fg)
    const result = evaluatePolicy(this.security, appForPolicy, step)
    if (!result.allowed) {
      const err = Error(result.message)
      err.code = result.code
      if (result.recoverable === true) err.recoverable = true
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
      // Only browser-targeted `type` skips the OS focused-field check here.
      // `press` stays on this guarded path too; if the engine later routes a
      // press through the browser CDP lane, pressShortcut performs its own
      // focused/sensitive-field check before sending keys.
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

  async before(step, { check = () => {}, typed = false, light = false, verify = true, allowTitleChange = false } = {}) {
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
    const { ask, mutating } = this.approvalDecision(step, { item, kind, policy })
    if (ask) {
      const reviewedFg = {
        ...fg,
        rect: Array.isArray(fg.rect) ? [...fg.rect] : fg.rect,
      }
      const reviewedFocus = focusInfo
      const reviewedFocusHwnd = focusInfo?.hwnd
      const reviewedFocusField = focusInfo?.field
        ? { ...focusInfo.field, ...(Array.isArray(focusInfo.field.rect) ? { rect: [...focusInfo.field.rect] } : {}) }
        : null
      const outcome = await this.approve({
        step,
        item,
        kind: kind || (policy.ask ? 'app-policy' : null) || step.effect || 'action',
        app: { title: reviewedFg.title, process: reviewedFg.process, exe: reviewedFg.exe, exePath: reviewedFg.exePath, pid: reviewedFg.pid },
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
      await this.driver.activate?.(reviewedFg.hwnd)
      await delay(120)
      this.lastOwnAt = this.now()
      this.ownCursor = null
      this.ownCursorAt = this.lastOwnAt
      try {
        const back = await this.driver.foreground()
        // The approval window just closed. If focus did not return to the exact
        // window that was reviewed (same handle is not enough: handles can be
        // reused after a close), stale coordinates/controls must not hit
        // whatever window is now active (e.g. the host app or another dialog).
        if (!this.sameApprovedWindow(reviewedFg, back)) {
          throw Error('The active window changed while the approval panel was open; nothing was executed. Ask for a fresh screenshot.')
        }
        fg = back
      } catch (e) {
        if (/active window changed while the approval panel/.test(String(e?.message || ''))) throw e
        throw Error('Could not verify the active window after the approval panel closed; nothing was executed. Ask for a fresh screenshot.')
      }
      if (this.observation && step.action !== 'open') {
        // The panel can stay open longer than the observation TTL, and the
        // window under the pointer can change while it is up. Re-verify the
        // bound observation (identity, bounds, DPI, TTL, hit target) before
        // executing anything approved against its coordinates.
        // `open` acts on an app/path/URL, not on screenshot coordinates; the
        // approved foreground window was already checked above, so time spent
        // in the approval panel must not expire it via the screenshot TTL.
        // Clicks on the "show numbers" map keep the 20 s budget promised by
        // the badges (NUMBERS_TTL); approval-panel time counts against that
        // budget too. Screenshot-id clicks (`click id=N`) also carry
        // step.number for labels, but their item has no badge number and
        // stay bound to the normal observation TTL.
        const ttlMs = step.number != null && step.item?.number === step.number ? NUMBERS_TTL : null
        const verified = await this.verifyObservation(this.observation, { step, check, allowTitleChange, ttlMs })
        if (verified?.fg) fg = verified.fg
      }
      if (['type', 'press'].includes(step.action) && !browserTyped && typeof this.driver.focus === 'function') {
        // The approval panel may have moved focus within the same window.
        // Re-probe and compare against the field whose approval was requested
        // instead of letting the post-panel probe silently replace it.
        let afterFocus = null
        try { afterFocus = await this.driver.focus() } catch { afterFocus = null }
        if (afterFocus) {
          afterFocus = this.sanitizeFocus(afterFocus)
          this.assertSensitiveInput(step, afterFocus)
          if (reviewedFocus) {
            const sameHwnd = reviewedFocusHwnd == null || String(afterFocus.hwnd ?? '') === String(reviewedFocusHwnd)
            const safeKey = step.action === 'press' && isSafePasswordKey(step.text || '')
            if (!sameHwnd || (!safeKey && !this.sameFocusField(reviewedFocusField, afterFocus.field))) {
              throw Error('Paused · The focused field changed while the approval panel was open. Check the field and retry.')
            }
          }
          focusInfo = afterFocus
        } else if (reviewedFocus) {
          throw Error('Could not verify the focused field after the approval panel closed; nothing was executed. Ask for a fresh screenshot.')
        } else {
          focusInfo = null
        }
      }
    }
    if (['type', 'press'].includes(step.action) && !browserTyped) {
      this.focusBefore = focusInfo
    }
    let frame = null
    let mark = null
    // Only capture a before-frame/mark for actions that will be verified as
    // screen-changing; read-only/annotation/record/screenshot steps skip it.
    // Callers that will not run after() (live batch reflection, approval-only
    // pre-checks) pass verify:false, so the ~40-60 ms mark capture per step is
    // skipped instead of being taken and discarded.
    if (verify && this.shouldVerify(step)) {
      if (typeof this.driver.markScreen === 'function') {
        // In-memory reference frame: ~50 ms instead of PNG capture+encode (~150 ms).
        try {
          const v = this.view()
          mark = await this.driver.markScreen({ rect: { x: v.x, y: v.y, width: v.width, height: v.height } })
          // The mark path verifies the step without touching lastFrame, so a
          // frame cached before this mutation must not be reused by a later
          // peekFrame fallback after the screen has already changed.
          if (mark) this.lastFrame = null
        } catch { mark = null }
      }
      if (!mark) frame = await this.peekFrame()
    }
    return { frame, mark, item, kind, app: fg, focus: focusInfo, policy }
  }

  // Called inside engine.withBorrow() immediately before the first OS
  // keystroke. guard.before() runs earlier (before approval and before
  // markScreen/peekFrame or borrowBegin), so its focus probe can be stale by
  // the time the first chunk or key actually leaves. Re-probe here and fail
  // closed before anything is sent.
  async recheckBeforeInput(step, { before = this.focusBefore, borrowed = false, targetHwnd = null } = {}) {
    if (typeof this.driver?.focus !== 'function') return before || null
    let probed = null
    try { probed = await this.driver.focus() } catch {}
    if (!probed) {
      const action = step?.action === 'press' ? 'pressing a key' : 'typing'
      const err = Error(`SensitiveFieldRefused: Could not verify the focused field before ${action}. Nothing was sent; take a fresh screenshot and retry.`)
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    const current = this.sanitizeFocus(probed)
    this.assertSensitiveInput(step, current)
    const beforeText = before?.hwnd == null ? '' : String(before.hwnd).trim()
    const currentText = current?.hwnd == null ? '' : String(current.hwnd).trim()
    if (!beforeText || !currentText) {
      const action = step?.action === 'press' ? 'pressing a key' : 'typing'
      const err = Error(`SensitiveFieldRefused: Could not verify the target window before ${action}. Nothing was sent; take a fresh screenshot and retry.`)
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    const target = targetHwnd == null ? '' : String(targetHwnd).trim()
    const windowChanged = beforeText !== currentText
    if (borrowed && target && currentText !== target) throw Error('Paused · The target changed. Ask again.')
    if (windowChanged) {
      if (!borrowed || !target || currentText !== target) throw Error('Paused · The target changed. Ask again.')
    } else {
      const safeKey = step?.action === 'press' && isSafePasswordKey(step.text || '')
      if (!safeKey && !this.sameFocusField(before.field, current.field)) {
        const action = step?.action === 'press' ? 'pressing a key' : 'typing'
        throw Error(`Paused · The focused field changed before ${action}. Check the field and retry.`)
      }
    }
    this.focusBefore = current
    return current
  }

  // Called between typing chunks; stops if the window or focused field changed.
  async stays() {
    if (!this.focusBefore) return
    const before = this.focusBefore
    const beforeText = before?.hwnd == null ? '' : String(before.hwnd).trim()
    if (!beforeText) {
      const err = Error('SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.')
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    const fg = await this.driver.foreground()
    const fgText = fg?.hwnd == null ? '' : String(fg.hwnd).trim()
    if (!fgText) {
      const err = Error('SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.')
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    if (fgText !== beforeText) throw Error('Paused · The target changed. Ask again.')
    if (typeof this.driver.focus !== 'function') return
    let probed = null
    try { probed = await this.driver.focus() } catch {}
    if (!probed) {
      const err = Error('SensitiveFieldRefused: Could not verify the focused field while typing. Stopped typing to protect sensitive input.')
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    const current = this.sanitizeFocus(probed)
    const currentText = current?.hwnd == null ? '' : String(current.hwnd).trim()
    if (!currentText) {
      const err = Error('SensitiveFieldRefused: Could not verify the target window while typing. Stopped typing to protect sensitive input.')
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    if (currentText !== beforeText) {
      throw Error('Paused · The target changed. Ask again.')
    }
    if (current.field?.sensitive || current.field?.isPassword) {
      const err = Error(SENSITIVE_FIELD_MESSAGE)
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    if (!this.sameFocusField(before.field, current.field)) {
      throw Error('Paused · The focused field changed while typing. Check the field and retry.')
    }
    this.focusBefore = current
  }

  // Compare the reviewed foreground window with the window active after the
  // approval panel closes. Same HWND alone is insufficient because Windows can
  // reuse a handle after the reviewed window was closed; verify process,
  // class, title, executable, bounds and DPI too. Optional fields missing from
  // both legacy responses compare equal, while one-sided changes fail closed.
  sameApprovedWindow(a, b) {
    if (!a || !b) return false
    const text = (v) => (v == null ? '' : String(v))
    const hwnd = text(a.hwnd).trim()
    if (!hwnd || hwnd !== text(b.hwnd).trim()) return false
    for (const key of ['pid', 'process', 'className', 'title', 'exe', 'exePath']) {
      if (text(a[key]) !== text(b[key])) return false
    }
    if (text(a.dpi) !== text(b.dpi)) return false
    if (Array.isArray(a.rect) || Array.isArray(b.rect)) {
      if (!Array.isArray(a.rect) || !Array.isArray(b.rect) || !sameRect(a.rect, b.rect)) return false
    }
    return true
  }

  // Compare the focused control across UIA probes without relying on a short
  // label alone. Runtime/native ids are authoritative when both probes have one;
  // otherwise fall back to role + geometry (or role + name for legacy hosts).
  sameFocusField(a, b) {
    if (!a || !b) return !a && !b
    const idOf = (field) => {
      for (const key of ['id', 'nativeHwnd', 'automationId']) {
        const value = field[key]
        const text = value == null ? '' : String(value).trim()
        if (text && text !== '0') return `${key}:${text}`
      }
      return ''
    }
    const ai = idOf(a)
    const bi = idOf(b)
    if (ai && bi) return ai === bi
    const rectOf = (field) => {
      if (!Array.isArray(field.rect) || field.rect.length < 4) return ''
      const nums = field.rect.slice(0, 4).map(Number)
      return nums.every(Number.isFinite) ? nums.join(',') : ''
    }
    const ar = rectOf(a)
    const br = rectOf(b)
    if (ar && br) return String(a.role || '') === String(b.role || '') && ar === br
    return String(a.role || '') === String(b.role || '') && String(a.name || '') === String(b.name || '')
  }

  // Should this step visibly change the screen?
  // copy_region only copies pixels to the clipboard; it is not expected to
  // alter the screen (treating it as verifiable made classic "screenshot"
  // workflows finish with a false "No visible change" pause).
  shouldVerify(step) {
    return ['click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue', 'open'].includes(step.action)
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
      // before() only returns a mark when the in-memory mark path succeeded
      // (frame stays null), so there is no before frame to fall back to here.
      // The action already executed, so mark it unverified instead of claiming
      // success or diffing against a missing frame.
      this.focusBefore = null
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