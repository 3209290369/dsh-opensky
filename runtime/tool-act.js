// opensky_act direct tool: outer model sends guarded batches, no inner vision-model loop.
// focus211: while the outer model streams opensky_act arguments, the leading safe
// keyboard prefix runs during streaming; follow-up batches coalesce briefly, and a
// committed stream end skips the remaining wait; the real call reuses every step once.
import { join } from 'node:path'
import { readConfig, bindDriverAbort, getAttachmentStore } from './plugin-config.js'
import { actOutput, actToolMeta } from './plugin-contracts.js'
import { planRound, openBatchPrefix } from './live-round-plan.js'
import { normalizeMonitorArg } from './live-contract.js'
import { normalizeScreenshotMode } from './live-shot-policy.js'
import { createActSessions, resetTakeoverState } from './tool-act-session.js'
import { runActCall, runActOpenBatch } from './tool-act-run.js'
import { createActPrefetcher, canonicalStep } from './tool-act-prefetch.js'
import { appendDiag } from './diagnostics.js'

const cancelledAct = () => ({ ok: false, result: 'Cancelled by user.', image: 'not-attached: no screenshot', elapsedMs: 0 })
const POINTER_OR_REGION = new Set(['click', 'double_click', 'right_click', 'drag', 'scroll', 'move', 'copy_region', 'zoom', 'zoomTo'])
const isPointerOrRegion = (step) => POINTER_OR_REGION.has(step?.action) && !(step.action === 'scroll' && step.x == null && step.y == null)
const firstParagraph = (text) => String(text || '').split('\n\n')[0]
const withWarnings = (value, warnings) => (warnings.length ? { ...value, result: `${warnings.join('\n')}\n\n${value.result}` } : value)
const screenshotNoneText = 'Full screenshot omitted for this call (screenshot:"none"). Use the current Observation ID and controls; request an image with {"screenshot":"always","steps":[{"action":"get_state","effect":"none"}]} or zoom when you need to see the screen.'
const attachedText = 'A fresh screenshot of the screen after those actions is attached.'
const unchangedLine = /Screen unchanged from the previous screenshot;[^\n]*/
const omitAttached = (value) => ({
  ...value,
  image: 'not-attached: omitted',
  result: String(value.result || '').replace(attachedText, screenshotNoneText),
})

