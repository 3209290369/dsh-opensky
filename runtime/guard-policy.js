// Guard classification and approval methods: step kind, app policy and
// sensitive-input checks. guard.js installs these on Guard.prototype.
import { cost, needsHand } from '../cost.js'
import {
  evaluatePolicy, isSensitiveControl, safeControlName, isSafePasswordKey, SENSITIVE_FIELD_MESSAGE,
} from '../policy.js'

export const guardPolicyMethods = {

  // ---- review ----
  kindFor(step, appInfo) {
    const item = step.item || this.hit(step.x, step.y)
    // The production host reports the executable in `exe` and the Win32 window
    // class in `process` (e.g. "ConsoleWindowClass", "CabinetWClass"). Risk
    // classification needs the real process name, otherwise Enter in a terminal
    // or explorer is misclassified as an unknown/normal app.
    let appId = ''
    if (appInfo) {
      if (appInfo.exe) appId = String(appInfo.exe)
      else if (appInfo.exePath) appId = String(appInfo.exePath).split(/[\\/]/).pop() || ''
      else appId = String(appInfo.process || appInfo.name || '')
    }
    const app = appInfo ? { id: appId.toLowerCase() } : undefined
    const kind = cost(step, { item, app, platform: this.platform })
    return { item: item || null, kind: kind || null }
  },

  // Shared approval predicate for guard.before() and the local fast path.
  // `review` may be passed explicitly so the fast path can ask whether the
  // caller's configured mode (before review was temporarily bypassed) would
  // require approval for this particular step.
  approvalDecision(step, { item = null, kind = null, policy = {}, review = this.review } = {}) {
    const hands = kind !== null ? needsHand(step, kind, item) : false
    const always =
      step.number != null ||
      (step.action === 'click' && step.text != null && !step.item) // click by name (not yet resolved)
    const mutating = !['wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'move', 'copy_region', 'record', 'list_windows'].includes(step.action)
    let ask = policy.ask === true
    if (review === 'all') ask = ask || mutating
    else if (review === 'matters') ask = ask || kind !== null || always
    else if (review === 'hand') ask = ask || hands || always
    return { ask, hands, always, mutating }
  },

  // ---- app-level security policy (password fields / secure desktops / allowlist) ----
  policyFor(fg, step) {
    if (fg && typeof fg === 'object' && Object.hasOwn(fg, 'defaultBrowser')) {
      this.defaultBrowser = String(fg.defaultBrowser || '').trim()
    }
    const appForPolicy = fg && typeof fg === 'object'
      ? { ...fg, ...(this.defaultBrowser ? { defaultBrowser: this.defaultBrowser } : {}) }
      : (this.defaultBrowser ? { defaultBrowser: this.defaultBrowser } : fg)
    const result = evaluatePolicy(this.security, appForPolicy, step)
    if (!result.allowed) {
      const err = Error(result.message)
      err.code = result.code
      if (result.recoverable === true) err.recoverable = true
      throw err
    }
    return { ...result, fg }
  },

  sanitizeFocus(focus) {
    if (!focus || !focus.field || !isSensitiveControl(focus.field)) return focus
    // Drop sensitive automation ids (e.g. "passwordInput") from the focus
    // object itself, not only from control lists/snapshots.
    const { automationId: _aid, automation_id: _aid2, ...rest } = focus.field
    return {
      ...focus,
      field: { ...rest, name: safeControlName(focus.field), sensitive: true, isPassword: true },
    }
  },

  assertSensitiveInput(step, focus) {
    const field = focus?.field
    if (!field || !isSensitiveControl(field)) return
    if (step.action === 'type' || (step.action === 'press' && !isSafePasswordKey(step.text))) {
      const err = Error(SENSITIVE_FIELD_MESSAGE)
      err.code = 'SENSITIVE_FIELD_REFUSED'
      throw err
    }
  },

  // Used by skipReview local commands: policy checks still apply even when the
  // normal approval/verify path is bypassed.
  async assertAllowed(step, { check = () => {} } = {}) {
    check()
    this.focusDeferred = false; this.focusDeferredHwnd = null
    const fg = await this.driver.foreground()
    const result = this.policyFor(fg, step)
    if (['type', 'press'].includes(step.action)) {
      // Only browser-targeted `type` skips the OS focused-field check here.
      // `press` stays on this guarded path too; if the engine later routes a
      // press through the browser CDP lane, pressShortcut performs its own
      // focused/sensitive-field check before sending keys.
      const browserType = step.action === 'type' &&
        (step.browserRef || step.browser_ref || step.browserText || step.browser_text)
      if (browserType) {
        // Browser-targeted input does not use the OS focus field; clear any
        // focus cached by an earlier OS step so a fallback cannot consult it.
        this.focusBefore = null
      } else {
        this.focusBefore = null
        if (typeof this.driver.focus === 'function') {
          let focus = null
          try { focus = await this.driver.focus() } catch {}
          if (focus) {
            focus = this.sanitizeFocus(focus)
            this.assertSensitiveInput(step, focus)
            this.focusBefore = focus
          }
        }
      }
    } else {
      // A non-keyboard action must not inherit focus cached for a previous type.
      this.focusBefore = null
    }
    return { ...result, fg }
  },
}
