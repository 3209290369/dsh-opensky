// opensky_live borrow-mode cleanup after a run, stop, takeover or cancellation.
import { mayRestoreDesktop } from './session.js'

export async function cleanupLiveBorrow({ config, out, helperStop, signal, drv }) {
  // If the user took over or the tool call was cancelled, leave their
  // cursor/foreground alone; and never await a possibly-stuck
  // borrowRelease RPC on stop/cancel.
  if (config.mode === 'borrow') {
    if (mayRestoreDesktop(out, helperStop, signal) && !drv.cancelled && typeof drv.borrowRelease === 'function') {
      try { await drv.borrowRelease() } catch {}
    } else if (!drv.cancelled && typeof drv.borrowReset === 'function') {
      // Stop/takeover/cancel: never restore a stale user window, but
      // clear bHoldRestore/bUserFg/bHaveOrigCursor so the next call
      // cannot hijack focus/cursor with leftovers from this run.
      try { await drv.borrowReset() } catch {}
    }
  }
}