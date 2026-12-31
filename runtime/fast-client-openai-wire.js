// OpenAI chat completions HTTP stream request and gateway error decoding.
import http from 'node:http'
import https from 'node:https'
import { agentFor } from './fast-client-transport.js'

export async function openChatStream({ url, payload, headers, signal }) {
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
    // Decode the error body as UTF-8 across chunk boundaries; concatenating
    // Buffer.toString('utf8') per chunk corrupts split multibyte characters
    // (common in Chinese gateway error messages).
    try { res.setEncoding('utf8'); for await (const c of res) { text += c; if (text.length > 600) break } } catch {}
    const err = new Error(`gateway HTTP ${res.statusCode}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
    err.statusCode = res.statusCode
    err.retryWithDsh = true
    throw err
  }
  return res
}