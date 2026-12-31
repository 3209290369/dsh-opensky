// Opensky-style guard for dsh-opensky, ported from Opensky 0.9.2
// app/controls/guard.js & review.js (MIT) and adapted to DSH's approval service.
// - classifies each step with cost.js before it runs
// - asks the person (DSH approval UI) for sensitive or unnamed steps
// - re-reads the screen after a step that should change it and reports whether it did
// - stops a batch when an action had no visible effect or was repeated after that

import { toGrid, fromGrid } from './runtime/observation.js'
import { normalizeSecurityConfig, isSensitiveControl } from './policy.js'
import { configuredObsTtl } from './runtime/guard-helpers.js'
import { guardObservationMethods } from './runtime/guard-observation.js'
import { guardPointerMethods } from './runtime/guard-pointer.js'
import { guardBatchMethods } from './runtime/guard-batch.js'
import { guardPolicyMethods } from './runtime/guard-policy.js'
import { guardActionMethods } from './runtime/guard-actions.js'

export { NUMBERS_TTL, normalizeLabel } from './runtime/guard-helpers.js'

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
}

// Guard method groups live in runtime/guard-*.js so each file stays reviewable.
// Define them as non-enumerable prototype methods, matching class method
// semantics without changing the public Guard API.
for (const group of [
  guardObservationMethods,
  guardPointerMethods,
  guardBatchMethods,
  guardPolicyMethods,
  guardActionMethods,
]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(Guard.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
