// Window action validation: list_windows has no required fields; window_control
// needs a target (text or hwnd), a supported op and a pixel rect for move.
const WINDOW_OPS = ['activate', 'minimize', 'maximize', 'restore', 'move', 'close']

export function validateWindowStep(s, at, action) {
  if (action === 'list_windows') return
  const op = typeof s.op === 'string' ? s.op.trim().toLowerCase() : ''
  if (!WINDOW_OPS.includes(op)) {
    throw Error(`Invalid op at ${at}: window_control requires "op" one of ${WINDOW_OPS.join(', ')}`)
  }
  s.op = op
  if (s.hwnd !== undefined) {
    const raw = typeof s.hwnd === 'number' ? String(s.hwnd) : (typeof s.hwnd === 'string' ? s.hwnd.trim() : '')
    if (!/^[1-9]\d{0,18}$/.test(raw)) {
      throw Error(`Invalid hwnd at ${at}: expected a positive decimal window handle from list_windows`)
    }
    s.hwnd = raw
  }
  const hasText = typeof s.text === 'string' && s.text.trim().length > 0
  if (!hasText && !s.hwnd) {
    throw Error(`Invalid target at ${at}: window_control needs "text" (window title/app name or "current") or "hwnd"`)
  }
  if (hasText) s.text = s.text.trim()
  if (op === 'move') {
    const raw = s.rect
    const vals = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' ? [raw.x, raw.y, raw.w ?? raw.width, raw.h ?? raw.height] : null)
    if (!vals || vals.length !== 4) {
      throw Error(`Invalid rect at ${at}: window_control move requires "rect": {"x":...,"y":...,"w":...,"h":...} in screen pixels`)
    }
    const nums = vals.map(Number)
    if (!nums.every((n) => Number.isFinite(n))) throw Error(`Invalid rect at ${at}: rect values must be finite numbers`)
    if (nums[0] < -30000 || nums[0] > 30000 || nums[1] < -30000 || nums[1] > 30000) {
      throw Error(`Invalid rect at ${at}: rect x/y out of range`)
    }
    if (nums[2] < 1 || nums[2] > 10000 || nums[3] < 1 || nums[3] > 10000) {
      throw Error(`Invalid rect at ${at}: rect width/height must be 1–10000 pixels`)
    }
    s.rect = { x: Math.round(nums[0]), y: Math.round(nums[1]), w: Math.round(nums[2]), h: Math.round(nums[3]) }
  } else if (s.rect !== undefined) {
    throw Error(`Invalid rect at ${at}: "rect" is only valid for window_control op "move"`)
  }
}