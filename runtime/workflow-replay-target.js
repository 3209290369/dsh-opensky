// Wait and target-resolution helpers for recorded rich workflow replay.
import { findRichItem, waitFailed } from './workflow-replay-helpers.js'

export function createReplayTargetResolver({ guard, state, exec, logDeviation, sameWindowSafe, ensureRecordedWindow }) {
  const runWait = async (expect, timeoutMs = 3000, extra = null) => {
    try {
      const step = { action: 'waitFor', expect, timeoutMs, intervalMs: 150, effect: 'none' }
      if (extra && [extra.x, extra.y, extra.w, extra.h].every((v) => v != null && v !== '' && Number.isFinite(Number(v)))) {
        step.x = extra.x; step.y = extra.y; step.w = extra.w; step.h = extra.h
      }
      const out = await exec(step)
      return { ok: !waitFailed(out), out }
    } catch (e) {
      if (/took control|Paused|aborted|cancel/i.test(String(e?.message || ''))) throw e
      return { ok: false, error: e }
    }
  }
  const isOcrItem = (item) => item && (item.role === 'ocr-text' || item.source === 'ocr')
  const resolveClickTarget = async (index, step) => {
    const selector = step.selector
    // Recorded browser DOM controls are resolved DOM-first so an identically
    // named browser chrome / UIA control cannot shadow the real page element.
    // The engine re-resolves by text through CDP and falls back to UIA/OCR only
    // when the browser lane is unavailable.
    if (selector?.source === 'cdp' && selector.name) {
      return { browserText: selector.name, browserRole: selector.role || '' }
    }
    // One UIA map; only fall through to OCR when UIA did not resolve the
    // selector (avoids paying for a second UIA scan on OCR-only windows).
    const item = await findRichItem(guard, selector, { allowOcr: true })
    if (item) {
      if (isOcrItem(item)) {
        logDeviation(index, step, 'OcrFallback', `UIA miss; OCR located "${selector?.name || item.name}"`)
      }
      return { item }
    }
    if (step.coords && Number.isFinite(Number(step.coords.x)) && Number.isFinite(Number(step.coords.y))) {
      // A pure coordinate click recorded without any control selector uses
      // coords as its primary target — that is not a fallback deviation.
      if (selector?.name) {
        logDeviation(index, step, 'VisualCoordinateFallback', `UIA/OCR miss; using recorded coordinates (${step.coords.x},${step.coords.y})`)
      }
      return { x: Number(step.coords.x), y: Number(step.coords.y) }
    }
    return null
  }
  // Verify the window of a resolved click/setValue target. OCR fallback
  // refreshes OCR against the live foreground window but leaves
  // guard.observation from the earlier UIA scan, so OCR targets must be
  // checked against the OCR window instead of the stale UIA snapshot.
  const verifyResolvedTargetWindow = async (step, item) => {
    const targetWindow = item.target?.window ?? (isOcrItem(item) ? guard?.ocr?.window : null)
    const obsForWindow = isOcrItem(item)
      ? { window: targetWindow, title: guard?.ocr?.title || '' }
      : guard?.observation
    sameWindowSafe(obsForWindow, step)
    // If OCR did not carry a title (e.g. older/minimal OCR sources), let
    // ensureRecordedWindow obtain a fresh observation to verify the title.
    // Never borrow the title of a stale UIA observation here.
    await ensureRecordedWindow(step, obsForWindow?.title ? obsForWindow : null)
    state.expectedWindow = state.expectedWindow ?? targetWindow ?? guard?.observation?.window
  }
  return { runWait, resolveClickTarget, verifyResolvedTargetWindow }
}