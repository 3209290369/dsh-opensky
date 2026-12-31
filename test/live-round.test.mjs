import test from 'node:test'
import assert from 'node:assert/strict'
import { LiveRunner } from '../live.js'
import { planRound } from '../live-round.js'
import { actions, tool, validate } from '../commands.js'

const click = JSON.stringify({ steps: [{ action: 'click', x: 50, y: 50, effect: 'none' }] })
function simulate({ args = [], finish = 'tool-calls', first = {}, text = '', extra = [] }) {
  const requests = [], executions = []
  const runner = new LiveRunner({
    route: { provider: 'local-test', model: 'simulated' },
    attachments: { async saveImages() { return ['fixture'] } },
    driver: {
      async snap() { return { jpeg: Buffer.from('fixture') } },
      async activity() { return { idle: 999999 } },
    },
    engine: {
      exclusive: fn => fn(),
      async runSteps(steps) {
        executions.push(steps)
        return { result: 'Clicked', notes: [], marks: [], ...(executions.length === 1 ? first : {}) }
      },
    },
    llm: {
      async *stream({ messages }) {
        requests.push(messages)
        if (requests.length > 1) {
          yield { type: 'text-delta', index: 0, text: 'Checked' }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        if (text) yield { type: 'text-delta', index: 0, text }
        for (const [index, argumentsDelta] of args.entries()) {
          yield { type: 'tool-call-delta', index: index + 1, id: `c${index}`, name: 'desktop', argumentsDelta }
        }
        yield { type: 'finish', reason: { kind: finish } }
        yield* extra
      },
    },
  })
  return runner.run('test').then(out => ({ out, requests, executions }))
}

test('empty responses and missing tool calls cannot report success', async () => {
  for (const finish of ['stop', 'completed', 'tool-calls']) {
    const { out } = await simulate({ finish, text: finish === 'tool-calls' ? 'pending' : '  ' })
    assert.equal(out.reason, 'error', finish)
    assert.ok(out.error)
  }
})

test('truncation or conflicting finish events discard even a parseable click', async () => {
  for (const scenario of [
    { finish: 'max-tokens' },
    { finish: 'error', extra: [{ type: 'finish', reason: { kind: 'completed' } }] },
    { finish: 'completed', extra: [{ type: 'text-delta', index: 2, text: 'late' }] },
  ]) {
    const { executions, out } = await simulate({ args: [click], ...scenario })
    assert.equal(executions.length, 0)
    assert.equal(out.reason, 'error')
  }
})

test('an invalid call anywhere cancels the turn, with feedback for each call', async () => {
  for (const args of [[click, '{}'], ['{}', click]]) {
    const { executions, out, requests } = await simulate({ args })
    assert.equal(executions.length, 0)
    const tools = requests[1].filter(m => m.role === 'tool')
    assert.deepEqual(tools.map(m => [m.toolCallId, m.isError]), [['c0', true], ['c1', true]])
    assert.equal(out.say, 'Checked')
  }
})

test('a pause stops the next call immediately and retains the first result', async () => {
  const first = { reflection: { pause: true, message: 'human needed' } }
  const { executions, requests, out } = await simulate({ args: [click, click], first })
  assert.equal(executions.length, 1)
  assert.equal(requests.length, 1)
  assert.equal(out.reason, 'paused')
  assert.equal(out.log[0].actions[0].result, 'Clicked')
})

test('a stale screen or interrupted batch requires replanning before the next call', async () => {
  for (const first of [{ stale: true }, { reflection: { batchStopped: true } }, { interrupted: 'wait-timeout' }, { interrupted: 'blocked' }]) {
    const { executions, requests } = await simulate({ args: [click, click], first })
    assert.equal(executions.length, 1)
    const tools = requests[1].filter(m => m.role === 'tool')
    assert.equal(tools.length, 2)
    assert.equal(tools[1].isError, true)
    assert.match(tools[1].content[0].text, /skipped/i)
  }
})

test('storage retry preserves actions, drops obsolete controls and reports partial usage', async () => {
  let saves = 0, frames = 0, clicks = 0
  const requests = []
  const runner = new LiveRunner({
    route: { provider: 'test', model: 'test' },
    attachments: { async saveImages() { return ++saves === 2 ? [] : [`frame-${frames}`] } },
    driver: {
      async activity() { return { idle: 999999 } },
      async snap() { return { jpeg: Buffer.from(`test-${frames}`), items: [{ name: `button-${++frames}`, role: 'button', id: 1, x: 10, y: 10, w: 50, h: 50 }] } },
    },
    engine: { guard: { adoptSnapshot(items) { return this.observation = { id: `obs-${frames}`, items } } }, exclusive: fn => fn(), async runSteps() { return { result: `Clicked-${++clicks}`, notes: [], marks: [] } } },
    llm: { async *stream({ messages }) {
      requests.push(messages)
      if (requests.length <= 2) yield { type: 'tool-call-delta', index: 0, id: `c${requests.length}`, name: 'desktop', argumentsDelta: click }
      else yield { type: 'text-delta', index: 0, text: 'Done' }
      if (requests.length === 1) yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 5 } }
      yield { type: 'finish', reason: { kind: requests.length <= 2 ? 'tool-calls' : 'completed' }, ...(requests.length === 3 ? {usage:{totalTokens:20}} : {}) }
    } },
  })
  const out = await runner.run('preserve-goal')
  assert.equal(out.reason,'done')
  assert.deepEqual([clicks,frames,saves],[2,3,4])
  assert.deepEqual(out.stats,{frames:3,reused:0,requestImages:5,tokens:35,usageRounds:2})
  const text = JSON.stringify(requests[2])
  assert.match(text,/preserve-goal/)
  assert.match(text,/Clicked-1/)
  assert.match(text,/button-3/)
  assert.doesNotMatch(text,/button-[12]/)
})

