// Direct model gateway transport for opensky_live: route hedging, keep-alive
// preconnect, first-token stall hedge and fallback to DSH llm.stream.
import { join } from 'node:path'
import { appendDiag } from './diagnostics.js'
import { createFastClient } from '../fast-client.js'
import { hedgedStream, abortableRelay } from '../fast-client.js'
import { resolveHedgeRoutes, liveReasoningEffort } from './plugin-config.js'

export async function buildFastStream({
  ctx, exec, llm, config, liveProvider, liveModel, effort, routeSource, routed, liveCfg, signal, lookup, canUse, client,
}) {
  let fastStream = null
  let transport = 'dsh'
  // ---- Hedging against gateway first-token stalls ----------------------
  // If the primary direct stream emits nothing within hedgeMs (real runs
  // measured 10–52 s stalls on an image-heavy first round), a second stream
  // is started on the hedge route (config live.hedge → live.fallback if it
  // differs from the primary; otherwise a fresh retry of the primary) and
  // whichever yields the first chunk wins. Configure with:
  //   live.hedge = { provider, model }, live.hedgeMs (default 0)
  //   env DSH_OPENSKY_HEDGE_MS (0 disables)
  let hedgeMs = Number(process.env.DSH_OPENSKY_HEDGE_MS)
  if (process.env.DSH_OPENSKY_HEDGE_MS === undefined || process.env.DSH_OPENSKY_HEDGE_MS === '') hedgeMs = Number(liveCfg?.live?.hedgeMs)
  if (!Number.isFinite(hedgeMs)) hedgeMs = 0
  hedgeMs = Math.max(0, Math.min(20000, hedgeMs))
  let hedgeCandidates = []
  let hedgeExhausted = false
  if (signal.aborted) return { cancelled: true }
  if (client) {
    transport = 'direct'
    // Establish the keep-alive TLS connection while the first snapshot is taken.
    try { client.preconnect?.().catch?.(() => {}) } catch {}
    const same = (p, m) => p === liveProvider && m === liveModel
    const cands = resolveHedgeRoutes({
      cfg: liveCfg,
      routeSource,
      primaryProvider: liveProvider,
      primaryModel: liveModel,
    })
    const seen = new Set()
    for (const c of hedgeMs > 0 ? cands : []) {
      if (signal.aborted) return { cancelled: true }
      if (same(c.provider, c.model)) continue
      const key = `${c.provider}/${c.model}`
      if (seen.has(key)) continue
      seen.add(key)
      try {
        if (!(await canUse(c.provider, c.model))) continue
        if (signal.aborted) return { cancelled: true }
        const hEffort = await liveReasoningEffort(ctx, exec, c.provider, c.model, routed?.reasoningEffort, liveCfg?.live?.effort, lookup)
        const hClient = await createFastClient({ ctx, provider: c.provider, model: c.model, reasoningEffort: hEffort })
        if (!hClient) continue
        if (signal.aborted) return { cancelled: true }
        try { hClient.preconnect?.().catch?.(() => {}) } catch {}
        hedgeCandidates.push({ client: hClient, provider: c.provider, model: c.model, ...(hEffort !== undefined ? { reasoningEffort: hEffort } : {}) })
      } catch {}
    }
    const liveLogFile = join(config.dataDir, 'live.log')
    const primaryCandidate = { client, provider: liveProvider, model: liveModel, ...(effort !== undefined ? { reasoningEffort: effort } : {}) }
    fastStream = (opts) => (async function* () {
      const { imageData: _imageData, ...dshOptions } = opts
      let started = false
      // One direct attempt (hedged), one plain direct retry (stale keep-alive
      // socket / hiccup before anything was emitted), then DSH's llm.stream.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const stream = attempt === 0 && hedgeMs > 0 && !hedgeExhausted
            ? hedgedStream({
                options: opts,
                primary: primaryCandidate,
                alternates: hedgeCandidates,
                hedgeMs,
                onHedge: (info) => appendDiag(liveLogFile, { type: 'hedge', attempt, ...info }),
                onHedgeError: (info) => {
                  appendDiag(liveLogFile, { type: 'hedge-error', attempt, ...info })
                  // Drop a failed hedge route for the rest of this run; once
                  // every configured candidate has failed, stop hedging and
                  // use only the primary route on later rounds.
                  if (!hedgeExhausted && hedgeCandidates.length) {
                    const before = hedgeCandidates.length
                    if (info?.provider && info?.model) {
                      hedgeCandidates = hedgeCandidates.filter((c) => c.provider !== info.provider || c.model !== info.model)
                    }
                    if (hedgeCandidates.length === 0 && before > 0) hedgeExhausted = true
                  }
                },
              })
            : client.stream(opts)
          for await (const chunk of abortableRelay(stream, opts.signal)) { started = true; yield chunk }
          return
        } catch (err) {
          if (started || opts.signal?.aborted) throw err
          if (err?.retryWithDsh === false) throw err
          if (attempt === 1) {
            for await (const chunk of abortableRelay(llm.stream(dshOptions), opts.signal)) {
              started = true
              yield chunk
            }
            return
          }
        }
      }
    })()
  }
  return { fastStream, transport }
}
