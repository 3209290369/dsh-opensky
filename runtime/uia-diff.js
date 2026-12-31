// UIA delta hints: after the first full control list for a window, send only
// added / changed / removed controls to the model. Any identity, geometry,
// OCR or cache invalidation falls back to the full list.
const states = new WeakMap()
const MAX_ROWS = 30
const FULL_CHARS = 1100
const MAX_DIFF_ROWS = 12
const TOKEN_END = /\s*\{e\d+_\d+\}$/

function keyOf(win) {
  const hwnd = String(win?.hwnd ?? '').trim()
  return /^[1-9]\d*$/.test(hwnd) ? hwnd : ''
}

function numberOrNull(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function listOf(value, size = 4) {
  if (!Array.isArray(value) || value.length < size) return null
  return value.slice(0, size).map(numberOrNull)
}

function sameList(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((v, i) => Object.is(v, b[i]))
}

function viewOf(guard) {
  try {
    if (typeof guard?.view !== 'function') return null
    const view = guard.view()
    if (!view) return null
    return listOf([view.x, view.y, view.width, view.height])
  } catch {
    return null
  }
}

function identityOf(guard, fg) {
  return {
    hwnd: keyOf(fg),
    pid: numberOrNull(fg?.pid),
    process: String(fg?.process ?? ''),
    title: String(fg?.title ?? ''),
    rect: listOf(fg?.rect),
    dpi: numberOrNull(fg?.dpi),
    view: viewOf(guard),
  }
}

function sameIdentity(a, b) {
  if (!a || !b || !a.hwnd) return false
  return a.hwnd === b.hwnd && a.pid === b.pid && a.process === b.process &&
    a.title === b.title && a.dpi === b.dpi &&
    sameList(a.rect, b.rect) && sameList(a.view, b.view)
}

function focusLineOf(text) {
  const at = text.lastIndexOf(' | FOCUS: ')
  return at >= 0 ? text.slice(at + 3) : ''
}

// Mirror formatControls()' row filter and dedupe, formatting each surviving
// item on its own so sensitive-field redaction stays in one implementation.
function buildRows(runner, items) {
  const rows = []
  if (!Array.isArray(items) || !items.length) return rows
  const seen = new Set()
  let chars = 0
  for (const it of items) {
    const id = Number(it?.id)
    if (!Number.isInteger(id) || id < 1) continue
    const rawName = String(it?.name ?? '').replace(/\s+/g, ' ').trim()
    if (!rawName || rawName.length > 48) continue
    const w = Number(it?.w) || 0
    const h = Number(it?.h) || 0
    if (w < 3 || h < 3 || w * h > 800000) continue
    const x = Math.round(Number(it?.x) || 0)
    const y = Math.round(Number(it?.y) || 0)
    const key = `${rawName.toLowerCase()}@${Math.round(x / 15)},${Math.round(y / 15)}`
    if (seen.has(key)) continue
    seen.add(key)
    const raw = runner.formatControls([it], 1, 500)
    const cut = raw.indexOf(' | FOCUS: ')
    const body = cut >= 0 ? raw.slice(0, cut) : raw
    if (!body) continue
    const add = (rows.length ? 2 : 0) + body.length
    if (chars + add > FULL_CHARS) break
    chars += add
    rows.push({ id, body, sig: body.replace(TOKEN_END, '') })
    if (rows.length >= MAX_ROWS) break
  }
  return rows
}

function diffRows(prevRows, currRows) {
  const prevById = new Map(prevRows.map((row) => [row.id, row]))
  const currById = new Map(currRows.map((row) => [row.id, row]))
  const added = []
  const changed = []
  const removed = []
  for (const row of currRows) {
    const prev = prevById.get(row.id)
    if (!prev) added.push(row)
    else if (prev.sig !== row.sig) changed.push(row)
  }
  for (const row of prevRows) if (!currById.has(row.id)) removed.push(row)
  return { added, changed, removed }
}

function deltaText(prevRows, currRows, focus, aliveIds) {
  const diff = diffRows(prevRows, currRows)
  const added = diff.added
  const changed = diff.changed
  const removed = diff.removed.filter((row) => !aliveIds.has(row.id))
  const total = added.length + changed.length + removed.length
  const unchanged = currRows.length - added.length - changed.length
  const tail = `${unchanged} unchanged (same IDs as screenshot badges; click by ID or text)`
  if (!currRows.length) {
    if (!removed.length) return ''
    const text = `UIA delta (- removed): no named controls remain (${removed.length} removed)`
    return focus ? `${text} | ${focus}` : text
  }
  if (!total) {
    const text = `UIA unchanged: ${currRows.length} controls (same IDs as screenshot badges; click by ID or text)`
    return focus ? `${text} | ${focus}` : text
  }
  if (total > MAX_DIFF_ROWS) return null
  const parts = [
    ...added.map((row) => `+ ${row.body}`),
    ...changed.map((row) => `~ ${row.body}`),
    ...removed.map((row) => `- ${row.body}`),
  ]
  const text = `UIA delta (+ added, ~ changed, - removed): ${parts.join('; ')} | ${tail}`
  const withFocus = focus ? `${text} | ${focus}` : text
  return withFocus.length <= FULL_CHARS ? withFocus : null
}

// Return the controls line for this snapshot. `items` must be the mapped
// observation items from adoptSnapshot/refreshItems (they carry stable IDs).
export function uiaControlsFor(runner, guard, fg, items) {
  if (typeof runner?.formatControls !== 'function') return ''
  const base = runner.formatControls(items, MAX_ROWS, FULL_CHARS)
  const full = typeof runner.withOcrHint === 'function' ? runner.withOcrHint(base, items.length, guard) : base
  if (!guard || typeof guard !== 'object') return full
  const hwnd = keyOf(fg)
  if (!hwnd) return full
  const ident = identityOf(guard, fg)
  const rows = buildRows(runner, items)
  const aliveIds = new Set((Array.isArray(items) ? items : []).map((it) => Number(it?.id)).filter((id) => Number.isInteger(id) && id > 0))
  const focus = focusLineOf(base)
  const prev = states.get(guard) || null
  const cached = guard.windowSnaps?.get?.(hwnd)
  let output = full
  if (cached && prev && !prev.hadOcr && !guard.ocr && sameIdentity(prev.ident, ident)) {
    const delta = deltaText(prev.rows, rows, focus, aliveIds)
    if (delta != null) output = delta
  }
  states.set(guard, { ident, rows, hadOcr: !!guard.ocr })
  return output
}