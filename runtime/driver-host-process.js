// WindowsDriver host process lifecycle: launch, event wiring, start handshake and stop.
import { mkdirSync } from 'node:fs'
import { resolveHostLaunch } from './driver-launch.js'
import { wireHostProcess } from './driver-host-process-wire.js'

export const driverHostProcessMethods = {
  clearBorrowAbortTimer() {
    if (!this.borrowAbortTimer) return
    clearTimeout(this.borrowAbortTimer)
    this.borrowAbortTimer = null
  },

  // Kill and settle a one-shot background shortcut scan (if any).
  cancelShortcutScan() {
    const scan = this.shortcutScan
    if (!scan) return
    this.shortcutScan = null
    try { scan.child?.kill() } catch {}
    try { scan.finish(null) } catch {}
  },

  async start() {
    if (this.child) return
    this.cancelled = false
    this.cancelReason = null
    this.suppressBorrow = false
    this.borrowed = false
    this.borrowPending = false
    this.inlineBorrowPending = 0
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.clearBorrowAbortTimer()
    this.stderr = ''
    this.infoCache = null
    mkdirSync(this.framesDir, { recursive: true })
    const launch = resolveHostLaunch({
      host: this.hostRequested,
      nativeBin: this.nativeBin,
      platform: this.platform,
    })
    this.hostKind = launch.kind
    const child = this.spawnImpl(
      launch.command,
      launch.args,
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    )
    this.child = child
    wireHostProcess(this, child)
    try {
      await this.info({ fresh: true })
    } catch (e) {
      // Startup handshake failed (RPC error, timeout or spawn error): never
      // leave the spawned PowerShell host running orphaned behind this crash.
      const msg = String(e?.message || e)
      if (!this.cancelled) this.abortHost(`desktop helper init failed: ${msg}`)
      else if (this.child) this.stop()
      throw (e instanceof Error ? e : Error(msg))
    }
  },

  stop() {
    this.cancelShortcutScan()
    this.clearBorrowAbortTimer()
    this.cancelPendingActive = false
    this.pendingCancelReason = null
    this.borrowed = false
    this.borrowPending = false
    this.inlineBorrowPending = 0
    const child = this.child
    this.child = null
    // A restarted helper must re-read monitor layout/DPI: never serve the
    // dead helper's 4-second info cache after stop/abort.
    this.infoCache = null
    // A direct stop (dispose / restart) must also mark the driver dead;
    // otherwise ensureDriver() keeps reusing the cached bounds with no helper.
    // abortHost() already set its own reason/cancelled flag before calling us.
    if (!this.cancelled) {
      this.cancelled = true
      this.cancelReason = 'desktop helper stopped'
    }
    if (child) {
      // stop() can be called directly (plugin dispose / restart). Reject and
      // clear waiters here because the exit event of a detached child ignores
      // stale children and would otherwise leave these promises pending.
      const waiters = [...this.pending.values()]
      this.pending.clear()
      const err = Error('desktop helper stopped')
      for (const waiter of waiters) {
        try { waiter.reject(err) } catch {}
      }
    }
    try { child?.stdin?.end() } catch {}
    try { child?.kill() } catch {}
  },
}