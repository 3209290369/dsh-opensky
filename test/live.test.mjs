// Unit tests for the Opensky-style live runner (live.js) with fake llm / engine / driver.
import test from 'node:test'
import assert from 'node:assert/strict'
import { LiveRunner, desktopDeclaration, formatStepResults } from '../live.js'

const ROUTE = { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }

function abortSleep(signal, ms) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('aborted')); return }
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    function onAbort() { clearTimeout(t); reject(new Error('aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function fakeAttachments() {
  let n = 0
  const blocks = []
  return {
    blocks,
    async saveImages(list) {
      return list.map((b) => {
        const ref = { attachmentId: `att-${++n}`, mediaType: b.mediaType, bytes: b.data?.length }
        blocks.push(b)
        return ref
      })
    },
  }
}

function fakeEngine(timeline) {
  const runs = []
  return {
    runs,
    exclusive: (fn) => fn(),
    async runSteps(steps) {
      timeline.push(['run', steps.map((s) => s.action).join(',')])
      runs.push(steps)
      return { result: 'Clicked', notes: [], marks: [] }
    },
  }
}

function fakeDriver({ takeOverAfter } = {}) {
  const d = {
    snaps: 0,
    activityCalls: 0,
    async snap() { d.snaps++; return { jpeg: Buffer.from('jpgdata') } },
    async activity() {
      d.activityCalls++
      if (takeOverAfter !== undefined && d.activityCalls > takeOverAfter) return { idle: 5 }
      return { idle: 999999 }
    },
  }
  return d
}

test('first complete desktop call runs while the response is still streaming', async () => {
  const timeline = []
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      return (async function* () {
        timeline.push(['stream-start', calls.length])
        if (calls.length > 1) {
          // Round 2: text only → done.
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '已完成' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '已完成' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click",' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', argumentsDelta: '"x":100,"y":200,"effect":"none"}]}' }
        // Deliberately keep the stream open; the action must already be running.
        await new Promise((r) => setTimeout(r, 30))
        timeline.push(['still-streaming'])
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' } }
        yield { type: 'finish', reason: { kind: 'completed' } }
        timeline.push(['stream-end'])
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('点一下', { signal: new AbortController().signal })
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '已完成')
  assert.equal(out.rounds, 2)
  const runAt = timeline.findIndex((e) => e[0] === 'run')
  const stillAt = timeline.findIndex((e) => e[0] === 'still-streaming')
  assert.ok(runAt >= 0, 'action ran')
  assert.ok(stillAt === -1 || runAt < stillAt, 'action started before the stream produced its next chunk')
  assert.equal(engine.runs.length, 1)
  assert.equal(engine.runs[0][0].x, 100)
  assert.equal(calls[0].signal.aborted, true, 'the rest of the stream is aborted once the early action is running')

  // Round 2 request carries the full conversation: system, user(image), assistant(tool-call), tool(result + fresh image)
  assert.equal(calls.length, 2)
  const msgs = calls[1].messages
  assert.deepEqual(msgs.map((m) => m.role), ['system', 'user', 'assistant', 'tool'])
  assert.equal(msgs[1].content[1].type, 'image')
  assert.equal(msgs[1].content[1].attachment.attachmentId, 'att-1')
  assert.deepEqual(msgs[2].content, [{ type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }])
  assert.equal(msgs[3].toolCallId, 'c1')
  assert.equal(msgs[3].content[0].type, 'text')
  assert.equal(msgs[3].content[1].type, 'image')
  assert.equal(msgs[3].content[1].attachment.attachmentId, 'att-2')
  assert.equal(calls[1].tools[0].name, 'desktop')
  assert.equal(calls[1].provider, 'deepseek')
  assert.equal(calls[1].model, 'deepseek-v4')
  assert.equal(calls[1].reasoningEffort, 'high')
  assert.equal(out.lastImage.attachmentId, 'att-2')
})

test('invalid tool call is never executed; persistent invalid rounds stop the session', async () => {
  const timeline = []
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        const bad = JSON.stringify({ steps: Array.from({ length: 9 }, () => ({ action: 'wait', effect: 'none' })) })
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: bad }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'error')
  assert.match(out.error, /Invalid tool call/)
  assert.equal(engine.runs.length, 0)
  assert.equal(out.rounds, 4, 'three invalid rounds are fed back to the model, the 4th stops')
})

test('invalid shortcut is reported back as a tool error and the model can recover in the next round', async () => {
  const timeline = []
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 3) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '好了' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '好了' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        const steps = n === 1
          ? [{ action: 'press', text: 'hyper+k', effect: 'none' }]
          : [{ action: 'press', text: 'alt+f4', effect: 'none' }]
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: JSON.stringify({ steps }) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.rounds, 3)
  assert.equal(engine.runs.length, 1)
  assert.equal(engine.runs[0][0].text, 'alt+f4')
  const msgs = calls[1].messages
  const toolErr = msgs.find((m) => m.role === 'tool')
  assert.equal(toolErr.isError, true)
  assert.match(toolErr.content[0].text, /Invalid tool call: Unsupported shortcut: "hyper\+k"/)
  assert.equal(msgs[2].content[0].type, 'tool-call')
  // Round 3 has the current screenshot as a tool result image from the successful alt+f4 round
  const ok = calls[2].messages.find((m) => m.role === 'tool' && m.isError === false)
  assert.equal(ok.toolCallId, 'c1')
  assert.equal(ok.content[1].type, 'image')
})

