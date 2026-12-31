// Google Gemini streaming client facade: request body construction, preconnect and stream generators.
import { preconnect } from './fast-client-transport.js'
import { sanitizeGeminiSchema, toGeminiContents } from './fast-client-gemini-messages.js'
import { streamGeminiEvents } from './fast-client-gemini-events.js'
import { streamGeminiChunks } from './fast-client-gemini-stream.js'

export { toGeminiContents } from './fast-client-gemini-messages.js'

/**
 * Native Google Gemini API (`api: google-generative-ai` in the DSH profile):
 * POST {baseURL}/models/{model}:streamGenerateContent?alt=sse. Yields the same
 * DSH-shaped chunks as FastOpenAIClient.
 */export class GoogleGenerativeAIClient {
  constructor({ baseURL, apiKey, model, reasoningEffort }) {
    this.baseURL = String(baseURL).replace(/\/+$/, '')
    this.apiKey = apiKey
    this.model = model
    this.reasoningEffort = reasoningEffort
    this.callSeq = 0
    this.toolSignatures = new Map()
  }

  preconnect() {
    return preconnect(this.baseURL, this.apiKey, { 'x-goog-api-key': this.apiKey })
  }

  bodyFor({ messages, tools, imageData }) {
    const { system, contents } = toGeminiContents(messages, imageData, this.toolSignatures)
    const body = { contents }
    if (system) body.systemInstruction = { parts: [{ text: system }] }
    if (Array.isArray(tools) && tools.length) {
      body.tools = [{
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: sanitizeGeminiSchema(t.parameters),
        })),
      }]
    }
    return body
  }
  async *events(payload) {
    yield* streamGeminiEvents(this, payload)
  }

  async *stream(payload) {
    yield* streamGeminiChunks(this, payload)
  }
}
