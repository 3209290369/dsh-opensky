// WindowsDriver host JSON-lines RPC call, info cache, capabilities and bounds.
export const driverHostRpcMethods = {
  call(action, args = {}, timeoutMs = 30000, { borrowCleanup = false } = {}) {
    if (this.cancelled) return Promise.reject(Error(this.cancelReason || 'Cancelled'))
    if (this.cancelPendingActive && !borrowCleanup) {
      return Promise.reject(Error(this.pendingCancelReason || 'Cancelled'))
    }
    if (!this.child) return Promise.reject(Error('desktop helper is not running'))
    const id = this.nextId++
    const payload = JSON.stringify({ ...(args && typeof args === 'object' ? args : {}), id, action })
    const startedAt = performance.now()
    const trace = (ok) => {
      if (!Array.isArray(this.rpcTrace)) return
      this.rpcTrace.push({ t: startedAt, a: action, ms: Math.round((performance.now() - startedAt) * 10) / 10, ok: ok ? 1 : 0 })
      if (this.rpcTrace.length > 4000) this.rpcTrace.splice(0, 1000)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        // The PowerShell host processes stdin synchronously on one thread: a
        // timed-out RPC (hung InvokePattern/UIA scan) can block every later call
        // forever. Mark the host dead, kill it and fail all waiters so the next
        // ensureDriver() cold-starts a fresh helper.
        this.abortHost(`desktop helper timed out: ${action} — restarting helper`)
      }, timeoutMs)
      this.pending.set(id, {
        action,
        borrowCleanup,
        startedAt: Date.now(),
        resolve: (value) => { clearTimeout(timer); trace(true); resolve(value) },
        reject: (error) => { clearTimeout(timer); trace(false); reject(error) },
      })
      try {
        this.child.stdin.write(payload + '\n')
      } catch (e) {
        // Write failed synchronously (binary already dead / stdin closed):
        // remove our waiter + timer and fail the host so nothing is left behind.
        this.pending.delete(id)
        clearTimeout(timer)
        const reason = `desktop helper write failed (${action}): ${e?.message || e}`
        this.abortHost(reason)
        reject(Error(this.cancelReason || reason))
      }
    })
  },

  async info({ fresh = false } = {}) {
    if (this.cancelled) throw Error(this.cancelReason || 'desktop helper stopped')
    if (!fresh && this.infoCache && Date.now() - this.infoCache.at < 4000) return this.infoCache.value
    const value = await this.call('info')
    this.infoCache = { at: Date.now(), value }
    return value
  },

  async capabilities() {
    return this.call('capabilities')
  },

  async bounds() {
    const { screen } = await this.info()
    return { x: screen.left, y: screen.top, width: screen.width, height: screen.height }
  },
}
