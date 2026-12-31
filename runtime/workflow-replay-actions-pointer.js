// Pointer action handlers for recorded rich workflow replay.
export function createReplayPointerActions({
  exec, logDeviation, runWait, resolveClickTarget, verifyResolvedTargetWindow, ensureStepWindow,
}) {
  const runClick = async (i, step) => {
    if (step.selector?.name) {
      const exp = { text: step.selector.name, ocr: true }
      // CDP roles (link/button/textbox) do not match UIA role names
      // (hyperlink/button/edit). The browser DOM text check in waitFor ignores
      // role anyway, so keeping a CDP role only hurts the UIA fallback.
      if (step.selector.role && step.selector.role !== 'ocr-text' && step.selector.role !== 'element' && step.selector.source !== 'cdp') {
        exp.role = step.selector.role
      }
      const pre = await runWait(exp, Number(step.waitTimeoutMs) || 2500)
      if (!pre.ok) logDeviation(i, step, 'PreWaitMissed', `selector "${step.selector.name}" was not ready before the step`)
    }
    const target = await resolveClickTarget(i, step)
    if (target?.item) {
      const clickStep = {
        action: step.action, x: target.item.x, y: target.item.y,
        effect: step.effect || 'none', item: target.item, text: step.selector?.name || target.item.name,
      }
      await verifyResolvedTargetWindow(step, target.item)
      await exec(clickStep)
    } else if (target?.browserText) {
      await ensureStepWindow(step)
      try {
        await exec({
          action: step.action, text: target.browserText, effect: step.effect || 'none',
          browserOnly: true,
          ...(target.browserRole ? { browserRole: target.browserRole } : {}),
        })
      } catch (e) {
        logDeviation(i, step, 'StepFailed', e?.message || String(e))
        throw e
      }
    } else if (target) {
      // Pure coordinate fallback: no text/name (engine would try to resolve the
      // label again and throw "No control named ..." instead of using x,y).
      // Coordinates are only valid in the recorded window, so re-check the
      // foreground window before clicking them blindly.
      await ensureStepWindow(step)
      try {
        await exec({ action: step.action, x: target.x, y: target.y, effect: step.effect || 'none' })
      } catch (e) {
        logDeviation(i, step, 'VisualClickFailed', e?.message || String(e))
        throw e
      }
    } else {
      logDeviation(i, step, 'StepFailed', 'control not found by UIA, OCR or recorded coordinates')
      throw Error(`Step ${i + 1}: control "${step.selector?.name || ''}" not found by UIA, OCR or recorded coordinates.`)
    }
  }
  const runScroll = async (step) => {
    const scrollStep = { action: 'scroll', dy: Number.isFinite(Number(step.dy)) ? Number(step.dy) : 600, effect: step.effect || 'none' }
    const pt = step.coords || (step.x != null && step.y != null ? { x: step.x, y: step.y } : null)
    if (pt) { scrollStep.x = pt.x; scrollStep.y = pt.y }
    await exec(scrollStep)
  }
  const runDrag = async (step) => {
    await exec({ action: 'drag', x: step.x, y: step.y, w: step.w, h: step.h, effect: step.effect || 'none' })
  }
  return { runClick, runScroll, runDrag }
}