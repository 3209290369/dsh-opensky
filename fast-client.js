// Direct, low-latency streaming client for OpenAI-compatible chat completion
// gateways, used by opensky_live to skip DSH's generic llm.stream pipeline
// (pi-ai SDK + attachment re-encoding + waterfalls), which measured 18–27 s per
// live round on this machine versus 3–7 s for the very same request sent
// directly over HTTP. It talks to the same provider route / model / API key
// that the current DSH session is configured with; it does not ship or select
// any model of its own. When the route is not an openai-completions gateway
// (or its config / key cannot be resolved) the caller falls back to
// ctx.llm.stream.
import http from 'node:http'
import https from 'node:https'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const agents = new Map()
function agentFor(protocol) {
  if (!agents.has(protocol)) {
    const opts = { keepAlive: true, keepAliveMsecs: 30000, maxSockets: 4, maxFreeSockets: 4 }
    agents.set(protocol, protocol === 'https:' ? new https.Agent(opts) : new http.Agent(opts))
  }
  return agents.get(protocol)
}

function stripQuotes(raw) {
  let v = String(raw ?? '').trim()
  if (v.startsWith('#')) return ''
  // drop trailing inline comment for unquoted scalars
  if (!v.startsWith('"') && !v.startsWith("'")) {
    const hash = v.search(/\s#/)
    if (hash >= 0) v = v.slice(0, hash).trim()
    return v
  }
  const q = v[0]
  if (v.length >= 2 && v.endsWith(q)) v = v.slice(1, -1)
  if (q === '"') v = v.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  else v = v.replace(/''/g, "'")
  return v
}

const indentOf = (line) => /^[ ]*/.exec(line)[0].length

/**
 * Extract one provider route ({ apiKeyEnv, api, baseURL, … }) from a DSH
 * cordis patch file's `llm-pi-ai` entry. Indentation-based; returns null when
 * the route is not declared there.
 */
export function parseProviderFromPatch(yaml, providerId) {
  const lines = String(yaml ?? '').split(/\r?\n/)
  const starts = []
  for (let i = 0; i < lines.length; i++) if (/^-\s/.test(lines[i])) starts.push(i)
  starts.push(lines.length)
  for (let s = starts.length - 2; s >= 0; s--) {
    const block = lines.slice(starts[s], starts[s + 1])
    let itemId = null
    let itemName = null
    const m1 = /^-\s+id:\s*(.*)$/.exec(block[0] ?? '')
    if (m1) itemId = stripQuotes(m1[1])
    for (const line of block.slice(0, 8)) {
      const m = /^\s+name:\s*(.*)$/.exec(line)
      if (m) { itemName = stripQuotes(m[1]); break }
    }
    if (itemId !== 'llm-pi-ai' && itemName !== '@deepseek-ai/dsh-llm-pi-ai') continue
    let pi = -1
    for (let i = 0; i < block.length; i++) if (/^\s+providers:\s*(#.*)?$/.test(block[i])) { pi = i; break }
    if (pi < 0) continue
    const baseIndent = indentOf(block[pi])
    let childIndent = null
    for (let i = pi + 1; i < block.length; i++) {
      const line = block[i]
      if (!line.trim() || /^\s*#/.test(line)) continue
      const ind = indentOf(line)
      if (ind <= baseIndent) break
      if (childIndent === null) childIndent = ind
      if (ind !== childIndent) continue
      const m = /^\s*("?[^:"]+"?|'[^']+')\s*:\s*(.*)$/.exec(line)
      if (!m) continue
      if (stripQuotes(m[1]) !== providerId) continue
      const fields = { provider: providerId }
      let fieldIndent = null
      for (let j = i + 1; j < block.length; j++) {
        const l2 = block[j]
        if (!l2.trim() || /^\s*#/.test(l2)) continue
        const ind2 = indentOf(l2)
        if (ind2 <= ind) break
        if (fieldIndent === null) fieldIndent = ind2
        if (ind2 !== fieldIndent) continue // nested models / reasoningEfforts maps
        const mm = /^\s*([A-Za-z0-9_]+):\s*(.*)$/.exec(l2)
        if (!mm) continue
        const val = stripQuotes(mm[2])
        if (val) fields[mm[1]] = val
      }
      return fields
    }
  }
  return null
}

/** Profile directories to scan, the one this host was launched with first. */
export function profileDirs(home = homedir()) {
  const dirs = []
  for (const a of process.argv ?? []) {
    if (typeof a === 'string' && /[\\/]profiles[\\/][^\\/]+$/.test(a) && existsSync(join(a, 'cordis.patch.yml'))) dirs.push(a)
  }
  const root = join(home, '.dsh', 'profiles')
  try {
    for (const p of readdirSync(root)) dirs.push(join(root, p))
  } catch {}
  return [...new Set(dirs)]
}

/** Find the `llm-pi-ai` provider route declaration for `providerId`. */
export function findProviderConfig(providerId, { dirs = profileDirs(), env = process.env } = {}) {
  if (env.DSH_OPENSKY_BASE_URL || env.DSH_OPENSKY_API) {
    return {
      provider: providerId,
      api: env.DSH_OPENSKY_API || 'openai-completions',
      baseURL: env.DSH_OPENSKY_BASE_URL || '',
      apiKeyEnv: env.DSH_OPENSKY_API_KEY_ENV || '',
    }
  }
  for (const dir of dirs) {
    for (const file of ['cordis.yml', 'cordis.patch.yml']) {
      const p = join(dir, file)
      if (!existsSync(p)) continue
      let text
      try { text = readFileSync(p, 'utf8') } catch { continue }
      const hit = parseProviderFromPatch(text, providerId)
      if (hit) return hit
    }
  }
  return null
}

/** Very small reader for `KEY: value` lines in ~/.dsh/.credentials.yaml. */
export function readCredentialMap(home = homedir()) {
  const out = {}
  try {
    const text = readFileSync(join(home, '.dsh', '.credentials.yaml'), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.+?)\s*$/.exec(line)
      if (m) out[m[1]] = stripQuotes(m[2])
    }
  } catch {}
  return out
}

export async function resolveApiKey(ctx, ref, { env = process.env } = {}) {
  if (!ref) return undefined
  try {
    const cred = ctx?.get?.('credentials')
    if (cred?.resolve) {
      const hit = await cred.resolve(ref)
      const value = hit?.value ?? hit
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch {}
  if (env[ref]) return String(env[ref]).trim()
  return readCredentialMap()[ref] || undefined
}

/** Build an OpenAI chat-completions message list from the live runner's DSH-style messages. */
export function toOpenAIMessages(messages, imageData) {
  const out = []
  // Screenshots from tool results are re-attached as one user message AFTER
  // all tool messages of the same assistant turn. Inserting a user message
  // between two `tool` messages would violate the OpenAI tool-call protocol
  // when the model emits several desktop calls in one round.
  let pendingToolImages = []
  const flushToolImages = () => {
    if (!pendingToolImages.length) return
    const parts = [{ type: 'text', text: pendingToolImages.length > 1 ? 'Screenshots taken right after those actions:' : 'Screenshot taken right after those actions:' }]
    for (const data of pendingToolImages) parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data}` } })
    pendingToolImages = []
    out.push({ role: 'user', content: parts })
  }
  for (const m of messages ?? []) {
    const blocks = Array.isArray(m.content) ? m.content : []
    if (m.role !== 'tool') flushToolImages()
    if (m.role === 'system') {
      out.push({ role: 'system', content: blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n') })
    } else if (m.role === 'user') {
      const parts = []
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ type: 'text', text: b.text })
        else if (b.type === 'image' && b.attachment) {
          const data = imageData?.get?.(b.attachment)
          if (data) parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data}` } })
          else parts.push({ type: 'text', text: '[screenshot unavailable]' })
        }
      }
      out.push(parts.length === 1 && parts[0].type === 'text' ? { role: 'user', content: parts[0].text } : { role: 'user', content: parts })
    } else if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
      const calls = blocks.filter((b) => b.type === 'tool-call').map((b) => ({
        id: b.id,
        type: 'function',
        function: { name: b.name, arguments: typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.arguments ?? {}) },
      }))
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') }
      if (calls.length) msg.tool_calls = calls
      out.push(msg)
    } else if (m.role === 'tool') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: text })
      // OpenAI-compatible gateways do not take images inside a tool message:
      // collect the fresh screenshots and attach them once after the tool group.
      const images = blocks.filter((b) => b.type === 'image' && b.attachment)
      for (const b of images) {
        const data = imageData?.get?.(b.attachment)
        if (data) pendingToolImages.push(data)
      }
    }
  }
  flushToolImages()
  return out
}

