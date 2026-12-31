// Recorded rich workflow replay step action dispatch and post-step expectations.
import { findRichItem } from './workflow-replay-helpers.js'
import { createReplayActionWindow } from './workflow-replay-actions-window.js'
import { createReplayInputActions } from './workflow-replay-actions-input.js'
import { createReplayPointerActions } from './workflow-replay-actions-pointer.js'

const CLICK_ACTIONS = new Set(['click', 'double_click', 'right_click'])

export function createReplayActions({
  guard, state, exec, logDeviation, runWait, resolveClickTarget,
  verifyResolvedTargetWindow, sameWindowSafe, ensureRecordedWindow,
}) {
  const { confirmWindow, ensureStepWindow, prepareStepWindow } = createReplayActionWindow({
    guard, state, sameWindowSafe, ensureRecordedWindow,
  })
  const { runTypeOrPress, runSetValue } = createReplayInputActions({
    guard, state, exec, logDeviation, resolveClickTarget, verifyResolvedTargetWindow,
    sameWindowSafe, ensureRecordedWindow, confirmWindow, ensureStepWindow,
  })
  const { runClick, runScroll, runDrag } = createReplayPointerActions({
    exec, logDeviation, runWait, resolveClickTarget, verifyResolvedTargetWindow, ensureStepWindow,
  })
  const runAction = async (i, step) => {
    if (step.action === 'open') {
      await exec({ action: 'open', text: step.text, effect: step.effect || 'none' })
      state.expectedWindow = undefined
      return true
    }
    await prepareStepWindow(step)
    if (step.action === 'type' || step.action === 'press') {
      await runTypeOrPress(i, step)
      return true
    }
    if (step.action === 'setValue') {
      await runSetValue(i, step)
      return true
    }
    if (CLICK_ACTIONS.has(step.action)) {
      await runClick(i, step)
      return true
    }
    if (step.action === 'scroll') {
      await runScroll(step)
      return true
    }
    if (step.action === 'drag') {
      await runDrag(step)
      return true
    }
    logDeviation(i, step, 'UnsupportedAction', `action "${step.action}" is not supported in recorded workflows`)
    return false
  }
  const verifyExpectation = async (i, step) => {
    // Post-step expectation: wait for the recorded control/text/title (or for
    // the screen to settle). On timeout degrade to OCR/text + visual fallback
    // and record the deviation; never silently claim the step matched.
    const exp = step.expect && typeof step.expect === 'object' ? step.expect : null
    if (!exp || !Object.keys(exp).length) return
    const wanted = exp.text ? { ...exp, ocr: exp.ocr !== false } : { ...exp }
    const timeout = exp.stable ? 2200 : 3000
    const post = await runWait(wanted, timeout, exp.change ? step : null)
    if (!post.ok) {
      let ocrFallback = false
      if (wanted.text) {
        const ocrItem = await findRichItem(guard, { name: wanted.text, role: wanted.role }, { allowOcr: true })
        ocrFallback = !!ocrItem
      }
      logDeviation(
        i,
        step,
        ocrFallback ? 'ExpectOcrFallback' : 'ExpectMissedVisualFallback',
        `${ocrFallback ? 'OCR text found after waitFor timeout' : 'expected condition not observed; degraded to visual verification'}: ${JSON.stringify(wanted)}`,
      )
    }
  }
  return { runAction, verifyExpectation }
}