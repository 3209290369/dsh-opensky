// Guard preflight approval helpers: reviewed-target snapshot, approval payload, outcome and focus hand-back.
import { setTimeout as delay } from 'node:timers/promises'

export function snapshotReviewedTarget(fg, focusInfo) {
  const reviewedFg = {
    ...fg,
    rect: Array.isArray(fg.rect) ? [...fg.rect] : fg.rect,
  }
  const reviewedFocus = focusInfo
  const reviewedFocusHwnd = focusInfo?.hwnd
  const reviewedFocusField = focusInfo?.field
    ? { ...focusInfo.field, ...(Array.isArray(focusInfo.field.rect) ? { rect: [...focusInfo.field.rect] } : {}) }
    : null
  return { reviewedFg, reviewedFocus, reviewedFocusHwnd, reviewedFocusField }
}

export function approvalRequest({ step, item, kind, policy, mutating, reviewedFg }) {
  return {
    step,
    item,
    kind: kind || (policy.ask ? 'app-policy' : null) || step.effect || 'action',
    app: { title: reviewedFg.title, process: reviewedFg.process, exe: reviewedFg.exe, exePath: reviewedFg.exePath, pid: reviewedFg.pid },
    policy: policy.mode,
    policyAsk: policy.ask === true,
    mutating,
  }
}

export function assertApprovalOutcome(outcome) {
  if (outcome === 'denied' || outcome === 'rejected' || outcome === 'cancelled' || outcome === 'timeout') throw Error('Action cancelled')
  if (outcome !== 'allowed' && outcome !== 'allowed-once')
    throw Error('Approval unavailable, so the action was skipped.')
}

export async function restoreAfterApproval(guard, reviewedFg, step = null) {
  // The person just used the panel: that input is not a takeover, and the
  // panel may have taken focus. Hand focus back before the step runs.
  await guard.driver.activate?.(reviewedFg.hwnd)
  await delay(120)
  guard.lastOwnAt = guard.now()
  guard.ownCursor = null
  guard.ownCursorAt = guard.lastOwnAt
  guard.approvedWindow = reviewedFg?.hwnd != null
    ? { hwnd: String(reviewedFg.hwnd), pid: reviewedFg.pid ?? null, action: step?.action || null, at: guard.lastOwnAt }
    : null
  try {
    const back = await guard.driver.foreground()
    // The approval window just closed. If focus did not return to the exact
    // window that was reviewed (same handle is not enough: handles can be
    // reused after a close), stale coordinates/controls must not hit
    // whatever window is now active (e.g. the host app or another dialog).
    if (!guard.sameApprovedWindow(reviewedFg, back)) {
      throw Error('The active window changed while the approval panel was open; nothing was executed. Ask for a fresh screenshot.')
    }
    return back
  } catch (e) {
    if (/active window changed while the approval panel/.test(String(e?.message || ''))) throw e
    throw Error('Could not verify the active window after the approval panel closed; nothing was executed. Ask for a fresh screenshot.')
  }
}