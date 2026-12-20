// Tests for the direct low-latency transport (fast-client.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { FastOpenAIClient, parseProviderFromPatch, toOpenAIMessages, findProviderConfig } from '../fast-client.js'

test('parseProviderFromPatch reads the llm-pi-ai provider route scalars', () => {
  const yaml = `# comment
- id: ui-chat
  config:
    a: 1
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      deep:
        apiKeyEnv: DEEP_API_KEY
        api: openai-completions
        baseURL: https://example.test/v1
        models:
          - id: deepseek-v4.1-flash
            name: deepseek-v4.1-flash
      other:
        apiKeyEnv: OTHER_KEY
        api: openai-responses
        baseURL: https://other.test/v1
- id: agent-default-model
  config:
    provider: deep
`
  const deep = parseProviderFromPatch(yaml, 'deep')
  assert.deepEqual(deep, { provider: 'deep', apiKeyEnv: 'DEEP_API_KEY', api: 'openai-completions', baseURL: 'https://example.test/v1' })
  const other = parseProviderFromPatch(yaml, 'other')
  assert.equal(other.api, 'openai-responses')
  assert.equal(parseProviderFromPatch(yaml, 'missing'), null)
})

test('findProviderConfig honours DSH_OPENSKY_BASE_URL override and misses cleanly', () => {
  const cfg = findProviderConfig('deep', { dirs: [], env: { DSH_OPENSKY_BASE_URL: 'http://127.0.0.1:9/v1', DSH_OPENSKY_API_KEY_ENV: 'K' } })
  assert.equal(cfg.baseURL, 'http://127.0.0.1:9/v1')
  assert.equal(findProviderConfig('nope', { dirs: [], env: {} }), null)
})

test('toOpenAIMessages converts DSH-style messages and moves tool screenshots to a user message', () => {
  const ref1 = { attachmentId: 'a1' }
  const ref2 = { attachmentId: 'a2' }
  const images = new WeakMap([[ref1, 'AAA'], [ref2, 'BBB']])
  const messages = [
    { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
    { role: 'user', content: [{ type: 'text', text: 'Goal: x' }, { type: 'image', attachment: ref1 }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{"steps":[]}' }] },
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'Clicked' }, { type: 'image', attachment: ref2 }] },
  ]
  const out = toOpenAIMessages(messages, images)
  assert.equal(out[0].role, 'system')
  assert.equal(out[0].content, 'SYS')
  assert.equal(out[1].role, 'user')
  assert.equal(out[1].content[1].type, 'image_url')
  assert.match(out[1].content[1].image_url.url, /^data:image\/jpeg;base64,AAA$/)
  assert.equal(out[2].role, 'assistant')
  assert.equal(out[2].tool_calls[0].id, 'c1')
  assert.equal(out[2].tool_calls[0].function.name, 'desktop')
  assert.equal(out[3].role, 'tool')
  assert.equal(out[3].tool_call_id, 'c1')
  assert.equal(out[4].role, 'user')
  assert.equal(out[4].content[1].image_url.url, 'data:image/jpeg;base64,BBB')
})

test('toOpenAIMessages keeps multiple tool results contiguous before one screenshot user message', () => {
  const ref1 = { attachmentId: 'a1' }, ref2 = { attachmentId: 'a2' }
  const images = new WeakMap([[ref1, 'AAA'], [ref2, 'BBB']])
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{"steps":[]}' },
        { type: 'tool-call', id: 'c2', name: 'desktop', arguments: '{"steps":[]}' },
      ],
    },
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'one' }, { type: 'image', attachment: ref1 }] },
    { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'two' }, { type: 'image', attachment: ref2 }] },
  ]
  const out = toOpenAIMessages(messages, images)
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'user'])
  assert.equal(out[4].content.length, 3, 'one text part plus two screenshots')
  assert.equal(out[4].content[1].image_url.url, 'data:image/jpeg;base64,AAA')
  assert.equal(out[4].content[2].image_url.url, 'data:image/jpeg;base64,BBB')
})

test('ResponsesClient keeps multiple function_call_output items contiguous before screenshots', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  const ref1 = { a: 1 }, ref2 = { a: 2 }
  const images = new WeakMap([[ref1, 'AAA'], [ref2, 'BBB']])
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{"steps":[]}' },
        { type: 'tool-call', id: 'c2', name: 'desktop', arguments: '{"steps":[]}' },
      ],
    },
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'one' }, { type: 'image', attachment: ref1 }] },
    { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'two' }, { type: 'image', attachment: ref2 }] },
  ]
  const client = new ResponsesClient({ baseURL: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'm' })
  const body = client.bodyFor({ messages, imageData: images })
  assert.deepEqual(body.input.map((i) => i.type || i.role), ['user', 'function_call', 'function_call', 'function_call_output', 'function_call_output', 'user'])
  assert.equal(body.input.at(-1).content.length, 3)
  assert.equal(body.input.at(-1).content[1].image_url, 'data:image/jpeg;base64,AAA')
  assert.equal(body.input.at(-1).content[2].image_url, 'data:image/jpeg;base64,BBB')
})

