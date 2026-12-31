// Window target normalization for step.window bindings.
// Normalize a step's optional "window" target into {hwnd?, pid?, title?}.
// Accepts {hwnd,pid,title}, a numeric hwnd (number/string) or a title string.
export function normalizeWindowTarget(value, at = 'window') {
  const fail = (msg) => { throw Error(`Invalid window at ${at}: ${msg}`) }
  // Windows HWND must fit a signed 64-bit integer (the host parses it with Int64.Parse).
  const MAX_HWND = 9223372036854775807n
  const validHwnd = (raw) => {
    const s = String(raw).trim()
    if (!/^[1-9]\d*$/.test(s)) return null
    try {
      const n = BigInt(s)
      if (n <= 0n || n > MAX_HWND) return null
    } catch { return null }
    return s
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) fail('hwnd must be a positive integer')
    const h = validHwnd(value)
    if (!h) fail('hwnd is out of range')
    return { hwnd: h }
  }
  if (typeof value === 'string') {
    const t = value.trim()
    if (!t) fail('expected a non-empty title, hwnd or {hwnd,pid,title} object')
    if (/^\d+$/.test(t)) {
      const h = validHwnd(t)
      if (!h) fail('hwnd must be a positive 64-bit integer without leading zeros')
      return { hwnd: h }
    }
    if (t.length > 200) fail('title is too long')
    return { title: t }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected {hwnd,pid,title}, a hwnd or a window title')
  const out = {}
  if (value.hwnd !== undefined && value.hwnd !== null && String(value.hwnd).trim() !== '') {
    const h = validHwnd(value.hwnd)
    if (!h) fail('hwnd must be a positive 64-bit integer without leading zeros')
    out.hwnd = h
  }
  if (value.pid !== undefined && value.pid !== null) {
    const rawPid = value.pid
    const pid = typeof rawPid === 'number'
      ? rawPid
      : (typeof rawPid === 'string' && /^[1-9]\d*$/.test(rawPid.trim()) ? Number(rawPid) : NaN)
    if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647) fail('pid must be a positive integer')
    out.pid = pid
  }
  if (value.title !== undefined && value.title !== null) {
    if (typeof value.title !== 'string') fail('title must be a string')
    const t = value.title.trim()
    if (!t) fail('title must not be empty')
    if (t.length > 200) fail('title is too long')
    out.title = t
  }
  if (!out.hwnd && !out.pid && !out.title) fail('provide at least one of hwnd, pid or title')
  return out
}
