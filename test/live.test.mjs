// Unit tests for the Opensky-style live runner (live.js) with fake llm / engine / driver.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LiveRunner, desktopDeclaration, formatStepResults, extractGoalConstraints } from '../live.js'
import { AppShortcutCache } from '../app-shortcuts.js'
import { ShortcutRegistry } from '../runtime/shortcut-registry.js'
import { autoOmitUnchanged, nextAutoOmitStreak, MAX_AUTO_OMIT_STREAK } from '../runtime/live-shot-policy.js'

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
    async snap() { d.snaps++; return { jpeg: Buffer.from(d.snaps === 1 ? 'jpgdata' : `jpgdata-${d.snaps}`) } },
    async activity() {
      d.activityCalls++
      if (takeOverAfter !== undefined && d.activityCalls > takeOverAfter) return { idle: 5 }
      return { idle: 999999 }
    },
  }
  return d
}

test('the response stream is read to the end before any desktop call is executed', async () => {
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
        // Keep the stream open for a moment: the complete call must wait.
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
  const endAt = timeline.findIndex((e) => e[0] === 'stream-end')
  assert.ok(runAt >= 0, 'action ran')
  assert.ok(stillAt > 0 && endAt > stillAt, 'the whole stream was consumed')
  assert.ok(runAt > endAt, 'no action starts before the response stream has ended')
  assert.equal(engine.runs.length, 1)
  assert.equal(engine.runs[0][0].x, 100)
  assert.equal(calls[0].signal.aborted, false, 'the model stream is never aborted to start an action')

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

test('parallel desktop calls in one reply are all executed in order', async () => {
  const timeline = []
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      return (async function* () {
        if (calls.length > 1) {
          yield { type: 'text-delta', index: 0, text: '完成两个动作' }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":10,"y":20,"effect":"none"}]}' }
        await new Promise((r) => setTimeout(r, 10))
        yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 1, id: 'c2', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":30,"y":40,"effect":"none"}]}' }
        yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c2', name: 'desktop', arguments: '{"steps":[{"action":"click","x":30,"y":40,"effect":"none"}]}' } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('点两下', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.rounds, 2)
  assert.deepEqual(engine.runs.map((steps) => steps[0].x), [10, 30])
  const msgs = calls[1].messages
  const assistant = msgs.find((m) => m.role === 'assistant')
  assert.deepEqual(assistant.content.filter((b) => b.type === 'tool-call').map((b) => b.id), ['c1', 'c2'])
  assert.deepEqual(msgs.filter((m) => m.role === 'tool').map((m) => m.toolCallId), ['c1', 'c2'])
})

test('a stream failure after a complete tool call arrived executes nothing', async () => {
  let actionRan = false
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() {
      actionRan = true
      return { result: 'Clicked', notes: [], marks: [] }
    },
  }
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":10,"y":20,"effect":"none"}]}' }
        await new Promise((r) => setTimeout(r, 5))
        throw new Error('gateway connection dropped')
      })()
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('点一下', {})
  assert.equal(out.reason, 'error')
  assert.match(out.error, /gateway connection dropped/)
  assert.equal(actionRan, false, 'a complete tool call must not run when the stream later fails')
})

test('missing or unknown finish reasons fail closed and execute nothing', async () => {
  for (const [label, finish, pattern] of [
    ['missing', null, /without a finish reason/],
    ['unknown', { kind: 'future-reason' }, /unknown finish reason: future-reason/],
  ]) {
    let actionRan = false
    const engine = {
      exclusive: (fn) => fn(),
      async runSteps() {
        actionRan = true
        return { result: 'Clicked', notes: [], marks: [] }
      },
    }
    const llm = {
      stream() {
        return (async function* () {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":10,"y":20,"effect":"none"}]}' }
          if (finish) yield { type: 'finish', reason: finish }
        })()
      },
    }
    const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
    const out = await runner.run('点一下', {})
    assert.equal(out.reason, 'error', label)
    assert.match(out.error, pattern, label)
    assert.equal(actionRan, false, `${label}: a complete tool call must not run without a known finish reason`)
  }
})

test('max-tokens replies without a tool call fail closed instead of finishing normally', async () => {
  let actionRan = false
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() {
      actionRan = true
      return { result: 'Clicked', notes: [], marks: [] }
    },
  }
  for (const [label, withText] of [['truncated text', true], ['empty reply', false]]) {
    const llm = {
      stream() {
        return (async function* () {
          if (withText) {
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'text-delta', index: 0, text: '正在处理这段被截断的回复' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '正在处理这段被截断的回复' } }
          }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
        })()
      },
    }
    const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
    const out = await runner.run('x', {})
    assert.equal(out.reason, 'error', label)
    assert.match(out.error, /cut off \(max-tokens\)/, label)
    assert.equal(actionRan, false, label)
  }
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

test('unknown tool call keeps its original name in assistant history', async () => {
  const timeline = []
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'calendar', argumentsDelta: '{"title":"standup"}' }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: 'ok' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = fakeEngine(timeline)
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(engine.runs.length, 0)
  const msgs = calls[1].messages
  const assistant = msgs.find((m) => m.role === 'assistant')
  assert.equal(assistant.content[0].name, 'calendar', 'the assistant turn must preserve the unknown tool name that was actually called')
  const toolErr = msgs.find((m) => m.role === 'tool')
  assert.match(toolErr.content[0].text, /unknown tool "calendar"/)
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
  assert.match(desktopDeclaration.description, /Batch ALL predictable actions/)
  assert.match(desktopDeclaration.parameters.properties.steps.description, /Prefer putting ALL known steps/)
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

test('live.log records progress without retaining the goal, reasoning or raw arguments', async () => {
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
        yield { type: 'usage', usage: { input_tokens: 10, completion_tokens: 5 } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const engine = { exclusive: (fn) => fn(), async runSteps() { return { result: 'Clicked', notes: [], marks: [] } } }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver(), logFile: file })
  const out = await runner.run('a private task', { maxRounds: 1 })
  assert.equal(out.reason, 'max-rounds')
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const model = lines.find((l) => l.type === 'round-model')
  assert.equal(model.reasoningLen, 'thinking about it'.length)
  assert.equal(model.tokens, 15)
  assert.equal(model.inputTokens, 10)
  assert.equal(model.outputTokens, 5)
  assert.equal(model.images, 1)
  assert.doesNotMatch(JSON.stringify(lines), /thinking about it|a private task|"args"|Clicked/)
  const receipt = lines.find(l => l.type === 'round-actions')
  assert.deepEqual(receipt.actions, [['click']])
  assert.equal(receipt.results[0].status, 'returned')
  assert.equal(receipt.perf.calls, 1)
  for (const key of ['callMs', 'stepsMs', 'zoomMs', 'settleMs', 'refreshMs']) {
    assert.equal(typeof receipt.perf[key], 'number', `round-actions perf.${key} should be numeric`)
  }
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

test('fastStream keeps screenshot bytes when attachments return string refs', async () => {
  const fastCalls = []
  const llm = { stream() { throw Error('dsh llm.stream should not be used') } }
  const fastStream = (opts) => {
    fastCalls.push(opts)
    return (async function* () {
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: '字符串引用完成' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
  }
  let n = 0
  const attachments = { async saveImages(list) { return list.map(() => `string-att-${++n}`) } }
  const runner = new LiveRunner({ llm, fastStream, route: ROUTE, attachments, engine: fakeEngine([]), driver: fakeDriver() })
  const out = await runner.run('看看屏幕', {})
  assert.equal(out.reason, 'done')
  const firstImage = fastCalls[0].messages[1].content[1]
  assert.equal(firstImage.attachment, 'string-att-1')
  assert.equal(fastCalls[0].imageData.get('string-att-1'), Buffer.from('jpgdata').toString('base64'))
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

test('numbered Set-of-Mark snapshot feeds the same ids into the prompt and controls list', async () => {
  const calls = []
  const snapOpts = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","id":4,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const items = [{ id: 4, name: '发送', role: 'button', focused: false, x: 100, y: 200, w: 120, h: 40, invoke: false, iid: null }]
  const fg = { hwnd: '100', title: 'Mock Window', process: 'mock.exe', pid: 1, rect: [0, 0, 1000, 1000] }
  const guard = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    observation: null,
    adoptSnapshot(raw, foreground) {
      const out = raw.map((it) => ({ ...it, x: Math.round(it.x + it.w / 2), y: Math.round(it.y + it.h / 2), w: it.w, h: it.h }))
      this.observation = { id: `obs_mock_${snapOpts.length}`, items: out, app: foreground || fg, window: (foreground || fg).hwnd, title: (foreground || fg).title }
      return this.observation
    },
  }
  const runs = []
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps(steps) { runs.push(steps); return { result: 'Clicked 4', notes: [], marks: [] } },
  }
  const driver = {
    async snap(opts = {}) {
      snapOpts.push(opts)
      return { jpeg: Buffer.from('marked-jpeg'), ...(opts.numbers ? { items, foreground: fg } : {}) }
    },
    async activity() { return { idle: 999999 } },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('点击发送', {})
  assert.equal(out.reason, 'done')
  assert.ok(snapOpts.some((o) => o.numbers === true), 'live snapshots ask for numbered marks')
  assert.ok(snapOpts.filter((o) => o.numbers === true).every((o) => o.maxEdge >= 900), 'numbered live snapshots use the preview edge')
  const firstText = calls[0].messages[1].content[0].text
  assert.match(firstText, /Numbered controls drawn in blue/)
  assert.match(firstText, /#4 发送 \(160,220\) \[button\]/)
  const toolText = calls[1].messages.find((m) => m.role === 'tool').content[0].text
  assert.match(toolText, /UIA unchanged: 1 controls \(same IDs as screenshot badges/)
  assert.match(toolText, /click by \{"action":"click","id":N/)
  assert.equal(runs[0][0].id, 4)
})

test('stale numbered id error is recoverable and returned to the model', async () => {
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","id":9,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '改用新截图' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() { throw Error('Numbered observation is stale. Look at the latest screenshot and use its current id.') },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '改用新截图')
  const toolMsg = calls[1].messages.find((m) => m.role === 'tool')
  assert.match(toolMsg.content[0].text, /Numbered observation is stale/)
})

test('StaleObservation thrown by engine is recoverable and returned to the model', async () => {
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '重新截图后继续' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() { throw Error('StaleObservation: observation expired (9000 ms > 8000 ms TTL). Re-observe the screen.') },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '重新截图后继续')
  const toolMsg = calls[1].messages.find((m) => m.role === 'tool')
  assert.match(toolMsg.content[0].text, /StaleObservation/)
  assert.match(toolMsg.content[0].text, /fresh screenshot/)
  assert.match(toolMsg.content[0].text, /may already have executed/)
  assert.doesNotMatch(toolMsg.content[0].text, /Nothing was executed for this call/)
  assert.equal(toolMsg.content.filter((b) => b.type === 'image').length, 1, 'a stale observation must attach a fresh screenshot for the retry round')
})

test('StaleObservation recovery clears currentObsId when the fresh observation is missing or fails', async () => {
  for (const [label, secondSnap] of [
    ['missing obsId', async () => ({ ref: { attachmentId: 'att-fresh' }, obsId: null, controls: '', fg: null, monitor: null, capture: null })],
    ['snapshot error', async () => { throw Error('snapshot failed') }],
  ]) {
    const seenObsIds = []
    let runner
    const llm = {
      stream() {
        seenObsIds.push(runner.currentObsId)
        const n = seenObsIds.length
        return (async function* () {
          if (n === 1) {
            yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          yield { type: 'text-delta', index: 0, text: '已重新观察' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const engine = {
      exclusive: (fn) => fn(),
      async runSteps() { throw Error('StaleObservation: observation expired (9000 ms > 8000 ms TTL). Re-observe the screen.') },
    }
    runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
    let snaps = 0
    runner.annotatedSnap = async () => {
      snaps++
      if (snaps === 1) {
        return { ref: { attachmentId: 'att-old' }, obsId: 'obs_old', controls: '', fg: null, monitor: null, capture: null }
      }
      return secondSnap()
    }
    const out = await runner.run('x', {})
    assert.equal(out.reason, 'done', label)
    assert.equal(out.say, '已重新观察', label)
    assert.deepEqual(seenObsIds, ['obs_old', null], `${label}: the stale observation id must not be reused on the retry round`)
  }
})

test('live enables lightweight batch reflection by default and resets it per run', async () => {
  const seen = []
  let resets = 0
  const mkLlm = () => {
    let n = 0
    return {
      stream() {
        n++
        return (async function* () {
          if (n === 1) {
            yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          yield { type: 'text-delta', index: 0, text: '完成' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
  }
  const engine = {
    guard: { resetReflection() { resets++ } },
    exclusive: (fn) => fn(),
    async runSteps(steps, opts) {
      seen.push(opts)
      return { result: 'Clicked', notes: [], marks: [] }
    },
  }
  const runner = new LiveRunner({ llm: mkLlm(), route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('点一下', {})
  assert.equal(out.reason, 'done')
  assert.equal(resets, 1)
  assert.equal(seen[0].verify, false)
  assert.equal(seen[0].reflect, true, 'live uses batch-level reflection when per-step verify is off')
})

test('live pauses for the human when reflection reports three consecutive failures', async () => {
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      return (async function* () {
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  const message = 'Paused · No visible progress after 3 consecutive actions. Human help needed.'
  const engine = {
    guard: { resetReflection() {} },
    exclusive: (fn) => fn(),
    async runSteps() {
      return {
        result: 'Clicked', notes: [message], marks: [],
        reflection: {
          beforeObsId: 'reflect_1', afterObsId: 'reflect_2',
          classification: 'NoVisibleChange', action: 'PauseForHuman',
          pause: true, stop: true, message, sameActionCount: 3, noChangeStreak: 3,
        },
      }
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  const out = await runner.run('点一下', {})
  assert.equal(out.reason, 'paused')
  assert.match(out.error, /3 consecutive actions/)
  assert.equal(out.rounds, 1)
  assert.equal(calls.length, 1, 'no further model call after the reflection pause')
})

test('live snapshots mint Observation IDs, bind calls to them, and return a fresh obsId after stale rejection', async () => {
  const calls = []
  const stepOpts = []
  const attachments = fakeAttachments()
  let seq = 0
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 3, rect: [0, 0, 1600, 900], dpi: 144 }
  const guard = {
    bounds: { x: 0, y: 0, width: 1600, height: 900 },
    observation: null,
    resetReflection() {},
    adoptSnapshot(raw, foreground) {
      seq += 1
      const id = `obs_${seq}_${1000 + seq}`
      const items = raw.map((it, i) => ({
        ...it,
        x: Math.round(it.x + it.w / 2),
        y: Math.round(it.y + it.h / 2),
        token: `e${seq}_${i + 1}`,
        obsId: id,
      }))
      this.observation = { id, items, app: foreground || fg, window: (foreground || fg).hwnd, title: (foreground || fg).title, snapshot: null }
      return this.observation
    },
    attachSnapshot(id, meta) {
      if (this.observation?.id === id) this.observation.snapshot = { ...meta }
    },
  }
  const rawItems = [{ id: 4, name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: false, iid: null }]
  const driver = {
    async snap(opts = {}) {
      return {
        jpeg: Buffer.from(`mark-${seq + 1}`),
        items: rawItems,
        foreground: fg,
        screen: { left: 0, top: 0, width: 1600, height: 900 },
        scaledWidth: 1024,
        scaledHeight: 576,
      }
    },
    async activity() { return { idle: 999999 } },
  }
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          const firstText = options.messages[1].content[0].text
          const obsId = firstText.match(/Observation ID: (obs_[0-9_]+)/)?.[1]
          const token = firstText.match(/\{(e\d+_\d+)\}/)?.[1]
          assert.ok(obsId, 'initial message carries an Observation ID')
          assert.ok(token, 'initial controls carry an element token')
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: JSON.stringify({ observation_id: obsId, steps: [{ action: 'click', token, effect: 'send' }] }) }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        if (n === 2) {
          const toolText = options.messages.find((m) => m.role === 'tool').content[0].text
          const freshId = toolText.match(/Observation ID: (obs_[0-9_]+)/)?.[1]
          assert.equal(freshId, 'obs_2_1002')
          // Replay the first (now stale) observation id: engine rejects it, but live
          // must still return a fresh screenshot + new observation id.
          yield { type: 'tool-call-delta', index: 0, id: 'c2', name: 'desktop', argumentsDelta: '{"observation_id":"obs_1_1001","steps":[{"action":"click","x":500,"y":500,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps(steps, opts) {
      stepOpts.push({ steps, opts })
      const current = guard.observation?.id
      if (opts?.observationId && opts.observationId !== current) {
        return { result: 'Nothing executed', notes: [`StaleObservation: observation ${opts.observationId} does not match the current observation ${current}`], marks: [], stale: true }
      }
      return { result: 'Clicked 4 (invoked "发送")', notes: [], marks: [] }
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments, engine, driver })
  const out = await runner.run('点击发送', {})
  assert.equal(out.reason, 'done', `live failed: ${out.error || ''} ${JSON.stringify(out.notes || [])}`)
  assert.equal(stepOpts.length, 2)
  assert.equal(stepOpts[0].opts.observationId, 'obs_1_1001')
  assert.equal(stepOpts[0].opts.requireObservation, true)
  assert.equal(stepOpts[0].steps[0].token, 'e1_1')
  assert.equal(stepOpts[1].opts.observationId, 'obs_1_1001')
  assert.equal(stepOpts[1].opts.requireObservation, true)
  assert.ok(attachments.blocks.length >= 3, 'each tool round returns a fresh screenshot')
  const secondTool = calls[2].messages.filter((m) => m.role === 'tool').at(-1).content[0].text
  assert.match(secondTool, /StaleObservation/)
  assert.match(secondTool, /Observation ID: obs_3_1003/)
  assert.match(secondTool, /UIA unchanged: 1 controls \(same IDs as screenshot badges/)
  assert.equal(guard.observation.items[0].token, 'e3_1', 'the fresh observation still mints a new token when unchanged rows are omitted')
  assert.deepEqual(guard.observation.snapshot, {
    width: 1600,
    height: 900,
    scaledWidth: 1024,
    scaledHeight: 576,
    screenWidth: 1600,
    screenHeight: 900,
    dpi: 144,
    bytes: 'mark-3'.length,
  })
})

test('fresh screenshot drops the old observation when host items cannot be adopted and UIA fails', async () => {
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 3, rect: [0, 0, 1600, 900], dpi: 144 }
  const oldObservation = { id: 'obs_old_1', items: [{ name: '旧按钮', x: 454, y: 555, token: 'e1_1' }], app: fg, window: '100', title: '豆包' }
  const guard = {
    bounds: { x: 0, y: 0, width: 1600, height: 900 },
    observation: oldObservation,
    adoptSnapshot() { throw Error('bad host items') },
    async refreshItems() { throw Error('UIA unavailable') },
  }
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from('fresh-frame'),
        items: [{ id: 1, name: '新按钮', role: 'button', x: 10, y: 10, w: 100, h: 40 }],
        foreground: fg,
        screen: { left: 0, top: 0, width: 1600, height: 900 },
        scaledWidth: 1024,
        scaledHeight: 576,
      }
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver })
  const snap = await runner.annotatedSnap()
  assert.equal(snap.obsId, null, 'no observation id may be returned for a frame with no fresh observation')
  assert.equal(guard.observation, null, 'the previous screen observation must be discarded')
  assert.equal(snap.controls, '', 'stale controls from the old observation must not be shown')
})

test('fresh screenshot recovers with a new observation after host adoption failure', async () => {
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 3, rect: [0, 0, 1600, 900], dpi: 144 }
  const oldObservation = { id: 'obs_old_1', items: [], app: fg, window: '100', title: '豆包' }
  let scan = 0
  const guard = {
    bounds: { x: 0, y: 0, width: 1600, height: 900 },
    observation: oldObservation,
    adoptSnapshot() { throw Error('bad host items') },
    async refreshItems() {
      scan += 1
      assert.equal(this.observation, null, 'fallback scan must not be able to reuse the old observation')
      const next = { id: `obs_new_${scan}`, items: [{ id: 1, name: '新按钮', role: 'button', x: 500, y: 500, w: 60, h: 30, token: `e_new_${scan}` }], app: fg, window: '100', title: '豆包' }
      this.observation = next
      return next
    },
    attachSnapshot(id, meta) { if (this.observation?.id === id) this.observation.snapshot = { ...meta } },
  }
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from('fresh-frame'),
        items: [{ id: 1, name: '新按钮', role: 'button', x: 10, y: 10, w: 100, h: 40 }],
        foreground: fg,
        screen: { left: 0, top: 0, width: 1600, height: 900 },
        scaledWidth: 1024,
        scaledHeight: 576,
      }
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver })
  const snap = await runner.annotatedSnap()
  assert.equal(snap.obsId, 'obs_new_1')
  assert.equal(guard.observation.id, 'obs_new_1')
  assert.match(snap.controls, /新按钮/)
  assert.ok(guard.observation.snapshot, 'snapshot metadata is attached to the fresh observation')
})

test('read-only zoom result attaches the enlarged crop without recapturing the full screen', async () => {
  const calls = []
  const attachments = fakeAttachments()
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"zoom","x":100,"y":200,"w":300,"h":200,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '看清了' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() {
      return {
        result: 'Zoomed region x=100 y=200 w=300 h=200 (enlarged 900x600 image attached; coordinates stay on the full-screen 0–1000 grid).',
        notes: [], marks: [],
        zoom: { jpeg: Buffer.from('zoomjpegbytes'), bytes: 13, width: 900, height: 600 },
      }
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments, engine, driver: fakeDriver() })
  const out = await runner.run('放大看看', {})
  assert.equal(out.reason, 'done')
  assert.equal(out.say, '看清了')
  // blocks: initial snap + zoom JPEG — read-only call takes no new full screenshot
  assert.equal(attachments.blocks.length, 2)
  assert.equal(attachments.blocks[1].mediaType, 'image/jpeg')
  assert.equal(attachments.blocks[1].data.toString(), 'zoomjpegbytes')
  const toolMsg = calls[1].messages.filter((m) => m.role === 'tool').at(-1)
  assert.match(toolMsg.content[0].text, /No new full screenshot was taken because this call was read-only/)
  assert.match(toolMsg.content[0].text, /Observation ID unchanged\./)
  assert.equal(toolMsg.content[1].type, 'image')
  assert.equal(toolMsg.content[1].attachment.bytes, 13)
  assert.equal(toolMsg.content.length, 2)
})

test('screenshot:"none" omits full images while updating the frame, and screenshot:"always" reattaches it on demand', async () => {
  const calls = []
  const attachments = fakeAttachments()
  const driver = fakeDriver()
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"screenshot":"none","steps":[{"action":"type","text":"2+2","effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        if (n === 2) {
          yield { type: 'tool-call-delta', index: 0, id: 'c2', name: 'desktop', argumentsDelta: '{"screenshot":"always","steps":[{"action":"get_state","effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const runner = new LiveRunner({
    llm, route: ROUTE, attachments, engine: fakeEngine([]), driver,
  })
  const out = await runner.run('输入并检查', {})
  assert.equal(out.reason, 'done')
  assert.equal(driver.snaps, 2, 'screenshot:none still refreshes the internal observation frame')
  assert.equal(attachments.blocks.length, 2, 'on-demand screenshot reuses the captured frame without recapture')
  const noneTool = calls[1].messages.filter((m) => m.role === 'tool').at(-1)
  assert.equal(noneTool.content.length, 1, 'tool result text only: no image block')
  assert.match(noneTool.content[0].text, /Full screenshot omitted for this call \(screenshot:"none"\)/)
  const noneImages = calls[1].messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((b) => b.type === 'image')
  assert.equal(noneImages.length, 0, 'next model request drops old and omitted full screenshots')
  const alwaysTool = calls[2].messages.filter((m) => m.role === 'tool').at(-1)
  assert.match(alwaysTool.content[0].text, /Read-only; current screenshot attached without a new capture\./)
  const alwaysImages = alwaysTool.content.filter((b) => b.type === 'image')
  assert.equal(alwaysImages.length, 1)
  assert.equal(alwaysImages[0].attachment.attachmentId, 'att-2')
  const requestImages = calls[2].messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((b) => b.type === 'image')
  assert.deepEqual(requestImages.map((b) => b.attachment.attachmentId), ['att-2'], 'after an omitted round, only the on-demand frame is kept (no stale initial image)')
  assert.equal(out.stats.requestImages, 2, 'initial frame request + one on-demand reattach; omitted round contributes none')
})

test('auto keyframe skips up to three unchanged duplicates in a row, restores on the fourth, and always bypasses skipping', async () => {
  const calls = []
  const attachments = fakeAttachments()
  const driver = {
    snaps: 0,
    async snap() { driver.snaps++; return { jpeg: Buffer.from('same-frame') } },
  }
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n <= 5) {
          const args = n === 5
            ? '{"screenshot":"always","steps":[{"action":"press","text":"ctrl+c","effect":"none"}]}'
            : '{"steps":[{"action":"press","text":"ctrl+c","effect":"none"}]}'
          yield { type: 'tool-call-delta', index: 0, id: `c${n}`, name: 'desktop', argumentsDelta: args }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const runner = new LiveRunner({
    llm, route: ROUTE, attachments, engine: fakeEngine([]), driver, keepImages: 2,
  })
  const out = await runner.run('重复按键', {})
  assert.equal(out.reason, 'done')
  assert.equal(driver.snaps, 6, 'every call still takes an internal screenshot')
  assert.equal(attachments.blocks.length, 1, 'unchanged frames share the initial stored image')
  const round = (i) => calls[i].messages.filter((m) => m.role === 'tool').at(-1)
  const imagesIn = (i) => calls[i].messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((b) => b.type === 'image')
  for (const i of [1, 2, 3]) {
    assert.equal(round(i).content.length, 1, `round ${i} omits the duplicate image`)
    assert.match(round(i).content[0].text, new RegExp(`automatic keyframe omitted the duplicate image \\(${i}/${MAX_AUTO_OMIT_STREAK} consecutive unchanged frames skipped\\)`))
    assert.equal(imagesIn(i).length, 0, `request after omitted round ${i} carries no full image`)
  }
  assert.match(round(4).content[0].text, /A fresh screenshot of the screen after those actions is attached\./)
  assert.deepEqual(round(4).content.filter((b) => b.type === 'image').map((b) => b.attachment.attachmentId), ['att-1'])
  assert.equal(imagesIn(4).length, 1, 'fourth identical auto call restores the image after a three-frame streak')
  assert.match(round(5).content[0].text, /A fresh screenshot of the screen after those actions is attached\./)
  assert.deepEqual(round(5).content.filter((b) => b.type === 'image').map((b) => b.attachment.attachmentId), ['att-1'], 'screenshot:"always" disables automatic skipping')
  assert.equal(out.stats.requestImages, 3, 'initial frame + restored frame + forced unchanged frame; three skipped rounds contribute none')
})

test('auto keyframe streak resets when a changed frame arrives and starts again from one on the new image', async () => {
  const calls = []
  const attachments = fakeAttachments()
  const frames = ['A', 'A', 'A', 'B', 'B', 'B']
  const driver = {
    snaps: 0,
    async snap() { driver.snaps++; return { jpeg: Buffer.from(frames[driver.snaps - 1] || 'B') } },
  }
  const llm = {
    stream(options) {
      calls.push(options)
      return (async function* () {
        if (calls.length <= 5) {
          yield { type: 'tool-call-delta', index: 0, id: `c${calls.length}`, name: 'desktop', argumentsDelta: '{"steps":[{"action":"press","text":"ctrl+c","effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments, engine: fakeEngine([]), driver, keepImages: 2 })
  const out = await runner.run('先重复再变化', {})
  assert.equal(out.reason, 'done')
  const round = (i) => calls[i].messages.filter((m) => m.role === 'tool').at(-1)
  assert.match(round(1).content[0].text, /\(1\/3 consecutive unchanged frames skipped\)/)
  assert.match(round(2).content[0].text, /\(2\/3 consecutive unchanged frames skipped\)/)
  assert.match(round(3).content[0].text, /A fresh screenshot of the screen after those actions is attached\./)
  assert.deepEqual(round(3).content.filter((b) => b.type === 'image').map((b) => b.attachment.attachmentId), ['att-2'])
  assert.match(round(4).content[0].text, /\(1\/3 consecutive unchanged frames skipped\)/)
  assert.match(round(5).content[0].text, /\(2\/3 consecutive unchanged frames skipped\)/)
  assert.equal(attachments.blocks.length, 2, 'changed frame stored a second image; repeated B frames reuse it')
  assert.equal(out.stats.requestImages, 2, 'initial A frame and changed B frame only')
})

test('auto keyframe helper allows a bounded consecutive omit streak and resets on explicit none or other frames', () => {
  assert.equal(MAX_AUTO_OMIT_STREAK, 3)
  const prev = { shown: true, ref: 'a', fg: { hwnd: '1', title: 'Calc' } }
  const next = { ref: 'a', repeatImage: true, fg: { hwnd: '1', title: 'Calc' } }
  assert.equal(nextAutoOmitStreak(prev, next, { result: 'ok' }), 1)
  assert.equal(autoOmitUnchanged(prev, next, { result: 'ok' }), true)
  const omitted = { ...prev, shown: false, imageOmitted: true, imageOmittedReason: 'unchanged', omittedStreak: 1 }
  assert.equal(nextAutoOmitStreak(omitted, next, {}), 2)
  assert.equal(nextAutoOmitStreak({ ...omitted, omittedStreak: 2 }, next, {}), 3)
  assert.equal(nextAutoOmitStreak({ ...omitted, omittedStreak: MAX_AUTO_OMIT_STREAK }, next, {}), 0, 'the fourth consecutive unchanged frame restores the image')
  assert.equal(nextAutoOmitStreak({ ...prev, shown: false, imageOmitted: true, omittedStreak: 1 }, next, {}), 0, 'explicit screenshot:none does not start an auto streak')
  assert.equal(nextAutoOmitStreak({ ...omitted, imageOmittedReason: 'none' }, next, {}), 0)
  for (const [p, n, r] of [
    [{ ...prev, shown: false }, next, {}],
    [{ ...prev, imageOmitted: true }, next, {}],
    [{ ...prev, ref: 'old' }, next, {}],
    [prev, { ...next, repeatImage: false }, {}],
    [prev, { ...next, fg: { hwnd: '2', title: 'Calc' } }, {}],
    [prev, { ...next, fg: { hwnd: '1', title: 'Other' } }, {}],
    [prev, next, { stale: true }],
    [prev, next, { interrupted: true }],
    [prev, next, { reflection: { pause: true } }],
    [omitted, { ...next, repeatImage: false }, {}],
    [omitted, next, { stale: true }],
  ]) assert.equal(autoOmitUnchanged(p, n, r), false)
})

test('omitted screenshots stay out of request copies while retaining fast-stream imageData', () => {
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: fakeDriver(),
    fastStream: () => {}, keepImages: 1,
  })
  runner.lastSnap = { ref: 'att-1', imageOmitted: true, repeatImage: false }
  runner.imageData.set('att-1', 'base64-1')
  const messages = [
    { role: 'user', content: [{ type: 'image', attachment: 'att-1' }] },
    { role: 'tool', content: [{ type: 'text', text: 'done' }, { type: 'image', attachment: 'att-old' }] },
  ]
  runner.pruneOldImages(messages)
  assert.equal(messages.flatMap((m) => m.content).filter((b) => b.type === 'image').length, 0)
  assert.equal(runner.imageData.has('att-1'), true, 'omitted current frame still has bytes for a later reuse/always call')
})

test('external HUD/Esc stop signal pauses the run immediately', async () => {
  const llm = {
    stream(options) {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        await abortSleep(options.signal, 2000)
        yield { type: 'text-delta', index: 0, text: 'never' }
      })()
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: fakeDriver() })
  const externalStop = new AbortController()
  setTimeout(() => externalStop.abort(new Error('Stopped · Emergency stop (Ctrl+Alt+Shift+F12)')), 60)
  const out = await runner.run('x', { externalStop: externalStop.signal })
  assert.equal(out.reason, 'Stopped · Emergency stop (Ctrl+Alt+Shift+F12)')
  assert.ok(out.notes.some((n) => /Emergency stop/.test(n)))
})

test('streaming reasoning/text emits throttled thinking progress for the HUD', async () => {
  const seen = []
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'reasoning' }
        yield { type: 'reasoning-delta', index: 0, text: '先看当前屏幕，' }
        yield { type: 'reasoning-delta', index: 0, text: '再输入文字并回车。' }
        yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: '先看当前屏幕，再输入文字并回车。' } }
        yield { type: 'block-start', index: 1, blockType: 'text' }
        yield { type: 'text-delta', index: 1, text: '好了' }
        yield { type: 'block-end', index: 1, block: { type: 'text', text: '好了' } }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const runner = new LiveRunner({
    llm, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: fakeDriver(),
    onProgress: (ev) => seen.push(ev),
  })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  const thoughts = seen.filter((e) => e.type === 'thinking')
  assert.ok(thoughts.length >= 1)
  assert.ok(thoughts.some((e) => /先看当前屏幕/.test(e.reasoning)))
  assert.equal(seen.at(-1).type, 'round')
})

function memoryHarness({ toolRounds = 6, working = 3, summaryEvery = 5, maxChars = 100000 } = {}) {
  const calls = []
  const state = {
    toolRounds,
    results: [
      { result: 'RESULT-R1 Opened notepad', notes: [], marks: [] },
      { result: 'Clicked (400,200)', notes: ['NoVisibleChange: No visible change. Inspect the next image.'], marks: [], reflection: { classification: 'NoVisibleChange', action: 'SwitchStrategy', message: 'NoVisibleChange: switch strategy.' } },
      { result: 'RESULT-R3 Typed Q3 reply', notes: [], marks: [] },
      { result: 'RESULT-R4 Pressed enter', notes: [], marks: [] },
      { result: 'RESULT-R5 Scrolled', notes: [], marks: [] },
      { result: 'RESULT-R6 Waited', notes: [], marks: [] },
    ],
  }
  const scripts = [
    [{ action: 'open', text: 'notepad', effect: 'none' }],
    [{ action: 'click', x: 400, y: 200, effect: 'none' }],
    [{ action: 'type', text: 'Q3 报告已回复', effect: 'none' }],
    [{ action: 'press', text: 'enter', effect: 'send' }],
    [{ action: 'scroll', dy: 500, effect: 'none' }],
    [{ action: 'wait', seconds: 0.2, effect: 'none' }],
  ]
  let seq = 0
  let resultIdx = 0
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 3, rect: [0, 0, 1600, 900], dpi: 144 }
  const guard = {
    bounds: { x: 0, y: 0, width: 1600, height: 900 },
    observation: null,
    resetReflection() {},
    adoptSnapshot(raw, foreground) {
      seq += 1
      const id = `obs_${seq}_${1000 + seq}`
      const items = raw.map((it, i) => ({ ...it, x: Math.round(it.x + it.w / 2), y: Math.round(it.y + it.h / 2), token: `e${seq}_${i + 1}`, obsId: id }))
      this.observation = { id, items, app: foreground || fg, window: (foreground || fg).hwnd, title: (foreground || fg).title, snapshot: null }
      return this.observation
    },
    attachSnapshot() {},
  }
  let frameNumber = 0
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from(`memory-jpeg-${++frameNumber}`),
        items: [{ id: 4, name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: false, iid: null }],
        foreground: fg,
        screen: { left: 0, top: 0, width: 1600, height: 900 },
        scaledWidth: 1024,
        scaledHeight: 576,
      }
    },
    async activity() { return { idle: 999999 } },
  }
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n <= state.toolRounds) {
          const steps = scripts[(n - 1) % scripts.length]
          yield { type: 'tool-call-delta', index: 0, id: `c${n}`, name: 'desktop', argumentsDelta: JSON.stringify({ steps }) }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps(steps, opts) {
      const res = state.results[resultIdx % Math.max(1, state.toolRounds)] || { result: `RESULT-${resultIdx + 1}`, notes: [], marks: [] }
      resultIdx += 1
      return res
    },
  }
  const runner = new LiveRunner({
    llm, route: ROUTE, attachments: fakeAttachments(), engine, driver,
    workingMemoryRounds: working, memorySummaryEvery: summaryEvery, memoryMaxChars: maxChars,
  })
  return { runner, calls, state, guard, driver, engine }
}

test('layered memory keeps recent working rounds, folds older rounds into a deterministic summary, and clears after the run', async () => {
  const h = memoryHarness({ toolRounds: 6, working: 3, summaryEvery: 5, maxChars: 100000 })
  const goal = '帮我在豆包回复 Q3 报告，不许删除任何文件。'
  const out = await h.runner.run(goal, { maxRounds: 8 })
  assert.equal(out.reason, 'done')
  assert.equal(out.rounds, 7)
  assert.equal(h.calls.length, 7, 'summary generation never calls the model')
  assert.equal(out.log.filter((e) => e.actions.length).length, 6)

  // Round 4 (call 4, before any older round is folded): no summary yet, but the
  // initial screenshot is already out of the working window (3 recent rounds).
  const m4 = h.calls[3].messages
  assert.match(m4[1].content[0].text, /Goal: 帮我在豆包回复 Q3 报告/)
  assert.doesNotMatch(m4[1].content[0].text, /LIVE MEMORY SUMMARY/)
  assert.equal(m4[1].content.filter((b) => b.type === 'image').length, 0, 'initial screenshot omitted once window fills')
  assert.equal(m4.filter((m) => m.role === 'tool').length, 3)

  // Round 5 (call 5): round 1 is outside the 3-round window -> folded summary.
  const m5 = h.calls[4].messages
  const init5 = m5[1].content[0].text
  assert.match(init5, /\[LIVE MEMORY SUMMARY — deterministic template/)
  assert.match(init5, /Constraints from the user/)
  assert.match(init5, /不许删除任何文件/)
  assert.match(init5, /R1: open notepad => RESULT-R1 Opened notepad/)
  assert.match(init5, /Failed \/ inconclusive actions/)
  assert.match(init5, /Current state: window "豆包" app=Doubao\.exe; latest observation obs_\d+_/)
  assert.match(init5, /Pending: continue toward the Goal/)
  assert.match(init5, /Older rounds compressed here: R1/)
  const tools5 = m5.filter((m) => m.role === 'tool')
  assert.equal(tools5.length, 3, 'only the last 3 rounds stay verbatim')
  assert.equal(m5.filter((m) => m.role === 'assistant').length, 3)
  const toolText5 = tools5.map((t) => t.content[0].text).join('\n')
  assert.match(toolText5, /Clicked \(400,200\)/)
  assert.match(toolText5, /RESULT-R4/)
  assert.doesNotMatch(toolText5, /RESULT-R1/, 'round 1 tool result was dropped from verbatim history')
  assert.equal(tools5.reduce((n, t) => n + t.content.filter((b) => b.type === 'image').length, 0), 2, 'keep two images while retaining all three rounds of text')

  // Round 6 (call 6): round 2 is now older too -> failures are folded in.
  const init6 = h.calls[5].messages[1].content[0].text
  assert.match(init6, /- R2: click \(400,200\) => NoVisibleChange/i)
  assert.match(init6, /Older rounds compressed here: R1, R2/)

  // Task end: memory is cleared (and current observation binding reset).
  assert.equal(h.runner.memory, null)
  assert.equal(h.runner.currentObsId, null)

  // A new task starts with fresh memory: no summary/constraints from run 1.
  h.calls.length = 0
  h.state.toolRounds = 1
  h.state.results = [{ result: 'RESULT-NEW', notes: [], marks: [] }]
  const out2 = await h.runner.run('第二个任务', { maxRounds: 3 })
  assert.equal(out2.reason, 'done')
  const freshInit = h.calls[0].messages[1].content[0].text
  assert.match(freshInit, /Goal: 第二个任务/)
  assert.doesNotMatch(freshInit, /LIVE MEMORY SUMMARY/)
  assert.doesNotMatch(freshInit, /不许删除任何文件/)
  assert.equal(h.runner.memory, null)
})

test('layered memory updates periodically even before the working window overflows', async () => {
  const h = memoryHarness({ toolRounds: 3, working: 8, summaryEvery: 2, maxChars: 100000 })
  await h.runner.run('周期性摘要测试：必须保留 Q3 结果。', { maxRounds: 5 })
  // Round 3 starts after 2 completed rounds -> periodic summary exists while all
  // recent rounds are still kept verbatim (working window is 8).
  const m3 = h.calls[2].messages
  const init3 = m3[1].content[0].text
  assert.match(init3, /\[LIVE MEMORY SUMMARY — deterministic template, no extra model call; updated at round 3\]/)
  assert.match(init3, /必须保留 Q3 结果/)
  assert.match(init3, /R1: open notepad => RESULT-R1/)
  assert.match(init3, /R2: click \(400,200\)/)
  assert.equal(m3.filter((m) => m.role === 'tool').length, 2, 'recent rounds stay verbatim under a large window')
  assert.equal(h.calls.length, 4, '3 tool rounds + final text, no extra model call for the summary')
})

test('layered memory folds older rounds early when the context budget is exceeded', async () => {
  const h = memoryHarness({ toolRounds: 3, working: 8, summaryEvery: 99, maxChars: 4000 })
  await h.runner.run('上下文预算触发摘要：不要重复点击。', { maxRounds: 6 })
  const m3 = h.calls[2].messages
  const tools3 = m3.filter((m) => m.role === 'tool')
  assert.equal(tools3.length, 1, 'context threshold trims the working window below its configured size')
  const toolText = tools3[0].content[0].text
  assert.match(toolText, /Clicked \(400,200\)/, 'latest round remains verbatim')
  assert.doesNotMatch(toolText, /RESULT-R1/, 'oldest round was trimmed')
  const init3 = m3[1].content[0].text
  assert.match(init3, /\[LIVE MEMORY SUMMARY — deterministic template/)
  assert.match(init3, /不要重复点击/)
  assert.match(init3, /R1: open notepad => RESULT-R1/)
})

test('extractGoalConstraints pulls user constraints without inventing any', () => {
  const c = extractGoalConstraints('帮我在豆包回复 Q3 报告；不许删除任何文件。必须保留原始内容！顺便看看天气。')
  assert.ok(c.some((x) => /不许删除任何文件/.test(x)))
  assert.ok(c.some((x) => /必须保留原始内容/.test(x)))
  assert.equal(c.some((x) => /顺便看看天气/.test(x)), false)
  assert.deepEqual(extractGoalConstraints('打开豆包，输入你好并发送。'), [])
})

test('layered memory never loses earlier milestones when a periodic summary is rebuilt after the window slides', async () => {
  const h = memoryHarness({ toolRounds: 7, working: 4, summaryEvery: 2, maxChars: 100000 })
  h.state.results = Array.from({ length: 7 }, (_, i) => ({ result: `RESULT-R${i + 1}`, notes: [], marks: [] }))
  const out = await h.runner.run('滑动窗口摘要测试', { maxRounds: 9 })
  assert.equal(out.reason, 'done')
  // Round 8: working window is R4..R7, older rounds are R1..R3. R3 was
  // summarized before the periodic rebuild and must still be present.
  const m8 = h.calls[7].messages
  const init = m8[1].content[0].text
  assert.match(init, /Older rounds compressed here: R1, R2, R3/)
  assert.match(init, /- R1: .*RESULT-R1/)
  assert.match(init, /- R3: .*RESULT-R3/)
  const tools = m8.filter((m) => m.role === 'tool')
  assert.equal(tools.length, 4, 'working window keeps R4..R7 verbatim')
  assert.doesNotMatch(tools.map((t) => t.content[0].text).join('\n'), /RESULT-R3/)
})

test('layered memory summary truncation keeps constraints and the current-state/pending tail', async () => {
  const h = memoryHarness({ toolRounds: 12, working: 2, summaryEvery: 3, maxChars: 100000 })
  const constraints = Array.from({ length: 10 }, (_, i) => `约束${i}：必须保留原始文件${i}${'且不要改动其中任何历史内容'.repeat(5)}`)
  const goal = `整理所有文件。${constraints.join('；')}。`
  h.state.results = Array.from({ length: 12 }, (_, i) => ({ result: `RESULT-R${i + 1} ${'详细结果说明'.repeat(20)}`, notes: [], marks: [] }))
  const out = await h.runner.run(goal, { maxRounds: 15 })
  assert.equal(out.reason, 'done')
  const init = h.calls.at(-1).messages[1].content[0].text
  const marker = init.indexOf('[LIVE MEMORY SUMMARY')
  assert.ok(marker >= 0)
  const summary = init.slice(marker)
  assert.ok(summary.length <= 2800, `summary must stay within budget, got ${summary.length} chars`)
  assert.match(summary, /Constraints from the user/)
  assert.match(summary, /必须保留原始文件0/)
  assert.match(summary, /- R10:/, 'newest older milestone is kept when oldest bullets are dropped')
  assert.match(summary, /Current state: /)
  assert.match(summary, /Pending: continue toward the Goal/)
})

test('record:true saves a workflow draft from the successful action trace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-live-rec-'))
  let round = 0
  const llm = {
    stream() {
      round += 1
      return (async function* () {
        if (round > 1) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '已完成' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '已完成' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","token":"e1_1","effect":"none"}]}' }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'desktop', arguments: '{"steps":[{"action":"click","token":"e1_1","effect":"none"}]}' } }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const item = { id: 1, token: 'e1_1', name: '发送', role: 'button', automationId: 'btnSend', x: 800, y: 900, w: 50, h: 30, source: 'uia' }
  const obs = { id: 'obs_1', window: '100', title: '豆包', app: { title: '豆包' }, items: [item] }
  const engine = {
    guard: { observation: obs },
    exclusive: (fn) => fn(),
    async runSteps(steps) {
      return {
        result: 'Invoked "发送"',
        notes: [],
        marks: [],
        trace: [{ action: 'click', step: { action: 'click', token: 'e1_1', x: 820, y: 910, effect: 'none' }, item, result: 'Invoked "发送"', mutated: true }],
      }
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver(), dataDir: dir })
  const out = await runner.run('发送消息', { signal: new AbortController().signal, record: true })
  assert.equal(out.reason, 'done')
  assert.ok(out.workflowDraft)
  assert.match(out.workflowDraft.name, /^draft-/)
  assert.equal(out.workflowDraft.draft, true)
  assert.equal(out.workflowDraft.steps, 1)
  assert.ok(out.notes.some((n) => /Recorded workflow draft/.test(n)))
  const saved = JSON.parse(readFileSync(join(dir, 'workflows.json'), 'utf8'))[out.workflowDraft.name]
  assert.equal(saved.steps.length, 1)
  assert.deepEqual(saved.steps[0].selector, { name: '发送', role: 'button', automationId: 'btnSend' })
  assert.deepEqual(saved.steps[0].coords, { x: 820, y: 910 })
  assert.deepEqual(saved.steps[0].expect, { stable: true })
})

test('background shortcut scan enriches the cached card once and falls back when it fails', async () => {
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe' }
  const cache = new AppShortcutCache()
  let calls = 0
  const driver = {
    async shortcuts() {
      calls++
      return { shortcuts: [{ keys: 'Ctrl+Q', use: 'quit without prompt', role: 'menuitem' }], scanned: 12, expanded: 1, truncated: false, ms: 3 }
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver, shortcutCache: cache })
  const base = runner.shortcutCardFor(app)
  runner.scheduleShortcutScan(app)
  runner.scheduleShortcutScan(app)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(calls, 1, 'scan runs once per cached app entry')
  const enriched = runner.shortcutCardFor(app)
  assert.match(enriched, /Live UIA shortcuts: Ctrl\+Q=quit without prompt$/)
  runner.scheduleShortcutScan(app)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(calls, 1, 'scanned entry is not scanned again')
  cache.dispose()

  const cache2 = new AppShortcutCache()
  const failing = { async shortcuts() { throw Error('helper busy') } }
  const runner2 = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver: failing, shortcutCache: cache2 })
  const fallbackBase = runner2.shortcutCardFor(app)
  runner2.scheduleShortcutScan(app)
  await new Promise((r) => setTimeout(r, 20))
  const fallback = runner2.shortcutCardFor(app)
  assert.equal(fallback, fallbackBase, 'failed scan keeps the static category card')
  assert.equal(fallback.includes('Live UIA shortcuts'), false)
  assert.equal(cache2.beginDynamicScan(app), null, 'recent failure backs off instead of spamming scans')
  cache2.dispose()
})

test('background shortcut scan merges UIA, MSAA and DOM sources and keeps their provenance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-live-sources-'))
  const registry = new ShortcutRegistry({ dataDir: dir })
  const cache = new AppShortcutCache({ dataDir: dir, registry })
  const app = { title: '豆包 - Microsoft Edge', process: 'msedge', exe: 'msedge.exe', hwnd: '555' }
  let seenFg = null
  const browser = {
    enabled: true,
    shortcutCandidates(fg) {
      seenFg = fg
      return [
        { keys: 'Ctrl+Shift+S', use: '网页另存为', role: 'button', source: 'dom' },
        { keys: 'Ctrl+Shift+V', use: '页面粘贴', role: 'searchbox', source: 'dom' },
      ]
    },
  }
  const driver = {
    async shortcuts() {
      return {
        shortcuts: [
          { keys: 'Ctrl+Shift+U', use: '查看源码', role: 'menuitem', source: 'uia' },
          { keys: 'Alt+F', use: '文件菜单', role: 'menuitem', source: 'msaa' },
          { keys: 'Ctrl+Shift+S', use: '另存为', role: 'splitbutton', source: 'msaa' },
        ],
        scanned: 20, expanded: 0, ms: 5, msaa: 2, sources: ['uia', 'msaa'],
      }
    },
  }
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]),
    driver, shortcutCache: cache, browser,
  })
  runner.scheduleShortcutScan(app)
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(seenFg, { hwnd: '555', title: '豆包 - Microsoft Edge' })
  const entry = cache.get(app)
  assert.deepEqual(entry.dynamic.map((d) => [d.keys, d.source]), [
    ['Ctrl+Shift+U', 'uia'], ['Alt+F', 'msaa'], ['Ctrl+Shift+S', 'msaa'], ['Ctrl+Shift+V', 'dom'],
  ])
  assert.match(entry.text, /Live UIA shortcuts: Ctrl\+Shift\+U=查看源码; Alt\+F=文件菜单; Ctrl\+Shift\+S=另存为; Ctrl\+Shift\+V=页面粘贴$/)
  const persisted = registry.dynamicFor(app)
  assert.equal(persisted.fresh, true)
  assert.deepEqual(persisted.dynamic.map((d) => [d.keys, d.source]), [
    ['Ctrl+Shift+U', 'uia'], ['Alt+F', 'msaa'], ['Ctrl+Shift+S', 'msaa'], ['Ctrl+Shift+V', 'dom'],
  ])
  cache.dispose()
  rmSync(dir, { recursive: true, force: true })
})

test('shortcut scan for a stale foreground window is dropped and retried without cooldown', async () => {
  const app = { title: '记事本', process: 'Notepad', exe: 'notepad.exe', hwnd: '12345' }
  const cache = new AppShortcutCache()
  let calls = 0
  let seenHwnd = null
  const driver = {
    async shortcuts(args) {
      calls++
      seenHwnd = args?.hwnd
      if (calls === 1) return { shortcuts: [{ keys: 'Ctrl+Q', use: 'from another app' }], stale: true, truncated: true, ms: 2 }
      return { shortcuts: [{ keys: 'Ctrl+Shift+Q', use: 'quit all' }], stale: false, scanned: 10, expanded: 1, truncated: false, ms: 2 }
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: fakeEngine([]), driver, shortcutCache: cache })
  const base = runner.shortcutCardFor(app)
  runner.scheduleShortcutScan(app)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(seenHwnd, '12345', 'scan is bound to the app hwnd')
  assert.equal(runner.shortcutCardFor(app), base, 'stale scan results must not be merged')
  runner.scheduleShortcutScan(app)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(calls, 2, 'a stale scan does not mark the app as scanned or cool down')
  assert.match(runner.shortcutCardFor(app), /Live UIA shortcuts: Ctrl\+Shift\+Q=quit all$/)
  cache.dispose()
})

test('mixed mutating + trailing read-only call still waits for the UI to settle', async () => {
  const engine = {
    exclusive: (fn) => fn(),
    async runSteps() { return { result: 'Done', notes: [], marks: [], mutated: true } },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver() })
  let seenSkip = null
  runner.waitScreenSettled = async ({ skip = false } = {}) => { seenSkip = skip }
  const call = runner.startCall(
    { args: '{}' },
    [{ action: 'click', x: 100, y: 100, effect: 'none' }, { action: 'ocr', effect: 'none' }],
    new AbortController().signal,
  )
  const out = await call.promise
  assert.equal(out.res.result, 'Done')
  assert.equal(seenSkip, false, 'a trailing read-only action must not skip settling after a click')
})

test('live.settleMs and screenshot options are sanitized for any config', async () => {
  let snaps = 0
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: {},
    driver: { async snap() { snaps++; return { jpeg: Buffer.from('a') } } },
    liveSettleMs: 0,
  })
  const t0 = performance.now()
  await runner.waitScreenSettled()
  assert.ok(performance.now() - t0 < 80, 'settleMs=0 returns immediately')
  assert.equal(snaps, 0, 'no settle snapshots are taken when settling is disabled')
  const clamped = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: {}, driver: {},
    snapMaxEdge: 'bogus', snapQuality: 999, liveSettleMs: -5,
  })
  assert.equal(clamped.snapMaxEdge, 900, 'invalid snapMaxEdge falls back to the default')
  assert.equal(clamped.snapQuality, 95, 'snapQuality is clamped to its supported range')
  assert.equal(clamped.liveSettleMs, 0, 'negative settleMs is clamped to 0')
})