const FINISH_KINDS = { tool_calls: 'tool-calls', function_call: 'tool-calls', stop: 'stop', length: 'max-tokens', content_filter: 'stop' }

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
    const body = {
      model: this.model,
      messages: toOpenAIMessages(messages, imageData),
      stream: true,
      stream_options: { include_usage: true },
    }
    if (Array.isArray(tools) && tools.length) {
      body.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
      body.tool_choice = 'auto'
    }
    const effort = this.reasoningEffort
    if (effort && effort !== 'off') body.reasoning_effort = effort
    return body
  }

  /** Parse SSE text incrementally into events: {text}, {reasoning}, {tool}, {finish}, {error}, {done}. */
  async *events({ messages, tools, signal, imageData, onFirstByte }) {
    const url = new URL(this.baseURL + '/chat/completions')
    const payload = JSON.stringify(this.bodyFor({ messages, tools, imageData }))
    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${this.apiKey}`,
      'content-length': Buffer.byteLength(payload),
      'user-agent': 'dsh-opensky-live/1.0',
    }
    let req
    const res = await new Promise((resolve, reject) => {
      const mod = url.protocol === 'https:' ? https : http
      req = mod.request(url, { method: 'POST', headers, agent: agentFor(url.protocol) }, resolve)
      req.on('error', reject)
      const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; req.destroy(e); reject(e) }
      if (signal) {
        if (signal.aborted) { onAbort(); return }
        signal.addEventListener('abort', onAbort, { once: true })
        req.on('close', () => signal.removeEventListener('abort', onAbort))
      }
      req.end(payload)
    }).catch((err) => { throw err })
    if (res.statusCode < 200 || res.statusCode >= 300) {
      let text = ''
      try { for await (const c of res) { text += c.toString('utf8'); if (text.length > 600) break } } catch {}
      const err = new Error(`gateway HTTP ${res.statusCode}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
      err.statusCode = res.statusCode
      err.retryWithDsh = true
      throw err
    }
    let first = true
    let buf = ''
    res.setEncoding('utf8')
    try {
      for await (const piece of res) {
        if (first) { first = false; onFirstByte?.() }
        buf += piece
        let nl
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line || !line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') { yield { type: 'done' }; continue }
          let json
          try { json = JSON.parse(data) } catch { continue }
          if (json.error) {
            const err = new Error(json.error.message || JSON.stringify(json.error).slice(0, 300))
            throw err
          }
          const choice = json.choices?.[0]
          const delta = choice?.delta
          if (delta) {
            const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : typeof delta.reasoning === 'string' ? delta.reasoning : ''
            if (reasoning) yield { type: 'reasoning', text: reasoning }
            if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: delta.content }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                yield {
                  type: 'tool',
                  index: typeof tc.index === 'number' ? tc.index : 0,
                  id: tc.id || '',
                  name: tc.function?.name || '',
                  argumentsDelta: typeof tc.function?.arguments === 'string' ? tc.function.arguments : '',
                }
              }
            }
          }
          if (choice?.finish_reason) yield { type: 'finish', finishReason: choice.finish_reason }
        }
      }
    } catch (err) {
      if (!signal?.aborted) throw err
    }
  }

  /** DSH-chunk stream consumed by LiveRunner. */
  async *stream({ provider, model, reasoningEffort, messages, tools, signal, imageData, onFirstChunk }) {
    if (reasoningEffort !== undefined) this.reasoningEffort = reasoningEffort
    let reasoningStarted = false
    let textStarted = false
    let finishKind = null
    const toolIndexBase = 2
    const toolStarted = new Set()
    try {
      for await (const ev of this.events({ messages, tools, signal, imageData })) {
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
          finishKind = FINISH_KINDS[ev.finishReason] || ev.finishReason
        }
      }
    } catch (err) {
      // Nothing was emitted yet: the caller may safely retry through DSH's llm.stream.
      if (!err?.retryWithDsh) err.retryWithDsh = !(toolStarted.size || reasoningStarted || textStarted)
      throw err
    }
    if (!finishKind) finishKind = toolStarted.size ? 'tool-calls' : 'stop'
    yield { type: 'finish', reason: { kind: finishKind } }
  }
}

