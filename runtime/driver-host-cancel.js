// WindowsDriver host abort and pending-RPC cancellation with borrow cleanup grace.
export const driverHostCancelMethods = {
  // Mark the current PowerShell host dead, kill it immediately and fail every
  // queued RPC. The next ensureDriver() sees driver.cancelled and cold-starts.
  abortHost(reason = 'desktop helper aborted') {
    const msg = String(reason || 'desktop helper aborted')
    this.clearBorrowAbortTimer()
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.cancelled = true
    this.cancelReason = msg
    const waiters = [...this.pending.values()]
    this.pending.clear()
    this.stop()
    const err = Error(msg)
    for (const waiter of waiters) {
      try { waiter.reject(err) } catch {}
    }
  },

  // Abort every in-flight RPC immediately (used by the independent HUD/Esc
  // emergency stop so a slow or stuck win-host call cannot keep the live run
  // alive or chain further actions).
  cancelPending(reason = 'Cancelled') {
    const msg = String(reason || 'Cancelled')
    this.cancelShortcutScan()
    const err = Error(msg)
    const waiters = [...this.pending.values()]
    const isBorrowCleanup = (w) => w.borrowCleanup === true || w.action === 'borrow_end' || w.action === 'borrow_release' || w.action === 'borrow_reset'
    const onlyBorrowCleanup = waiters.length > 0 && waiters.every(isBorrowCleanup)
    if (onlyBorrowCleanup) {
      // Cleanup is already running: let borrow_end / borrow_release finish so
      // the host can restore the user's foreground window and cursor. Keep the
      // waiter pending and allow only borrowCleanup RPCs during the grace
      // window; a stuck cleanup is still killed when the timer fires.
      this.cancelPendingActive = true
      this.suppressBorrow = false
      this.pendingCancelReason = msg
      this.clearBorrowAbortTimer()
      const timer = setTimeout(() => {
        this.borrowAbortTimer = null
        if (!this.cancelPendingActive) return
        this.abortHost(msg)
      }, Math.max(0, Number(this.borrowCleanupGraceMs) || 0))
      timer.unref?.()
      this.borrowAbortTimer = timer
      return
    }
    this.pending.clear()
    // The PowerShell host is single-threaded: cancelling while any RPC is in
    // flight may leave it stuck on that request (InvokePattern, UIA, ...).
    // Mark it for restart so the next call gets a fresh helper instead of
    // hanging until the next RPC timeout. When a borrow is active, keep the
    // helper alive for a short grace window so withBorrow()'s finally block
    // can send borrow_end and restore the foreground/cursor first; only
    // borrow cleanup RPCs are allowed during that window, and a helper that
    // stays stuck is still killed when the grace timer fires.
    if (waiters.length) {
      if ((this.borrowed || this.borrowPending || this.inlineBorrowPending > 0) && !onlyBorrowCleanup) {
        this.cancelPendingActive = true
        this.suppressBorrow = false
        this.pendingCancelReason = msg
        this.clearBorrowAbortTimer()
        const timer = setTimeout(() => {
          this.borrowAbortTimer = null
          if (!this.cancelPendingActive) return
          this.abortHost(msg)
        }, Math.max(0, Number(this.borrowCleanupGraceMs) || 0))
        timer.unref?.()
        this.borrowAbortTimer = timer
      } else {
        this.suppressBorrow = true
        this.abortHost(msg)
      }
    }
    for (const waiter of waiters) {
      try { waiter.reject(err) } catch {}
    }
  },
}