export function createActTool(host, ctx, deps = {}) {
  const projections = new WeakMap()
  const sessions = createActSessions({ host, ...(deps.buildStack ? { buildStack: deps.buildStack } : {}) })

  async function runPrepared(prepared, exec, { fresh = false, lightWhen = null } = {}) {
    const { config, attachments, args, steps } = prepared
    const signal = exec.signal ?? new AbortController().signal
    const owner = exec.agent?.session ?? exec.agent ?? null
    let session = null
    let outValue = null
    let acquired = false
    let failure = null
    try {
      acquired = await host.withDesktopLock(async () => {
        if (signal.aborted) return
        host.clearPending?.(owner)
        const got = await host.ensureDriver()
        const drv = got.driver
        let off = null
        let ran = false
        try {
          off = bindDriverAbort(signal, () => drv)
          if (signal.aborted) { outValue = cancelledAct(); return }
          session = sessions.acquire({ owner, drv, bounds: got.bounds, config, exec, signal, attachments })
          if (fresh) {
            try { session.runner.invalidateSnapForFailure?.() } catch {}
            resetTakeoverState(session.guard)
          }
          outValue = openBatchPrefix(steps)
            ? await runActOpenBatch({ runner: session.runner, steps, args, signal })
            : await runActCall({ runner: session.runner, steps, args, signal, lightWhen })
          ran = true
        } finally {
          try { off?.() } catch {}
          if (config.mode === 'borrow') {
            if (ran && !signal.aborted && !drv.cancelled && typeof drv.borrowRelease === 'function') {
              try { await drv.borrowRelease() } catch {}
            } else if (!drv.cancelled && typeof drv.borrowReset === 'function') {
              try { await drv.borrowReset() } catch {}
            }
          }
        }
      }, signal)
    } catch (error) {
      failure = error
    }
    if (failure) {
      try { sessions.drop(owner, session) } catch {}
      throw failure
    }
    if (!acquired) return { value: cancelledAct(), outValue: { ref: null } }
    if (session) sessions.finish(session)
    if (!outValue) outValue = { ...cancelledAct(), ref: null }
    const value = { ok: outValue.ok, result: outValue.result, image: outValue.image, elapsedMs: outValue.elapsedMs }
    return { value, outValue }
  }

  function prepare(args) {
    const config = readConfig()
    if (config.modeError) throw Error(config.modeError)
    const attachments = getAttachmentStore(ctx)
    const block = {
      id: 'act', index: 0, name: 'desktop',
      args: JSON.stringify({ steps: args.steps, monitor: args.monitor, screenshot: args.screenshot ?? 'auto' }),
    }
    const plan = planRound([block], 1, (value) => normalizeMonitorArg(value, null), { allowOpenBatch: true })
    if (plan.error) throw Error(plan.error)
    return { config, attachments, args, steps: plan.calls[0].steps }
  }

  function startEarly({ agent, callId, steps, step, monitor, observationId, hasQueuedSteps }) {
    if (host.isDisposed?.()) return null
    const rawSteps = Array.isArray(steps) ? steps : [step]
    if (!rawSteps.length) return null
    const earlyArgs = { steps: rawSteps, screenshot: 'auto' }
    if (monitor !== undefined) earlyArgs.monitor = monitor
    if (observationId !== undefined) earlyArgs.observation_id = observationId
    let prepared
    try {
      const config = readConfig()
      if (config.modeError) return null
      const attachments = getAttachmentStore(ctx)
      const block = {
        id: 'act', index: 0, name: 'desktop',
        args: JSON.stringify({ steps: rawSteps, monitor: earlyArgs.monitor, screenshot: 'auto' }),
      }
      const plan = planRound([block], 1, (value) => normalizeMonitorArg(value, null))
      if (plan.error) return null
      prepared = { config, attachments, args: earlyArgs, steps: plan.calls[0].steps }
    } catch {
      return null
    }
    const controller = new AbortController()
    const exec = { name: 'opensky_act', callId, agent, signal: controller.signal }
    const keyboardOnly = prepared.steps.length > 0 &&
      prepared.steps.every((s) => s.action === 'press' || s.action === 'type')
    const lightWhen = keyboardOnly && typeof hasQueuedSteps === 'function' ? hasQueuedSteps : null
    const promise = (async () => {
      const done = await runPrepared(prepared, exec, { lightWhen })
      return { ...done, steps: prepared.steps, monitor: earlyArgs.monitor ?? null }
    })()
    promise.catch(() => {})
    return { steps: prepared.steps, monitor: earlyArgs.monitor ?? null, controller, promise }
  }

  function logPrefetch(fields) {
    if (!prefetcher) return
    try {
      appendDiag(join(readConfig().dataDir, 'live.log'), { type: 'act-prefetch', ...fields })
    } catch {}
  }

  const prefetcher = deps.prefetch === false || typeof ctx?.on !== 'function' ? null : createActPrefetcher({
    start: startEarly,
    ...(deps.prefetchCoalesceMs !== undefined ? { coalesceMs: deps.prefetchCoalesceMs } : {}),
    interrupted: ({ step, steps, why }) => {
      try {
        appendDiag(join(readConfig().dataDir, 'live.log'), {
          type: 'act-prefetch-interrupted',
          action: step?.action || 'desktop',
          why,
          ...(Array.isArray(steps) && steps.length > 1 ? { steps: steps.length } : {}),
        })
      } catch {}
    },
  })
  let offStream = null
  if (prefetcher) {
    try { offStream = ctx.on('agent/assistant-stream', (payload) => prefetcher.onFrame(payload)) } catch {}
  }
  host.onDispose?.(() => {
    try { offStream?.() } catch {}
    try { prefetcher?.dispose() } catch {}
  })

  function setProjection(exec, args, value, ref) {
    const text = actOutput.render(args, value)[0].text
    projections.set(exec, { content: [{ type: 'text', text }, { type: 'image', attachment: ref }] })
  }

  function finalizeImage(value, mode, outValue) {
    if (mode === 'none') {
      const next = value.image === 'attached' ? omitAttached(value) : value
      return { value: next, ref: null }
    }
    if (mode === 'always' && value.image !== 'attached' && (outValue?.omittedRef || outValue?.ref)) {
      const ref = outValue.ref || outValue.omittedRef
      return {
        value: { ...value, image: 'attached', result: String(value.result || '').replace(unchangedLine, attachedText) },
        ref,
      }
    }
    return { value, ref: value.image === 'attached' ? (outValue?.ref || null) : null }
  }

  function finishSingleEarly(resolved, prepared, exec, warnings) {
    const { value: base, ref } = finalizeImage(resolved.value, normalizeScreenshotMode(prepared.args.screenshot), resolved.outValue)
    const value = withWarnings(base, warnings)
    if (value.image === 'attached' && ref) setProjection(exec, prepared.args, value, ref)
    return value
  }

  const resolvedSteps = (resolved) => Array.isArray(resolved?.steps) && resolved.steps.length ? resolved.steps : []
  const countEarlySteps = (resolvedList) => resolvedList.reduce((sum, resolved) => sum + resolvedSteps(resolved).length, 0)

  const earlySummary = (resolvedList) => {
    const count = countEarlySteps(resolvedList)
    if (count <= 1) return `First step already completed early: ${firstParagraph(resolvedList[0]?.value?.result)}`
    return `First ${count} steps already completed early during streaming:\n${resolvedList.map((r) => `- ${firstParagraph(r.value.result)}`).join('\n')}`
  }

  function finishEarlyAll(prepared, exec, resolvedList, warnings) {
    const mode = normalizeScreenshotMode(prepared.args.screenshot)
    const last = resolvedList[resolvedList.length - 1]
    const { value: base, ref } = finalizeImage(last.value, mode, last.outValue)
    const earlier = resolvedList.slice(0, -1).map((r) => `- ${firstParagraph(r.value.result)}`).join('\n')
    const count = countEarlySteps(resolvedList)
    let value = {
      ...base,
      ok: resolvedList.every((r) => r.value?.ok === true),
      result: `First ${count} steps already completed early during streaming:\n${earlier}\n\n${base.result}`,
      elapsedMs: resolvedList.reduce((sum, r) => sum + (Number(r.value?.elapsedMs) || 0), 0),
    }
    value = withWarnings(value, warnings)
    if (value.image === 'attached' && ref) setProjection(exec, prepared.args, value, ref)
    return value
  }

  async function finishRemainingEarly(resolvedList, prepared, exec, remaining, warnings) {
    const args = prepared.args
    const mode = normalizeScreenshotMode(args.screenshot)
    const earlyCount = countEarlySteps(resolvedList)
    const last = resolvedList[resolvedList.length - 1]
    const stopIndex = remaining.findIndex(isPointerOrRegion)
    const runnable = stopIndex >= 0 ? remaining.slice(0, stopIndex) : remaining
    const skipped = stopIndex >= 0 ? remaining.length - stopIndex : 0
    const staleNote = stopIndex >= 0
      ? `StaleObservation: the interface already changed earlier in this batch, so old screenshot coordinates/tokens/regions cannot be reused for another pointer or region action. Stopped before step ${earlyCount + stopIndex + 1}; ${skipped} action(s) were skipped. Earlier steps in this batch already executed — inspect the fresh screenshot and do not repeat them. Use the fresh screenshot.`
      : ''
    const head = earlySummary(resolvedList)
    let remainingDone = null
    if (runnable.length) {
      const callArgs = mode === 'none' ? { ...args, screenshot: 'none' } : { ...args, screenshot: 'always' }
      try {
        remainingDone = await runPrepared({ ...prepared, args: callArgs, steps: runnable }, exec)
      } catch (error) {
        const priorAction = resolvedSteps(last)[0]?.action || 'desktop action'
        const prior = earlyCount === 1
          ? `The early first step (${priorAction}) already executed before the stream finished.`
          : `The ${earlyCount} early steps already executed before the stream finished.`
        throw Error(`${prior} The remaining steps failed: ${error?.message || error}. Inspect the screen before retrying.`)
      }
    }
    let value
    let ref = null
    if (remainingDone) {
      let text = `${head}\n\n${remainingDone.value.result}`
      if (staleNote) text += `\n\n${staleNote}`
      value = {
        ok: resolvedList.every((r) => r.value?.ok === true) && remainingDone.value.ok && !staleNote,
        result: text,
        image: remainingDone.value.image,
        elapsedMs: resolvedList.reduce((sum, r) => sum + (Number(r.value?.elapsedMs) || 0), 0) + remainingDone.value.elapsedMs,
      }
      if (remainingDone.value.image === 'attached') ref = remainingDone.outValue?.ref || null
    } else {
      const lastValue = last.value
      const header = resolvedList.length === 1
        ? ''
        : `Earlier steps already completed early during streaming:\n${resolvedList.slice(0, -1).map((r) => `- ${firstParagraph(r.value.result)}`).join('\n')}\n\n`
      const finalized = finalizeImage(
        { ...lastValue, ok: false, result: `${header}${lastValue.result}${staleNote ? `\n\n${staleNote}` : ''}` },
        mode,
        last.outValue,
      )
      value = finalized.value
      ref = finalized.ref
    }
    value = withWarnings(value, warnings)
    if (value.image === 'attached' && ref) setProjection(exec, args, value, ref)
    return value
  }

  async function waitRecords(entry, signal) {
    const records = entry.records || []
    const abortActive = () => {
      for (const record of records) {
        if (record.settled) continue
        try { record.controller?.abort?.(signal.reason) } catch {}
      }
    }
    if (signal.aborted) {
      abortActive()
      return { aborted: true }
    }
    let off = () => {}
    const aborted = new Promise((resolve) => {
      off = () => {
        abortActive()
        resolve({ aborted: true })
      }
      signal.addEventListener('abort', off, { once: true })
      if (signal.aborted) off()
    })
    try {
      const settled = Promise.all(records.map((record) => record.promise.then(
        (value) => ({ ok: true, value }),
        (error) => ({ ok: false, error }),
      ))).then((results) => ({ results }))
      return await Promise.race([settled, aborted])
    } finally {
      signal.removeEventListener('abort', off)
    }
  }

  return {
    ...actToolMeta,
    output: actOutput,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      if (!Array.isArray(args?.steps) || !args.steps.length) throw Error('steps is required (1–32 desktop actions)')
      const signal = exec.signal ?? new AbortController().signal
      const owner = exec.agent?.session ?? exec.agent ?? null
      const entry = prefetcher?.take(exec.agent, exec.callId) || null
      if (signal.aborted) {
        for (const record of entry?.records || []) {
          if (!record.settled) try { record.controller?.abort?.(signal.reason) } catch {}
        }
        return cancelledAct()
      }
      let prepared = null
      let planError = null
      try { prepared = prepare(args) } catch (error) { planError = error }
      if (planError) {
        if (entry) {
          const records = entry.records || []
          if (records.length) await Promise.all(records.map((record) => record.promise.catch(() => {})))
          const done = records.filter((record) => record.status === 'done').length
          if (done > 0) {
            const earlySteps = records.flatMap((record) => record.steps || [])
            const label = earlySteps.length === 1
              ? `The early first step (${earlySteps[0]?.action || 'action'})`
              : `The early steps (${earlySteps.length} executed)`
            throw Error(`${planError.message} ${label} already executed; verify the screen before retrying.`)
          }
        }
        throw planError
      }
      const warnings = prefetcher?.takeWarnings(owner) || []
      if (entry && entry.records?.length) {
        const records = entry.records
        const recordSteps = (record) => Array.isArray(record?.steps) && record.steps.length ? record.steps : []
        const allEarlySteps = records.flatMap(recordSteps)
        if (entry.interrupted) {
          const completed = records.filter((record) => record.status === 'done' && record.value?.value)
          const exact = completed.length === records.length && allEarlySteps.length === prepared.steps.length &&
            allEarlySteps.every((step, i) => canonicalStep(prepared.steps[i]) === canonicalStep(step))
          logPrefetch({ reused: exact, steps: allEarlySteps.length, batches: records.length })
          if (exact) {
            const list = records.map((record) => record.value)
            return list.length === 1
              ? finishSingleEarly(list[0], prepared, exec, warnings)
              : finishEarlyAll(prepared, exec, list, warnings)
          }
          return {
            ok: false,
            result: allEarlySteps.length <= 1
              ? 'This opensky_act call was interrupted while its first step was running; remaining steps were skipped to avoid duplicate input. Inspect the screen before retrying.'
              : `This opensky_act call was interrupted while its first ${allEarlySteps.length} steps were running; remaining steps were skipped to avoid duplicate input. Inspect the screen before retrying.`,
            image: 'not-attached: no screenshot',
            elapsedMs: 0,
          }
        }
        const waitStarted = performance.now()
        const waited = await waitRecords(entry, signal)
        const waitedMs = performance.now() - waitStarted
        if (waited.aborted) {
          logPrefetch({ reused: false, steps: allEarlySteps.length, batches: records.length, ms: Math.round(waitedMs) })
          return {
            ...cancelledAct(),
            result: allEarlySteps.length <= 1
              ? 'Cancelled by user. The early first step may already have executed; check the screen before retrying.'
              : 'Cancelled by user. The early steps may already have executed; check the screen before retrying.',
          }
        }
        const results = waited.results
        const failedIndex = results.findIndex((result) => !result.ok)
        if (failedIndex >= 0) {
          const why = String(results[failedIndex].error?.message || results[failedIndex].error)
          const beforeCount = records.slice(0, failedIndex).reduce((sum, record) => sum + Math.max(1, recordSteps(record).length), 0)
          const action = recordSteps(records[failedIndex])[0]?.action || 'desktop action'
          logPrefetch({ reused: false, steps: beforeCount, batches: records.length, ms: Math.round(waitedMs) })
          return {
            ok: false,
            result: beforeCount === 0
              ? `The early first step (${action}) did not complete: ${why} Remaining steps were skipped to avoid duplicate input; inspect the screen before retrying.`
              : `The early step ${beforeCount + 1} (${action}) did not complete: ${why} Earlier ${beforeCount} early step(s) already executed; remaining steps were skipped to avoid duplicate input; inspect the screen before retrying.`,
            image: 'not-attached: no screenshot',
            elapsedMs: results.slice(0, failedIndex).reduce((sum, result) => sum + (Number(result.value?.value?.elapsedMs) || 0), 0),
          }
        }
        const resolvedList = results.map((result) => result.value)
        const flatEarly = resolvedList.flatMap((item, idx) => {
          const list = resolvedSteps(item)
          return list.length ? list : recordSteps(records[idx])
        })
        const mismatched = flatEarly.findIndex((step, i) => !prepared.steps[i] || canonicalStep(prepared.steps[i]) !== canonicalStep(step))
        if (mismatched >= 0) {
          logPrefetch({ reused: false, steps: flatEarly.length, batches: records.length, ms: Math.round(waitedMs) })
          return {
            ok: false,
            result: flatEarly.length === 1
              ? 'opensky_act arguments changed after the early first step executed; the remaining steps were skipped to avoid duplicate input. Inspect the screen before retrying.'
              : `opensky_act arguments changed after ${flatEarly.length} early steps executed; the remaining steps were skipped to avoid duplicate input. Inspect the screen before retrying.`,
            image: 'not-attached: no screenshot',
            elapsedMs: resolvedList.reduce((sum, item) => sum + (Number(item.value?.elapsedMs) || 0), 0),
          }
        }
        const earlyCount = flatEarly.length
        const earlyElapsed = resolvedList.reduce((sum, item) => sum + (Number(item.value?.elapsedMs) || 0), 0)
        logPrefetch({ reused: true, steps: earlyCount, batches: records.length, elapsedMs: Math.round(earlyElapsed), ms: Math.round(waitedMs) })
        const remaining = prepared.steps.slice(earlyCount)
        const earlyOk = resolvedList.every((item) => item.value?.ok === true)
        if (!earlyOk && (remaining.length > 0 || resolvedList.length > 1)) {
          const last = resolvedList[resolvedList.length - 1]
          const { value: base, ref } = finalizeImage(last.value, normalizeScreenshotMode(prepared.args.screenshot), last.outValue)
          let value = {
            ...base,
            ok: false,
            result: `${earlySummary(resolvedList)}\n\nAn early step reported a failure; remaining steps were skipped to avoid duplicate input; inspect the screen before retrying.`,
          }
          value = withWarnings(value, warnings)
          if (value.image === 'attached' && ref) setProjection(exec, prepared.args, value, ref)
          return value
        }
        if (!remaining.length) {
          return resolvedList.length === 1
            ? finishSingleEarly(resolvedList[0], prepared, exec, warnings)
            : finishEarlyAll(prepared, exec, resolvedList, warnings)
        }
        return finishRemainingEarly(resolvedList, prepared, exec, remaining, warnings)
      }
      logPrefetch({ reused: false, steps: 0, batches: 0 })
      try {
        const done = await runPrepared(prepared, exec, { fresh: warnings.length > 0 })
        const value = withWarnings(done.value, warnings)
        if (done.outValue?.ref && value.image === 'attached') setProjection(exec, args, value, done.outValue.ref)
        return value
      } catch (error) {
        if (warnings.length) throw Error(`${warnings.join('\n')}\n${error?.message || error}`)
        throw error
      }
    },
    projectContent(exec, result) {
      const projection = projections.get(exec)
      if (!projection) return undefined
      projections.delete(exec)
      if (result?.isError) return undefined
      return projection.content
    },
  }
}