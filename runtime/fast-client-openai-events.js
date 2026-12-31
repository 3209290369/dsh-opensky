// OpenAI-compatible chat completions SSE event parser:
// opens the streaming request and yields typed events from SSE JSON payloads.
import { SSE_DONE, sseJson } from './fast-client-transport.js'
import { createOpenAIToolState } from './fast-client-openai-tools.js'
import { openChatStream } from './fast-client-openai-wire.js'

/** Parse SSE text incrementally into events: {text}, {reasoning}, {tool}, {finish}, {error}, {done}. */
export async function* streamOpenAIEvents(client, { messages, tools, signal, imageData, onFirstByte }) {
  const url = new URL(client.baseURL + '/chat/completions')
  const payload = JSON.stringify(client.bodyFor({ messages, tools, imageData }))
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    authorization: `Bearer ${client.apiKey}`,
    'content-length': Buffer.byteLength(payload),
    'user-agent': 'dsh-opensky-live/1.0',
  }
  const res = await openChatStream({ url, payload, headers, signal })
  try {
    const { resolveToolCall } = createOpenAIToolState()
    for await (const json of sseJson(res, onFirstByte)) {
      if (json === SSE_DONE) { yield { type: 'done' }; continue }
      if (json.error) throw new Error(json.error.message || JSON.stringify(json.error).slice(0, 300))
      if (json.usage) yield { type: 'usage', usage: json.usage }
      const choice = json.choices?.[0]
      const delta = choice?.delta
      if (delta) {
        const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : ''
        if (reasoning) yield { type: 'reasoning', text: reasoning }
        if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: delta.content }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) yield resolveToolCall(tc)
        }
      }
      if (choice?.finish_reason) yield { type: 'finish', finishReason: choice.finish_reason }
    }
  } catch (err) {
    // Never turn a cancelled stream into a normal end-of-stream: callers rely
    // on the AbortError to discard partial text/tool calls and stop the run.
    if (signal?.aborted) {
      const abortErr = err?.name === 'AbortError' ? err : Object.assign(new Error('aborted'), { name: 'AbortError' })
      throw abortErr
    }
    throw err
  }
}