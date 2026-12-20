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
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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
  // Quoted scalars may still be followed by a YAML comment: "value" # note.
  for (let i = 1; i < v.length; i++) {
    if (q === '"' && v[i - 1] === '\\') continue
    if (q === "'" && v[i] === "'" && v[i + 1] === "'") { i++; continue }
    if (v[i] === q) {
      const rest = v.slice(i + 1).trim()
      if (!rest || rest.startsWith('#')) v = v.slice(0, i + 1)
      break
    }
  }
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
  // setup.js accepts DSH_PROFILE_DIR for non-default profiles; direct provider
  // lookup must honor the same override before falling back to discovery.
  if (process.env.DSH_PROFILE_DIR) {
    const custom = resolve(process.env.DSH_PROFILE_DIR)
    if (existsSync(custom)) dirs.push(custom)
  }
  // The profile that installed/loaded this plugin is the user's active one;
  // scan it first so the same provider id in another profile cannot override
  // the protocol/baseURL/route actually in use.
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const m = /^(.*[\\/]profiles[\\/][^\\/]+)[\\/]/.exec(here)
    if (m && existsSync(m[1])) dirs.push(m[1])
  } catch {}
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
    // cordis.patch.yml is the user's override layer; read it before the base
    // cordis.yml so a patched api/baseURL/key wins over the default declaration.
    for (const file of ['cordis.patch.yml', 'cordis.yml']) {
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
    for (const item of pendingToolImages) {
      if (item && item.unavailable) parts.push({ type: 'text', text: '[screenshot unavailable]' })
      else parts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${item}` } })
    }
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
        else if (b.type === 'image') {
          const data = b.attachment ? imageData?.get?.(b.attachment) : null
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
      const images = blocks.filter((b) => b.type === 'image')
      for (const b of images) {
        const data = b.attachment ? imageData?.get?.(b.attachment) : null
        pendingToolImages.push(data || { unavailable: true })
      }
    }
  }
  flushToolImages()
  return out
}

const FINISH_KINDS = { tool_calls: 'tool-calls', function_call: 'tool-calls', stop: 'stop', length: 'max-tokens', content_filter: 'error' }

// Yield complete `data:` payloads from an SSE response. Handles standard
// multi-line `data:` events, flushes a final line that has no trailing newline,
// and never lets one malformed/keepalive data line poison a later standalone
// JSON event on gateways that omit blank lines between events.
export async function* sseData(res, onFirstByte) {
  let buf = ''
  let pendingData = ''
  let first = true
  let done = false
  const consume = function* (final) {
    if (final) buf += '\n'
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) { pendingData = ''; continue }
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data) continue
      // `[DONE]` is the terminal SSE event. Some gateways keep the HTTP
      // connection open after sending it, so stop reading instead of waiting
      // for EOF (which would hang the live loop until its timeout).
      if (data === '[DONE]') { pendingData = ''; done = true; yield data; return }
      const payload = pendingData ? pendingData + '\n' + data : data
      try {
        JSON.parse(payload)
        pendingData = ''
        yield payload
        continue
      } catch {}
      // If previous (possibly partial/keepalive) data does not combine with
      // this line, accept a valid standalone JSON event and drop the stale
      // pending fragment instead of poisoning every later event.
      if (pendingData) {
        try {
          JSON.parse(data)
          pendingData = ''
          yield data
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
    yield* consume(false)
    if (done) return
  }
  if (!done) yield* consume(true)
}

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
      // Decode the error body as UTF-8 across chunk boundaries; concatenating
      // Buffer.toString('utf8') per chunk corrupts split multibyte characters
      // (common in Chinese gateway error messages).
      try { res.setEncoding('utf8'); for await (const c of res) { text += c; if (text.length > 600) break } } catch {}
      const err = new Error(`gateway HTTP ${res.statusCode}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
      err.statusCode = res.statusCode
      err.retryWithDsh = true
      throw err
    }
    try {
      for await (const data of sseData(res, onFirstByte)) {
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

  /** DSH-chunk stream consumed by LiveRunner. */
  async *stream({ provider, model, reasoningEffort, messages, tools, signal, imageData, onFirstChunk }) {
    if (reasoningEffort !== undefined) this.reasoningEffort = reasoningEffort
    let reasoningStarted = false
    let textStarted = false
    let sawFinishEvent = false
    let sawDone = false
    let finishKind = null
    let finishRaw = ''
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
          sawFinishEvent = true
          const rawFinish = String(ev.finishReason || '')
          finishRaw = rawFinish
          finishKind = FINISH_KINDS[rawFinish.toLowerCase()] || rawFinish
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
}

function sanitizeGeminiSchema(value) {
  if (Array.isArray(value)) return value.map(sanitizeGeminiSchema)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    // Gemini function declarations accept a subset of JSON Schema; these
    // keywords are rejected by the native API.
    if (k === 'additionalProperties' || k === '$schema' || k === 'default') continue
    out[k] = sanitizeGeminiSchema(v)
  }
  return out
}

/** Build Gemini generateContent `contents` from the live runner's DSH-style messages. */
export function toGeminiContents(messages, imageData, toolSignatures = null) {
  let system = ''
  const contents = []
  const toolNames = new Map()
  let pendingToolParts = []
  const flushTools = () => {
    if (!pendingToolParts.length) return
    contents.push({ role: 'user', parts: pendingToolParts })
    pendingToolParts = []
  }
  for (const m of messages ?? []) {
    const blocks = Array.isArray(m.content) ? m.content : []
    if (m.role !== 'tool') flushTools()
    if (m.role === 'system') {
      const t = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      if (t) system += (system ? '\n' : '') + t
    } else if (m.role === 'user') {
      const parts = []
      for (const b of blocks) {
        if (b.type === 'text' && b.text) parts.push({ text: b.text })
        else if (b.type === 'image') {
          const data = b.attachment ? imageData?.get?.(b.attachment) : null
          if (data) parts.push({ inlineData: { mimeType: 'image/jpeg', data } })
          else parts.push({ text: '[screenshot unavailable]' })
        }
      }
      if (parts.length) contents.push({ role: 'user', parts })
    } else if (m.role === 'assistant') {
      const parts = []
      const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
      if (text) parts.push({ text })
      for (const b of blocks.filter((b) => b.type === 'tool-call')) {
        if (b.id && b.name) toolNames.set(b.id, b.name)
        let args = b.arguments
        if (typeof args === 'string') {
          try { args = JSON.parse(args) } catch { args = {} }
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) args = {}
        const part = { functionCall: { name: b.name, args } }
        // Gemini 3 thinking models require the thoughtSignature from the model's
        // functionCall part to be sent back on the next turn; dropping it makes
        // multi-step tool loops fail with HTTP 400.
        const sig = b.id ? toolSignatures?.get?.(b.id) : null
        if (sig) part.thoughtSignature = sig
        parts.push(part)
      }
      if (parts.length) contents.push({ role: 'model', parts })
    } else if (m.role === 'tool') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n')
      const name = toolNames.get(m.toolCallId) || 'desktop'
      pendingToolParts.push({ functionResponse: { name, response: { result: text } } })
      const images = blocks.filter((b) => b.type === 'image')
      let imageLabelAdded = false
      for (const b of images) {
        const data = b.attachment ? imageData?.get?.(b.attachment) : null
        if (!imageLabelAdded) {
          pendingToolParts.push({ text: images.length > 1 ? 'Screenshots taken right after those actions:' : 'Screenshot taken right after those actions:' })
          imageLabelAdded = true
        }
        if (data) pendingToolParts.push({ inlineData: { mimeType: 'image/jpeg', data } })
        else pendingToolParts.push({ text: '[screenshot unavailable]' })
      }
    }
  }
  flushTools()
  return { system, contents }
}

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

/**
 * Native Google Gemini API (`api: google-generative-ai` in the DSH profile):
 * POST {baseURL}/models/{model}:streamGenerateContent?alt=sse. Yields the same
 * DSH-shaped chunks as FastOpenAIClient.
 */
export class GoogleGenerativeAIClient {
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

  async *events({ messages, tools, signal, imageData, onFirstByte }) {
    const model = String(this.model || '').replace(/^models\//, '')
    const url = new URL(`${this.baseURL}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`)
    const payload = JSON.stringify(this.bodyFor({ messages, tools, imageData }))
    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-goog-api-key': this.apiKey,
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
      for await (const data of sseData(res, onFirstByte)) {
        if (data === '[DONE]') { yield { type: 'done' }; continue }
        let json
        try { json = JSON.parse(data) } catch { continue }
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
            const id = `gemini_call_${++this.callSeq}`
            const sig = typeof part.thoughtSignature === 'string' ? part.thoughtSignature : ''
            if (sig) {
              this.toolSignatures.set(id, sig)
              if (this.toolSignatures.size > 200) {
                const oldest = this.toolSignatures.keys().next().value
                if (oldest !== undefined) this.toolSignatures.delete(oldest)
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

  async *stream({ reasoningEffort, messages, tools, signal, imageData, onFirstChunk }) {
    if (reasoningEffort !== undefined) this.reasoningEffort = reasoningEffort
    let reasoningStarted = false
    let textStarted = false
    let sawFinishEvent = false
    let sawDone = false
    let finishKind = null
    let finishRaw = ''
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
          sawFinishEvent = true
          const raw = String(ev.finishReason || '').toUpperCase()
          finishRaw = raw
          finishKind = GEMINI_FINISH_KINDS[raw] || 'stop'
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
}

/** GET {baseURL}/models through the shared keep-alive agent; drains the body so the socket returns to the pool. */
function preconnect(baseURL, apiKey, extraHeaders = null) {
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
      for (const item of pendingToolImages) {
        if (item && item.unavailable) content.push({ type: 'input_text', text: '[screenshot unavailable]' })
        else content.push({ type: 'input_image', image_url: item })
      }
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
          else if (b.type === 'image') {
            const u = dataUrl(b)
            content.push(u ? { type: 'input_image', image_url: u } : { type: 'input_text', text: '[screenshot unavailable]' })
          }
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
          pendingToolImages.push(u || { unavailable: true })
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
      // Decode the error body as UTF-8 across chunk boundaries; concatenating
      // Buffer.toString('utf8') per chunk corrupts split multibyte characters
      // (common in Chinese gateway error messages).
      try { res.setEncoding('utf8'); for await (const c of res) { text += c; if (text.length > 600) break } } catch {}
      const err = new Error(`gateway HTTP ${res.statusCode}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`)
      err.statusCode = res.statusCode
      err.retryWithDsh = true
      throw err
    }
    let reasoningStarted = false
    let textStarted = false
    let anyEmitted = false
    let sawTerminal = false
    let finishKind = null
    let finishFailure = null
    const toolBlocks = new Map() // output_index → { index, id, name, argsLen }
    const ensureTool = function* (outputIndex, id, name) {
      let tb = toolBlocks.get(outputIndex)
      if (!tb) {
        tb = { index: 2 + (typeof outputIndex === 'number' ? outputIndex : toolBlocks.size), id: id || '', name: name || '', argsLen: 0 }
        toolBlocks.set(outputIndex, tb)
        yield { type: 'block-start', index: tb.index, blockType: 'tool-call', id: tb.id || undefined, name: tb.name || undefined }
      } else {
        let identityChanged = false
        if (!tb.id && id) { tb.id = id; identityChanged = true }
        if (!tb.name && name) { tb.name = name; identityChanged = true }
        // Some gateways skip response.output_item.added and only reveal the
        // call_id/name in a later arguments.done / output_item.done event. Emit
        // a metadata-only delta so the consumer can patch the already-started
        // tool-call block instead of keeping an empty id/name.
        if (identityChanged) {
          yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: '' }
        }
      }
      return tb
    }
    try {
      for await (const data of sseData(res)) {
        if (data === '[DONE]') continue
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
            const tb = yield* ensureTool(ev.output_index, '', ev.name)
            const delta = typeof ev.delta === 'string' ? ev.delta : ''
            if (delta) { tb.argsLen += delta.length; yield { type: 'tool-call-delta', index: tb.index, id: tb.id || undefined, name: tb.name || undefined, argumentsDelta: delta } }
          } else if (type === 'response.function_call_arguments.done') {
            // ev.item_id is the output item id, not the call_id used by
            // function_call_output; never use it as the tool call id.
            const tb = yield* ensureTool(ev.output_index, '', ev.name)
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
    let onAbort = null
    if (source) {
      if (source.aborted) ac.abort(source.reason)
      else {
        onAbort = () => ac.abort(source.reason)
        source.addEventListener('abort', onAbort, { once: true })
      }
    }
    return {
      ac,
      cleanup() {
        if (!onAbort) return
        try { source.removeEventListener('abort', onAbort) } catch {}
        onAbort = null
      },
    }
  }
  const opened = []
  const open = (cand, kind) => {
    const { ac, cleanup } = makeSignal()
    const o = { ...options, provider: cand.provider, model: cand.model, signal: ac.signal }
    if (cand.reasoningEffort !== undefined) o.reasoningEffort = cand.reasoningEffort
    const it = cand.client.stream(o)[Symbol.asyncIterator]()
    const entry = { ac, cleanup, it, kind, name: `${cand.provider}/${cand.model}`, closed: false }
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
    try { entry.cleanup?.() } catch {}
    try { const r = entry.it.return?.(); r?.catch?.(() => {}) } catch {}
  }
  let first = null
  let second = null
  try {
    first = open(primary, 'primary')
    let pending = advance(first)
    if (hedgeMs > 0) {
      let hedgeTimer = null
      const timeout = new Promise((resolve) => {
        hedgeTimer = setTimeout(() => { hedgeTimer = null; resolve({ timedOut: true }) }, hedgeMs)
        hedgeTimer.unref?.()
      })
      const raced = await Promise.race([
        pending.then((r) => ({ timedOut: false, r })),
        timeout,
      ])
      if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null }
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
 * Build a direct client for this route, or null when the route uses a protocol
 * we do not speak directly (openai-completions / openai-responses /
 * google-generative-ai are supported) or its key cannot be read.
 */
export async function createFastClient({ ctx, provider, model, reasoningEffort, config }) {
  const cfg = config || findProviderConfig(provider)
  if (!cfg || !cfg.baseURL) return null
  // Follow the protocol declared on the user's route; never guess one when
  // `api` is absent, and let DSH handle protocols we do not speak directly.
  const api = String(cfg.api || '').trim().toLowerCase()
  let Client
  if (api === 'openai-completions') Client = FastOpenAIClient
  else if (api === 'openai-responses') Client = ResponsesClient
  else if (api === 'google-generative-ai') Client = GoogleGenerativeAIClient
  else return null
  const apiKey = await resolveApiKey(ctx, cfg.apiKeyEnv)
  if (!apiKey) return null
  return new Client({ baseURL: cfg.baseURL, apiKey, model, reasoningEffort })
}