test('FastOpenAIClient streams reasoning + tool-call deltas and sends reasoning_effort', async () => {
  let seenBody = null
  let seenAuth = null
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seenBody = JSON.parse(raw)
      seenAuth = req.headers.authorization
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ choices: [{ delta: { reasoning_content: '想' } }] })
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'desktop', arguments: '{"steps":[' } }] } }] })
      send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"action":"open","text":"doubao","effect":"none"}]}' } }] } }] })
      send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'secret', model: 'deepseek-v4.1-flash', reasoningEffort: 'low' })
    const ref = { id: 'r' }
    const images = new WeakMap([[ref, 'QUJD']])
    const chunks = []
    for await (const c of client.stream({
      provider: 'deep', model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }, { type: 'image', attachment: ref }] }],
      tools: [{ name: 'desktop', description: 'd', parameters: { type: 'object' } }],
      imageData: images,
    })) chunks.push(c)
    assert.equal(seenAuth, 'Bearer secret')
    assert.equal(seenBody.model, 'deepseek-v4.1-flash')
    assert.equal(seenBody.reasoning_effort, 'low')
    assert.equal(seenBody.stream, true)
    assert.equal(seenBody.tools[0].type, 'function')
    assert.equal(seenBody.tools[0].function.name, 'desktop')
    assert.equal(chunks[0].type, 'block-start')
    assert.equal(chunks[0].blockType, 'reasoning')
    assert.equal(chunks[1].type, 'reasoning-delta')
    const tc = chunks.filter((c) => c.type === 'tool-call-delta')
    assert.ok(tc.length >= 2)
    assert.equal(tc.map((c) => c.argumentsDelta).join(''), '{"steps":[{"action":"open","text":"doubao","effect":"none"}]}')
    assert.equal(tc[0].name, 'desktop')
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('FastOpenAIClient marks a non-2xx response as retry-with-DSH when nothing streamed', async () => {
  const server = http.createServer((req, res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"boom"}') })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    let err = null
    try {
      for await (const _ of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {}
    } catch (e) { err = e }
    assert.ok(err)
    assert.equal(err.retryWithDsh, true)
    assert.match(err.message, /HTTP 500/)
  } finally {
    server.close()
  }
})
test('createFastClient picks ResponsesClient for openai-responses routes', async () => {
  const { ResponsesClient, createFastClient } = await import('../fast-client.js')
  const ctx = { get: () => ({ resolve: async () => ({ value: 'k' }) }) }
  const c = await createFastClient({ ctx, provider: 'c', model: 'gpt-6.2-sol', reasoningEffort: 'low', config: { api: 'openai-responses', baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'C_API_KEY' } })
  assert.ok(c instanceof ResponsesClient)
  const none = await createFastClient({ ctx, provider: 'x', model: 'm', config: { api: 'google-generative-ai', baseURL: 'http://127.0.0.1:1', apiKeyEnv: 'K' } })
  assert.equal(none, null)
})

test('ResponsesClient maps messages and parses Responses SSE events into tool-call chunks', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  let seen = null
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seen = JSON.parse(raw)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ type: 'response.created' })
      send({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'call_a', name: 'desktop', arguments: '' } })
      send({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'item_0', delta: '{"steps":[' })
      send({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'item_0', delta: '{"action":"open","text":"doubao","effect":"none"}]}' })
      send({ type: 'response.function_call_arguments.done', output_index: 0, item_id: 'item_0', arguments: '{"steps":[{"action":"open","text":"doubao","effect":"none"}]}' })
      send({ type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', call_id: 'call_a', name: 'desktop', arguments: '{"steps":[{"action":"open","text":"doubao","effect":"none"}]}' } })
      send({ type: 'response.completed', response: { usage: { input_tokens: 1 } } })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'secret', model: 'gpt-6.2-sol', reasoningEffort: 'low' })
    const ref1 = { a: 1 }, ref2 = { a: 2 }
    const images = new WeakMap([[ref1, 'AAA'], [ref2, 'BBB']])
    const messages = [
      { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
      { role: 'user', content: [{ type: 'text', text: 'go' }, { type: 'image', attachment: ref1 }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call_old', name: 'desktop', arguments: '{"steps":[]}' }] },
      { role: 'tool', toolCallId: 'call_old', content: [{ type: 'text', text: 'Clicked' }, { type: 'image', attachment: ref2 }] },
    ]
    const chunks = []
    for await (const c of client.stream({ messages, tools: [{ name: 'desktop', description: 'd', parameters: { type: 'object' } }], imageData: images })) chunks.push(c)
    assert.equal(seen.instructions, 'SYS')
    assert.equal(seen.model, 'gpt-6.2-sol')
    assert.equal(seen.stream, true)
    assert.deepEqual(seen.reasoning, { effort: 'low' })
    assert.equal(seen.tools[0].type, 'function')
    assert.equal(seen.tools[0].name, 'desktop')
    const kinds = seen.input.map((i) => i.type || i.role)
    assert.deepEqual(kinds, ['user', 'function_call', 'function_call_output', 'user'])
    assert.equal(seen.input[0].content[1].type, 'input_image')
    assert.equal(seen.input[3].content[1].type, 'input_image')
    assert.equal(chunks.filter((c) => c.type === 'tool-call-delta').map((c) => c.argumentsDelta).join(''), '{"steps":[{"action":"open","text":"doubao","effect":"none"}]}')
    assert.equal(chunks[0].type, 'block-start')
    assert.equal(chunks[0].blockType, 'tool-call')
    assert.equal(chunks[0].id, 'call_a')
    assert.equal(chunks[0].name, 'desktop')
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('resolveLiveRoute: auto follows the session model, falls back only for known-slow routes', async () => {
  const { resolveLiveRoute } = await import('../index.js')
  const canUse = async () => true
  const auto = { live: { mode: 'auto', slowRoutes: ['deep/deepseek-v4.1-flash'], fallback: { provider: 'c', model: 'gpt-6.2-sol' } } }
  // known-slow session route → fallback
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: auto, env: {}, canUse }), { provider: 'c', model: 'gpt-6.2-sol', source: 'fallback' })
  // session switched to another vision model → follows it automatically
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'c', sessionModel: 'gpt-6.2-sol', cfg: auto, env: {}, canUse }), { provider: 'c', model: 'gpt-6.2-sol', source: 'session' })
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'g8', sessionModel: 'gpt-6.3-astra', cfg: auto, env: {}, canUse }), { provider: 'g8', model: 'gpt-6.3-astra', source: 'session' })
  // session model cannot take images → fallback
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'x', sessionModel: 'text-only', cfg: auto, env: {}, canUse: async (p) => p !== 'x' }), { provider: 'c', model: 'gpt-6.2-sol', source: 'fallback' })
  // slow route but fallback unusable → stay on session
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: auto, env: {}, canUse: async (p) => p === 'deep' }), { provider: 'deep', model: 'deepseek-v4.1-flash', source: 'session' })
  // generic default: no slowRoutes in config → nothing is treated as slow, always follows session
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: { live: { mode: 'auto', fallback: { provider: 'c', model: 'gpt-6.2-sol' } } }, env: {}, canUse }), { provider: 'deep', model: 'deepseek-v4.1-flash', source: 'session' })
  // mode: fixed falls back to `fallback` when the fixed route is not usable
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 's', sessionModel: 's1', cfg: { live: { mode: 'fixed', provider: 'x', model: 'm', fallback: { provider: 'c', model: 'fb' } } }, env: {}, canUse: async (p) => p === 'c' }), { provider: 'c', model: 'fb', source: 'fallback' })
  // mode: session forces following the session model even when slow
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: { live: { mode: 'session' } }, env: {}, canUse }), { provider: 'deep', model: 'deepseek-v4.1-flash', source: 'session' })
  // legacy {provider, model} without mode = fixed
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'g8', sessionModel: 'gpt-6.3-astra', cfg: { live: { provider: 'c', model: 'gpt-6.2-sol' } }, env: {}, canUse }), { provider: 'c', model: 'gpt-6.2-sol', source: 'fixed' })
  // no config → session
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: null, env: {}, canUse }), { provider: 'deep', model: 'deepseek-v4.1-flash', source: 'session' })
  // env override wins over config
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: auto, env: { DSH_OPENSKY_PROVIDER: 'a', DSH_OPENSKY_MODEL: 'gpt-6.3-astra' }, canUse }), { provider: 'a', model: 'gpt-6.3-astra', source: 'env' })
})

