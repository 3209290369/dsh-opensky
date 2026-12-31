// Guard pre-action checks: policy/focus preflight, approval flow and before-frame capture.
import { MAP_TTL } from './guard-helpers.js'
import {
  approvalRequest, assertApprovalOutcome, restoreAfterApproval, snapshotReviewedTarget,
} from './guard-actions-preflight-approval.js'
import {
  recheckFocusAfterApproval, recheckObservationAfterApproval,
} from './guard-actions-preflight-recheck.js'

export const guardActionPreflightMethods = {
  async before(step, { check = () => {}, typed = false, light = false, verify = true, allowTitleChange = false, deferKeyboardFocus = false } = {}) {
    check()
    this.approvedWindow = null
    this.focusDeferred = false; this.focusDeferredHwnd = null
    await this.checkTakeover(light ? 120 : 0)
    let fg = await this.driver.foreground()
    const policy = this.policyFor(fg, step)
    const browserTyped = step.action === 'type' &&
      (step.browserRef || step.browser_ref || step.browserText || step.browser_text)
    const keyboardInput = ['type', 'press'].includes(step.action) && !browserTyped
    // Live fast path defers press focus to the single recheck immediately before input.
    const canDeferFocus = deferKeyboardFocus && keyboardInput && light && this.review === 'never' && !policy.ask
    let focusInfo = null
    if (keyboardInput && typeof this.driver.focus === 'function' && !canDeferFocus) {
      try { focusInfo = await this.driver.focus() } catch {}
      if (focusInfo) {
        focusInfo = this.sanitizeFocus(focusInfo)
        this.assertSensitiveInput(step, focusInfo)
      }
    }
    // Resolve what a click or drag lands on (UIA map) before classifying its risk,
    // mirroring Opensky guard.before(): observation.map ??= this.map().
    let mappedItem = step.item || null
    if (!['type', 'press'].includes(step.action) || browserTyped) {
      // Never leave OS focus from an earlier step around for browser-targeted
      // input or a non-keyboard action.
      this.focusBefore = null
    }
    if (light && this.review === 'never' && !policy.ask) {
      // Fast path: no approval/UIA map/mark; keep focus guard or defer press to recheck.
      if (keyboardInput) {
        this.focusBefore = focusInfo
        if (canDeferFocus) { this.focusDeferred = true; this.focusDeferredHwnd = fg.hwnd ?? fg.window ?? null }
      }
      return { frame: null, mark: null, item: mappedItem, kind: null, app: fg, focus: focusInfo, policy }
    }
    // Risk classification only matters when an approval can be shown. With
    // review=never skip the fresh UIA tree: it costs 0.3–1 s per click and no
    // decision depends on it.
    if (this.review !== 'never' && !mappedItem && (step.action.includes('click') || step.action === 'drag') && step.x != null) {
      try {
        if (!this.observation || this.now() - this.observation.at > MAP_TTL) await this.map({ fresh: true })
        mappedItem = this.hit(step.x, step.y)
      } catch {}
    }
    const { item, kind } = this.kindFor({ ...step, item: mappedItem }, fg)
    const { ask, mutating } = this.approvalDecision(step, { item, kind, policy })
    if (ask) {
      const review = snapshotReviewedTarget(fg, focusInfo)
      const { reviewedFg, reviewedFocus, reviewedFocusHwnd, reviewedFocusField } = review
      const outcome = await this.approve(approvalRequest({ step, item, kind, policy, mutating, reviewedFg }))
      check()
      assertApprovalOutcome(outcome)
      fg = await restoreAfterApproval(this, reviewedFg, step)
      const verifiedFg = await recheckObservationAfterApproval(this, step, { check, allowTitleChange })
      if (verifiedFg) fg = verifiedFg
      focusInfo = await recheckFocusAfterApproval(this, step, {
        browserTyped, reviewedFocus, reviewedFocusHwnd, reviewedFocusField, focusInfo,
      })
    }
    if (keyboardInput) this.focusBefore = focusInfo
    let frame = null
    let mark = null
    // Only capture a before-frame/mark for actions that will be verified as
    // screen-changing; read-only/annotation/record/screenshot steps skip it.
    // Callers that will not run after() (live batch reflection, approval-only
    // pre-checks) pass verify:false, so the ~40-60 ms mark capture per step is
    // skipped instead of being taken and discarded.
    if (verify && this.shouldVerify(step)) {
      if (typeof this.driver.markScreen === 'function') {
        // In-memory reference frame: ~50 ms instead of PNG capture+encode (~150 ms).
        try {
          const v = this.view()
          mark = await this.driver.markScreen({ rect: { x: v.x, y: v.y, width: v.width, height: v.height } })
          // The mark path verifies the step without touching lastFrame, so a
          // frame cached before this mutation must not be reused by a later
          // peekFrame fallback after the screen has already changed.
          if (mark) this.lastFrame = null
        } catch { mark = null }
      }
      if (!mark) frame = await this.peekFrame()
    }
    return { frame, mark, item, kind, app: fg, focus: focusInfo, policy }
  },
}