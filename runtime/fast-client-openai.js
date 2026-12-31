// OpenAI-compatible chat completions streaming client (FastOpenAIClient).
// Delegates HTTP/SSE event parsing and DSH chunk shaping to focused modules.
import { preconnect } from './fast-client-transport.js'
import { buildOpenAIBody } from './fast-client-openai-body.js'
import { streamOpenAIEvents } from './fast-client-openai-events.js'
import { streamOpenAIChunks } from './fast-client-openai-stream.js'

/**
 * Stream one chat completion. Yields DSH-shaped chunks:
 *   {type:'block-start', index, blockType, id?, name?}
 *   {type:'reasoning-delta'|'text-delta', index, text}
 *   {type:'tool-call-delta', index, id?, name?, argumentsDelta}
 *   {type:'finish', reason:{kind}}
 */
export class FastOpenAIClient {
  constructor({ baseURL, apiKey, model, reasoningEffort, fetchImpl }) {
    this.baseURL = String(baseURL).replace(/\/+$/, '')
    this.apiKey = apiKey
    this.model = model
    this.reasoningEffort = reasoningEffort
    this.fetchImpl = fetchImpl || null
  }

  /** Open (or reuse) a keep-alive TLS connection so the first live round skips the handshake. */
  preconnect() {
    return preconnect(this.baseURL, this.apiKey)
  }

  bodyFor({ messages, tools, imageData }) {
    return buildOpenAIBody({
      model: this.model, reasoningEffort: this.reasoningEffort, messages, tools, imageData,
    })
  }

  /** Parse SSE text incrementally into events: {text}, {reasoning}, {tool}, {finish}, {error}, {done}. */
  async *events(payload) {
    yield* streamOpenAIEvents(this, payload)
  }

  /** DSH-chunk stream consumed by LiveRunner. */
  async *stream(payload) {
    yield* streamOpenAIChunks(this, payload)
  }
}