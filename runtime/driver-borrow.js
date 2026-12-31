// WindowsDriver low-disruption borrow protocol methods.
export const driverBorrowMethods = {
  // Low-disruption borrow: remember the user's foreground window and cursor
  // before physical input, then put them back after the step (unless a menu,
  // dialog or new window opened and needs to stay in front).
  async borrowBegin(targetHwnd = null) {
    this.suppressBorrow = false
    this.borrowPending = true
    try {
      const res = await this.call('borrow_begin', targetHwnd ? { targetHwnd: String(targetHwnd) } : {}, 8000)
      this.borrowed = res?.ok !== false
      return res
    } finally {
      this.borrowPending = false
    }
  },

  async borrowEnd() {
    if (this.cancelled || this.suppressBorrow) return null
    try {
      const res = await this.call('borrow_end', {}, 8000, { borrowCleanup: true })
      this.borrowed = false
      return res
    } catch {
      return null
    } finally {
      if (this.cancelPendingActive) {
        const reason = this.pendingCancelReason || 'Cancelled'
        this.abortHost(reason)
      }
    }
  },

  async borrowRelease() {
    if (this.cancelled || this.suppressBorrow) return null
    try {
      const res = await this.call('borrow_release', {}, 8000, { borrowCleanup: true })
      this.borrowed = false
      return res
    } catch {
      return null
    } finally {
      if (this.cancelPendingActive) {
        const reason = this.pendingCancelReason || 'Cancelled'
        this.abortHost(reason)
      }
    }
  },

  // Drop cached borrow state after cancellation / user takeover without
  // restoring an old foreground window or cursor (the user is in control now).
  async borrowReset() {
    if (this.cancelled || this.suppressBorrow) return null
    try {
      const res = await this.call('borrow_reset', {}, 5000, { borrowCleanup: true })
      this.borrowed = false
      return res
    } catch {
      return null
    } finally {
      if (this.cancelPendingActive) {
        const reason = this.pendingCancelReason || 'Cancelled'
        this.abortHost(reason)
      }
    }
  },
}