/** GET {baseURL}/models through the shared keep-alive agent; drains the body so the socket returns to the pool. */
function preconnect(baseURL, apiKey) {
  return new Promise((resolve) => {
    try {
      const url = new URL(String(baseURL).replace(/\/+$/, '') + '/models')
      const mod = url.protocol === 'https:' ? https : http
      const req = mod.request(url, { method: 'GET', headers: { authorization: `Bearer ${apiKey}` }, agent: agentFor(url.protocol), timeout: 8000 }, (res) => {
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
    let instructions = ''
    const input = []
    const dataUrl = (b) => {
      const data = imageData?.get?.(b.attachment)
      return data ? `data:image/jpeg;base64,${data}` : null
    }
    // Keep all function_call_output items of one assistant turn before any
    // user screenshot message (same protocol ordering rule as chat completions).
    let pendingToolImages = []
    const flushToolImages = () => {
      if (!pendingToolImages.length) return
      const content = [{
        type: 'input_text',
        text: pendingToolImages.length > 1 ? 'Screenshots taken right after those actions:' : 'Screenshot taken right after those actions:',
      }]
      for (const imageUrl of pendingToolImages) content.push({ type: 'input_image', image_url: imageUrl })
      pendingToolImages = []
      input.push({ role: 'user', content })
    }
    for (const m of messages ?? []) {
      const blocks = Array.isArray(m.content) ? m.content : []
      if (m.role !== 'tool') flushToolImages()
      if (m.role === 'system') {
        const t = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
        instructions += (instructions ? '\n' : '') + t
      } else if (m.role === 'user') {
        const content = []
        for (const b of blocks) {
          if (b.type === 'text' && b.text) content.push({ type: 'input_text', text: b.text })
          else if (b.type === 'image') { const u = dataUrl(b); if (u) content.push({ type: 'input_image', image_url: u }) }
        }
        if (content.length) input.push({ role: 'user', content })
      } else if (m.role === 'assistant') {
        const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
        if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
        for (const b of blocks.filter((b) => b.type === 'tool-call')) {
          input.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.arguments ?? {}) })
        }
      } else if (m.role === 'tool') {
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
        input.push({ type: 'function_call_output', call_id: m.toolCallId, output: text })
        for (const b of blocks.filter((b) => b.type === 'image')) {
          const u = dataUrl(b)
          if (u) pendingToolImages.push(u)
        }
      }
    }
    flushToolImages()
    const body = { model: this.model, stream: true, store: false, instructions, input }
    if (Array.isArray(tools) && tools.length) {
      body.tools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }))
      body.tool_choice = 'auto'
    }
    const effort = this.reasoningEffort
    if (effort && effort !== 'off') body.reasoning = { effort }
    return body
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
      try { for await (const c of res) { text += c.toString('utf8'); if (text.length > 600) break } } catch {}
      const err = new Error(`gateway HTTP ${res.statusCode}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
      err.statusCode = res.statusCode
      err.retryWithDsh = true
      throw err
    }
    let reasoningStarted = false
    let textStarted = false
    let anyEmitted = false
    let finishKind = null
    const toolBlocks = new Map() // output_index → { index, id, name, argsLen }
    const ensureTool = function* (outputIndex, id, name) {
      let tb = toolBlocks.get(outputIndex)
      if (!tb) {
        tb = { index: 2 + (typeof outputIndex === 'number' ? outputIndex : toolBlocks.size), id: id || '', name: name || '', argsLen: 0 }
        toolBlocks.set(outputIndex, tb)
        yield { type: 'block-start', index: tb.index, blockType: 'tool-call', id: tb.id || undefined, name: tb.name || undefined }
      } else {
        if (!tb.id && id) tb.id = id
        if (!tb.name && name) tb.name = name
      }
      return tb
    }
    let buf = ''
    res.setEncoding('utf8')
    try {
      for await (const piece of res) {
        buf += piece
        let nl
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') continue
          let ev
          try { ev = JSON.parse(data) } catch { continue }
          const type = ev.type
          if (type === 'error' || type === 'response.failed') {
            const msg = ev.message || ev.error?.message || ev.response?.error?.message || 'response failed'
            throw new Error(msg)
          }
          if (type === 'response.output_item.added' && ev.item?.type === 'function_call') {
            onFirstChunk?.()
            anyEmitted = true
            yield* ensureTool(ev.output_index, ev.item.call_id, ev.item.name)
          } else if (type === 'response.function_call_arguments.delta') {
            onFirstChunk?.()
            anyEmitted = true
            const tb = yield* ensureTool(ev.output_index, ev.item_id, ev.name)
            const delta = typeof ev.delta === 'string' ? ev.delta : ''
            if (delta) { tb.argsLen += delta.length; yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: delta } }
          } else if (type === 'response.function_call_arguments.done') {
            const tb = yield* ensureTool(ev.output_index, ev.item_id, ev.name)
            const full = typeof ev.arguments === 'string' ? ev.arguments : ''
            if (full.length > tb.argsLen) {
              anyEmitted = true
              const delta = full.slice(tb.argsLen)
              tb.argsLen = full.length
              yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: delta }
            }
          } else if (type === 'response.output_item.done' && ev.item?.type === 'function_call') {
            const tb = yield* ensureTool(ev.output_index, ev.item.call_id, ev.item.name)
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
            if (!finishKind) finishKind = toolBlocks.size ? 'tool-calls' : 'stop'
          } else if (type === 'response.incomplete') {
            if (!finishKind) finishKind = 'stop'
          }
        }
      }
    } catch (err) {
      if (!err?.retryWithDsh) err.retryWithDsh = !anyEmitted
      throw err
    }
    if (!finishKind) finishKind = toolBlocks.size ? 'tool-calls' : 'stop'
    yield { type: 'finish', reason: { kind: finishKind } }
  }
}

/**
 * Hedge a direct stream against gateway stalls.
 *
 * The primary stream starts immediately. If it emits nothing within hedgeMs
 * (measured 10–52 s first-token stalls on some gateways), a second stream is
 * started — `alternate` (another provider/model) when given, otherwise a fresh
 * retry of the primary. Whichever stream yields the first chunk wins and the
 * loser is aborted before anything was yielded from it, so chunks from two
 * streams are never mixed.
 *
 * @param {object} opts
 * @param {object} opts.options   stream options (messages, tools, signal, imageData, …)
 * @param {{client:object, provider:string, model:string, reasoningEffort?:string}} opts.primary
 * @param {{client:object, provider:string, model:string, reasoningEffort?:string}|null} [opts.alternate]
 * @param {number} [opts.hedgeMs=6000]  0 disables hedging
 * @param {(info:object)=>void} [opts.onHedge]
 */
export async function* hedgedStream({ options, primary, alternate = null, hedgeMs = 6000, onHedge, onHedgeError }) {
  const source = options.signal
  const NEVER = new Promise(() => {})
  const makeSignal = () => {
    const ac = new AbortController()
    if (source) {
      if (source.aborted) ac.abort(source.reason)
      else source.addEventListener('abort', () => ac.abort(source.reason), { once: true })
    }
    return ac
  }
  const opened = []
  const open = (cand, kind) => {
    const ac = makeSignal()
    const o = { ...options, provider: cand.provider, model: cand.model, signal: ac.signal }
    if (cand.reasoningEffort !== undefined) o.reasoningEffort = cand.reasoningEffort
    const it = cand.client.stream(o)[Symbol.asyncIterator]()
    const entry = { ac, it, kind, name: `${cand.provider}/${cand.model}`, closed: false }
    opened.push(entry)
    return entry
  }
  const advance = (entry) => {
    const p = entry.it.next().then(
      (r) => ({ entry, value: r.done ? null : r.value, done: !!r.done, error: null }),
      (error) => ({ entry, value: null, done: true, error }),
    )
    // Avoid unhandled rejections if the other stream wins and this promise is abandoned.
    p.catch(() => {})
    return p
  }
  const close = (entry) => {
    if (!entry || entry.closed) return
    entry.closed = true
    try { entry.ac.abort() } catch {}
    try { const r = entry.it.return?.(); r?.catch?.(() => {}) } catch {}
  }
  const sleep = (ms) => new Promise((resolve) => {
    const t = setTimeout(() => { t.unref?.(); resolve() }, ms)
  })
  let first = null
  let second = null
  try {
    first = open(primary, 'primary')
    let pending = advance(first)
    if (hedgeMs > 0) {
      const raced = await Promise.race([
        pending.then((r) => ({ timedOut: false, r })),
        sleep(hedgeMs).then(() => ({ timedOut: true })),
      ])
      if (!raced.timedOut) {
        // Primary produced its first event in time: commit to it.
        if (raced.r.error) throw raced.r.error
        if (raced.r.done) return
        yield raced.r.value
        pending = advance(first)
      } else {
        if (source?.aborted) throw source.reason ?? new Error('aborted')
        // Stalled: start the hedge (alternate route, or a fresh retry of primary).
        second = open(alternate || primary, alternate ? 'alternate' : 'retry')
        try { onHedge?.({ afterMs: hedgeMs, primary: first.name, hedge: second.name, kind: second.kind }) } catch {}
        let firstPending = pending
        let secondPending = advance(second)
        let firstAlive = true
        let secondAlive = true
        let winner = null
        let lastError = null
        while (!winner) {
          const race = await Promise.race([firstPending, secondPending])
          const isFirst = race.entry === first
          if (race.value == null) {
            if (race.error) lastError = race.error
            if (race.error && !isFirst && second.kind === 'alternate') {
              // The hedge route itself failed before emitting anything (bad key,
              // unsupported model, quota…): let the caller stop using it.
              try { onHedgeError?.({ name: second.name, error: race.error?.message || String(race.error) }) } catch {}
            }
            if (isFirst) { firstAlive = false; firstPending = NEVER } else { secondAlive = false; secondPending = NEVER }
            if (!firstAlive && !secondAlive) {
              // If both legs died without yielding, surface the error instead of
              // returning silently as if the model had produced an empty reply.
              if (lastError) throw lastError
              return
            }
            continue
          }
          winner = race.entry
          close(isFirst ? second : first)
          yield race.value
          pending = advance(winner)
          break
        }
      }
    } else {
      const r = await pending
      if (r.error) throw r.error
      if (r.done) return
      yield r.value
      pending = advance(first)
    }
    for (;;) {
      const r = await pending
      if (r.error) throw r.error
      if (r.done) break
      yield r.value
      pending = advance(r.entry)
    }
  } finally {
    for (const e of opened) close(e)
  }
}

/**
 * Build a direct client for this route, or null when the route is not a gateway
 * type we speak directly (openai-completions / openai-responses) or its key
 * cannot be read.
 */
export async function createFastClient({ ctx, provider, model, reasoningEffort, config }) {
  const cfg = config || findProviderConfig(provider)
  if (!cfg || !cfg.baseURL) return null
  const api = String(cfg.api || 'openai-completions').trim()
  let Client
  if (api === 'openai-completions') Client = FastOpenAIClient
  else if (api === 'openai-responses') Client = ResponsesClient
  else return null
  const apiKey = await resolveApiKey(ctx, cfg.apiKeyEnv)
  if (!apiKey) return null
  return new Client({ baseURL: cfg.baseURL, apiKey, model, reasoningEffort })
}