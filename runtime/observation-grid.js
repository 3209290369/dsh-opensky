// Physical-pixel / model-grid coordinate helpers for desktop captures and UIA.
export const validNum = v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v))
const clamp = n => Math.max(0, Math.min(1000, n))

export function sameSurface(a, b) {
  return !!a && !!b && ['x', 'y', 'width', 'height'].every(k => validNum(a[k]) && validNum(b[k]) && Number(a[k]) === Number(b[k]))
}

export function toGrid(view, px, py) {
  const x = (px - view.x) * 1000 / view.width
  const y = (py - view.y) * 1000 / view.height
  const outside = !(x >= 0 && x < 1000 && y >= 0 && y < 1000)
  return { x: clamp(Math.round(x)), y: clamp(Math.round(y)), clamped: outside }
}

export function fromGrid(view, x, y, pointer = false) {
  const offset = (value, size) => Math.min(size - (pointer ? 1 : 0), Math.round(clamp(value) * size / 1000))
  return { x: view.x + offset(x, view.width), y: view.y + offset(y, view.height) }
}