test('round limit stops continuous auto-continue', async () => {
  const timeline = []
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"wait","effect":"none"}]}' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', { maxRounds: 2 })
  assert.equal(out.reason, 'max-rounds')
  assert.equal(out.rounds, 2)
  assert.equal(engine.runs.length, 2)
})

test('user mouse/keyboard takeover pauses the live session', async () => {
  const timeline = []
  const llm = {
    stream(options) {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        await abortSleep(options.signal, 400) // wait until the watcher aborts us
        yield { type: 'text-delta', index: 0, text: 'never' }
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const driver = fakeDriver({ takeOverAfter: 1 }) // baseline read is the 1st call; later ones report fresh input
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'Paused · You took control')
  assert.equal(engine.runs.length, 0)
})

test('outer abort signal cancels the run', async () => {
  const llm = {
    stream(options) {
      return (async function* () {
        await abortSleep(options.signal, 400)
        yield { type: 'finish', reason: { kind: 'aborted' } }
      })()
    },
  }
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 40)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: fakeDriver() })
  const out = await runner.run('x', { signal: ac.signal })
  assert.equal(out.reason, 'cancelled')
})

test('time limit pauses the loop', async () => {
  const llm = {
    stream(options) {
      return (async function* () {
        await abortSleep(options.signal, 20000)
        yield { type: 'finish', reason: { kind: 'aborted' } }
      })()
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: fakeDriver() })
  const t0 = performance.now()
  const out = await runner.run('x', { maxSeconds: 5 })
  assert.equal(out.reason, 'timeout')
  const took = performance.now() - t0
  assert.ok(took >= 4800 && took < 7000, `stopped at the 5s cap (${Math.round(took)} ms)`)
})

test('stream error finishes with reason error', async () => {
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'boom' } } }
      })()
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'error')
  assert.equal(out.error, 'boom')
  assert.equal(out.rounds, 1)
})

test('desktopDeclaration schema matches the nested tool contract', () => {
  assert.equal(desktopDeclaration.name, 'desktop')
  assert.deepEqual(desktopDeclaration.parameters.required, ['steps'])
  assert.deepEqual(desktopDeclaration.parameters.properties.steps.items.required, ['action', 'effect'])
})

test('formatStepResults merges notes and marks', () => {
  const text = formatStepResults({
    result: 'Clicked',
    notes: ['No visible change'],
    marks: [{ action: 'label', x: 10, y: 20, text: 'Save' }, { action: 'box', x: 1, y: 2, w: 30, h: 40 }],
  })
  assert.match(text, /^Clicked\nNo visible change\nScreen mark: label "Save" at \(10,20\)\nScreen mark: box at \(1,2\) size 30x40$/)
})
test('our own action after a long model think is not mistaken for a user takeover', async () => {
  const timeline = []
  let lastEvent = performance.now() - 5000 // machine idle for a while before the round
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          await new Promise((r) => setTimeout(r, 260)) // model thinking: watcher keeps polling
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          // keep the stream busy a little after the action while snap/execute finish
          await new Promise((r) => setTimeout(r, 260))
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: '完成了' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    runs: [],
    exclusive: (fn) => fn(),
    async runSteps(steps) {
      lastEvent = performance.now() // our click resets the system idle counter
      engine.runs.push(steps)
      await new Promise((r) => setTimeout(r, 120)) // click + verification take time
      return { result: 'Clicked', notes: [], marks: [] }
    },
  }
  const driver = {
    async snap() { return { jpeg: Buffer.from('x') } },
    async activity() { return { idle: performance.now() - lastEvent } },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('点一下', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '完成了')
  assert.equal(engine.runs.length, 1)
})

