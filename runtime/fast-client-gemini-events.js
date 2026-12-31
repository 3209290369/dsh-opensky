// Google Gemini streaming event generator: HTTP request opening, SSE event mapping and thought signatures.
import http from 'node:http'
import https from 'node:https'
import { SSE_DONE, agentFor, sseJson } from './fast-client-transport.js'

export async function* streamGeminiEvents(client, { messages, tools, signal, imageData, onFirstByte }) {
  const model = String(client.model || '').replace(/^models\//, '')
  const url = new URL(`${client.baseURL}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`)
  const payload = JSON.stringify(client.bodyFor({ messages, tools, imageData }))
  const headers = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-goog-api-key': client.apiKey,
    'content-length': Buffer.byteLength(payload),
    'user-agent': 'dsh-opensky-live/1.0',
  }
  const res = await new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.request(url, { method: 'POST', headers, agent: agentFor(url.protocol) }, resolve)
    req.on('error', reject)
    const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; req.destroy(e); reject(e) }
    if (signal) {
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
      req.on('close', () => signal.removeEventListener('abort', onAbort))
    }
    req.end(payload)
  })
  if (res.statusCode < 200 || res.statusCode >= 300) {
    let text = ''
    try { res.setEncoding('utf8'); for await (const c of res) { text += c; if (text.length > 600) break } } catch {}
    const err = new Error(`gateway HTTP ${res.statusCode}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
    err.statusCode = res.statusCode
    err.retryWithDsh = true
    throw err
  }
  let toolSeq = 0
  try {
    for await (const json of sseJson(res, onFirstByte)) {
      if (json === SSE_DONE) { yield { type: 'done' }; continue }
      if (json.usageMetadata) yield { type: 'usage', usage: json.usageMetadata }
      if (json.error) {
        const err = new Error(json.error.message || JSON.stringify(json.error).slice(0, 300))
        throw err
      }
      if (json.promptFeedback?.blockReason) {
        throw new Error(`Gemini blocked the prompt: ${json.promptFeedback.blockReason}`)
      }
      const cand = json.candidates?.[0]
      if (!cand) continue
      for (const part of cand.content?.parts || []) {
        if (typeof part?.text === 'string' && part.text) {
          if (part.thought === true) yield { type: 'reasoning', text: part.text }
          else yield { type: 'text', text: part.text }
        }
        if (part?.functionCall) {
          const fc = part.functionCall
          toolSeq += 1
          const id = `gemini_call_${++client.callSeq}`
          const sig = typeof part.thoughtSignature === 'string' ? part.thoughtSignature : ''
          if (sig) {
            client.toolSignatures.set(id, sig)
            if (client.toolSignatures.size > 200) {
              const oldest = client.toolSignatures.keys().next().value
              if (oldest !== undefined) client.toolSignatures.delete(oldest)
            }
          }
          const args = typeof fc.args === 'string' ? fc.args : JSON.stringify(fc.args ?? {})
          yield { type: 'tool', index: toolSeq - 1, id, name: fc.name || 'desktop', argumentsDelta: args }
        }
      }
      if (cand.finishReason) yield { type: 'finish', finishReason: cand.finishReason }
    }
  } catch (err) {
    if (signal?.aborted) {
      const abortErr = err?.name === 'AbortError' ? err : Object.assign(new Error('aborted'), { name: 'AbortError' })
      throw abortErr
    }
    throw err
  }
}