test('permanent frame failures pause before another model request or desktop action', async () => {
  for (const [fault, message] of [['driver', /驱动/], ['permission', /不允许截图/], ['storage', /无法保存/]]) {
    let asks = 0, inputs = 0, frames = 0, saves = 0
    const runner = new LiveRunner({
      route: { provider: 'test', model: 'test' },
      attachments: { async saveImages() { return ++saves === 1 ? ['first'] : [] } },
      driver: {
        async activity() { return { idle: 99999 } },
        async snap() {
          if (++frames > 1 && fault !== 'storage') throw Error(fault === 'driver' ? 'desktop helper is not running' : 'Access denied')
          return { jpeg: Buffer.from(`mock-${frames}`) }
        },
      },
      engine: { exclusive: fn => fn(), async runSteps() { inputs++; return { result: 'Clicked', notes: [], marks: [] } } },
      llm: { async *stream() {
        asks++
        yield { type: 'tool-call-delta', index: 0, id: 'click1', name: 'desktop', argumentsDelta: click }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } },
    })
    const out = await runner.run('test')
    assert.equal(out.reason, 'paused')
    assert.match(out.error, message)
    assert.equal(out.lastImage, null)
    assert.deepEqual([asks,inputs,frames,saves],[1,1,2,fault === 'storage' ? 3 : 1])
  }
})

test('cancelled numbered capture never requests a second frame', async () => {
  const controller = new AbortController()
  let captures = 0
  const runner = new LiveRunner({
    route: { provider: 'test', model: 'test' }, engine: {},
    driver: { async snap() { captures++; controller.abort(); throw Error('transient') } },
  })
  await assert.rejects(runner.annotatedSnap({signal:controller.signal}), {name:'AbortError'})
  assert.equal(captures, 1)
})

test('first capture permission or storage failure pauses without any model request', async () => {
  for (const storage of [false, true]) {
    let requests = 0, captures = 0
    const runner = new LiveRunner({
      route: {}, engine: {}, llm: { stream() { requests++ } },
      attachments: { async saveImages() { throw Error('disk full') } },
      driver: { async snap() {
        captures++
        if (!storage) throw Error('access denied')
        return { jpeg: Buffer.from('image') }
      } },
    })
    const out = await runner.run('inspect only')
    assert.equal(out.reason, 'paused')
    assert.match(out.error, storage ? /磁盘空间/ : /不允许截图/)
    assert.deepEqual([requests, captures, out.rounds], [0, 1, 0])
  }
})

