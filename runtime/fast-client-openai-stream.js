// OpenAI-compatible DSH stream adapter: finish reason mapping, block deltas
// and abort/retry classification.
const FINISH_KINDS = { tool_calls: 'tool-calls', function_call: 'tool-calls', stop: 'stop', length: 'max-tokens', content_filter: 'error' }

/** Convert typed gateway events into DSH-shaped chunks consumed by LiveRunner. */
export async function* streamOpenAIChunks(client, { reasoningEffort, messages, tools, signal, imageData, onFirstChunk }) {
  if (reasoningEffort !== undefined) client.reasoningEffort = reasoningEffort
  let reasoningStarted = false
  let textStarted = false
  let sawFinishEvent = false
  let sawDone = false
  let finishKind = null
  let finishRaw = ''
  const toolIndexBase = 2
  const toolStarted = new Set()
  try {
    for await (const ev of client.events({ messages, tools, signal, imageData })) {
      if (ev.type === 'usage') { yield ev; continue }
      if (sawFinishEvent && ev.type !== 'done') throw Error('Unexpected gateway output after finish_reason')
      if (ev.type === 'reasoning') {
        if (!reasoningStarted) { reasoningStarted = true; onFirstChunk?.(); yield { type: 'block-start', index: 0, blockType: 'reasoning' } }
        yield { type: 'reasoning-delta', index: 0, text: ev.text }
      } else if (ev.type === 'text') {
        if (!textStarted) { textStarted = true; onFirstChunk?.(); yield { type: 'block-start', index: 1, blockType: 'text' } }
        yield { type: 'text-delta', index: 1, text: ev.text }
      } else if (ev.type === 'tool') {
        onFirstChunk?.()
        const index = toolIndexBase + ev.index
        if (!toolStarted.has(index)) {
          toolStarted.add(index)
          yield { type: 'block-start', index, blockType: 'tool-call', id: ev.id, name: ev.name }
        }
        yield { type: 'tool-call-delta', index, id: ev.id || undefined, name: ev.name || undefined, argumentsDelta: ev.argumentsDelta }
      } else if (ev.type === 'finish') {
        sawFinishEvent = true
        const rawFinish = String(ev.finishReason || '')
        finishRaw = rawFinish
        // Fail closed on non-standard finish reasons: only known normal
        // completions may lead to executing collected tool calls.
        finishKind = FINISH_KINDS[rawFinish.toLowerCase()] || 'error'
      } else if (ev.type === 'done') {
        sawDone = true
      }
    }
    const emitted = !!(toolStarted.size || reasoningStarted || textStarted)
    // A gateway that closes with 200 but sends only [DONE]/nothing leaves the
    // caller with an empty "done" turn. Surface it as a retryable error so the
    // live loop can retry direct / fall back to DSH instead of ending silently.
    if (!emitted) {
      if (!sawFinishEvent) {
        const err = Error('gateway stream ended without any content or finish reason')
        err.retryWithDsh = true
        throw err
      }
    } else if (!sawFinishEvent && !sawDone) {
      // Dropped connection after partial content, with no finish_reason and
      // no [DONE]: never treat truncated text/arguments as a complete turn.
      const err = Error('gateway stream ended before finish_reason or [DONE]')
      err.retryWithDsh = false
      throw err
    }
  } catch (err) {
    // Nothing was emitted yet: the caller may safely retry through DSH's llm.stream.
    if (signal?.aborted) err.retryWithDsh = false
    else if (err.retryWithDsh === undefined) err.retryWithDsh = !(toolStarted.size || reasoningStarted || textStarted)
    throw err
  }
  if (signal?.aborted) {
    const err = new Error('aborted')
    err.name = 'AbortError'
    err.retryWithDsh = false
    throw err
  }
  if (toolStarted.size && (!finishKind || finishKind === 'stop')) finishKind = 'tool-calls'
  else if (!finishKind) finishKind = 'stop'
  if (finishKind === 'error') {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: `Gateway stopped with finish_reason ${finishRaw || 'error'}` } } }
    return
  }
  yield { type: 'finish', reason: { kind: finishKind } }
}