test('hedgedStream switches to the alternate when the primary stalls', async () => {
  const { hedgedStream } = await import('../fast-client.js')
  let slowAborted = false
  const slow = {
    stream({ signal }) {
      return (async function* () {
        try {
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, 3000)
            signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
          })
          yield { type: 'text-delta', index: 0, text: 'slow' }
        } finally { if (signal?.aborted) slowAborted = true }
      })()
    },
  }
  const fast = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'fast-1' }
        yield { type: 'text-delta', index: 0, text: 'fast-2' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const hedges = []
  const t0 = performance.now()
  const chunks = []
  for await (const c of hedgedStream({
    options: { provider: 'p', model: 'a', messages: [], tools: [] },
    primary: { client: slow, provider: 'p', model: 'a' },
    alternate: { client: fast, provider: 'alt', model: 'm' },
    hedgeMs: 120,
    onHedge: (info) => hedges.push(info),
  })) chunks.push(c)
  const took = performance.now() - t0
  assert.deepEqual(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text), ['fast-1', 'fast-2'])
  assert.equal(hedges.length, 1)
  assert.equal(hedges[0].kind, 'alternate')
  assert.equal(hedges[0].hedge, 'alt/m')
  assert.ok(took < 1200, `hedge responded quickly (${Math.round(took)} ms)`)
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(slowAborted, true, 'stalled primary was aborted')
})

