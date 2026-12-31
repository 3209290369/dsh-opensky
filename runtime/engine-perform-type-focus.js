// Focus verification before OS typing: recover a missing probe and fail closed on sensitive fields.

export async function verifyTypeFocus(host, driver, usedBrowserLane, focusDeferred = false) {
  if (focusDeferred) {
    if (typeof host.guard.recheckBeforeInput !== 'function') {
      const err = Error('SensitiveFieldRefused: Could not verify the focused field before typing. Nothing was typed; take a fresh screenshot and retry.')
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    // Live fast path defers the focus probe to recheckBeforeInput();
    // background ValuePattern was ruled out before deferring.
    return null
  }
  // Besides "typeActive returned false", never rely on guard.focusBefore
  // after a browser-lane attempt: browser-targeted input cleared it, and
  // an OS fallback must probe the current focus (and catch password fields)
  // instead of using a field cached from an earlier action.
  let field = usedBrowserLane ? null : host.guard.focusBefore?.field
  const canProbeFocus = typeof driver.focus === 'function'
  // A prior successful focus probe with no focused field is a valid
  // result; a missing driver.focus API is a legacy host. Only when the
  // probe API exists and every attempt failed must we fail closed.
  let focusProbeOk = !usedBrowserLane && host.guard.focusBefore != null
  if (!field && canProbeFocus && !focusProbeOk) {
    try {
      const probed = await driver.focus()
      if (probed) {
        focusProbeOk = true
        const sanitized = host.guard.sanitizeFocus?.(probed) || probed
        // Persist the recovered probe so guard.stays() can still stop
        // chunked typing if the foreground window changes mid-input.
        host.guard.focusBefore = sanitized
        field = sanitized.field
      }
    } catch {}
  }
  if (canProbeFocus && !field && !focusProbeOk) {
    const err = Error('SensitiveFieldRefused: Could not verify the focused field before typing. Nothing was typed; take a fresh screenshot and retry.')
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  const safeFocus = field ? host.guard.sanitizeFocus?.({ field })?.field || field : field
  if (safeFocus?.sensitive || safeFocus?.isPassword) {
    const err = Error('SensitiveFieldRefused: Refusing to type into a password or sensitive field. Ask the user to enter it.')
    err.code = 'SENSITIVE_FIELD_REFUSED'
    throw err
  }
  return field
}