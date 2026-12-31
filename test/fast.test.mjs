// Tests for the direct low-latency transport (fast-client.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FastOpenAIClient, parseProviderFromPatch, toOpenAIMessages, toGeminiContents, ResponsesClient, findProviderConfig, profileDirs } from '../fast-client.js'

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
        baseURL: "https://other.test/v1" # quoted inline comment
- id: agent-default-model
  config:
    provider: deep
`
  const deep = parseProviderFromPatch(yaml, 'deep')
  assert.deepEqual(deep, { provider: 'deep', apiKeyEnv: 'DEEP_API_KEY', api: 'openai-completions', baseURL: 'https://example.test/v1' })
  const other = parseProviderFromPatch(yaml, 'other')
  assert.equal(other.api, 'openai-responses')
  assert.equal(other.baseURL, 'https://other.test/v1')
  assert.equal(parseProviderFromPatch(yaml, 'missing'), null)
})

test('profileDirs honors DSH_PROFILE_DIR before default home discovery', () => {
  const custom = mkdtempSync(join(tmpdir(), 'dsh-profile-override-'))
  const old = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = custom
  try {
    assert.equal(profileDirs()[0], custom)
  } finally {
    if (old === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = old
  }
})

test('profileDirs resolves the profile directory from an installed vendor runtime path', async () => {
  const profile = join(mkdtempSync(join(tmpdir(), 'opensky-vendor-profile-')), 'profiles', 'desktop')
  const runtime = join(profile, 'vendor', 'dsh-opensky', 'runtime')
  mkdirSync(runtime, { recursive: true })
  const old = process.env.DSH_PROFILE_DIR
  delete process.env.DSH_PROFILE_DIR
  try {
    for (const file of ['fast-client-credentials.js', 'fast-client-patch.js']) {
      copyFileSync(new URL(`../runtime/${file}`, import.meta.url), join(runtime, file))
    }
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: llm-pi-ai\n  name: "@deepseek-ai/dsh-llm-pi-ai"\n  config:\n    providers:\n      c:\n        apiKeyEnv: C_KEY\n        api: openai-responses\n        baseURL: https://api.example.test/v1\n')
    const mod = await import(pathToFileURL(join(runtime, 'fast-client-credentials.js')).href)
    assert.equal(mod.profileDirFromRuntime(runtime), profile)
    assert.equal(mod.profileDirFromRuntime(join(profile, 'vendor', 'dsh-opensky')), profile)
    assert.equal(mod.profileDirFromRuntime(join(profile, 'vendor', 'dsh-opensky', 'runtime', 'nested')), profile)
    assert.equal(mod.profileDirFromRuntime(join(profile, 'node_modules', 'dsh-opensky', 'runtime')), null)
    assert.equal(mod.profileDirFromRuntime(join(profile, 'vendor', 'other-plugin', 'runtime')), null)
    assert.deepEqual(mod.profileDirs(), [profile])
    assert.equal(mod.findProviderConfig('c').baseURL, 'https://api.example.test/v1')
  } finally {
    if (old !== undefined) process.env.DSH_PROFILE_DIR = old
    rmSync(join(profile, '..', '..'), { recursive: true, force: true })
  }
})

test('findProviderConfig honours DSH_OPENSKY_BASE_URL override and misses cleanly', () => {
  const cfg = findProviderConfig('deep', { dirs: [], env: { DSH_OPENSKY_BASE_URL: 'http://127.0.0.1:9/v1', DSH_OPENSKY_API_KEY_ENV: 'K' } })
  assert.equal(cfg.baseURL, 'http://127.0.0.1:9/v1')
  assert.equal(findProviderConfig('nope', { dirs: [], env: {} }), null)
})

test('findProviderConfig prefers cordis.patch.yml over cordis.yml so the user override protocol wins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fast-provider-'))
  writeFileSync(join(dir, 'cordis.yml'), '- id: llm-pi-ai\n  name: "@deepseek-ai/dsh-llm-pi-ai"\n  config:\n    providers:\n      b:\n        apiKeyEnv: B_KEY\n        api: openai-completions\n        baseURL: https://old.example/v1\n')
  writeFileSync(join(dir, 'cordis.patch.yml'), '- id: llm-pi-ai\n  name: "@deepseek-ai/dsh-llm-pi-ai"\n  config:\n    providers:\n      b:\n        apiKeyEnv: B_KEY\n        api: google-generative-ai\n        baseURL: https://new.example/v1beta\n')
  const cfg = findProviderConfig('b', { dirs: [dir], env: {} })
  assert.equal(cfg.api, 'google-generative-ai')
  assert.equal(cfg.baseURL, 'https://new.example/v1beta')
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

test('all direct transports keep an explicit placeholder for missing tool screenshots', () => {
  const present = { attachmentId: 'present' }
  const missing = { attachmentId: 'missing' }
  const images = new WeakMap([[present, 'AAA']])
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{}' }, { type: 'tool-call', id: 'c2', name: 'desktop', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'one' }, { type: 'image', attachment: present }] },
    { role: 'tool', toolCallId: 'c2', content: [{ type: 'text', text: 'two' }, { type: 'image', attachment: missing }] },
  ]
  const oa = toOpenAIMessages(messages, images)
  assert.equal(oa.at(-1).role, 'user')
  assert.equal(oa.at(-1).content[1].type, 'image_url')
  assert.deepEqual(oa.at(-1).content[2], { type: 'text', text: '[screenshot unavailable]' }, 'OpenAI tool screenshot marker should survive')

  const gm = toGeminiContents(messages, images)
  const gmParts = gm.contents.at(-1).parts
  assert.equal(gmParts.some((p) => p.inlineData?.data === 'AAA'), true)
  assert.equal(gmParts.some((p) => p.text === '[screenshot unavailable]'), true, 'Gemini tool screenshot marker should survive')

  const rc = new ResponsesClient({ baseURL: 'https://example.test/v1', apiKey: 'k', model: 'm' })
  const rb = rc.bodyFor({ messages, imageData: images })
  const last = rb.input.at(-1)
  assert.equal(last.role, 'user')
  assert.equal(last.content.some((p) => p.type === 'input_image'), true)
  assert.equal(last.content.some((p) => p.type === 'input_text' && p.text === '[screenshot unavailable]'), true, 'Responses tool screenshot marker should survive')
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

test('FastOpenAIClient treats a streamed tool call as tool-calls even when finish_reason is stop', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'desktop', arguments: '{"steps":[]}' } }] } }] })
      send({ choices: [{ delta: {}, finish_reason: 'stop' }] })
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({
      provider: 'p', model: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }],
      tools: [{ name: 'desktop', description: 'd', parameters: { type: 'object' } }],
    })) chunks.push(c)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('FastOpenAIClient joins standard SSE events whose JSON spans multiple data: lines', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":\ndata: {"content":"hi"}}]}\n\n')
      res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n')
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) chunks.push(c)
    assert.equal(chunks.find((c) => c.type === 'text-delta')?.text, 'hi')
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  } finally {
    server.close()
  }
})

test('FastOpenAIClient surfaces AbortError instead of a normal finish when cancelled mid-stream', async () => {
  let resRef = null
  const server = http.createServer((req, res) => {
    resRef = res
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }) + '\n\n')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    const ctrl = new AbortController()
    let sawText = false
    let sawFinish = false
    let err = null
    try {
      for await (const c of client.stream({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        signal: ctrl.signal,
      })) {
        if (c.type === 'text-delta') { sawText = true; ctrl.abort() }
        if (c.type === 'finish') sawFinish = true
      }
    } catch (e) { err = e }
    assert.equal(sawText, true)
    assert.ok(err, 'aborted stream must reject')
    assert.equal(err.name, 'AbortError')
    assert.equal(sawFinish, false, 'aborted stream must not emit a normal finish chunk')
  } finally {
    resRef?.destroy()
    server.closeAllConnections?.()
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
test('FastOpenAIClient rejects an empty 200 SSE stream instead of returning a blank done turn', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: [DONE]\n\n')
    })
  })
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
    assert.match(err.message, /without any content/)
  } finally {
    server.close()
  }
})
test('FastOpenAIClient rejects a stream truncated after partial deltas without finish_reason or [DONE]', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }) + '\n\n')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    let err = null
    let sawFinish = false
    try {
      for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {
        if (c.type === 'finish') sawFinish = true
      }
    } catch (e) { err = e }
    assert.ok(err)
    assert.match(err.message, /before finish_reason/)
    assert.equal(err.retryWithDsh, false)
    assert.equal(sawFinish, false)
  } finally {
    server.close()
  }
})

test('ResponsesClient rejects an empty 200 SSE stream and a stream cut off before a terminal event', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  let mode = 'empty'
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (mode === 'empty') res.end('data: [DONE]\n\n')
      else {
        res.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: 'partial' }) + '\n\n')
        res.end()
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    let err1 = null
    try {
      for await (const _ of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) {}
    } catch (e) { err1 = e }
    assert.ok(err1)
    assert.equal(err1.retryWithDsh, true)
    mode = 'cut'
    let err2 = null
    let sawFinish = false
    try {
      for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) {
        if (c.type === 'finish') sawFinish = true
      }
    } catch (e) { err2 = e }
    assert.ok(err2)
    assert.match(err2.message, /before a terminal event/)
    assert.equal(err2.retryWithDsh, false)
    assert.equal(sawFinish, false)
  } finally {
    server.close()
  }
})

test('ResponsesClient keeps parallel tool calls separate when output_index is omitted', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  const a1 = '{"steps":[{"action":"click","x":1}]}'
  const a2 = '{"steps":[{"action":"type","text":"hi","effect":"none"}]}'
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'desktop' } })
      send({ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'desktop' } })
      // No output_index anywhere after added; identity travels via item_id only.
      send({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: a1.slice(0, 20) })
      send({ type: 'response.function_call_arguments.delta', item_id: 'fc_2', delta: a2.slice(0, 25) })
      send({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: a1.slice(20) })
      send({ type: 'response.function_call_arguments.delta', item_id: 'fc_2', delta: a2.slice(25) })
      send({ type: 'response.function_call_arguments.done', item_id: 'fc_1', arguments: a1 })
      send({ type: 'response.function_call_arguments.done', item_id: 'fc_2', arguments: a2 })
      send({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'desktop', arguments: a1 } })
      send({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_2', call_id: 'call_2', name: 'desktop', arguments: a2 } })
      send({ type: 'response.completed' })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) chunks.push(c)
    const starts = chunks.filter((c) => c.type === 'block-start' && c.blockType === 'tool-call')
    assert.equal(starts.length, 2)
    assert.notEqual(starts[0].index, starts[1].index)
    assert.deepEqual(starts.map((s) => s.id), ['call_1', 'call_2'])
    assert.deepEqual(starts.map((s) => s.name), ['desktop', 'desktop'])
    const args = new Map(starts.map((s) => [s.id, '']))
    for (const c of chunks) {
      if (c.type === 'tool-call-delta') args.set(c.id, args.get(c.id) + c.argumentsDelta)
    }
    assert.equal(args.get('call_1'), a1)
    assert.equal(args.get('call_2'), a2)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('ResponsesClient tolerates keyless tool deltas and late identity metadata', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  const full = '{"steps":[{"action":"click","text":"OK"}]}'
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ type: 'response.output_item.added', item: { type: 'function_call' } })
      send({ type: 'response.function_call_arguments.delta', delta: full.slice(0, 10) })
      send({ type: 'response.function_call_arguments.delta', delta: full.slice(10) })
      send({ type: 'response.function_call_arguments.done', arguments: full })
      send({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_9', call_id: 'call_9', name: 'desktop', arguments: full } })
      send({ type: 'response.completed' })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) chunks.push(c)
    const starts = chunks.filter((c) => c.type === 'block-start' && c.blockType === 'tool-call')
    assert.equal(starts.length, 1)
    assert.equal(chunks.filter((c) => c.type === 'tool-call-delta' && c.argumentsDelta).map((c) => c.argumentsDelta).join(''), full)
    assert.equal(chunks.some((c) => c.type === 'tool-call-delta' && c.id === 'call_9' && c.name === 'desktop' && c.argumentsDelta === ''), true)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('ResponsesClient refuses keyless deltas when multiple parallel tools are open', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ type: 'response.output_item.added', item: { type: 'function_call' } })
      send({ type: 'response.output_item.added', item: { type: 'function_call' } })
      send({ type: 'response.function_call_arguments.delta', delta: '{"steps":[]}' })
      send({ type: 'response.completed' })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'k', model: 'm' })
    await assert.rejects(async () => {
      for await (const _c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) { /* consume */ }
    }, /missing tool identity while 2 tool calls are open/)
  } finally {
    server.close()
  }
})

test('createFastClient picks the client matching the configured API protocol', async () => {
  const { ResponsesClient, GoogleGenerativeAIClient, createFastClient } = await import('../fast-client.js')
  const ctx = { get: () => ({ resolve: async () => ({ value: 'k' }) }) }
  const c = await createFastClient({ ctx, provider: 'c', model: 'gpt-6.2-sol', reasoningEffort: 'low', config: { api: 'openai-responses', baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'C_API_KEY' } })
  assert.ok(c instanceof ResponsesClient)
  const g = await createFastClient({ ctx, provider: 'b', model: 'gemini-3.8-flash', config: { api: 'google-generative-ai', baseURL: 'http://127.0.0.1:1/v1beta', apiKeyEnv: 'K' } })
  assert.ok(g instanceof GoogleGenerativeAIClient)
  const unknown = await createFastClient({ ctx, provider: 'x', model: 'm', config: { api: 'anthropic-messages', baseURL: 'http://127.0.0.1:1', apiKeyEnv: 'K' } })
  assert.equal(unknown, null)
  const missing = await createFastClient({ ctx, provider: 'x', model: 'm', config: { baseURL: 'http://127.0.0.1:1', apiKeyEnv: 'K' } })
  assert.equal(missing, null, 'must not guess openai-completions when the route declares no protocol')
})

test('GoogleGenerativeAIClient maps Gemini request/SSE and follows the configured protocol', async () => {
  const { GoogleGenerativeAIClient } = await import('../fast-client.js')
  let seen = null
  let seenUrl = ''
  let seenKey = ''
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seenUrl = req.url
      seenKey = req.headers['x-goog-api-key'] || ''
      seen = JSON.parse(raw)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ candidates: [{ content: { role: 'model', parts: [{ text: 'thinking', thought: true }] } }] })
      send({ candidates: [{ content: { role: 'model', parts: [{ text: '打开中' }, { functionCall: { name: 'desktop', args: { steps: [{ action: 'open', text: '豆包', effect: 'none' }] } }, thoughtSignature: 'sig_1' }] } }] })
      send({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }] })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new GoogleGenerativeAIClient({ baseURL: `http://127.0.0.1:${port}/v1beta`, apiKey: 'secret', model: 'models/gemini-3.8-flash', reasoningEffort: 'low' })
    const ref = { a: 1 }
    const images = new WeakMap([[ref, 'AAA']])
    const messages = [
      { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
      { role: 'user', content: [{ type: 'text', text: 'go' }, { type: 'image', attachment: ref }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call_old', name: 'desktop', arguments: '{"steps":[]}' }] },
      { role: 'tool', toolCallId: 'call_old', content: [{ type: 'text', text: 'Clicked' }, { type: 'image', attachment: ref }] },
    ]
    const tools = [{ name: 'desktop', description: 'd', parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object' } } }, additionalProperties: false } }]
    const chunks = []
    for await (const c of client.stream({ messages, tools, imageData: images })) chunks.push(c)
    assert.equal(seenUrl, '/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse')
    assert.equal(seenKey, 'secret')
    assert.equal(seen.systemInstruction.parts[0].text, 'SYS')
    assert.deepEqual(seen.contents.map((c) => c.role), ['user', 'model', 'user'])
    assert.equal(seen.contents[0].parts[1].inlineData.mimeType, 'image/jpeg')
    assert.equal(seen.contents[0].parts[1].inlineData.data, 'AAA')
    assert.deepEqual(seen.contents[1].parts[0].functionCall, { name: 'desktop', args: { steps: [] } })
    assert.equal(seen.contents[2].parts[0].functionResponse.name, 'desktop')
    assert.equal(seen.contents[2].parts[0].functionResponse.response.result, 'Clicked')
    assert.equal(seen.contents[2].parts.some((p) => p.inlineData?.data === 'AAA'), true)
    assert.equal(seen.tools[0].functionDeclarations[0].name, 'desktop')
    assert.equal('additionalProperties' in seen.tools[0].functionDeclarations[0].parameters, false)
    assert.equal(chunks.some((c) => c.type === 'reasoning-delta' && c.text === 'thinking'), true)
    assert.equal(chunks.some((c) => c.type === 'text-delta' && c.text === '打开中'), true)
    const toolStart = chunks.find((c) => c.type === 'block-start' && c.blockType === 'tool-call')
    const toolDelta = chunks.find((c) => c.type === 'tool-call-delta')
    assert.equal(toolStart.name, 'desktop')
    assert.deepEqual(JSON.parse(toolDelta.argumentsDelta), { steps: [{ action: 'open', text: '豆包', effect: 'none' }] })
    const nextBody = client.bodyFor({
      messages: [
        ...messages,
        { role: 'assistant', content: [{ type: 'tool-call', id: toolStart.id, name: 'desktop', arguments: toolDelta.argumentsDelta }] },
        { role: 'tool', toolCallId: toolStart.id, content: [{ type: 'text', text: 'ok' }] },
      ],
      tools, imageData: images,
    })
    const modelParts = nextBody.contents.filter((c) => c.role === 'model').at(-1).parts
    assert.equal(modelParts.at(-1).thoughtSignature, 'sig_1', 'thoughtSignature must be echoed back with the functionCall')
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('GoogleGenerativeAIClient preserves MAX_TOKENS when a function call was emitted', async () => {
  const { GoogleGenerativeAIClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'desktop', args: { steps: [{ action: 'click' }] } } }] } }] })
      send({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'MAX_TOKENS' }] })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new GoogleGenerativeAIClient({ baseURL: `http://127.0.0.1:${port}/v1beta`, apiKey: 'secret', model: 'gemini-3.8-flash' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [] })) chunks.push(c)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'max-tokens')
    assert.equal(chunks.some((c) => c.type === 'block-start' && c.blockType === 'tool-call'), true)
  } finally {
    server.close()
  }
})

