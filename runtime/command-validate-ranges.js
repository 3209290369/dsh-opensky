// Numeric range validation for repeat/hold, drag, positions and regions.
export function validateStepRanges(s, a, x, y, w, h) {
  if (s.repeat !== undefined && (a !== 'press' || !Number.isInteger(s.repeat) || s.repeat < 1 || s.repeat > 20))
    throw Error('Invalid repeat')
  if (s.hold !== undefined && (a !== 'press' || !Number.isFinite(s.hold) || s.hold < 0 || s.hold > 2000))
    throw Error('Invalid hold')
  if (a === 'drag' && ((!Number.isFinite(x) || !Number.isFinite(y)) || (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || w > 1000 || h < 0 || h > 1000)))
    throw Error('Invalid drag target')
  if (['move', 'label', 'line', 'box', 'copy_region'].includes(a) || x != null || y != null) {
    if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)) throw Error('Invalid position')
  }
  if (
    ['box', 'line', 'copy_region'].includes(a) &&
    (![w, h].every((n) => Number.isFinite(n) && n > 0) || x + w > 1000 || y + h > 1000)
  )
    throw Error('Invalid region')
}
