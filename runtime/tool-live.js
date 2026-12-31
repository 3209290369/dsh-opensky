// opensky_live tool definition and realtime loop orchestration: pre-lock
// preparation, desktop lock, HUD/takeover lifecycle, borrow cleanup and
// workflow projection. Shared driver/shortcut/approval state comes from plugin-host.js.
import { bindDriverAbort } from './plugin-config.js'
import { liveToolMeta, liveOutput } from './plugin-contracts.js'
import { cancelledLiveValue, cancelledLiveOutcome, buildLiveResult, takeLiveProjection } from './tool-live-result.js'
import { startLiveHud, collectTakeoverResolution, failLiveHud, finishLiveHud, disposeLiveHud } from './tool-live-hud.js'
import { prepareLiveCall } from './tool-live-prepare.js'
import { createLiveStack } from './tool-live-stack.js'
import { cleanupLiveBorrow } from './tool-live-borrow.js'

export function createLiveTool(host, ctx) {
  const projections = new WeakMap()
  return {
    ...liveToolMeta,
    output: liveOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const prepared = await prepareLiveCall({ ctx, exec, args })
      if (prepared.cancelled) return cancelledLiveValue()
      const {
        goal, signal, config, attachments, llm,
        liveProvider, liveModel, effort, routeSource, liveCfg, client, fastStream, transport,
      } = prepared
      // The desktop helper is created/restarted only inside withDesktopLock,
      // so validation failures never start PowerShell and queued calls cannot
      // replace a driver still in use.
      let drv = null
      let browserLane = null
      let runner = null
      let hud = null
      let offStop = null
      let offDriverAbort = null
      const stopCtrl = new AbortController()
      let helperStop = null
      let resolution = null
      let out = null
      try {
        if (signal.aborted) out = cancelledLiveOutcome()
        else if (!await host.withDesktopLock(runLocked, signal)) out = cancelledLiveOutcome()
        async function runLocked() {
          if (signal.aborted) {
            out = cancelledLiveOutcome()
            return
          }
          // Start/rebind the helper only after taking the global desktop lock
          // and finishing all route/model checks above.
          host.clearAllPending()
          const got = await host.ensureDriver()
          drv = got.driver
          offDriverAbort = bindDriverAbort(signal, () => drv)
          if (signal.aborted) {
            out = cancelledLiveOutcome()
            return
          }
          ({ browserLane, runner } = createLiveStack({
            host, config, exec, signal, drv, bounds: got.bounds, llm, attachments,
            liveProvider, liveModel, effort, liveCfg, fastStream, client, transport, routeSource,
          }))
          await startLiveHud({
            host,
            runner,
            config,
            stopCtrl,
            setHud: (value) => { hud = value },
            setOffStop: (value) => { offStop = value },
            onHelperStop: (info) => { helperStop = info },
          })
          if (signal.aborted) {
            out = cancelledLiveOutcome()
            try { browserLane?.close() } catch {}
            return
          }
          hud.begin(goal)
          let runError = null
          try {
            // LiveSession now owns both stop sources. Do not abort the same
            // helper twice (especially during the borrow cleanup grace period).
            offDriverAbort?.()
            offDriverAbort = null
            out = await runner.run(goal, {
              signal,
              externalStop: stopCtrl.signal,
              maxSeconds: args?.maxSeconds,
              maxRounds: args?.maxRounds,
              record: args?.record === true || (typeof args?.workflowName === 'string' && args.workflowName.trim().length > 0),
              workflowName: typeof args?.workflowName === 'string' ? args.workflowName : null,
            })

            // If the stop came from the takeover helper (Esc / hotkey / HUD Take
            // over), keep the mask+panel alive briefly (still under the desktop
            // lock) so the user can type one message or end the takeover.
            resolution = await collectTakeoverResolution({ hud, config, signal, helperStop, out })
          } catch (err) {
            runError = err
          } finally {
            try { browserLane.close() } catch {}
            await cleanupLiveBorrow({ config, out, helperStop, signal, drv })
          }
          if (runError) {
            failLiveHud(hud, runError)
            throw runError
          }
          finishLiveHud({ hud, out, helperStop, resolution })
        }

        const { value, content } = buildLiveResult(args, out, liveOutput)
        if (content) projections.set(exec, { content })
        return value
      } finally {
        try { offDriverAbort?.() } catch {}
        disposeLiveHud({ host, hud, offStop })
      }
    },
    projectContent(exec, result) {
      return takeLiveProjection(projections, exec, result)
    },
  }
}