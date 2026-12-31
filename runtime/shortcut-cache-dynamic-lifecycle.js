// AppShortcutCache lifecycle methods: active-run tracking, clear and dispose.
export const shortcutCacheDynamicLifecycleMethods = {
  runStarted() {
    if (this.disposed) return
    this.activeRuns++
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
  },

  runEnded() {
    if (this.disposed) return
    this.activeRuns = Math.max(0, this.activeRuns - 1)
    if (this.activeRuns > 0) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.clear('5min-after-session-stop'), this.ttlMs)
    this.timer.unref?.()
  },

  clear(reason = 'clear') {
    this.scanEpoch += 1
    this.lastClearReason = reason
    this.lastClearedAt = this.now()
    this.entries.clear()
    this.scanning.clear()
    this.scanFailures.clear()
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    this.removeFile()
  },

  dispose() {
    this.disposed = true
    try { this.registry?.flush?.() } catch {}
    this.clear('dsh-exit')
    try { process.removeListener('exit', this.onExit) } catch {}
  }
}