test('hedgedStream keeps a fast primary and never starts the alternate', async () => {
  const { hedgedStream } = await import('../fast-client.js')
  let altCalls = 0
  const primary = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'p1' }
        yield { type: 'text-delta', index: 0, text: 'p2' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const alternate = { stream() { altCalls++; return (async function* () {})() } }
  const hedges = []
  const chunks = []
  for await (const c of hedgedStream({
    options: { provider: 'p', model: 'a' },
    primary: { client: primary, provider: 'p', model: 'a' },
    alternate: { client: alternate, provider: 'alt', model: 'm' },
    hedgeMs: 300,
    onHedge: (info) => hedges.push(info),
  })) chunks.push(c)
  assert.deepEqual(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text), ['p1', 'p2'])
  assert.equal(altCalls, 0)
  assert.equal(hedges.length, 0)
})

test('hedgedStream without an alternate retries the primary when it stalls', async () => {
  const { hedgedStream } = await import('../fast-client.js')
  let calls = 0
  const primary = {
    stream({ signal }) {
      calls++
      const call = calls
      return (async function* () {
        if (call === 1) {
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, 3000)
            signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
          })
        }
        yield { type: 'text-delta', index: 0, text: 'retry-ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const hedges = []
  const chunks = []
  for await (const c of hedgedStream({
    options: { provider: 'p', model: 'a' },
    primary: { client: primary, provider: 'p', model: 'a' },
    alternate: null,
    hedgeMs: 100,
    onHedge: (info) => hedges.push(info),
  })) chunks.push(c)
  assert.equal(calls, 2)
  assert.equal(hedges.length, 1)
  assert.equal(hedges[0].kind, 'retry')
  assert.deepEqual(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text), ['retry-ok'])
})

test('hedgedStream reports a failing alternate via onHedgeError and keeps the primary', async () => {
  const { hedgedStream } = await import('../fast-client.js')
  const failing = {
    stream() {
      return (async function* () {
        await new Promise((r) => setTimeout(r, 20))
        throw new Error('401 bad key')
        yield { type: 'text-delta', index: 0, text: 'never' }
      })()
    },
  }
  const slowOk = {
    stream({ signal }) {
      return (async function* () {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 400)
          signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
        })
        yield { type: 'text-delta', index: 0, text: 'primary-ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const hedgeErrors = []
  const chunks = []
  for await (const c of hedgedStream({
    options: { provider: 'p', model: 'a' },
    primary: { client: slowOk, provider: 'p', model: 'a' },
    alternate: { client: failing, provider: 'alt', model: 'broken' },
    hedgeMs: 50,
    onHedgeError: (info) => hedgeErrors.push(info),
  })) chunks.push(c)
  assert.deepEqual(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text), ['primary-ok'])
  assert.equal(hedgeErrors.length, 1)
  assert.equal(hedgeErrors[0].name, 'alt/broken')
  assert.match(hedgeErrors[0].error, /401/)
})

test('hedgedStream surfaces the primary error when the hedge also ends empty', async () => {
  const { hedgedStream } = await import('../fast-client.js')
  const failingPrimary = {
    stream({ signal }) {
      return (async function* () {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 60)
          signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
        })
        throw new Error('primary-failed')
        yield { type: 'text-delta', index: 0, text: 'never' }
      })()
    },
  }
  const emptyHedge = {
    stream() {
      return (async function* () {
        await new Promise((r) => setTimeout(r, 100))
      })()
    },
  }
  let err = null
  try {
    for await (const _ of hedgedStream({
      options: { provider: 'p', model: 'a' },
      primary: { client: failingPrimary, provider: 'p', model: 'a' },
      alternate: { client: emptyHedge, provider: 'alt', model: 'm' },
      hedgeMs: 20,
    })) {}
  } catch (e) { err = e }
  assert.ok(err, 'must not silently return an empty stream')
  assert.match(err.message, /primary-failed/)
})
