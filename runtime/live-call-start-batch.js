// Guarded call batch: engine exclusive run, zoom storage, read-only fast path, settle and post-call snapshot.
import { refreshCallSnapshot } from './live-call-start-refresh.js'; import { createCallTimer } from './perf-trace.js'; import { finishDeferredReflection } from './engine-steps.js'
import { bindOpenedTaskWindow } from './live-task-window.js'; import { waitForSaveAsDialog } from './live-save-dialog.js'

export async function runGuardedCall(host, steps, signal, { boundObsId, beforeObs, monitorChanged, knownCount, taskWindow = null, screenshot = 'auto', waitForSaveDialog = false, lightWhen = null, lightFinalWhen = null }, state) {
  return host.engine.exclusive(async () => {
    const tm = createCallTimer()
    signal.throwIfAborted()
    const guard = host.engine?.guard
    const ocrBefore = guard?.ocr || null
    host.engine.lastOpenedWindow = null
    const res = await host.engine.runSteps(steps, {
      check: () => signal.throwIfAborted(),
      verify: host.stepVerify,
      reflect: !host.stepVerify,
      // Fail closed on a missing observation; never execute blind coordinates.
      requireObservation: true, ...(lightWhen || lightFinalWhen ? {} : { deferReflect: true }),
      ...(boundObsId ? { observationId: boundObsId } : {}),
      ...(taskWindow ? { taskWindow } : {}),
    })
    tm.lap('stepsMs')
    const boundOpened = bindOpenedTaskWindow(host, steps, host.engine)
    if (res && boundOpened?.hwnd) res.notes = [...(res.notes || []), `Task window bound: hwnd ${boundOpened.hwnd}${boundOpened.pid != null ? ` pid ${boundOpened.pid}` : ''}${boundOpened.title ? ` "${String(boundOpened.title).replace(/\s+/g, ' ').trim().slice(0, 60)}"` : ''}.`]
    if (signal?.aborted) throw signal.reason || Error('Cancelled')
    let zoomRef = null
    let zoomMeta = null
    if (res?.zoom?.jpeg) {
      try {
        zoomRef = await host.saveFrame(res.zoom.jpeg, signal)
        zoomMeta = { width: res.zoom.width, height: res.zoom.height, bytes: res.zoom.bytes }
      } catch {
        signal?.throwIfAborted()
        host.diag({ type: 'zoom-storage-failed' })
        res.notes ??= []
        res.notes.push('Zoom unavailable: attachment storage failed. Use the full screenshot only; do not guess small targets.')
      }
    }
    tm.lap('zoomMs')
    const last = [...steps].reverse().find((s) => !['label', 'box', 'line'].includes(s.action))
    // Read-only batches keep the existing screenshot/observation and skip settle, refresh and app card.
    const onlyReadOnly = steps.length > 0 && steps.every((s) => ['zoom', 'zoomTo', 'get_state', 'list_windows'].includes(s.action))
    const readOnly = onlyReadOnly && !monitorChanged && !res?.stale && !/^(?:Zoom failed|Nothing executed)/.test(String(res?.result || ''))
    if (readOnly) {
      const keptObsId = boundObsId || host.currentObsId || host.engine?.guard?.observation?.id || null
      const shot = screenshot === 'always' && host.lastSnap?.ref ? host.lastSnap.ref : null
      const afterObs = host.observationSnapshot()
      if (signal?.aborted) throw signal.reason || Error('Cancelled')
      const perf = host.lastCallPerf = tm.finish()
      return { frameKey: host.lastSnap?.key, res, ref: shot, attachImage: !!shot, snapError: null, controls: '', appCard: '', obsId: null, keptObsId, readOnly: true, browser: '', zoomRef, zoomMeta, fg: null, beforeObs, afterObs, monitor: host.lastSnap?.monitor || null, capture: host.lastSnap?.capture || null, perf }
    }
    // A trailing wait >=150ms or a verified-stable end stands in for settling; env override stays strict.
    const verifiedStable = res?.stableAtEnd && process.env.DSH_OPENSKY_LIVE_SETTLE === undefined && !monitorChanged && knownCount === 1
    const alreadyWaited = !res?.interrupted && !res?.stale && (verifiedStable ||
      (last?.action === 'wait' && (Number(last.seconds) || 0) >= 0.15))
    // Stale/failed/read-only batches changed nothing: skip the settle poll.
    const noMutation = !res?.mutated; if (waitForSaveDialog && !noMutation && !res?.stale) await waitForSaveAsDialog(host, signal)
    // Intermediate keyboard early batch with another queued step: skip settle/numbered UIA, still rebind a plain frame.
    const keyboardOnly = steps.length > 0 && steps.every((s) => s.action === 'press' || s.action === 'type')
    const lightReady = !res?.stale && !res?.interrupted && !res?.reflection?.pause && !signal?.aborted
    const lightSnapshot = lightReady && ((keyboardOnly && typeof lightWhen === 'function' && lightWhen() === true) ||
      (typeof lightFinalWhen === 'function' && lightFinalWhen(res) === true))
    const settled = !(alreadyWaited || noMutation) && !lightSnapshot
    if (!lightSnapshot && settled) host.onProgress?.({ type: 'verifying' })
    const settleState = await host.waitScreenSettled({ skip: !settled, signal, startedAt: host.engine?.lastActionAt ?? null, deferFinal: true })
    tm.lap('settleMs')
    signal.throwIfAborted()
    const beforeDiff = res?.pendingReflect ? { beforeDiff: true, beforeTarget: res.pendingReflect.targetRect || null } : {}
    const refreshed = await refreshCallSnapshot(host, steps, guard, ocrBefore, settled, signal, { light: lightSnapshot, ...beforeDiff, settle: settleState })
    tm.lap('refreshMs')
    signal.throwIfAborted(); if (res?.pendingReflect) await finishDeferredReflection(guard, res, refreshed.markDiff || null)
    const { ref, snapError, controls, browser, obsId, monInfo } = refreshed
    let appCard = '', fgApp = null
    try {
      fgApp = host.lastSnap?.fg || host.engine?.guard?.observation?.app
      if (!lightSnapshot) { appCard = host.shortcutCardFor(fgApp); state.appForShortcutScan = fgApp }
    } catch {}
    const afterObs = host.observationSnapshot()
    if (signal?.aborted) throw signal.reason || Error('Cancelled')
    const perf = host.lastCallPerf = tm.finish()
    return { frameKey: host.lastSnap?.key, res, ref, attachImage: screenshot !== 'none', snapError, controls, appCard, obsId, browser, zoomRef, zoomMeta, fg: fgApp, beforeObs, afterObs, monitor: monInfo, capture: host.lastSnap?.capture || null, perf }
  })
}