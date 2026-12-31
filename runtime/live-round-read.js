// Stream reading for one live round: collect blocks, usage, previews and
// validate the finish reason before anything is dispatched.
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
        const count = u.totalTokens ?? u.total_tokens ?? u.totalTokenCount
        const hasInput = Number.isSafeInteger(input) && input >= 0
        const hasOutput = Number.isSafeInteger(output) && output >= 0
        const total = Number.isSafeInteger(count) && count > 0 ? count : (hasInput && hasOutput ? input + output : null)
        if (Number.isSafeInteger(total) && total > 0) {
          usage = { ...(usage || {}), total, ...(hasInput ? { input } : {}), ...(hasOutput ? { output } : {}) }
        }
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
  return {
    kind, calls, text, reasoning: join('reasoning'), firstMs,
    ...(usage ? {
      tokens: usage.total,
      ...(usage.input !== undefined ? { inputTokens: usage.input } : {}),
      ...(usage.output !== undefined ? { outputTokens: usage.output } : {}),
    } : {}),
  }
}