test('GoogleGenerativeAIClient reports MALFORMED_FUNCTION_CALL as an error finish', async () => {
  const { GoogleGenerativeAIClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: ' + JSON.stringify({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] }) + '\n\n')
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new GoogleGenerativeAIClient({ baseURL: `http://127.0.0.1:${port}/v1beta`, apiKey: 'secret', model: 'gemini-3.8-flash' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [] })) chunks.push(c)
    const finish = chunks.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.kind, 'error')
    assert.match(finish.reason.failure.message, /MALFORMED_FUNCTION_CALL/)
  } finally {
    server.close()
  }
})

test('FastOpenAIClient maps upper-case finish_reason LENGTH to max-tokens', async () => {
  const { FastOpenAIClient, sseData } = await import('../fast-client.js')
  assert.ok(sseData)
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' }, finish_reason: null }] }) + '\n\n')
      res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'LENGTH' }] }) + '\n\n')
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'secret', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [] })) chunks.push(c)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'max-tokens')
  } finally {
    server.close()
  }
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

test('ResponsesClient patches missing tool call id/name revealed after argument deltas', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      // No response.output_item.added: metadata only arrives on output_item.done.
      send({ type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"steps":[]}' })
      send({ type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', call_id: 'call_late', name: 'desktop', arguments: '{"steps":[]}' } })
      send({ type: 'response.completed', response: { status: 'completed' } })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({
      provider: 'p', model: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }],
      tools: [{ name: 'desktop', description: 'd', parameters: { type: 'object' } }],
    })) chunks.push(c)
    assert.ok(chunks.some((c) => c.type === 'tool-call-delta' && c.id === 'call_late' && c.name === 'desktop'))
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  } finally {
    server.close()
  }
})