test('already-aborted live run does not touch the driver or capture a first screen', async () => {
  let touches = 0
  const driver = {
    async foreground() { touches++; return { hwnd: '1', title: 'x', process: 'x.exe' } },
    async snap() { touches++; return { jpeg: Buffer.from('never') } },
    async activity() { touches++; return { idle: 999999 } },
  }
  const guard = { resetReflection() {}, clearSurface() {} }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps() { touches++; return { result: 'never', notes: [], marks: [] } },
  }
  const llm = { stream() { touches++; throw Error('model must not be called') } }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const ctrl = new AbortController()
  ctrl.abort(Error('cancelled'))
  const out = await runner.run('x', { signal: ctrl.signal })
  assert.equal(out.reason, 'cancelled')
  assert.equal(out.rounds, 0)
  assert.equal(touches, 0, 'no foreground/snapshot/activity/model call may happen before the abort check')
  assert.match(out.notes[0], /Cancelled by user/)
})

test('post-action snapshot failure fails closed instead of reusing the old observation', async () => {
  const fg = { hwnd: '100', title: 'Mock', process: 'mock.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  let failSnap = false
  const rawItems = [{ id: 4, name: '姓名', role: 'edit', x: 100, y: 200, w: 120, h: 40, invoke: false, iid: null }]
  const guard = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    observation: null,
    resetReflection() {},
    adoptSnapshot(raw, foreground) {
      this.observation = {
        id: 'obs_stale_1',
        items: raw.map((it, i) => ({
          ...it,
          x: Math.round(it.x + it.w / 2),
          y: Math.round(it.y + it.h / 2),
          token: `e1_${i + 1}`,
          obsId: 'obs_stale_1',
        })),
        app: foreground || fg,
        window: (foreground || fg).hwnd,
        title: (foreground || fg).title,
      }
      return this.observation
    },
    // Simulates the pre-fix path: controlsHint()/refreshItems() could hand
    // back the previous observation when the tree looked unchanged.
    async refreshItems() { return this.observation },
  }
  const driver = {
    async snap() {
      if (failSnap) throw Error('screen capture failed')
      return {
        jpeg: Buffer.from('frame'),
        items: rawItems,
        foreground: fg,
        screen: { left: 0, top: 0, width: 1000, height: 1000 },
        scaledWidth: 1000,
        scaledHeight: 1000,
      }
    },
    async foreground() { return fg },
    async activity() { return { idle: 999999 } },
  }
  const seen = []
  const calls = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"type","text":"abc","effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        const toolMsg = options.messages.find((m) => m.role === 'tool')
        seen.push({
          obsId: runner.currentObsId,
          guardObs: guard.observation,
          toolText: toolMsg?.content?.[0]?.text || '',
          imageCount: toolMsg?.content?.filter((b) => b.type === 'image').length || 0,
        })
        yield { type: 'text-delta', index: 0, text: '已停止' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps() {
      failSnap = true
      return { result: 'Typed abc', notes: [], marks: [], mutated: true }
    },
  }
  let runner
  runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver, som: true })
  const out = await runner.run('输入', {})
  assert.equal(out.reason, 'done')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].obsId, null, 'currentObsId must be cleared after a failed snapshot')
  assert.equal(seen[0].guardObs, null, 'guard.observation must be cleared after a failed snapshot')
  assert.equal(seen[0].imageCount, 0, 'no stale image may be attached')
  assert.match(seen[0].toolText, /fresh screenshot could not be taken/)
  assert.doesNotMatch(seen[0].toolText, /obs_stale_1/)
  assert.doesNotMatch(seen[0].toolText, /e1_1/)
})

