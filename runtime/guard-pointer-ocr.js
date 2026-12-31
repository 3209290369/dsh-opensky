// Guard OCR cache: refresh from the driver OCR provider and query the recent hint.
import { OCR_TTL, normalizeLabel } from './guard-helpers.js'

// Windows built-in OCR fallback for windows whose accessibility tree is
// sparse (canvas / game / remote-desktop style UIs). Lines become clickable
// "items" on the same 0–1000 grid as UIA controls.
export async function refreshOcr({ force = false } = {}) {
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

// Cached OCR result for the current window, if it was produced recently
// (e.g. by an explicit ocr action in the last batch).
export function ocrHint({ maxAge = 15000 } = {}) {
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
