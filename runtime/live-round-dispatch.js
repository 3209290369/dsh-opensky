// Dispatch and stop decisions for one live round. Each tool call receives
// exactly one outcome; completed calls are preserved when a later action fails
// so retrying the entire turn cannot duplicate a submission.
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