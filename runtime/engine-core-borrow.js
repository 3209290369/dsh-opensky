// Borrow-mode lifecycle: temporarily take the target window and cursor, then restore unless cancelled.
export const engineBorrowMethods = {
  async withBorrow(targetHwnd, fn) {
    if (this.mode !== 'borrow' || typeof this.driver?.borrowBegin !== 'function') {
      return fn({ borrowed: false, targetHwnd })
    }
    let state = null
    try {
      state = await this.driver.borrowBegin(targetHwnd ?? null)
    } catch (e) {
      // Cancellation can reject borrow_begin after the helper already borrowed
      // the foreground/cursor. Restore it when the caller's signal is aborted;
      // ordinary activation failures (ok:false) never enter this catch.
      if (this.signal?.aborted) {
        try { await this.driver.borrowEnd?.() } catch {}
      }
      throw Error('Low-disruption mode could not borrow the foreground window: ' + String(e?.message || e))
    }
    if (state && state.ok === false) {
      throw Error(`Low-disruption mode could not activate the target window (foreground=${state.foreground ?? 'unknown'}). Nothing was clicked or typed; close the covering window or set DSH_OPENSKY_MODE=local.`)
    }
    try {
      return await fn({ borrowed: true, state, targetHwnd })
    } finally {
      try { await this.driver.borrowEnd?.() } catch {}
    }
  },
}