test('paused runs always carry the pause reason in notes', async () => {
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() { throw Error('Paused · You took control') },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'paused')
  assert.ok(out.notes.some((n) => /Paused · You took control/.test(n)), 'pause reason must be surfaced to the caller')
})

test('live.log records each round (model output, raw args, results)', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'opensky-live-log-'))
  const file = join(dir, 'live.log')
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'reasoning' }
        yield { type: 'reasoning-delta', index: 0, text: 'thinking about it' }
        yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 1, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":1,"y":2,"effect":"none"}]}' }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const engine = { exclusive: (fn) => fn(), async runSteps() { return { result: 'Clicked', notes: [], marks: [] } } }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver(), logFile: file })
  const out = await runner.run('x', { maxRounds: 1 })
  assert.equal(out.reason, 'max-rounds')
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const model = lines.find((l) => l.type === 'round-model')
  assert.ok(model && model.reasoning === 'thinking about it' && model.calls[0].args.includes('"click"'))
  assert.ok(lines.some((l) => l.type === 'round-actions' && l.results[0].result === 'Clicked'))
  assert.ok(lines.some((l) => l.type === 'run-end' && l.reason === 'max-rounds'))
})

test('fastStream (direct transport) is used when provided and gets the screenshot bytes', async () => {
  const fastCalls = []
  let dshCalls = 0
  const llm = { stream() { dshCalls++; throw Error('dsh llm.stream should not be used') } }
  const fastStream = (opts) => {
    fastCalls.push(opts)
    return (async function* () {
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: '直接通道完成' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
  const attachments = fakeAttachments()
  const runner = new LiveRunner({ llm, fastStream, route: ROUTE, attachments, engine: fakeEngine([]), driver: fakeDriver() })
  assert.equal(runner.transport, 'direct')
  const out = await runner.run('看看屏幕', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '直接通道完成')
  assert.equal(dshCalls, 0)
  assert.equal(fastCalls.length, 1)
  const firstImage = fastCalls[0].messages[1].content[1]
  assert.equal(firstImage.type, 'image')
  assert.equal(fastCalls[0].imageData.get(firstImage.attachment), Buffer.from('jpgdata').toString('base64'))
})

test('tool results include named UIA controls with grid coordinates; missing click-by-label is recoverable', async () => {
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","text":"不存在的按钮","effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '改用坐标点击' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const runs = []
  const engine = {
    guard: { bounds: { x: 0, y: 0, width: 1000, height: 1000 } },
    exclusive: (fn) => fn(),
    async runSteps(steps) {
      runs.push(steps)
      if (steps[0].text === '不存在的按钮') throw Error('No control named "不存在的按钮" in the active window. Use pixel x,y or an exact name from the Controls list.')
      return { result: 'Clicked', notes: [], marks: [] }
    },
  }
  const driver = {
    ...fakeDriver(),
    async uia() { return [{ name: '新对话', x: 30, y: 90, w: 40, h: 20 }, { name: '', x: 0, y: 0, w: 10, h: 10 }] },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('新建对话', { signal: new AbortController().signal })
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '改用坐标点击')
  const toolMsg = calls[1].messages.find((m) => m.role === 'tool')
  const text = toolMsg.content[0].text
  assert.match(text, /^No control named/)
  assert.match(text, /Nothing was executed for this call/)
})

test('controls hint uses UIA names mapped onto the 0–1000 grid', async () => {
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":10,"y":10,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    guard: { bounds: { x: 0, y: 0, width: 2000, height: 1000 } },
    exclusive: (fn) => fn(),
    async runSteps() { return { result: 'Clicked', notes: [], marks: [] } },
  }
  const driver = {
    ...fakeDriver(),
    async uia() { return [{ name: '新对话', x: 400, y: 50, w: 200, h: 100 }] },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  await runner.run('看看', { signal: new AbortController().signal })
  const toolMsg = calls[1].messages.find((m) => m.role === 'tool')
  assert.match(toolMsg.content[0].text, /Named controls in the foreground window/)
  assert.match(toolMsg.content[0].text, /新对话 \(250,100\)/)
})
