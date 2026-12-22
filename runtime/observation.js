// Single physical-pixel / model-grid boundary for desktop captures and UIA.
import { isSensitiveControl, safeControlName } from '../policy.js'

const validNum = v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v))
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

// Redact sensitive/password fields before they reach the model or observation
// cache. The host also marks IsPassword, but we enforce it again here so older
// helpers / test drivers cannot leak a raw Name or allow type into the field.
function itemSecurityFields(it) {
  const sensitive = isSensitiveControl(it)
  if (!sensitive) return { name: String(it?.name ?? '').slice(0, 96), sensitive: false }
  return { name: safeControlName(it), sensitive: true, isPassword: true }
}

// Only the numbered host scan may supply cross-window targets or badge IDs.
export function mapControls(rawItems, fg, view, numbered = false) {
  const items = []
  const used = new Set()
  for (const it of Array.isArray(rawItems) ? rawItems : []) {
    if (!it || typeof it !== 'object') continue
    // A malformed UIA row must not collapse to (0,0) and become a clickable
    // token at the top-left corner of the screen.
    if (![it.x, it.y, it.w, it.h].every(validNum)) continue
    const x0 = Number(it.x)
    const y0 = Number(it.y)
    const w0 = Number(it.w)
    const h0 = Number(it.h)
    if (w0 <= 0 || h0 <= 0) continue
    const a = toGrid(view, x0 + w0 / 2, y0 + h0 / 2)
    if (a.clamped) continue
    const tl = toGrid(view, x0, y0)
    const br = toGrid(view, x0 + w0, y0 + h0)
    // Host rows carry integer ids. Reject booleans, empty strings and padded
    // strings like " 1 " outright so malformed rows cannot steal a real id.
    const rawId = numbered ? it.id : null
    const idNum = typeof rawId === 'number'
      ? rawId
      : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN)
    const id = Number.isSafeInteger(idNum) && idNum > 0 ? idNum : null
    if (id != null) {
      if (used.has(id)) continue
      used.add(id)
    }
    const sec = itemSecurityFields(it)
    items.push({
      id,
      name: sec.name,
      role: it.role,
      ...(it.automationId && !sec.sensitive ? { automationId: String(it.automationId).slice(0, 96) } : {}),
      focused: it.focused === true,
      x: Math.max(0, Math.min(1000, Math.round(tl.x + Math.max(1, br.x - tl.x) / 2))),
      y: Math.max(0, Math.min(1000, Math.round(tl.y + Math.max(1, br.y - tl.y) / 2))),
      w: Math.max(1, br.x - tl.x),
      h: Math.max(1, br.y - tl.y),
      target: {
        window: numbered && it.window != null && String(it.window) !== '' && String(it.window) !== '0'
          ? String(it.window)
          : fg?.hwnd,
      },
      invoke: it.invoke === true && !!it.iid,
      settable: it.settable === true && !!it.iid,
      sensitive: sec.sensitive,
      ...(sec.isPassword ? { isPassword: true } : {}),
      iid: it.iid ? String(it.iid) : null,
      source: it.source || 'uia',
    })
  }
  // Assign missing ids the lowest unused positive numbers; this also covers
  // mixed lists where the host numbered some items but left others without
  // an id (otherwise those items could never be clicked by number).
  let nextId = 1
  for (const it of items) {
    if (it.id != null) continue
    while (used.has(nextId)) nextId++
    it.id = nextId
    used.add(nextId)
    nextId++
  }
  return items
}

function matchesCapture(fg, obs) {
  if (!fg) return true
  if (fg.hwnd != null && obs.window != null && String(fg.hwnd) !== String(obs.window)) return false
  for (const key of ['pid', 'process', 'title', 'dpi']) {
    if (fg[key] != null && obs[key] != null && String(fg[key]) !== String(obs[key])) return false
  }
  return !fg.rect || !obs.rect || (fg.rect.length === obs.rect.length &&
    fg.rect.every((v, i) => Number(v) === Number(obs.rect[i])))
}

// The host can report zero controls. That is a valid observation, not a
// reason to issue a second UIA query after the foreground may have changed.
export async function bindCapture(guard, rows, fg, meta, signal) {
  if (!guard) return null
  const previous = guard.observation
  const clear = () => {
    guard.observation = null
    guard.numbered = null
    guard.numbers = null
  }
  clear()
  let obs
  if (Array.isArray(rows) && guard.adoptSnapshot) {
    try { obs = guard.adoptSnapshot(rows, fg) } catch { clear() }
  }
  if (!obs && guard.refreshItems) {
    signal?.throwIfAborted()
    try { obs = await guard.refreshItems({ newObservation: true, force: true }) } catch { clear() }
  }
  signal?.throwIfAborted()
  if (!obs?.id || obs === previous || !matchesCapture(fg, obs)) {
    clear()
    return null
  }
  guard.attachSnapshot?.(obs.id, meta)
  return obs
}