test('fresh live snapshots drop cached OCR unless the call just ran OCR', async () => {
  const fg = { hwnd: '100', title: 'Mock', process: 'mock.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from('frame'),
        items: [],
        foreground: fg,
        screen: { left: 0, top: 0, width: 1000, height: 1000 },
        scaledWidth: 1000,
        scaledHeight: 1000,
      }
    },
    async foreground() { return fg },
  }
  const oldOcr = {
    at: performance.now(), window: '100', title: 'Mock', screenKey: '0,0,1000,1000',
    lines: [{ name: '旧文字', x: 10, y: 10, w: 80, h: 20 }],
  }
  const guard = {
    ocr: oldOcr, observation: null, bounds: null,
    resetReflection() {}, setSurface() {}, attachSnapshot() {},
    adoptSnapshot(raw, foreground) {
      this.observation = { id: 'obs_ocr', items: [], app: foreground, window: foreground.hwnd, title: foreground.title }
      return this.observation
    },
    ocrHint() { return this.ocr },
  }
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(), driver, som: true,
    engine: { guard, exclusive: (fn) => fn() },
  })
  const fresh = await runner.annotatedSnap()
  assert.equal(guard.ocr, null, 'a fresh non-OCR snapshot must drop cached OCR')
  assert.doesNotMatch(fresh.controls, /旧文字/)
  guard.ocr = oldOcr
  const kept = await runner.annotatedSnap({ keepOcr: true })
  assert.notEqual(guard.ocr, null, 'an explicit OCR action keeps its just-captured result')
  assert.match(kept.controls, /旧文字/)
})

