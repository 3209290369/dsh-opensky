// Shared HTTP keep-alive transport and SSE parsing for the direct model clients.
import http from 'node:http'
import https from 'node:https'
const agents = new Map()
export function agentFor(protocol) {
  if (!agents.has(protocol)) {
    const opts = { keepAlive: true, keepAliveMsecs: 30000, maxSockets: 4, maxFreeSockets: 4 }
    agents.set(protocol, protocol === 'https:' ? new https.Agent(opts) : new http.Agent(opts))
  }
  return agents.get(protocol)
}

// Provider-supplied tool block indexes must be non-negative integers. Negative
// or fractional values would otherwise pass through `2 + index` in the stream
// adapters and collide with the live runner's reserved text/reasoning blocks.
export function validToolIndex(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export const SSE_DONE = Symbol('sse-done')
const MAX_SSE_BUFFER = 1024 * 1024

// Shared SSE line parser. Raw mode preserves string payloads for sseData()'s
// public/test contract; parsed mode parses each complete JSON event once so
// streaming consumers do not parse the same payload a second time.
export async function* sseStream(res, onFirstByte, parseJson) {
  let buf = ''
  let pendingData = ''
  let first = true
  let done = false
  const tooLarge = (len) => {
    const err = Error(`SSE response line is too large (${len} > ${MAX_SSE_BUFFER} bytes)`)
    err.code = 'SSE_LINE_TOO_LARGE'
    return err
  }
  const consume = function* (final) {
    if (final) buf += '\n'
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      if (line.length > MAX_SSE_BUFFER) throw tooLarge(line.length)
      buf = buf.slice(nl + 1)
      if (!line) { pendingData = ''; continue }
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data) continue
      // `[DONE]` is the terminal SSE event. Some gateways keep the HTTP
      // connection open after sending it, so stop reading instead of waiting
      // for EOF (which would hang the live loop until its timeout).
      if (data === '[DONE]') { pendingData = ''; done = true; yield parseJson ? SSE_DONE : data; return }
      const payload = pendingData ? pendingData + '\n' + data : data
      try {
        const parsed = JSON.parse(payload)
        pendingData = ''
        yield parseJson ? parsed : payload
        continue
      } catch {}
      // If previous (possibly partial/keepalive) data does not combine with
      // this line, accept a valid standalone JSON event and drop the stale
      // pending fragment instead of poisoning every later event.
      if (pendingData) {
        try {
          const parsed = JSON.parse(data)
          pendingData = ''
          yield parseJson ? parsed : data
          continue
        } catch {}
      }
      if (payload.length <= 200000) pendingData = payload
    }
  }
  res.setEncoding('utf8')
  for await (const piece of res) {
    if (first) { first = false; onFirstByte?.() }
    buf += piece
    if (buf.indexOf('\n') >= 0) {
      yield* consume(false)
      if (done) return
    }
    if (buf.length > MAX_SSE_BUFFER) throw tooLarge(buf.length)
  }
  if (!done) yield* consume(true)
}

// Yield complete `data:` payloads from an SSE response. Handles standard
// multi-line `data:` events, flushes a final line that has no trailing newline,
// and never lets one malformed/keepalive data line poison a later standalone
// JSON event on gateways that omit blank lines between events.
export function sseData(res, onFirstByte) {
  return sseStream(res, onFirstByte, false)
}

export function sseJson(res, onFirstByte) {
  return sseStream(res, onFirstByte, true)
}

/** GET {baseURL}/models through the shared keep-alive agent; drains the body so the socket returns to the pool. */
export function preconnect(baseURL, apiKey, extraHeaders = null) {
  return new Promise((resolve) => {
    try {
      const url = new URL(String(baseURL).replace(/\/+$/, '') + '/models')
      const mod = url.protocol === 'https:' ? https : http
      const headers = extraHeaders || { authorization: `Bearer ${apiKey}` }
      const req = mod.request(url, { method: 'GET', headers, agent: agentFor(url.protocol), timeout: 8000 }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode || 0))
        res.on('error', () => resolve(0))
      })
      req.on('timeout', () => { req.destroy(); resolve(0) })
      req.on('error', () => resolve(0))
      req.end()
    } catch { resolve(0) }
  })
}
