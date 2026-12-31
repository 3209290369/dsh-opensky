// Hedged direct model stream against gateway first-token stalls.
import { createHedgeRuntime } from './stream-hedge-runtime.js'
import { hedgeCandidates, createHedgeOpener } from './stream-hedge-candidates.js'
import { raceHedgeLegs } from './stream-hedge-race.js'

export { abortableRelay } from './stream-abort-relay.js'

/**
 * Hedge a direct stream against gateway stalls.
 *
 * The primary stream starts immediately. If it emits nothing within hedgeMs
 * (measured 10–52 s first-token stalls on some gateways), a second stream is
 * started — `alternate` (another provider/model) when given, otherwise a fresh
 * retry of the primary. Whichever stream yields the first chunk wins and the
 * loser is aborted before anything was yielded from it, so chunks from two
 * streams are never mixed.
 *
 * @param {object} opts
 * @param {object} opts.options   stream options (messages, tools, signal, imageData, …)
 * @param {{client:object, provider:string, model:string, reasoningEffort?:string}} opts.primary
 * @param {{client:object, provider:string, model:string, reasoningEffort?:string}|null} [opts.alternate]
 * @param {Array<{client:object, provider:string, model:string, reasoningEffort?:string}>} [opts.alternates]
 *        Ordered hedge routes; if one fails before emitting, the next is tried.
 * @param {number} [opts.hedgeMs=6000]  0 disables hedging
 * @param {(info:object)=>void} [opts.onHedge]
 * @param {(info:object)=>void} [opts.onHedgeError]
 */
export async function* hedgedStream({ options, primary, alternate = null, alternates = null, hedgeMs = 6000, onHedge, onHedgeError }) {
  const runtime = createHedgeRuntime(options)
  const { open, advance, close, wait, throwIfAborted } = runtime
  let first = null
  let second = null
  try {
    throwIfAborted()
    first = open(primary, 'primary')
    let pending = advance(first)
    if (hedgeMs > 0) {
      let hedgeTimer = null
      const timeout = new Promise((resolve) => {
        hedgeTimer = setTimeout(() => { hedgeTimer = null; resolve({ timedOut: true }) }, hedgeMs)
        hedgeTimer.unref?.()
      })
      let raced
      try {
        raced = await wait(Promise.race([
          pending.then((r) => ({ timedOut: false, r })),
          timeout,
        ]))
      } finally {
        if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null }
      }
      if (!raced.timedOut) {
        // Primary produced its first event in time: commit to it.
        if (raced.r.error) throw raced.r.error
        if (raced.r.done) return
        yield raced.r.value
        pending = advance(first)
      } else {
        throwIfAborted()
        // Stalled: start a hedge from the configured alternates, or a fresh
        // retry of primary when there are none. If an alternate fails before
        // emitting, try the next alternate instead of abandoning fallback.
        const candidates = hedgeCandidates(alternate, alternates)
        const openNext = createHedgeOpener({ runtime, primary, candidates, first, hedgeMs, onHedge, onHedgeError })
        second = openNext()
        const winner = yield* raceHedgeLegs({ runtime, first, second, firstPending: pending, openNext, onHedgeError })
        if (!winner) return
        pending = advance(winner)
      }
    } else {
      const r = await wait(pending)
      if (r.error) throw r.error
      if (r.done) return
      yield r.value
      pending = advance(first)
    }
    for (;;) {
      const r = await wait(pending)
      if (r.error) throw r.error
      if (r.done) break
      yield r.value
      pending = advance(r.entry)
    }
  } finally {
    runtime.finish()
  }
}