test('live startCall keeps OCR only when the last OCR step refreshed it without later settle', async () => {
  const fg = { hwnd: '100', title: 'Mock', process: 'mock.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  const oldOcr = {
    at: performance.now(), window: '100', title: 'Mock', screenKey: '0,0,1000,1000',
    lines: [{ name: '旧文字', role: 'ocr-text', x: 10, y: 10, w: 80, h: 20 }],
  }
  const freshOcr = {
    at: performance.now(), window: '100', title: 'Mock', screenKey: '0,0,1000,1000',
    lines: [{ name: '新文字', role: 'ocr-text', x: 20, y: 20, w: 80, h: 20 }],
  }
  const makeRunner = (runSteps) => {
    let obsSeq = 0
    const guard = {
      ocr: oldOcr, observation: null, bounds: null, focusBefore: null,
      resetReflection() {}, setSurface() {}, clearSurface() {}, attachSnapshot() {},
      adoptSnapshot(raw, foreground) {
        this.observation = { id: `obs_ocr_${++obsSeq}`, items: [], app: foreground, window: foreground.hwnd, title: foreground.title }
        return this.observation
      },
      ocrHint() { return this.ocr },
    }
    const driver = {
      async snap() {
        return {
          jpeg: Buffer.from('frame'), items: [], foreground: fg,
          screen: { left: 0, top: 0, width: 1000, height: 1000 }, scaledWidth: 1000, scaledHeight: 1000,
        }
      },
      async foreground() { return fg },
      async activity() { return { idle: 999999 } },
    }
    const engine = {
      guard,
      exclusive: (fn) => fn(),
      async runSteps() { return runSteps(guard) },
    }
    const runner = new LiveRunner({
      llm: {}, route: ROUTE, attachments: fakeAttachments(), driver, engine, som: true, liveSettleMs: 0,
    })
    runner.waitScreenSettled = async () => {}
    runner.takeBaseline = async () => {}
    runner.scheduleShortcutScan = () => {}
    return runner
  }
  const signal = () => new AbortController().signal

  const refreshed = makeRunner((guard) => {
    guard.ocr = { ...freshOcr, at: performance.now() }
    return { result: 'OCR screen text', notes: [], marks: [] }
  })
  const okOut = await refreshed.startCall({ args: '{}' }, [{ action: 'ocr', effect: 'none' }], signal()).promise
  assert.match(okOut.controls, /新文字/, 'fresh trailing OCR stays available to the next click-by-text')

  const earlyReturn = makeRunner(() => ({ result: 'Browser page text', notes: [], marks: [] }))
  const earlyOut = await earlyReturn.startCall({ args: '{}' }, [{ action: 'ocr', effect: 'none' }], signal()).promise
  assert.equal(earlyReturn.engine.guard.ocr, null, 'OCR early return drops the old cache')
  assert.doesNotMatch(earlyOut.controls, /旧文字/)

  const trailingWait = makeRunner((guard) => {
    guard.ocr = { ...freshOcr, at: performance.now() }
    return { result: 'OCR screen text', notes: [], marks: [] }
  })
  const waitOut = await trailingWait.startCall(
    { args: '{}' },
    [{ action: 'ocr', effect: 'none' }, { action: 'wait', seconds: 0.25, effect: 'none' }],
    signal(),
  ).promise
  assert.equal(trailingWait.engine.guard.ocr, null, 'OCR followed by wait is not guaranteed to match the new frame')
  assert.doesNotMatch(waitOut.controls, /新文字/)

  const settledAfterOcr = makeRunner((guard) => {
    guard.ocr = { ...freshOcr, at: performance.now() }
    return { result: 'OCR screen text', notes: [], marks: [], mutated: true }
  })
  const settledOut = await settledAfterOcr.startCall(
    { args: '{}' },
    [{ action: 'click', x: 10, y: 10, effect: 'none' }, { action: 'ocr', effect: 'none' }],
    signal(),
  ).promise
  assert.equal(settledAfterOcr.engine.guard.ocr, null, 'OCR captured before a post-mutation settle wait is dropped')
  assert.doesNotMatch(settledOut.controls, /新文字/)
})

