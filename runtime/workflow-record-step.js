// Workflow recording action payload normalization (click/type/press/open/scroll/drag).
import { CLICK_ACTIONS } from './workflow-record-match.js'

export function applyRecordedAction(rec, action, step, item, rawItem, selector, markSkipped, skippedWasLive) {
  if (CLICK_ACTIONS.has(action)) {
    // Resolved item clicks (numbered id / token / text) carry their center
    // on the item rather than on step.x/y. Persist it so unnamed controls
    // are still recordable and named controls keep a coordinate fallback.
    const sourceItem = item || rawItem
    const cx = step.x != null ? step.x : sourceItem?.x
    const cy = step.y != null ? step.y : sourceItem?.y
    if (Number.isFinite(Number(cx)) && Number.isFinite(Number(cy))) {
      rec.coords = { x: Math.round(Number(cx)), y: Math.round(Number(cy)) }
    }
    if (!selector && !rec.coords) {
      // If this unrecordable click actually ran, its UI effect is still
      // present in afterObs and must not be turned into an expectation for
      // the previous recorded step.
      if (skippedWasLive) markSkipped()
      return false
    }
  } else if (action === 'type' || action === 'setValue') {
    // Empty text is valid for setValue (clears the field) but not for type.
    if (typeof step.text !== 'string' || (action === 'type' && !step.text.length)) return false
    if (action === 'setValue') {
      // Keep non-sensitive target coordinates so replay can still fall back
      // to click + type when the control disappears from the UIA/OCR tree.
      const sx = step.x != null ? step.x : item?.x
      const sy = step.y != null ? step.y : item?.y
      if (Number.isFinite(Number(sx)) && Number.isFinite(Number(sy))) {
        rec.coords = { x: Math.round(Number(sx)), y: Math.round(Number(sy)) }
      }
    }
    // setValue writes through an explicit target control. If the target
    // could not be resolved to a non-sensitive selector/coordinate (e.g.
    // the trace item was missing and both snapshots only held a filtered
    // password field), do not persist the text into the workflow draft:
    // replay could not target it and the value might be sensitive.
    if (action === 'setValue' && !selector && !rec.coords) { markSkipped(); return false }
    rec.text = step.text.slice(0, 5000)
  } else if (action === 'press') {
    if (typeof step.text !== 'string' || !step.text.trim()) return false
    rec.text = step.text.trim().slice(0, 80)
    if (Number(step.repeat) > 1) rec.repeat = Math.min(20, Math.round(Number(step.repeat)))
    if (Number(step.hold) > 0) rec.hold = Math.min(2000, Math.round(Number(step.hold)))
  } else if (action === 'open') {
    if (typeof step.text !== 'string' || !step.text.trim()) return false
    rec.text = step.text.trim().slice(0, 500)
  } else if (action === 'scroll') {
    rec.dy = Number.isFinite(Number(step.dy)) ? Math.round(Number(step.dy)) : 600
    // `Number(null)` is 0, so check for null/undefined explicitly: an
    // explicit-null coordinate must not turn into "scroll at top-left".
    if (step.x != null && step.y != null && Number.isFinite(Number(step.x)) && Number.isFinite(Number(step.y))) {
      rec.coords = { x: Math.round(Number(step.x)), y: Math.round(Number(step.y)) }
    }
  } else if (action === 'drag') {
    if (![step.x, step.y, step.w, step.h].every((v) => Number.isFinite(Number(v)))) {
      if (skippedWasLive) markSkipped()
      return false
    }
    rec.x = Math.round(Number(step.x))
    rec.y = Math.round(Number(step.y))
    rec.w = Math.round(Number(step.w))
    rec.h = Math.round(Number(step.h))
  }
  return true
}
