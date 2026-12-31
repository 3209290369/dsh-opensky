// Re-bind a strict batch to a same-process standard dialog after a title waitFor.
// One opensky_act batch can then do Ctrl+Shift+S → waitFor title → Ctrl+A → path → Enter.
import { setTimeout as delay } from 'node:timers/promises'

const DIALOG_CLASS = '#32770'
const SETTLE_MAX_MS = 900
const SETTLE_STEP_MS = 60

const numRect = (r) => (Array.isArray(r) && r.length === 4 ? r.map(Number) : null)
const sameRect = (a, b) => !!a && !!b && a.every((v, i) => v === b[i])

// A common dialog is reported as foreground a moment before it finishes
// showing: driver.window() can still answer visible:false and the window rect
// moves from the creation bounds to the final ones. Wait until the dialog is
// visible and two consecutive foreground reads agree on its rect, so the next
// step's observation and window-target checks do not fail on a dialog that is
// still settling. Returns the latest foreground (or null when it never
// settles / focus moves elsewhere, which keeps the fail-closed path).
async function settleDialog(engine, fg, check) {
  if (typeof engine.driver?.window !== 'function') return fg
  const now = () => (typeof engine.guard?.now === 'function' ? engine.guard.now() : Date.now())
  const deadline = now() + SETTLE_MAX_MS
  let prevRect = numRect(fg.rect)
  for (;;) {
    await delay(SETTLE_STEP_MS)
    check()
    let next = null
    try { next = await engine.driver.foreground() } catch { return null }
    if (!next || String(next.hwnd) !== String(fg.hwnd)) return null
    let info = null
    try { info = await engine.driver.window({ hwnd: String(fg.hwnd) }) } catch { info = null }
    if (info && info.exists === false) return null
    const visible = !info || (info.visible !== false && info.iconic !== true)
    const rect = numRect(next.rect)
    if (visible && sameRect(prevRect, rect)) return next
    if (now() >= deadline) return null
    prevRect = rect
  }
}

// Only a waitFor whose expectation named a window title can re-bind: the model
// explicitly waited for a new title, and the foreground it observed is a
// standard modal dialog (#32770) of the same process as the bound observation
// window. Anything else keeps the previous fail-closed StaleObservation path.
// Pointer actions stay blocked after waitFor (engine-steps interfaceChanged), so
// only keyboard steps can use the rebound dialog. The observation is built
// without a UIA scan: no coordinates/tokens from the dialog are handed out.
export async function rebindAfterWaitFor(engine, roundObs, taskTarget, expect, check = () => {}) {
  const wantedTitle = typeof expect?.title === 'string' ? expect.title.trim() : ''
  if (!wantedTitle || !roundObs) return null
  let fg = null
  try { fg = await engine.driver.foreground() } catch { return null }
  check()
  if (!fg || fg.hwnd == null) return null
  if (String(fg.hwnd) === String(roundObs.window)) return null
  const cls = String(fg.process || fg.className || '').trim()
  const samePid = roundObs.pid != null && fg.pid != null && Number(fg.pid) === Number(roundObs.pid)
  if (cls !== DIALOG_CLASS || !samePid) return null
  if (typeof engine.guard?.installObservation !== 'function') return null
  const settled = await settleDialog(engine, fg, check)
  if (!settled) return null
  fg = settled
  let obs = null
  try {
    obs = engine.guard.installObservation({ fg, items: [], itemsAt: engine.guard.now() })
  } catch { return null }
  if (!obs || String(obs.window) !== String(fg.hwnd)) return null
  if (taskTarget && typeof taskTarget === 'object') taskTarget.hwnd = String(obs.window)
  return {
    obs,
    note: `waitFor rebound: foreground switched to dialog "${String(obs.title || '').slice(0, 60)}" (hwnd ${obs.window}); following keyboard steps in this batch target that dialog.`,
  }
}