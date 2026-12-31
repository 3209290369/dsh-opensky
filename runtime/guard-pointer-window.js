// Guard pointer target-window policy check with per-call failure cache.
import { staleObsError } from './guard-helpers.js'

export const guardPointerWindowMethods = {
  // Validate one target top-level window against its own app identity/policy.
  // Used for pointer hit-test targets and for background UIA targets
  // (setValue / item-bound clicks) so cross-window actions cannot inherit the
  // foreground app's allow/deny decision.
  async checkTargetWindowPolicy(hitHwnd, step, obsWindow, cache = null) {
    const hwnd = String(hitHwnd ?? '').trim()
    if (!hwnd || hwnd === '0' || hwnd === 'NaN') {
      throw staleObsError(`the ${step.action} target could not be mapped to a top-level window. Take a fresh screenshot before acting`)
    }
    if (obsWindow != null && String(obsWindow) === hwnd) return
    if (cache && cache.has(hwnd)) {
      const cached = cache.get(hwnd)
      if (cached) throw cached
      return
    }
    let failure = null
    try {
      if (typeof this.driver?.window !== 'function') {
        throw staleObsError(
          `the ${step.action} target belongs to a different window whose identity cannot be verified. Bring the target window to the foreground before acting`,
        )
      }
      let targetInfo = null
      try { targetInfo = await this.driver.window({ hwnd }) } catch { targetInfo = null }
      if (!targetInfo || targetInfo.exists === false) {
        throw staleObsError(`the ${step.action} target window no longer exists. Take a fresh screenshot before acting`)
      }
      if (targetInfo.visible === false || targetInfo.iconic === true) {
        throw staleObsError(`the ${step.action} target window is hidden or minimized. Take a fresh screenshot before acting`)
      }
      if (targetInfo.hwnd != null && String(targetInfo.hwnd) !== hwnd) {
        throw staleObsError(`the ${step.action} target window changed while verifying it. Take a fresh screenshot before acting`)
      }
      // Custom "ask" targets cannot be approved from this late check, so fail
      // closed and require bringing them to the foreground.
      const policyResult = this.policyFor(targetInfo, step)
      if (policyResult.ask === true) {
        const err = Error(`AppPolicyBlocked: target window "${String(targetInfo.title || targetInfo.exe || targetInfo.process || 'unknown').slice(0, 60)}" requires approval; bring it to the foreground before acting.`)
        err.code = 'APP_POLICY_BLOCKED'
        throw err
      }
    } catch (e) {
      failure = e
    } finally {
      if (cache) cache.set(hwnd, failure)
    }
    if (failure) throw failure
  },
}