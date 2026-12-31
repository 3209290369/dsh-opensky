// Dispatch and stop decisions for one live round. Each tool call receives
// exactly one outcome; completed calls are preserved when a later action fails
// so retrying the entire turn cannot duplicate a submission.
import { openBatchPrefix, openBatchReady } from './live-round-plan.js'

const round1 = (n) => Math.round(n * 10) / 10
function sumPerf(a, b) {
  if (!a && !b) return null
  const out = {}
  for (const src of [a, b]) {
    for (const [key, value] of Object.entries(src || {})) {
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = round1((out[key] || 0) + value)
    }
  }
  return Object.keys(out).length ? out : null
}

async function runLiveOpenBatch(runner, block, steps, prefix, signal) {
  const openStep = steps[0]
  const rest = steps.slice(1)
  const first = await runner.startCall({ ...block, steps: [openStep] }, [openStep], signal, {
    lightFinalWhen: (res) => openBatchReady(prefix.app, res) != null,
  }).promise
  const firstRes = first?.res || {}
  if (!first || first.snapError || firstRes.stale || firstRes.interrupted || firstRes.reflection?.pause) {
    return first ? { ...first, openBatchStopped: true } : first
  }
  const ready = openBatchReady(prefix.app, first.res)
  if (!ready) return { ...first, openBatchStopped: true }
  signal?.throwIfAborted()
  runner.turnObsId = runner.currentObsId || null
  let second
  try {
    second = await runner.startCall({ ...block, steps: rest }, rest, signal).promise
  } catch (error) {
    throw Error(`The open step (${prefix.app}) already executed; the remaining ${rest.length} step(s) failed: ${error?.message || error}. Inspect the screen before retrying.`)
  }
  const secondRes = second?.res || {}
  const trace = [
    ...(Array.isArray(firstRes.trace) ? firstRes.trace : []),
    ...(Array.isArray(secondRes.trace) ? secondRes.trace : []),
  ]
  return {
    ...second,
    res: {
      ...secondRes,
      result: `${ready.summary}\n\n${secondRes.result || ''}`,
      ...(trace.length ? { trace } : {}),
    },
    beforeObs: first.beforeObs ?? second?.beforeObs,
    perf: sumPerf(first.perf, second?.perf),
  }
}

export async function runLiveBlock(runner, block, steps = block.steps, signal, round = 0) {
  runner.onProgress?.({ type: 'call-start', round, id: block.id, steps: steps.map(s => s.action) })
  const prefix = openBatchPrefix(steps)
  return prefix ? runLiveOpenBatch(runner, block, steps, prefix, signal) : runner.startCall(block, steps, signal).promise
}

export function stopAfter(out) {
  const { reflection, stale, interrupted } = out.res
  if (reflection?.pause) return 'pause'
  if (out.snapError || stale || interrupted || reflection?.batchStopped || reflection?.stop) return 'replan'
  return null
}

export async function dispatchRound(plan, session, execute, recover) {
  const results = []
  let stop = null
  let failure = null
  for (const block of plan.calls) {
    if (block.error) {
      results.push({ block, error: block.error })
      continue
    }
    if (stop) {
      results.push({ block, skipped: 'Skipped: a previous call stopped this turn. Check the latest screen before replanning.' })
      continue
    }
    try {
      session.check()
      const out = await execute(block)
      results.push({ block, out })
      stop = stopAfter(out)
    } catch (err) {
      const message = err?.message || String(err)
      if (!session.signal.aborted && /^(?:No control named|Expected one matching control|Unknown control id|Numbered observation|StaleObservation)/.test(message)) {
        const out = await recover(message)
        results.push({ block, out })
        stop = 'replan'
      } else {
        failure = message
        stop = 'failed'
        const clean = message.replace(/[.\s]+$/, '') || 'desktop call failed'
        results.push({ block, skipped: `Interrupted: ${clean}. Some actions may have executed; verify before retrying.` })
      }
    }
  }
  return { results, stop, failure }
}