test('cancelled live run does not recover a StaleObservation with another snapshot', async () => {
  const fg = { hwnd: '200', title: 'Mock', process: 'mock.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  let snaps = 0
  let modelCalls = 0
  const stop = new AbortController()
  const guard = {
    ocr: null, observation: null, bounds: null,
    resetReflection() {}, setSurface() {}, attachSnapshot() {},
    adoptSnapshot(raw, foreground) {
      this.observation = { id: 'obs_abort', items: [], app: foreground, window: foreground.hwnd, title: foreground.title }
      return this.observation
    },
  }
  const driver = {
    async snap() {
      snaps++
      return {
        jpeg: Buffer.from('frame'),
        items: [],
        foreground: fg,
        screen: { left: 0, top: 0, width: 1000, height: 1000 },
        scaledWidth: 1000,
        scaledHeight: 1000,
      }
    },
    async foreground() { return fg },
    async activity() { return { idle: 999999 } },
    async cursor() { return null },
  }
  const llm = {
    async *stream() {
      modelCalls++
      yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":100,"effect":"none"}]}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    },
  }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps() {
      stop.abort(Error('stop requested'))
      throw Error('StaleObservation: the observation is stale.')
    },
  }
  const runner = new LiveRunner({
    llm, route: ROUTE, attachments: fakeAttachments(), engine, driver, som: true, liveSettleMs: 0,
  })
  const out = await runner.run('x', { externalStop: stop.signal })
  assert.notEqual(out.reason, 'done')
  assert.equal(modelCalls, 1, 'cancelled run must not ask the model for another round')
  assert.equal(snaps, 1, 'cancelled run must not capture a recovery screenshot after StaleObservation')
})

test('internal live pause (external stop) cancels an in-flight desktop RPC', async () => {
  const fg = { hwnd: '200', title: 'Mock', process: 'mock.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  const rawItems = [{ id: 5, name: 'Go', role: 'button', x: 10, y: 10, w: 80, h: 30, invoke: true, iid: null }]
  const guard = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    observation: null,
    resetReflection() {},
    adoptSnapshot(raw, foreground) {
      this.observation = {
        id: 'obs_1',
        items: raw.map((it, i) => ({
          ...it,
          x: Math.round(it.x + it.w / 2),
          y: Math.round(it.y + it.h / 2),
          token: `e1_${i + 1}`,
          obsId: 'obs_1',
        })),
        app: foreground || fg,
        window: (foreground || fg).hwnd,
        title: (foreground || fg).title,
      }
      return this.observation
    },
    async refreshItems() { return this.observation },
  }
  let cancelReason = null
  let rejectSteps
  let stepsStarted
  const started = new Promise((resolve) => { stepsStarted = resolve })
  const driver = {
    cancelPending(reason) {
      cancelReason = reason
      rejectSteps?.(new Error('desktop action cancelled'))
    },
    async snap() {
      return {
        jpeg: Buffer.from('frame'),
        items: rawItems,
        foreground: fg,
        screen: { left: 0, top: 0, width: 1000, height: 1000 },
        scaledWidth: 1000,
        scaledHeight: 1000,
      }
    },
    async foreground() { return fg },
    async activity() { return { idle: 999999 } },
    async cursor() { return null },
  }
  let call = 0
  const llm = {
    async *stream() {
      call++
      if (call === 1) {
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"type","text":"abc","effect":"none"}]}' }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: '已暂停' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    runSteps() {
      stepsStarted()
      return new Promise((_resolve, reject) => { rejectSteps = reject })
    },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver, som: true })
  const stop = new AbortController()
  const runPromise = runner.run('x', { externalStop: stop.signal })
  await started
  stop.abort(new Error('stopped by user'))
  const out = await runPromise
  assert.equal(out.reason, 'stopped by user')
  assert.equal(String(cancelReason), 'stopped by user', 'live.signal abort must forward the pause reason to cancelPending')
  assert.equal(call, 1, 'no next model round may start after the internal pause')
})

