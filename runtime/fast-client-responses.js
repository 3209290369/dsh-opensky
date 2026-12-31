// OpenAI Responses API streaming client (ResponsesClient).
// Yields the same DSH-shaped chunks as FastOpenAIClient.
import { SSE_DONE, preconnect, sseJson } from './fast-client-transport.js'
import { buildResponsesBody } from './fast-client-responses-body.js'
import { createResponsesToolState } from './fast-client-responses-tools.js'
import { openResponsesStream } from './fast-client-responses-wire.js'

/**
 * OpenAI Responses API ({baseURL}/responses, e.g. gpt-6.x routes declared as
 * `api: openai-responses` in the DSH profile). Same DSH-shaped chunk stream as
 * FastOpenAIClient.
 */
export class ResponsesClient {
  constructor({ baseURL, apiKey, model, reasoningEffort }) {
    this.baseURL = String(baseURL).replace(/\/+$/, '')
    this.apiKey = apiKey
    this.model = model
    this.reasoningEffort = reasoningEffort
  }

  preconnect() {
    return preconnect(this.baseURL, this.apiKey)
  }

  bodyFor({ messages, tools, imageData }) {
    return buildResponsesBody({
      model: this.model, reasoningEffort: this.reasoningEffort, messages, tools, imageData,
    })
  }

  async *stream({ reasoningEffort, messages, tools, signal, imageData, onFirstChunk }) {
    if (reasoningEffort !== undefined) this.reasoningEffort = reasoningEffort
    const url = new URL(this.baseURL + '/responses')
    const payload = JSON.stringify(this.bodyFor({ messages, tools, imageData }))
    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${this.apiKey}`,
      'content-length': Buffer.byteLength(payload),
      'user-agent': 'dsh-opensky-live/1.0',
    }
    const res = await openResponsesStream({ url, payload, headers, signal })
    let reasoningStarted = false
    let textStarted = false
    let anyEmitted = false
    let sawTerminal = false
    let finishKind = null
    let finishFailure = null
    const { toolBlocks, ensureTool } = createResponsesToolState()
    try {
      for await (const ev of sseJson(res)) {
        if (ev === SSE_DONE) continue
        const type = ev.type
          if (sawTerminal && (type === 'response.completed' || type === 'response.incomplete' ||
            type?.startsWith('response.output_') || type?.startsWith('response.function_call_arguments.'))) {
            throw Error('Unexpected Responses output after terminal event')
          }
          if (type === 'error' || type === 'response.failed') {
            const msg = ev.message || ev.error?.message || ev.response?.error?.message || 'response failed'
            throw new Error(msg)
          }
          if (type === 'response.output_item.added' && ev.item?.type === 'function_call') {
            onFirstChunk?.()
            anyEmitted = true
            yield* ensureTool({ outputIndex: ev.output_index, itemId: ev.item.id, callId: ev.item.call_id, name: ev.item.name, fresh: true })
          } else if (type === 'response.function_call_arguments.delta') {
            onFirstChunk?.()
            anyEmitted = true
            const tb = yield* ensureTool({ outputIndex: ev.output_index, itemId: ev.item_id, callId: ev.call_id, name: ev.name })
            const delta = typeof ev.delta === 'string' ? ev.delta : ''
            if (delta) { tb.argsLen += delta.length; yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: delta } }
          } else if (type === 'response.function_call_arguments.done') {
            // ev.item_id is the output item id, not the call_id used by
            // function_call_output; never use it as the tool call id.
            const tb = yield* ensureTool({ outputIndex: ev.output_index, itemId: ev.item_id, callId: ev.call_id, name: ev.name })
            const full = typeof ev.arguments === 'string' ? ev.arguments : ''
            if (full.length > tb.argsLen) {
              anyEmitted = true
              const delta = full.slice(tb.argsLen)
              tb.argsLen = full.length
              yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: delta }
            }
          } else if (type === 'response.output_item.done' && ev.item?.type === 'function_call') {
            const tb = yield* ensureTool({ outputIndex: ev.output_index, itemId: ev.item.id, callId: ev.item.call_id, name: ev.item.name, finish: true })
            const full = typeof ev.item.arguments === 'string' ? ev.item.arguments : ''
            if (full.length > tb.argsLen) {
              anyEmitted = true
              const delta = full.slice(tb.argsLen)
              tb.argsLen = full.length
              yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: delta }
            }
          } else if (type === 'response.output_text.delta') {
            onFirstChunk?.()
            if (!textStarted) { textStarted = true; yield { type: 'block-start', index: 1, blockType: 'text' } }
            anyEmitted = true
            yield { type: 'text-delta', index: 1, text: ev.delta || '' }
          } else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
            onFirstChunk?.()
            if (!reasoningStarted) { reasoningStarted = true; yield { type: 'block-start', index: 0, blockType: 'reasoning' } }
            anyEmitted = true
            yield { type: 'reasoning-delta', index: 0, text: ev.delta || '' }
          } else if (type === 'response.completed') {
            if (ev.response?.usage) yield { type: 'usage', usage: ev.response.usage }
            sawTerminal = true
            if (!finishKind) finishKind = toolBlocks.size ? 'tool-calls' : 'stop'
          } else if (type === 'response.incomplete') {
            sawTerminal = true
            if (!finishKind) {
              const why = ev.response?.incomplete_details?.reason || ev.incomplete_details?.reason || ''
              if (why === 'max_output_tokens') {
                finishKind = 'max-tokens'
              } else {
                finishKind = 'error'
                finishFailure = { message: `Responses API stopped incomplete: ${why || 'unknown reason'}` }
              }
            }
          }
        }
    } catch (err) {
      if (signal?.aborted) err.retryWithDsh = false
      else if (err.retryWithDsh === undefined) err.retryWithDsh = !anyEmitted
      throw err
    }
    if (signal?.aborted) {
      const err = new Error('aborted')
      err.name = 'AbortError'
      err.retryWithDsh = false
      throw err
    }
    if (!sawTerminal) {
      const err = new Error(anyEmitted
        ? 'responses stream ended before a terminal event'
        : 'responses stream ended without any content or terminal event')
      err.retryWithDsh = !anyEmitted
      throw err
    }
    if (!finishKind) finishKind = toolBlocks.size ? 'tool-calls' : 'stop'
    yield { type: 'finish', reason: finishKind === 'error' ? { kind: 'error', failure: finishFailure || { message: 'Responses API failed' } } : { kind: finishKind } }
  }
}
