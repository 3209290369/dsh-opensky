// Map host/UIA rows into grid-space observation controls with security redaction.
import { isSensitiveControl, safeControlName } from '../policy.js'
import { toGrid, validNum } from './observation-grid.js'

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
      x: Math.max(0, Math.min(1000, a.x)),
      y: Math.max(0, Math.min(1000, a.y)),
      w: Math.max(1, br.x - tl.x),
      h: Math.max(1, br.y - tl.y),
      target: {
        window: numbered && it.window != null && String(it.window) !== '' && String(it.window) !== '0'
          ? String(it.window)
          : fg?.hwnd,
      },
      invoke: it.invoke === true && !!it.iid,
      settable: it.settable === true && !!it.iid,
      ...(it.valueEmpty === true ? { valueEmpty: true } : {}),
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