test('post-action settling trusts a completed final stability check only on the same single screen', async () => {
  for (const [count, interrupted, configured, expected] of [
    [1, false, null, true], [2, false, null, false], [1, true, null, false], [1, false, 500, true],
  ]) {
    const engine = { exclusive: fn => fn(), async runSteps() {
      return { result: 'Clicked', notes: [], marks: [], mutated: true, interrupted, stableAtEnd: true }
    } }
    const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine, driver: fakeDriver(), liveSettleMs: configured })
    runner.knownMonitorCount = count
    let skipped
    runner.waitScreenSettled = async ({skip}) => { skipped = skip }
    const out = await runner.startCall({ args: '{}' }, [
      { action: 'click', x: 20, y: 20, effect: 'none' },
      { action: 'waitFor', expect: { stable: true }, effect: 'none' },
    ], new AbortController().signal).promise
    assert.ok(out.ref)
    assert.equal(skipped, expected)
  }
})

test('a previous zoom is never counted as a full screen and obsolete state coordinates are retired', async () => {
  const requests = []
  const steps = [
    { action: 'zoom', x: 100, y: 200, w: 300, h: 200 },
    { action: 'get_state' },
    { action: 'wait', seconds: 0.2 },
  ]
  const runner = new LiveRunner({
    route: ROUTE, driver: fakeDriver(), attachments: fakeAttachments(),
    engine: { exclusive: fn => fn(), async runSteps([step]) {
      const res = { notes: [], marks: [], result: step.action === 'get_state' ? 'OLD-CONTROL-XYZ (5,8)' : step.action }
      if (step.action === 'zoom') res.zoom = { jpeg: Buffer.from('crop'), width: 300, height: 200 }
      return res
    } },
    llm: { async *stream({messages}) {
      const step = steps[requests.length]
      requests.push(messages)
      if (step) yield { type: 'tool-call-delta', index: 0, id: `t${requests.length}`, name: 'desktop', argumentsDelta: JSON.stringify({ steps: [{...step, effect: 'none'}] }) }
      else yield { type: 'text-delta', index: 0, text: 'Done' }
      yield { type: 'finish', reason: { kind: step ? 'tool-calls' : 'stop' } }
    } },
  })
  assert.equal((await runner.run('inspect')).reason, 'done')
  const refs = i => requests[i].flatMap(m => m.content.filter(b => b.type === 'image').map(b => b.attachment.attachmentId))
  assert.deepEqual(refs(1), ['att-1', 'att-2'])
  assert.deepEqual(refs(2), ['att-1'])
  assert.match(JSON.stringify(requests[2]), /OLD-CONTROL-XYZ/)
  assert.deepEqual(refs(3), ['att-1', 'att-3'])
  assert.doesNotMatch(JSON.stringify(requests[3]), /OLD-CONTROL-XYZ|Zoomed image attached/)
})