test('ResponsesClient maps response.incomplete max_output_tokens to finish kind max-tokens', async () => {
  const { ResponsesClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ type: 'response.output_text.delta', delta: 'partial' })
      send({ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) chunks.push(c)
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'max-tokens')
  } finally {
    server.close()
  }
})

test('OpenAI content_filter stays an error finish even when a partial tool call was streamed', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'desktop', arguments: '{"steps":[' } }] } }] })
      send({ choices: [{ delta: {}, finish_reason: 'content_filter' }] })
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [] })) chunks.push(c)
    const finish = chunks.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.kind, 'error')
    assert.match(finish.reason.failure.message, /content_filter/)
  } finally {
    server.close()
  }
})

test('Gemini SAFETY finish stays an error finish even when a functionCall part was streamed', async () => {
  const { GoogleGenerativeAIClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'desktop', args: { steps: [{ action: 'click' }] } } }] } }] })
      send({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'SAFETY' }] })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new GoogleGenerativeAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1beta`, apiKey: 'k', model: 'gemini-test' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [] })) chunks.push(c)
    const finish = chunks.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.kind, 'error')
    assert.match(finish.reason.failure.message, /SAFETY/)
  } finally {
    server.close()
  }
})

test('Responses incomplete content_filter maps to error finish instead of executing partial calls', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n')
      send({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'desktop' } })
      send({ type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"steps":[' })
      send({ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } })
      res.end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }], tools: [] })) chunks.push(c)
    const finish = chunks.at(-1)
    assert.equal(finish.type, 'finish')
    assert.equal(finish.reason.kind, 'error')
    assert.match(finish.reason.failure.message, /content_filter/)
  } finally {
    server.close()
  }
})

test('direct streams cannot turn a truncated action into a normal finish or append late calls', async () => {
  const { GoogleGenerativeAIClient } = await import('../fast-client.js')
  for (const [Client, blocked, normal] of [
    [FastOpenAIClient, 'length', 'tool_calls'],
    [GoogleGenerativeAIClient, 'MAX_TOKENS', 'STOP'],
  ]) {
    const client = new Client({ baseURL: 'http://127.0.0.1', apiKey: 'k', model: 'test' })
    const action = { type: 'tool', index: 0, id: 'id', name: 'desktop', argumentsDelta: '{"steps":[{"action":"wait","effect":"none"}]}' }
    for (const late of [{ type: 'finish', finishReason: normal }, action]) {
      client.events = async function* () {
        yield action
        yield { type: 'finish', finishReason: blocked }
        yield late
      }
      await assert.rejects(async () => {
        for await (const e of client.stream({ messages: [], tools: [] })) assert.notEqual(e.type, 'finish')
      }, /after finish/)
    }
  }
})

test('Responses rejects conflicting terminal events before returning a tool result', async () => {
  const server = http.createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { type: 'response.output_text.delta', delta: 'unfinished' },
      { type: 'response.completed' }, { type: 'response.incomplete' },
    ]) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'test' })
    await assert.rejects(async () => {
      for await (const e of client.stream({ messages: [], tools: [] })) assert.notEqual(e.type, 'finish')
    }, /after terminal/)
  } finally { server.close() }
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
  // mode: fixed falls back to `fallback` when the fixed route is not usable,
  // then to the session route when neither is usable
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 's', sessionModel: 's1', cfg: { live: { mode: 'fixed', provider: 'x', model: 'm', fallback: { provider: 'c', model: 'fb' } } }, env: {}, canUse: async (p) => p === 'c' }), { provider: 'c', model: 'fb', source: 'fallback' })
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 's', sessionModel: 's1', cfg: { live: { mode: 'fixed', provider: 'x', model: 'm', fallback: { provider: 'c', model: 'fb' } } }, env: {}, canUse: async () => false }), { provider: 's', model: 's1', source: 'session' })
  // mode: fixed without provider/model is a config error, not a silent session fallback
  await assert.rejects(
    resolveLiveRoute({ sessionProvider: 's', sessionModel: 's1', cfg: { live: { mode: 'fixed', fallback: { provider: 'c', model: 'fb' } } }, env: {}, canUse }),
    /live\.mode is "fixed".*live\.provider.*live\.model/,
  )
  // mode: session follows the session model even when slow
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: { live: { mode: 'session' } }, env: {}, canUse }), { provider: 'deep', model: 'deepseek-v4.1-flash', source: 'session' })
  // mode: session falls back only when the session model cannot take images
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'x', sessionModel: 'text-only', cfg: { live: { mode: 'session', fallback: { provider: 'c', model: 'gpt-6.2-sol' } } }, env: {}, canUse: async (p) => p !== 'x' }), { provider: 'c', model: 'gpt-6.2-sol', source: 'fallback' })
  // mode: session with a text-only model and no usable fallback keeps the session route
  // (assertImageModel then raises an actionable "configure live.fallback" error)
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'x', sessionModel: 'text-only', cfg: { live: { mode: 'session' } }, env: {}, canUse: async (p) => p !== 'x' }), { provider: 'x', model: 'text-only', source: 'session' })
  // legacy {provider, model} without mode = fixed
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'g8', sessionModel: 'gpt-6.3-astra', cfg: { live: { provider: 'c', model: 'gpt-6.2-sol' } }, env: {}, canUse }), { provider: 'c', model: 'gpt-6.2-sol', source: 'fixed' })
  // no config → session
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: null, env: {}, canUse }), { provider: 'deep', model: 'deepseek-v4.1-flash', source: 'session' })
  // env override wins over config
  assert.deepEqual(await resolveLiveRoute({ sessionProvider: 'deep', sessionModel: 'deepseek-v4.1-flash', cfg: auto, env: { DSH_OPENSKY_PROVIDER: 'a', DSH_OPENSKY_MODEL: 'gpt-6.3-astra' }, canUse }), { provider: 'a', model: 'gpt-6.3-astra', source: 'env' })
})

test('assertImageModel: requires declared image input and gives actionable config guidance', async () => {
  const { assertImageModel, modelSupportsImage } = await import('../index.js')
  assert.equal(modelSupportsImage({ inputModalities: ['text', 'image'] }), true)
  assert.equal(modelSupportsImage({ inputModalities: ['text'] }), false)
  assert.equal(modelSupportsImage({ input: ['text', 'image'] }), true, 'legacy input modality field is accepted')
  assert.equal(modelSupportsImage({ input: ['text'] }), false)
  assert.equal(modelSupportsImage({}), false)
  const ctx = { get: (name) => name === 'llm' ? { resolveModelInfo: async () => ({ inputModalities: ['text'] }) } : undefined }
  await assert.rejects(
    assertImageModel(ctx, { signal: new AbortController().signal }, 'x', 'text-only'),
    /does not declare image input.*live\.fallback/,
  )
})

test('resolveHedgeRoutes never switches a session-routed live run to another model', async () => {
  const { resolveHedgeRoutes } = await import('../index.js')
  const cfg = {
    live: {
      mode: 'session',
      hedge: { provider: 'c', model: 'gpt-6.2-sol' },
      fallback: { provider: 'g8', model: 'gpt-6.3-astra' },
    },
  }
  assert.deepEqual(resolveHedgeRoutes({
    cfg, routeSource: 'session', primaryProvider: 'deep', primaryModel: 'deepseek-v4.1-flash',
  }), [])
  assert.deepEqual(resolveHedgeRoutes({
    cfg, routeSource: 'fixed', primaryProvider: 'x', primaryModel: 'm',
  }), [
    { provider: 'c', model: 'gpt-6.2-sol' },
    { provider: 'g8', model: 'gpt-6.3-astra' },
  ])
})

test('resolveLiveTransport never rewrites fixed/env live routes when direct transport is unavailable', async () => {
  const { resolveLiveTransport } = await import('../index.js')
  const dsh = await resolveLiveTransport({
    provider: 'c', model: 'gpt-6.2-sol', routeSource: 'fixed', transportPref: 'dsh',
    makeClient: async () => { throw Error('must not be called when transport=dsh') },
  })
  assert.equal(dsh.client, null)
  assert.equal(dsh.transport, 'dsh')
  assert.equal(dsh.provider, 'c')
  assert.equal(dsh.model, 'gpt-6.2-sol')
  assert.equal(dsh.routeSource, 'fixed')
  const missing = await resolveLiveTransport({
    provider: 'g8', model: 'gpt-6.3-astra', routeSource: 'env', transportPref: '',
    makeClient: async () => null,
  })
  assert.equal(missing.client, null)
  assert.equal(missing.transport, 'dsh')
  assert.equal(missing.provider, 'g8')
  assert.equal(missing.model, 'gpt-6.3-astra')
  assert.equal(missing.routeSource, 'env')
  const fake = { stream() {} }
  const direct = await resolveLiveTransport({
    provider: 'c', model: 'gpt-6.2-sol', routeSource: 'fallback', transportPref: '',
    makeClient: async () => fake,
  })
  assert.equal(direct.client, fake)
  assert.equal(direct.transport, 'direct')
  assert.equal(direct.provider, 'c')
  assert.equal(direct.routeSource, 'fallback')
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

test('hedgedStream removes its abort listeners after finishing', async () => {
  const { hedgedStream } = await import('../fast-client.js')
  const { getEventListeners } = await import('node:events')
  const ac = new AbortController()
  const client = {
    stream() {
      return (async function* () {
        yield { type: 'text-delta', index: 1, text: 'hi' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  for await (const _ of hedgedStream({
    options: { provider: 'p', model: 'a', signal: ac.signal },
    primary: { client, provider: 'p', model: 'a' },
    hedgeMs: 1000,
  })) {}
  assert.equal(getEventListeners(ac.signal, 'abort').length, 0)
})

test('SSE decoding recovers from a keepalive data line and flushes a final line without trailing newline', async () => {
  const { FastOpenAIClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      // No blank lines between events, a non-JSON keepalive line, and the final
      // finish_reason event has no trailing newline.
      res.write('data: keepalive\n')
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'hi' } }] }) + '\n')
      res.end('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const c of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) chunks.push(c)
    assert.equal(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), 'hi')
    assert.equal(chunks.at(-1).type, 'finish')
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  } finally {
    server.close()
  }
})

test('HTTP error bodies keep multibyte UTF-8 text split across chunks', async () => {
  const { FastOpenAIClient } = await import('../fast-client.js')
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      const body = Buffer.from('余额不足，请充值', 'utf8')
      res.writeHead(402, { 'content-type': 'text/plain; charset=utf-8' })
      res.write(body.subarray(0, 1))
      res.end(body.subarray(1))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    let err = null
    try {
      for await (const _ of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) {}
    } catch (e) { err = e }
    assert.ok(err)
    assert.equal(err.statusCode, 402)
    assert.match(err.message, /余额不足，请充值/)
  } finally {
    server.close()
  }
})
