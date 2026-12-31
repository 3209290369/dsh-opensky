// Shared guards for post-action verification: region picking, focus drift, cache clearing and outcome inputs.
export function verifyRegionRect(ctx, step, before, frameLike, focusFrame) {
  let rect = ctx.regionPx(step, frameLike)
  if (['type', 'press'].includes(step.action) && before?.focus?.field?.rect && focusFrame) {
    const [fx, fy, fw, fh] = before.focus.field.rect
    const pad = 10
    rect = {
      x: Math.max(0, fx - focusFrame.left - pad),
      y: Math.max(0, fy - focusFrame.top - pad),
      w: fw + pad * 2,
      h: fh + pad * 2,
    }
  }
  return rect
}

export function focusChangedMidAction(ctx, step, fg) {
  return Boolean(
    ctx.focusBefore &&
    ['type', 'press'].includes(step.action) &&
    String(fg.hwnd ?? '') !== String(ctx.focusBefore.hwnd ?? ''),
  )
}

export function clearObservationCache(ctx) {
  // The action may have changed screen text/controls in place while the
  // window title and bounds stayed identical; cached OCR and numbered items
  // from before the action must not be reused as current UI facts.
  ctx.observation = null
  ctx.ocr = null
  ctx.numbered = null
  ctx.numbers = null
}

export function strayedOutcome(ctx, step, before) {
  ctx.focusBefore = null
  ctx.noteProgress(ctx.signature(step, before.app?.hwnd))
  return {
    changed: true,
    status: 'strayed',
    classification: 'WindowChanged',
    action: 'InspectNewWindow',
    message: 'WindowChanged: The target changed mid-action. Inspect the next image. Do not repeat this input or assume it worked.',
    stop: true,
  }
}

export function windowChangedAfter(before, fg) {
  return before.app && String(before.app.hwnd ?? '') !== String(fg.hwnd ?? '')
}