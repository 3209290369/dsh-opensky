// Zoom target normalization and geometry for on-demand window/region previews.
const clip = (s, n = 60) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

export function parseZoomRect(raw, at = 'zoom') {
  const vals = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' ? [raw.x, raw.y, raw.w ?? raw.width, raw.h ?? raw.height] : null)
  if (!vals || vals.length !== 4) {
    throw Error(`Invalid zoom rect at ${at}: provide "rect": {"x":...,"y":...,"w":...,"h":...} in screen pixels`)
  }
  const nums = vals.map(Number)
  if (!nums.every(Number.isFinite)) throw Error(`Invalid zoom rect at ${at}: rect values must be finite numbers`)
  if (nums[0] < -30000 || nums[0] > 30000 || nums[1] < -30000 || nums[1] > 30000) {
    throw Error(`Invalid zoom rect at ${at}: rect x/y out of range`)
  }
  if (nums[2] < 1 || nums[2] > 10000 || nums[3] < 1 || nums[3] > 10000) {
    throw Error(`Invalid zoom rect at ${at}: rect width/height must be 1–10000 pixels`)
  }
  return { x: Math.round(nums[0]), y: Math.round(nums[1]), w: Math.round(nums[2]), h: Math.round(nums[3]) }
}

export function normalizeZoomTarget(s, at) {
  const hasHwnd = s.hwnd != null && String(s.hwnd).trim() !== ''
  if (hasHwnd) {
    const raw = String(s.hwnd).trim()
    if (!/^[1-9]\d{0,18}$/.test(raw)) {
      throw Error(`Invalid zoom target at ${at}: "hwnd" must be a positive window handle from list_windows`)
    }
    s.hwnd = raw
  }
  if (s.rect !== undefined) {
    if (hasHwnd) throw Error(`Invalid zoom at ${at}: use either "hwnd" or "rect", not both`)
    if ([s.x, s.y, s.w, s.h].some((v) => v != null)) {
      throw Error(`Invalid zoom at ${at}: use either "rect" (screen pixels) or x,y,w,h (0–1000 grid), not both`)
    }
    s.rect = parseZoomRect(s.rect, at)
    return 'rect'
  }
  return hasHwnd ? 'window' : 'grid'
}

export function zoomRectForWindow(info, step) {
  const raw = Array.isArray(info?.rect) ? info.rect : null
  const vals = raw ? raw.slice(0, 4).map(Number) : null
  if (!vals || vals.length < 4 || !vals.every(Number.isFinite) || vals[2] <= 0 || vals[3] <= 0) return null
  const base = { x: Math.round(vals[0]), y: Math.round(vals[1]), w: Math.max(1, Math.round(vals[2])), h: Math.max(1, Math.round(vals[3])) }
  if (step.x == null && step.y == null) return base
  const gx = Math.max(0, Math.min(1000, Number(step.x) || 0))
  const gy = Math.max(0, Math.min(1000, Number(step.y) || 0))
  const gw = Math.max(1, Math.min(1000 - gx, Number(step.w) || 1))
  const gh = Math.max(1, Math.min(1000 - gy, Number(step.h) || 1))
  const x = base.x + Math.round(base.w * gx / 1000)
  const y = base.y + Math.round(base.h * gy / 1000)
  return {
    x, y,
    w: Math.max(1, Math.min(base.x + base.w - x, Math.round(base.w * gw / 1000))),
    h: Math.max(1, Math.min(base.y + base.h - y, Math.round(base.h * gh / 1000))),
  }
}

export function zoomWindowTitle(info) {
  return clip(info?.title || info?.exe || info?.process || 'window', 60)
}