test('local repeat/each groups expand into flat guarded steps before execution', async () => {
  const args = JSON.stringify({
    steps: [
      {
        action: 'each', effect: 'none', values: ['alpha', 'beta'],
        steps: [
          { action: 'type', text: '{i}:{item}' },
          { action: 'press', text: 'tab' },
        ],
      },
      { action: 'repeat', effect: 'none', times: 2, steps: [{ action: 'press', text: 'down' }] },
    ],
  })
  const { executions, out } = await simulate({ args: [args] })
  assert.equal(out.reason, 'done')
  assert.equal(executions.length, 1)
  assert.deepEqual(executions[0].map(s => [s.action, s.text, s.effect]), [
    ['type', '1:alpha', 'none'],
    ['press', 'tab', 'none'],
    ['type', '2:beta', 'none'],
    ['press', 'tab', 'none'],
    ['press', 'down', 'none'],
    ['press', 'down', 'none'],
  ])
})

test('local group validation rejects unsafe inner actions, nesting and oversized plans', () => {
  assert.equal(actions.includes('repeat'), true)
  assert.equal(actions.includes('each'), true)
  assert.ok(tool.parameters.properties.steps.items.properties.times)
  assert.ok(tool.parameters.properties.steps.items.properties.values)
  assert.equal(tool.parameters.properties.steps.items.properties.steps.maxItems, 6)
  assert.throws(
    () => validate([{ action: 'repeat', effect: 'none', times: 2, steps: [{ action: 'open', text: 'notepad' }] }]),
    /inner step 1 must be one of/,
  )
  assert.throws(
    () => validate([{ action: 'repeat', effect: 'none', times: 1, steps: [{ action: 'repeat', times: 2, steps: [{ action: 'press', text: 'down' }] }] }]),
    /inner step 1 must be one of/,
  )
  assert.throws(
    () => validate([{ action: 'repeat', effect: 'none', times: 20, steps: [{ action: 'press', text: 'down' }, { action: 'press', text: 'up' }] }]),
    /expands to 40 actions; limit is 32/,
  )
  assert.throws(
    () => validate([{ action: 'repeat', effect: 'none', times: 21, steps: [{ action: 'press', text: 'down' }] }]),
    /"times" must be an integer 1–20/,
  )
  assert.throws(
    () => validate([{ action: 'each', effect: 'none', values: [1], steps: [{ action: 'type', text: '{item}' }] }]),
    /"values" must contain 1–20 strings/,
  )
  const inherited = validate([{ action: 'repeat', effect: 'delete', times: 1, steps: [{ action: 'press', text: 'delete' }] }])
  assert.equal(inherited[0].effect, 'delete')
  const overridden = validate([{ action: 'repeat', effect: 'delete', times: 1, steps: [{ action: 'press', text: 'delete', effect: 'none' }] }])
  assert.equal(overridden[0].effect, 'none')
  const blocked = planRound([{
    id: 'grp', index: 0, name: 'desktop',
    args: JSON.stringify({ steps: [{ action: 'repeat', effect: 'none', times: 2, steps: [{ action: 'press', text: 'ctrl+shift+escape' }] }] }),
  }], 1, () => {})
  assert.match(blocked.error, /Blocked system shortcut "ctrl\+shift\+escape"/)
  assert.equal(blocked.calls[0].steps, undefined)
  for (const chord of ['win+r', 'WIN + R', 'meta+r', 'win+l', 'meta+l', 'win+d', 'meta+d', 'control+alt+del']) {
    const alias = planRound([{
      id: 'alias', index: 0, name: 'desktop',
      args: JSON.stringify({ steps: [{ action: 'press', text: chord }] }),
    }], 1, () => {})
    assert.match(alias.error, /Blocked system shortcut/, chord)
    assert.equal(alias.calls[0].steps, undefined, chord)
  }
  const afterOpen = planRound([{
    id: 'grp2', index: 0, name: 'desktop',
    args: JSON.stringify({ steps: [
      { action: 'open', text: 'notepad', effect: 'none' },
      { action: 'repeat', effect: 'none', times: 2, steps: [{ action: 'press', text: 'down' }] },
    ] }),
  }], 1, () => {})
  assert.match(afterOpen.error, /Inspect the new window/)
  assert.equal(afterOpen.calls[0].steps, undefined)
})
