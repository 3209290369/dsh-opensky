// Guard observation item lookups: numbered snapshot adoption, id resolution, hit testing and label search.
import { mapControls } from './observation.js'
import { normalizeLabel, staleObsError } from './guard-helpers.js'

// Adopt the numbered controls that were drawn onto the latest live snapshot.
// The same items feed controlsHint(), click-by-id and click-by-label so the
// numbers on the image and the action targets cannot drift apart.
export function adoptSnapshot(rawItems, fg, { at = this.now() } = {}) {
  const items = mapControls(rawItems, fg, this.view(), true)
  const obs = this.installObservation({ fg, items, itemsAt: at, at })
  const tokened = obs.items
  this.numbered = tokened.length
    ? { at, id: obs.id, window: obs.window, title: obs.title, items: tokened.slice() }
    : null
  return obs
}

// Resolve a numbered control from the latest numbered snapshot. Any action
// that clears observation (click/press/open/...) or a newer UIA scan makes
// the old numbers fail closed instead of clicking a moved control.
export function resolveId(id, obs = this.observation) {
  const rawId = id
  const n = typeof rawId === 'number'
    ? rawId
    : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId.trim()) ? Number(rawId) : NaN)
  if (!Number.isInteger(n) || n < 1) throw Error(`Unknown control id ${id}. Use a number shown in the latest screenshot.`)
  if (!obs) throw staleObsError(`Numbered observation is stale — Unknown control id ${n}. Use a number shown in the latest screenshot.`)
  if (obs.expiresAt == null || !Number.isFinite(Number(obs.expiresAt))) {
    throw staleObsError(`Numbered observation has no valid expiry — Unknown control id ${n}. Use a number shown in the latest screenshot.`)
  }
  if (this.now() > Number(obs.expiresAt)) {
    throw staleObsError(`Numbered observation expired — Unknown control id ${n}. Use a number shown in the latest screenshot.`)
  }
  const item =
    (obs.items || []).find((it) => {
      const rawId = it.id
      const idNum = typeof rawId === 'number' ? rawId : (typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId.trim()) ? Number(rawId) : NaN)
      return idNum === n
    }) ||
    (this.numbered && this.numbered.id === obs.id ? this.numbered.items.find((it) => it.id === n) : null)
  if (!item) throw staleObsError(`Unknown control id ${n} (or it expired) — use an id/token from the latest screenshot`)
  return item
}

export function hit(x, y, obs = this.observation) {
  const items = obs?.items || []
  let best = null
  for (const it of items) {
    if (x < it.x - it.w / 2 || x > it.x + it.w / 2 || y < it.y - it.h / 2 || y > it.y + it.h / 2) continue
    if (!best || it.w * it.h < best.w * best.h) best = it
  }
  return best
}

// Like hit(), but only returns controls that can be activated directly with
// InvokePattern. Needed when a button contains an inner text element: the
// smaller text child wins hit(), which would otherwise lose the button handle.
export function hitInvokable(x, y, obs = this.observation) {
  const items = obs?.items || []
  let best = null
  for (const it of items) {
    if (!it.invoke || !it.iid) continue
    if (x < it.x - it.w / 2 || x > it.x + it.w / 2 || y < it.y - it.h / 2 || y > it.y + it.h / 2) continue
    if (!best || it.w * it.h < best.w * best.h) best = it
  }
  return best
}

export function findLabel(label, obs = this.observation, { allowOcr = true } = {}) {
  const wanted = normalizeLabel(label)
  if (!wanted) return null
  const search = (items) => {
    const exact = items.filter((it) => normalizeLabel(it.name) === wanted)
    const partial = exact.length
      ? exact
      : items.filter((it) => normalizeLabel(it.name).includes(wanted))
    if (!partial.length) return null
    // Same label often appears twice (a Button and its inner Text child).
    // Prefer a control that supports direct InvokePattern activation, then
    // the smallest area as before.
    return partial.sort((a, b) => {
      const ai = a.invoke ? 0 : 1
      const bi = b.invoke ? 0 : 1
      if (ai !== bi) return ai - bi
      return a.w * a.h - b.w * b.h
    })[0]
  }
  const hit = search(obs?.items || [])
  if (hit) return hit
  if (!allowOcr || !obs) return null
  // Fallback to OCR text lines (canvas apps / windows without UIA names).
  // Without a current observation (or when its window/title does not match),
  // a cached OCR line may belong to another foreground window; fail closed.
  // Only trust a recent OCR pass: an old cached line may point at a control
  // that has since moved or disappeared.
  const ocr = this.ocr
  const v = this.view()
  if (ocr && (!ocr.screenKey || ocr.screenKey === `${v.x},${v.y},${v.width},${v.height}`) &&
      typeof obs?.title === 'string' && typeof ocr.title === 'string' && obs.title === ocr.title &&
      Array.isArray(ocr.lines) && ocr.lines.length && this.now() - (Number(ocr.at) || 0) <= 15000) {
    // Require positive window proof from both sides. A missing window id is
    // not evidence that the cached OCR pass belongs to the current window.
    if (obs?.window && ocr.window && String(ocr.window) === String(obs.window)) return search(ocr.lines)
  }
  return null
}
