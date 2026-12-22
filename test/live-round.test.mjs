import test from 'node:test'
import assert from 'node:assert/strict'
import { LiveRunner } from '../live.js'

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
