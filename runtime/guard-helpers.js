// Lightweight helpers shared by guard.js and the runtime/guard-*.js method
// modules. Keeps observation signatures, label normalization and batch
// reflection constants in one small file instead of the top of a 2,000-line
// class module.

const CHANGED_PIXELS = 3
export const NUMBERS_TTL = 20000
const MAP_TTL = 5000
const TREE_TTL = 4000
const OCR_TTL = 2500
// Observation freshness budget. Slow model routes can take 30-40 s before the
// first action of a round arrives (measured 37.2 s on the deep route), so the
// default must outlast a slow model round; real safety comes from the live
// foreground/pid/class/rect/DPI re-check in verifyObservation.
const DEFAULT_OBS_TTL = 45000
const RECT_TOLERANCE = 2

export function configuredObsTtl(value) {
  const raw = value ?? process.env.DSH_OPENSKY_OBS_TTL_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 500 && n <= 60000 ? Math.round(n) : DEFAULT_OBS_TTL
}

// ---- lightweight batch reflection helpers --------------------------------
// Failure detection runs once per batch (not once per step) to keep the live
// loop fast: an in-memory before mark, a fresh foreground/focus/UIA summary
// after the batch, and a structured verdict for the next model round.
const REFLECT_WINDOW_MS = 30000
const DIALOG_OK = ['确定', '保存', '不保存', 'ok', 'yes', 'save', "don't save", 'don’t save', 'discard']
const DIALOG_CANCEL = ['取消', '放弃', 'cancel', '否', 'no']
const DIALOG_WORDS = /(?:是否.{0,16}(?:保存|删除|退出|覆盖|替换)|确认.{0,8}(?:退出|删除|保存)|用户账户控制|另存为|save changes|are you sure|confirm (?:delete|exit|save)|user account control|discard changes|unsaved changes|dialog|对话框|提示|警告|错误)/i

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

export {
  CHANGED_PIXELS,
  MAP_TTL,
  TREE_TTL,
  OCR_TTL,
  DEFAULT_OBS_TTL,
  RECT_TOLERANCE,
  REFLECT_WINDOW_MS,
  DIALOG_OK,
  DIALOG_CANCEL,
  DIALOG_WORDS,
  hashText,
  sameArray,
  sameFocus,
  foregroundOf,
  sigOfControls,
  sameRect,
  staleObsError,
  windowSignature,
}