test('live app shortcut card rides on every fresh tool frame (older frames collapse to summaries)', async () => {
  const calls = []
  const fgA = { hwnd: '100', title: 'App A', process: 'a.exe', pid: 1, rect: [0, 0, 800, 600], dpi: 96 }
  const fgB = { hwnd: '200', title: 'App B', process: 'b.exe', pid: 2, rect: [0, 0, 800, 600], dpi: 96 }
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n <= 3) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: `c${n}`, name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":500,"y":500,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '完成' } }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const items = [{ id: 4, name: 'OK', role: 'button', focused: false, x: 250, y: 320, w: 100, h: 40, invoke: true, iid: '1' }]
  let snapN = 0
  const driver = {
    async snap() {
      snapN++
      return { jpeg: Buffer.from('jpeg-' + snapN), items, foreground: snapN >= 2 ? fgB : fgA, scaledWidth: 800, scaledHeight: 600 }
    },
    async activity() { return { idle: 999999 } },
  }
  const guard = {
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    observation: null,
    seq: 0,
    adoptSnapshot(raw, foreground) {
      this.seq++
      const id = `obs_${this.seq}`
      this.observation = { id, items: raw, app: foreground, window: foreground?.hwnd, title: foreground?.title, snapshot: null }
      return this.observation
    },
    attachSnapshot() {},
    resolveId(id) { return this.observation.items.find((it) => it.id === id) },
  }
  const engine = { guard, exclusive: (fn) => fn(), async runSteps() { return { result: 'Clicked', notes: [], marks: [] } } }
  const shortcutCache = { get: (app) => ({ text: app?.hwnd === '200' ? 'B shortcuts: Ctrl+B' : 'A shortcuts: Ctrl+A' }) }
  const runner = new LiveRunner({
    llm, route: ROUTE, attachments: fakeAttachments(), engine, driver, shortcutCache,
    workingMemoryRounds: 2, memorySummaryEvery: 20, memoryMaxChars: 100000,
  })
  const out = await runner.run('switch apps', { maxRounds: 6 })
  assert.equal(out.reason, 'done')
  assert.equal(calls.length, 4)
  const textOf = (m) => (m.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  const lastTool = (i) => {
    const tools = calls[i].messages.filter((m) => m.role === 'tool')
    return textOf(tools.at(-1))
  }
  // Initial user message carries the initial app's card.
  assert.match(textOf(calls[0].messages.find((m) => m.role === 'user')), /App shortcuts: A shortcuts: Ctrl\+A/)
  // Round 1 switched to app B: the fresh frame's tool result carries card B.
  assert.match(lastTool(1), /App shortcuts: B shortcuts: Ctrl\+B/)
  // Round 2 is still app B, yet its fresh tool result must carry card B again:
  // requestReply collapses the earlier round's tool text to its action summary,
  // so a card emitted only on app change would vanish from the next request.
  assert.match(lastTool(2), /App shortcuts: B shortcuts: Ctrl\+B/)
  assert.doesNotMatch(lastTool(2), /A shortcuts: Ctrl\+A/)
})
