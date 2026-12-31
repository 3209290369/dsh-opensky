// Guard observation capture: changed-region calculation, frames and UIA map entry.
import { MAP_TTL } from './guard-helpers.js'

export function regionPx(step, frame) {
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
export async function freshFrame() {
  const v = this.view()
  const frame = await this.driver.captureFrame({ rect: v })
  this.lastFrame = frame
  return frame
}

export async function peekFrame(maxAgeMs = 900) {
  if (this.lastFrame && this.now() - this.lastFrame.at <= maxAgeMs) return this.lastFrame
  return this.freshFrame()
}

// ---- numbered controls / UIA map ----
export async function map({ fresh = true } = {}) {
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
