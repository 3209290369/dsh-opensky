// Keyboard press handler: browser shortcut lane, focus probe and OS fallback.
import { isSafePasswordKey } from '../policy.js'

export const enginePressHandlers = {
  async press(step, check, ctx, target, driver) {
    const repeatNum = Number(step.repeat ?? 1)
    const repeat = Number.isFinite(repeatNum) ? Math.max(1, Math.min(20, Math.trunc(repeatNum))) : 1
    const holdNum = Number(step.hold ?? 0)
    const hold = Number.isFinite(holdNum) ? Math.max(0, holdNum) : 0
    // Page-level shortcuts go straight to the browser DOM session. Browser
    // chrome keys (ctrl+l, ctrl+t, alt+left, f5, win+…) stay on the OS lane.
    if (this.browser && this.browser.enabled !== false && !(hold > 0) && typeof this.browser.supportsShortcut === 'function' && this.browser.supportsShortcut(step.text)) {
      try {
        const att = await this.browserAttached()
        if (att && await this.browser.pressShortcut(step.text, { repeat })) {
          return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '') + ' (browser page)'
        }
      } catch (e) {
        // Never fall back to the OS keyboard after a sensitive-field refusal,
        // a failed DOM safety probe, or an ambiguous CDP dispatch (the key
        // may already have reached the page): the native lane would deliver
        // the same character/shortcut a second time.
        if (e?.code === 'SENSITIVE_FIELD_REFUSED' || e?.ambiguousInput ||
            /^(?:Refused|SensitiveFieldRefused|StaleObservation)/.test(String(e?.message || ''))) throw e
      }
    }
    // OS keyboard fallback: never press blind if the host has a focus
    // probe API and every attempt failed/returned null. A successful probe
    // with `field: null` (e.g. canvas/browser page) is still valid.
    // On the live fast path guard.before() may defer its keyboard focus probe
    // to recheckBeforeInput() inside withBorrow(), keeping a single fresh
    // pre-input probe instead of two probes plus a fallback retry.
    const focusDeferred = this.guard.focusDeferred === true
    this.guard.focusDeferred = false
    if (focusDeferred && typeof this.guard.recheckBeforeInput !== 'function') {
      const err = Error('SensitiveFieldRefused: Could not verify the focused field before pressing a key. Nothing was pressed; take a fresh screenshot and retry.')
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
    const canProbePressFocus = typeof driver.focus === 'function'
    if (!focusDeferred) {
      let pressFocus = this.guard.focusBefore || null
      if (canProbePressFocus && !pressFocus) {
        try {
          const probed = await driver.focus()
          if (probed) pressFocus = this.guard.sanitizeFocus?.(probed) || probed
        } catch {}
      }
      if (canProbePressFocus && !pressFocus) {
        const err = Error('SensitiveFieldRefused: Could not verify the focused field before pressing a key. Nothing was pressed; take a fresh screenshot and retry.')
        err.code = 'SENSITIVE_FIELD_REFUSED'
        throw err
      }
      if (pressFocus) {
        pressFocus = this.guard.sanitizeFocus?.(pressFocus) || pressFocus
        this.guard.assertSensitiveInput?.(step, pressFocus)
        const field = pressFocus?.field
        if ((field?.sensitive || field?.isPassword) && !isSafePasswordKey(step.text)) {
          const err = Error('SensitiveFieldRefused: Refusing to send this key into a password or sensitive field. Ask the user to press it or type it.')
          err.code = 'SENSITIVE_FIELD_REFUSED'
          throw err
        }
        this.guard.focusBefore = pressFocus
      }
    }
    await this.withBorrow(target, async ({ borrowed = false } = {}) => {
      // Re-probe after markScreen/peekFrame and borrowBegin, immediately
      // before the first key leaves. For a deferred live press this is the
      // single pre-input focus probe and sensitive-field refusal point.
      if (typeof this.guard.recheckBeforeInput === 'function') {
        await this.guard.recheckBeforeInput(step, { borrowed, targetHwnd: target, allowMissingBefore: focusDeferred })
      }
      await driver.press(step.text, { repeat, hold })
    })
    await this.guard.ownInput()
    return 'Pressed ' + step.text + (repeat > 1 ? ' ×' + repeat : '')
  },
}
