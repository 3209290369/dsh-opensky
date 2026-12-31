// Guard preflight post-approval re-verification: bound observation TTL and focused field continuity.
import { isSafePasswordKey } from '../policy.js'
import { NUMBERS_TTL } from './guard-helpers.js'

export async function recheckObservationAfterApproval(guard, step, { check, allowTitleChange }) {
  if (!guard.observation || step.action === 'open') return null
  // The panel can stay open longer than the observation TTL, and the
  // window under the pointer can change while it is up. Re-verify the
  // bound observation (identity, bounds, DPI, TTL, hit target) before
  // executing anything approved against its coordinates.
  // `open` acts on an app/path/URL, not on screenshot coordinates; the
  // approved foreground window was already checked above, so time spent
  // in the approval panel must not expire it via the screenshot TTL.
  // Clicks on the "show numbers" map keep the 20 s budget promised by
  // the badges (NUMBERS_TTL); approval-panel time counts against that
  // budget too. Screenshot-id clicks (`click id=N`) also carry
  // step.number for labels, but their item has no badge number and
  // stay bound to the normal observation TTL.
  const ttlMs = step.number != null && step.item?.number === step.number ? NUMBERS_TTL : null
  const verified = await guard.verifyObservation(guard.observation, { step, check, allowTitleChange, ttlMs })
  return verified?.fg || null
}

export async function recheckFocusAfterApproval(guard, step, { browserTyped, reviewedFocus, reviewedFocusHwnd, reviewedFocusField, focusInfo }) {
  if (!['type', 'press'].includes(step.action) || browserTyped || typeof guard.driver.focus !== 'function') return focusInfo
  // The approval panel may have moved focus within the same window.
  // Re-probe and compare against the field whose approval was requested
  // instead of letting the post-panel probe silently replace it.
  let afterFocus = null
  try { afterFocus = await guard.driver.focus() } catch { afterFocus = null }
  if (afterFocus) {
    afterFocus = guard.sanitizeFocus(afterFocus)
    guard.assertSensitiveInput(step, afterFocus)
    if (reviewedFocus) {
      const sameHwnd = reviewedFocusHwnd == null || String(afterFocus.hwnd ?? '') === String(reviewedFocusHwnd)
      const safeKey = step.action === 'press' && isSafePasswordKey(step.text || '')
      if (!sameHwnd || (!safeKey && !guard.sameFocusField(reviewedFocusField, afterFocus.field))) {
        throw Error('Paused · The focused field changed while the approval panel was open. Check the field and retry.')
      }
    }
    return afterFocus
  }
  if (reviewedFocus) {
    throw Error('Could not verify the focused field after the approval panel closed; nothing was executed. Ask for a fresh screenshot.')
  }
  return null
}