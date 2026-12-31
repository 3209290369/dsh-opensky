// zoom and zoomTo step validation: point/region normalization, rounding clamps and target requirements.
export function validateZoom(s, at, x, y, w, h) {
  if (s.rect || (s.hwnd && s.x == null && s.y == null)) return
  let zx = x, zy = y, zw = w, zh = h
  const hasPoint = Number.isFinite(zx) && Number.isFinite(zy)
  if (zw == null && zh == null) {
    if (!hasPoint) throw Error(`Invalid zoom at ${at}: provide a region x,y,w,h or a center point x,y`)
    zw = 420; zh = 320
    zx = Math.max(0, Math.min(1000 - zw, zx - zw / 2))
    zy = Math.max(0, Math.min(1000 - zh, zy - zh / 2))
  } else {
    if (zx == null) zx = 0
    if (zy == null) zy = 0
  }
  if (![zx, zy].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
    throw Error(`Invalid zoom position at ${at}`)
  if (![zw, zh].every((n) => Number.isFinite(n) && n > 0) || zx + zw > 1000 || zy + zh > 1000)
    throw Error(`Invalid zoom region at ${at}: x,y,w,h must fit inside the 0–1000 grid`)
  s.x = Math.round(zx); s.y = Math.round(zy); s.w = Math.round(zw); s.h = Math.round(zh)
  // Rounding .5 upwards can push the rounded region one grid unit past 1000.
  if (s.x + s.w > 1000) s.w = 1000 - s.x
  if (s.y + s.h > 1000) s.h = 1000 - s.y
  if (s.w <= 0 || s.h <= 0) throw Error(`Invalid zoom region at ${at}: region is too small`)
}

export function validateZoomTo(s, at) {
  const hasLabel = typeof s.text === 'string' && s.text.trim().length > 0
  const hasId = Number.isInteger(s.id) && s.id >= 1 && s.id <= 60
  if (!hasLabel && !hasId) throw Error(`Invalid zoomTo at ${at}: provide "text" (control name) or "id" (numbered control)`)
  if (s.hwnd !== undefined || s.rect !== undefined) throw Error(`Invalid zoomTo at ${at}: "hwnd"/"rect" is only for zoom previews`)
}
