// Google Gemini DSH stream adapter: finish reason mapping, block deltas and abort/retry classification.
const GEMINI_FINISH_KINDS = {
  STOP: 'stop',
  MAX_TOKENS: 'max-tokens',
  SAFETY: 'error',
  RECITATION: 'error',
  BLOCKLIST: 'error',
  PROHIBITED_CONTENT: 'error',
  SPII: 'error',
  MALFORMED_FUNCTION_CALL: 'error',
  UNEXPECTED_TOOL_CALL: 'error',
  TOO_MANY_TOOL_CALLS: 'error',
  OTHER: 'error',
}
// Unknown finish reasons are fail-closed (mapped to error in stream()).

export async function* streamGeminiChunks(client, { reasoningEffort, messages, tools, signal, imageData, onFirstChunk }) {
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
      if (sawFinishEvent && ev.type !== 'done') throw Error('Unexpected Gemini output after finishReason')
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
        const raw = String(ev.finishReason || '').toUpperCase()
        finishRaw = raw
        finishKind = GEMINI_FINISH_KINDS[raw] || 'error'
      } else if (ev.type === 'done') {
        sawDone = true
      }
    }
    const emitted = !!(toolStarted.size || reasoningStarted || textStarted)
    if (!emitted) {
      if (!sawFinishEvent) {
        const err = Error('gateway stream ended without any content or finish reason')
        err.retryWithDsh = true
        throw err
      }
    } else if (!sawFinishEvent && !sawDone) {
      const err = Error('gateway stream ended before finish_reason or [DONE]')
      err.retryWithDsh = false
      throw err
    }
  } catch (err) {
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
  // Gemini has no TOOL_CALLS finishReason, so a normal STOP + functionCall is
  // reported as tool-calls. Never overwrite MAX_TOKENS: the live loop relies
  // on it to reject/flag a tool call truncated by the output limit.
  if (toolStarted.size && finishKind !== 'max-tokens' && finishKind !== 'error') finishKind = 'tool-calls'
  if (!finishKind) finishKind = 'stop'
  // A malformed / unexpected function call is a failed turn, not a normal
  // stop with no actions; surface it as an error finish so the live loop
  // reports the real reason instead of silently ending with an empty reply.
  if (finishKind === 'error') {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: `Gemini stopped with finishReason ${finishRaw || 'ERROR'}` } } }
    return
  }
  yield { type: 'finish', reason: { kind: finishKind } }
}
