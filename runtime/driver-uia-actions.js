// WindowsDriver UIA InvokePattern and ValuePattern methods with borrow-aware error handling.
export const driverUiaActionMethods = {
  // Trigger a button/hyperlink/tab directly through UI Automation InvokePattern
  // instead of moving the mouse. Resolves true when invoked, false when the
  // handle is stale/unusable (caller falls back to a normal mouse click).
  // borrow:true asks the host to put the user's foreground window back if the
  // framework raised the target window during Invoke (never moves the cursor).
  async invoke(iid, { borrow = false, targetHwnd = null } = {}) {
    if (!iid) return false
    if (borrow) this.inlineBorrowPending += 1
    try {
      return (await this.call('invoke', {
        iid: String(iid),
        ...(borrow ? { borrow: true } : {}),
        ...(targetHwnd ? { targetHwnd: String(targetHwnd) } : {}),
      }, 8000)) === true
    } catch (e) {
      // A cancelled helper-side borrow finishes RestoreAfterBackground itself,
      // but may still be sleeping inside the RPC. During the grace window send
      // borrow_end to wait for that cleanup and then restart the helper; if the
      // helper is stuck, the grace timer still kills it.
      if (borrow && this.cancelPendingActive) {
        try { await this.borrowEnd() } catch {}
      }
      const msg = String(e?.message || '')
      // Timeout means the app may still be processing the invoke: do NOT let
      // the caller fall back to a mouse click (that could double-activate).
      if (/timed out/i.test(msg)) return null
      // Only failures that prove the pattern never ran are safe to downgrade
      // to a normal mouse click. Transport / helper / cancellation errors are
      // ambiguous and must propagate so the engine never clicks twice.
      if (/that control handle is stale|no InvokePattern|no longer exists|not available|element.*gone/i.test(msg)) return false
      throw e
    } finally {
      if (borrow) this.inlineBorrowPending = Math.max(0, this.inlineBorrowPending - 1)
    }
  },

  // Fill an edit/document control through UI Automation ValuePattern without
  // focusing it or sending keystrokes. Returns true when set, false when the
  // control cannot be set that way (caller may click + type instead), null on
  // timeout (the app may still apply it).
  async setValue(iid, text, { borrow = false, targetHwnd = null } = {}) {
    if (!iid) return false
    if (borrow) this.inlineBorrowPending += 1
    try {
      return (await this.call('setvalue', {
        iid: String(iid),
        text: String(text ?? ''),
        ...(borrow ? { borrow: true } : {}),
        ...(targetHwnd ? { targetHwnd: String(targetHwnd) } : {}),
      }, 8000)) === true
    } catch (e) {
      if (borrow && this.cancelPendingActive) {
        try { await this.borrowEnd() } catch {}
      }
      const msg = String(e?.message || '')
      if (/timed out/i.test(msg)) return null
      if (/password|sensitive/i.test(msg)) throw Error(msg)
      // A stale handle or removed element definitely did not receive a value;
      // other thrown errors (helper closed, write failed, cancelled) are
      // ambiguous after a possible SetValue and must not invite a retype.
      if (/that control handle is stale|no ValuePattern|no longer exists|not available|element.*gone/i.test(msg)) return false
      throw e
    } finally {
      if (borrow) this.inlineBorrowPending = Math.max(0, this.inlineBorrowPending - 1)
    }
  },
}
