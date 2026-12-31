// Screen-change baseline preparation and polling for Engine.waitFor.
import { snapMonitor, regionAbs, matchesRegionCapture, jpegBytes } from './engine-wait-expect.js'

export async function prepareWaitChange(engine, step, regionReady, check) {
  let mark = null
  let changeBase = null
  let changeBaseRect = null
  let changeRegionError = null
  check()
  if (typeof engine.driver?.markScreen === 'function') {
    try {
      // Mark the same monitor/window view used by the 0-1000 grid.
      const v = engine.guard.view()
      mark = await engine.driver.markScreen({ rect: { x: v.x, y: v.y, width: v.width, height: v.height } })
    } catch {}
  }
  check()
  // Snapshot baseline for the fallback path when markScreen/diffMark is
  // missing or fails transiently. Captured before polling so a change that
  // happens on the first poll is still detected reliably. A region-scoped
  // wait must crop to that region; comparing a full-screen frame would let
  // unrelated pixels (clock, cursor, another window) satisfy the wait.
  if (typeof engine.driver?.snap === 'function') {
    try {
      if (regionReady) {
        const rect = regionAbs(engine.guard, step, regionReady)
        if (!rect) {
          changeRegionError = 'region diff unavailable'
        } else {
          const shot = await engine.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor(engine.guard), rect })
          if (shot?.jpeg?.length && matchesRegionCapture(shot, rect)) {
            changeBase = jpegBytes(shot.jpeg)
            changeBaseRect = rect
          } else {
            changeRegionError = 'region snapshot unavailable'
          }
        }
      } else {
        const shot = await engine.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor(engine.guard) })
        if (shot?.jpeg?.length) changeBase = jpegBytes(shot.jpeg)
      }
    } catch {
      if (regionReady) changeRegionError = 'region snapshot unavailable'
    }
  } else if (regionReady) {
    changeRegionError = 'region snapshot unavailable'
  }
  return { mark, changeBase, changeBaseRect, changeRegionError }
}

export async function pollWaitChange(engine, step, regionReady, check, baseline) {
  const { mark, changeBase, changeBaseRect, changeRegionError } = baseline
  let changed = false
  const details = []
  let markUnavailable = !mark || typeof engine.driver?.diffMark !== 'function'
  if (!markUnavailable) {
    try {
      const region = regionReady
        ? engine.guard.regionPx({ ...step, action: 'box' }, mark)
        : undefined
      if (regionReady && (!region || !(Number(region.w) > 0) || !(Number(region.h) > 0))) {
        // A requested region that clamps away must never turn into a
        // whole-screen diff (which would let unrelated pixels satisfy it).
        markUnavailable = true
        details.push('region diff unavailable')
      } else {
        const d = await engine.driver.diffMark(region)
        if (!d || (!d.mismatch && !Number.isFinite(d.changed))) throw Error('Missing baseline')
        changed = !!d.mismatch || d.changed >= 12
        details.push(changed ? 'screen changed' : 'no change yet')
      }
    } catch {
      markUnavailable = true
      details.push('diff unavailable')
    }
  } else {
    details.push('diff unavailable')
  }
  check()
  // Fallback when mark/diff is unavailable: compare a small poll snapshot
  // against the pre-wait baseline so one transient capture failure does
  // not doom the whole change wait. Region waits only trust a snapshot
  // whose returned capture rect matches the requested region.
  if (!changed && markUnavailable && typeof engine.driver?.snap === 'function') {
    if (regionReady) {
      if (changeBase && changeBaseRect) {
        try {
          const shot = await engine.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor(engine.guard), rect: changeBaseRect })
          if (!shot?.jpeg?.length || !matchesRegionCapture(shot, changeBaseRect)) {
            details.push('region snapshot unavailable')
          } else {
            const buf = jpegBytes(shot.jpeg)
            changed = buf.length !== changeBase.length || !buf.equals(changeBase)
            details.push(changed ? 'screen changed' : 'no change yet')
          }
        } catch { details.push('region snapshot unavailable') }
      } else {
        details.push(changeRegionError || 'region diff unavailable')
      }
    } else if (changeBase) {
      try {
        const shot = await engine.driver.snap({ maxEdge: 360, quality: 25, monitor: snapMonitor(engine.guard) })
        if (!shot?.jpeg?.length) throw Error('Empty change sample')
        const buf = jpegBytes(shot.jpeg)
        changed = buf.length !== changeBase.length || !buf.equals(changeBase)
        details.push(changed ? 'screen changed' : 'no change yet')
      } catch { details.push('snapshot unavailable') }
    }
  }
  return { changed, details }
}