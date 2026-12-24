// A round has one decision boundary: finish reading, then validate, then dispatch.
// This module never has access to the desktop driver.
import { validate } from './commands.js'

const contentEvents = new Set(['block-start', 'block-end', 'text-delta', 'reasoning-delta', 'tool-call-delta'])

export async function readReply(stream, { signal, onPreview }) {
  const blocks = new Map()
  const start = performance.now()
  let usage, firstMs = null, lastPreview = -Infinity, ended = false, finish
  const ordered = () => [...blocks.values()].sort((a, b) => a.index - b.index)
  const join = (type, sep = '') => ordered().filter(b => b.type === type)
    .map(b => sep ? b.text.trim() : b.text).filter(Boolean).join(sep)

  const iterator = stream?.[Symbol.asyncIterator]
    ? stream[Symbol.asyncIterator]()
    : stream?.[Symbol.iterator]?.()
  if (!iterator || typeof iterator.next !== 'function') throw Error('The model stream is not iterable.')
  let completed = false
  let rejectAbort = null
  const abortPending = new Promise((_, reject) => { rejectAbort = reject })
  abortPending.catch(() => {})
  const onAbort = () => {
    try { rejectAbort?.(signal?.reason ?? Error('Cancelled')) } catch {}
  }
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const nextEvent = () => {
    if (signal?.aborted) signal.throwIfAborted()
    const pending = Promise.resolve(iterator.next())
    // The losing next() promise may reject later after abort/close.
    pending.catch(() => {})
    return signal ? Promise.race([pending, abortPending]) : pending
  }
  // Best-effort close. An async generator suspended on a signal-unaware await
  // queues return() until that await settles; producers must honor the signal
  // themselves (our fast-client/index relay does so via abortableRelay).
  const closeIterator = () => {
    if (completed) return
    try {
      const result = iterator.return?.()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } catch {}
  }
  try {
    for (;;) {
      const step = await nextEvent()
      if (step?.done) { completed = true; break }
      const event = step?.value
      signal?.throwIfAborted()
      firstMs ??= Math.round(performance.now() - start)
      if (event?.type === 'usage' || event?.type === 'finish') {
        const u = event.usage ?? event.reason?.usage ?? event
        const input = u.inputTokens ?? u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount
        const output = u.outputTokens ?? u.output_tokens ?? u.completion_tokens
        const count = u.totalTokens ?? u.total_tokens ?? u.totalTokenCount ??
          ([input, output].every(n => Number.isSafeInteger(n) && n >= 0) ? input + output : null)
        if (Number.isSafeInteger(count) && count > 0) usage = count
      }
      if (!event || (!contentEvents.has(event.type) && event.type !== 'finish')) continue
      if (ended) throw Error('Unexpected model output after the finish event.')
      if (event.type === 'finish') {
        ended = true
        finish = event.reason
        continue
      }
      const final = event.type === 'block-end'
      const data = final ? event.block : event
      if (!data) continue
      const type = final ? data.type : event.type === 'block-start' ? event.blockType : event.type.slice(0, -6)
      const index = event.index ?? 0
      const block = blocks.get(index) ?? { index, id: '', name: '', text: '', args: '' }
      if (block.type && type && block.type !== type) throw Error(`Conflicting block types at index ${index}.`)
      block.type ??= type
      blocks.set(index, block)
      if (data.id) block.id = data.id
      if (data.name) block.name = data.name
      if (type === 'tool-call') {
        if (final && typeof data.arguments === 'string') block.args = data.arguments
        else block.args += data.argumentsDelta ?? ''
      } else if (type === 'text' || type === 'reasoning') {
        block.text = final ? data.text ?? block.text : block.text + (data.text ?? '')
        if (performance.now() - lastPreview >= 180 && block.text) {
          lastPreview = performance.now()
          onPreview?.(join('reasoning'), join('text'))
        }
      }
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort)
    closeIterator()
  }

  signal?.throwIfAborted()
  const kind = finish?.kind
  if (kind === 'aborted') return { kind }
  if (kind === 'error') {
    const failure = finish.failure
    throw Error(failure?.message || (typeof failure === 'string' && failure) || 'the model stream failed')
  }
  if (kind === 'max-tokens') throw Error('The model reply was cut off (max-tokens). No calls were dispatched.')
  if (!kind) throw Error('The model stream ended without a finish reason.')
  if (!['completed', 'stop', 'tool-calls'].includes(kind)) throw Error(`The model stream ended with an unknown finish reason: ${kind}`)
  const calls = ordered().filter(b => b.type === 'tool-call')
  const text = join('text', '\n')
  if (!calls.length && kind === 'tool-calls') throw Error('The model indicated tool calls but supplied none.')
  if (!calls.length && !text) throw Error('The model returned no answer or desktop action.')
  return { kind, calls, text, ...(usage ? { tokens: usage } : {}), reasoning: join('reasoning'), firstMs }
}

export function parseArgs(raw) {
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value?.steps) ? value : null
  } catch { return null }
}

export function planRound(calls, round, checkMonitor) {
  const ids = new Set()
  const plan = calls.map(call => {
    const id = call.id || `call_${round}_${call.index}`
    if (ids.has(id)) throw Error(`Duplicate tool call ID: ${id}`)
    ids.add(id)
    try {
      if (call.name !== 'desktop') throw Error(`unknown tool "${call.name || '?'}" (only desktop is available)`)
      const input = parseArgs(call.args)
      if (!input) throw Error('the desktop call arguments are not valid JSON')
      checkMonitor(input.monitor)
      const steps = input.steps.map(step => ({ ...step }))
      validate(steps)
      return { ...call, id, steps }
    } catch (err) {
      return { ...call, id, error: err.message || 'invalid desktop actions' }
    }
  })
  let switched = false
  for (const call of plan) {
    for (const step of call.steps || []) {
      if (switched && !['get_state', 'wait', 'waitFor'].includes(step.action)) call.error = 'Inspect the new window in a separate round before input. Send open alone.'
      if (step.action === 'open' && ['notepad', 'resume notepad', 'notes', 'textedit', 'calculator'].includes(step.text)) switched = true
    }
  }
  const invalid = plan.find(call => call.error)
  if (!invalid) return { calls: plan }
  // Never expose executable steps for a partially validated turn.
  return {
    error: invalid.error,
    calls: plan.map(({ steps, ...call }) => ({
      ...call, error: call.error || `skipped because another call failed validation (${invalid.id})`,
    })),
  }
}

export function stopAfter(out) {
  const { reflection, stale, interrupted } = out.res
  if (reflection?.pause) return 'pause'
  if (out.snapError || stale || interrupted || reflection?.batchStopped || reflection?.stop) return 'replan'
  return null
}

// Each tool call receives exactly one outcome. Preserve completed calls when
// a later action fails: retrying the entire turn could duplicate a submission.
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
        results.push({ block, skipped: `Interrupted: ${message}. Some actions may have executed; verify before retrying.` })
      }
    }
  }
  return { results, stop, failure }
}
