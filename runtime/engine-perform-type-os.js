// OS typing path: chunked typing inside the borrow lease and final focus recording.

export async function typeTextChunks(host, step, check, target, driver, text, allowMissingBefore = false, deferFinalStay = false) {
  await host.withBorrow(target, async ({ borrowed = false } = {}) => {
    let firstChunk = true
    for (let i = 0; i < text.length;) {
      check()
      if (firstChunk) {
        firstChunk = false
        // guard.before() ran before markScreen/peekFrame and before the
        // borrow switch. Verify the focused field again right before
        // the first chunk so a late focus change to a password/OTP box
        // cannot receive even the first 40 characters.
        if (typeof host.guard.recheckBeforeInput === 'function') {
          await host.guard.recheckBeforeInput(step, { borrowed, targetHwnd: target, allowMissingBefore })
        }
      }
      let end = Math.min(i + 40, text.length)
      // Never cut a UTF-16 surrogate pair (emoji / rare CJK) between two
      // driver.type calls: a lone half becomes a replacement character.
      if (end < text.length) {
        const code = text.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end -= 1
      }
      if (end <= i) end = Math.min(i + 2, text.length)
      await driver.type(text.slice(i, end))
      i = end
      await host.guard.ownInput()
      if (deferFinalStay && i >= text.length) host._finalStayDeferred = true
      else await host.guard.stays()
    }
  })
}

export function recordTypedInput(host, step, target, field) {
  // Re-probes inside withBorrow()/stays() replace guard.focusBefore with
  // the focus that actually received the input. Record that final focus,
  // not the pre-borrow snapshot; a final `field: null` must not fall back
  // to the old field's name/coordinates.
  const finalFocus = host.guard.focusBefore && typeof host.guard.focusBefore === 'object'
    ? host.guard.focusBefore
    : null
  const finalField = finalFocus ? finalFocus.field : field
  const finalSafeFocus = finalField
    ? (host.guard.sanitizeFocus?.({ field: finalField })?.field || finalField)
    : null
  let lx = step.x, ly = step.y
  const fr = finalField?.rect
  if (Array.isArray(fr) && fr.length >= 4 && fr[2] > 0 && fr[3] > 0) {
    const c = host.guard.toStep(fr[0] + fr[2] / 2, fr[1] + fr[3] / 2)
    if (!c.clamped) { lx = c.x; ly = c.y }
  }
  let liName = String(finalField?.name || step.item?.name || '').trim()
  const fgTitle = String(host.guard.observation?.title || '').trim()
  if (!liName || (String(finalField?.role || '') === 'document' && fgTitle && liName === fgTitle)) liName = 'focused input'
  host.guard.noteLastInput({
    kind: 'type', name: liName, role: finalField?.role || 'input',
    x: lx, y: ly, window: finalFocus?.hwnd || target,
    automationId: finalField?.automationId || finalField?.automation_id || '',
    sensitive: finalSafeFocus?.sensitive === true || finalField?.sensitive === true,
    isPassword: finalSafeFocus?.isPassword === true || finalField?.isPassword === true,
  })
}