// LiveRunner guarded call facade: monitor resolution, guarded batch and call lifecycle.
import { resolveCallMonitor } from './live-call-start-monitor.js'
import { runGuardedCall } from './live-call-start-batch.js'
import { prepareTaskCall } from './live-task-window.js'
import { nextAutoOmitStreak } from './live-shot-policy.js'

export const liveCallStartMethods = {
  // Run one desktop tool call: steps through the Opensky guard/engine, snapshot after.
  startCall(block, steps, signal, options = {}) {
    const call = { ...block, steps, done: false }
    const state = { appForShortcutScan: null }
    call.promise = (async () => {
      // Suspend the barge-in watcher while our own input is on the wire: our own click resets the system idle counter.
      this.busy = true
      this.baseline = null
      try {
        const plan = await resolveCallMonitor(this, block.args)
        // Freeze the observation seen by the model for the whole assistant turn.
        // A second tool call in the same turn must not silently re-bind to the
        // fresh observation created after the first call (old coords would then
        // bypass staleness checks).
        const boundObsId = plan.requestedObsId || this.turnObsId || this.currentObsId || this.engine?.guard?.observation?.id || null
        const beforeObs = this.observationSnapshot()
        const taskGate = await prepareTaskCall(this, steps)
        if (!taskGate.ok) throw Error(taskGate.message)
        const beforeSnap = this.lastSnap
        const out = await runGuardedCall(this, steps, signal, {
          boundObsId, beforeObs, monitorChanged: plan.monitorChanged, knownCount: plan.knownCount,
          taskWindow: taskGate.taskWindow || null, screenshot: plan.screenshot, waitForSaveDialog: options.waitForSaveDialog === true,
          ...(typeof options.lightWhen === 'function' ? { lightWhen: options.lightWhen } : {}),
          ...(typeof options.lightFinalWhen === 'function' ? { lightFinalWhen: options.lightFinalWhen } : {}),
        }, state)
        if (out.attachImage && plan.screenshot === 'auto' && !this.latestZoom && !out.zoomRef) {
          const streak = nextAutoOmitStreak(beforeSnap, this.lastSnap, out.res)
          if (streak) { this.lastSnap.omittedStreak = streak; this.lastSnap.imageOmittedReason = 'unchanged'; Object.assign(out, { attachImage: false, imageOmittedReason: 'unchanged', omittedStreak: streak }) }
        }
        if (out.obsId) this.currentObsId = out.obsId
        else if (out.snapError || !out.readOnly) this.currentObsId = null
        call.done = true
        return out
      } finally {
        try {
          if (!signal?.aborted) await this.takeBaseline()
        } finally {
          this.busy = false
        }
        // Start the scan only after takeBaseline() so the single-threaded
        // helper finishes our activity RPC before the longer menu scan.
        if (!signal?.aborted && state.appForShortcutScan) this.scheduleShortcutScan(state.appForShortcutScan, signal)
      }
    })()
    return call
  },
}