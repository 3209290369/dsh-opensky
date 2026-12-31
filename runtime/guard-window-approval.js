// Approval flow for window_control when the target app policy is "ask".
import { approvalRequest, assertApprovalOutcome } from './guard-actions-preflight-approval.js'

export async function approveWindowTarget(guard, step, targetApp, policy) {
  if (!guard || typeof guard.approve !== 'function') {
    throw Error('Approval unavailable, so the window action was skipped.')
  }
  const pre = guard.approvedWindow || null
  guard.approvedWindow = null
  const sameHwnd = pre?.hwnd != null && targetApp?.hwnd != null && String(pre.hwnd) === String(targetApp.hwnd)
  const samePid = pre?.pid == null || targetApp?.pid == null || Number(pre.pid) === Number(targetApp.pid)
  const fresh = !guard.now || (Number(pre?.at) > 0 && guard.now() - Number(pre.at) < 15000)
  if (pre?.action === 'window_control' && sameHwnd && samePid && fresh) {
    // guard.before already approved this exact foreground target for this step
    // (e.g. review:'all' + target app ask); do not pop a second confirmation.
    await guard.ownInput?.()
    return false
  }
  const outcome = await guard.approve(approvalRequest({
    step,
    item: null,
    kind: null,
    policy,
    mutating: true,
    reviewedFg: targetApp,
  }))
  assertApprovalOutcome(outcome)
  // The approval panel took input; do not let its focus/click look like a takeover.
  await guard.ownInput?.()
}