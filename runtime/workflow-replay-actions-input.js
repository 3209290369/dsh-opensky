// Keyboard and value input step handlers for recorded rich workflow replay.
import { validate } from '../commands.js'
import { isSensitiveControl } from '../policy.js'
import { findRichItem } from './workflow-replay-helpers.js'

export function createReplayInputActions({
  guard, state, exec, logDeviation, resolveClickTarget, verifyResolvedTargetWindow,
  sameWindowSafe, ensureRecordedWindow, confirmWindow, ensureStepWindow,
}) {
  const runTypeOrPress = async (i, step) => {
    const actionStep = { action: step.action, text: step.text, effect: step.effect || 'none' }
    if (step.action === 'type' && step.selector?.source === 'cdp' && step.selector.name) {
      // Recorded DOM input fields have a browser selector but no UIA ref.
      // Re-resolve the field by name on replay instead of typing into
      // whatever happens to have focus.
      actionStep.browserText = step.selector.name
      if (step.selector.role) actionStep.browserRole = step.selector.role
    } else if (step.action === 'type' && step.selector?.name) {
      // UIA type steps carry the focused control's selector when it was
      // recorded. Re-resolve it before typing: if the field vanished or is
      // sensitive, stop; if focus drifted, click the recorded control first
      // so keystrokes cannot land in a different field of the same window.
      const target = await findRichItem(guard, step.selector, { allowOcr: false })
      if (!target) {
        logDeviation(i, step, 'StepFailed', 'recorded type target not found by UIA')
        throw Error(`Step ${i + 1}: control "${step.selector.name}" not found for type; refusing to type into an unverified field.`)
      }
      if (target.sensitive || target.isPassword || isSensitiveControl(target)) {
        logDeviation(i, step, 'StepFailed', 'recorded type target is a sensitive field')
        const err = Error(`Step ${i + 1}: refusing to type into sensitive field "${step.selector.name}".`)
        err.code = 'SENSITIVE_FIELD_REFUSED'
        throw err
      }
      await verifyResolvedTargetWindow(step, target)
      if (target.focused !== true) {
        logDeviation(i, step, 'TypeTargetRefocused', `type target "${step.selector.name}" was not focused; clicking it first`)
        await exec({ action: 'click', x: target.x, y: target.y, effect: 'none', item: target, text: target.name })
      }
    } else if (step.action === 'type') {
      // Keep schema validation errors first (e.g. overlong text) before the
      // fail-closed selector check.
      validate([actionStep], { allowInternalItem: true })
      // Legacy/hand-written type steps without a selector cannot prove which
      // field has focus; typing would send keystrokes to whatever app or
      // field currently owns focus. Fail closed and require re-recording.
      logDeviation(i, step, 'StepFailed', 'type step has no recorded selector')
      throw Error(`Step ${i + 1}: refusing to type into an unverified field because this type step has no recorded selector. Re-record the workflow so the field selector is saved.`)
    }
    if (step.action === 'press') {
      if (Number(step.repeat) > 1) actionStep.repeat = Math.min(20, Math.round(Number(step.repeat)))
      if (Number(step.hold) > 0) actionStep.hold = Math.min(2000, Math.round(Number(step.hold)))
    }
    await exec(actionStep)
  }
  const runSetValue = async (i, step) => {
    const value = step.text == null ? '' : String(step.text)
    // A recorded browser DOM field must stay on the DOM/CDP lane; a
    // same-named settable UIA control elsewhere in the browser chrome must
    // not intercept the write.
    const found = step.selector?.source === 'cdp'
      ? null
      : await findRichItem(guard, step.selector, { allowOcr: false })
    if (found && found.settable && found.iid) {
      // findRichItem scans fresh; verify that scan still belongs to the
      // workflow's expected window before writing through UIA. When no window
      // has been adopted yet (first step), adopt/verify the recorded window
      // from this fresh observation instead of skipping the check.
      if (state.expectedWindow !== undefined) sameWindowSafe(guard?.observation, step)
      else await ensureRecordedWindow(step, guard?.observation)
      await exec({ action: 'setValue', item: found, text: value, effect: step.effect || 'none' })
      return
    }
    const target = await resolveClickTarget(i, step)
    logDeviation(
      i, step,
      target?.browserText ? 'SetValueBrowserField' : 'SetValueFallbackClickType',
      target?.browserText ? 'using DOM field input via CDP' : 'background setValue unavailable; using click + type',
    )
    if (!target) {
      logDeviation(i, step, 'StepFailed', 'control not found by UIA, OCR or recorded coordinates')
      throw Error(`Step ${i + 1}: control "${step.selector?.name || ''}" not found for setValue fallback.`)
    }
    if (target.item) {
      await verifyResolvedTargetWindow(step, target.item)
      await exec({ action: 'click', x: target.item.x, y: target.item.y, effect: 'none', item: target.item, text: target.item.name })
    } else if (target.browserText) {
      await ensureStepWindow(step)
      try {
        await exec({
          action: 'type', text: value, effect: step.effect || 'none',
          browserText: target.browserText,
          ...(target.browserRole ? { browserRole: target.browserRole } : {}),
        })
      } catch (e) {
        logDeviation(i, step, 'StepFailed', e?.message || String(e))
        throw e
      }
    } else {
      await ensureStepWindow(step)
      await exec({ action: 'click', x: target.x, y: target.y, effect: 'none' })
    }
    // The click may have opened or focused a different window; re-verify
    // before sending the fallback text so input cannot land elsewhere.
    // Browser DOM targets already typed directly through CDP above, so the
    // OS keyboard fallback must not run a second time on top of them.
    if (!target.browserText) {
      if (state.expectedWindow) await confirmWindow(step)
      if (value === '') {
        // setValue with empty text clears the field; type '' is a no-op, so
        // select all and delete through the keyboard after focusing it.
        await exec({ action: 'press', text: 'ctrl+a', effect: 'none' })
        await exec({ action: 'press', text: 'delete', effect: 'none' })
      } else {
        await exec({ action: 'type', text: value, effect: step.effect || 'none' })
      }
    }
  }
  return { runTypeOrPress, runSetValue }
}