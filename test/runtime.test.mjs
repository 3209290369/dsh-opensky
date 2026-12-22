import test from 'node:test'
import assert from 'node:assert/strict'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner } from '../live.js'
import { desktopQueue, mayRestoreDesktop } from '../runtime/session.js'
import { dispatchRound } from '../live-round.js'

const bounds = { x: -1280, y: -100, width: 1280, height: 1024 }
const fg = { hwnd: '10', pid: 1, title: 'Editor', process: 'Editor', rect: [-1280, -100, 1280, 1024], dpi: 120 }
const good = { role: 'button', name: 'OK', x: '-640', y: '220', w: '48', h: '24' }
const makeRunner = (driver, guard, llm = {}) => new LiveRunner({
  route: { model: 'test', provider: 'local' }, llm,
  engine: { guard, exclusive: f => f() }, driver,
  attachments: { async saveImages() { return ['mock'] } },
})

test('numbered, plain and polling paths reject the same bad UIA rows and redact sensitive labels', async () => {
  const rows = [
    { ...good, x: ' ' }, { ...good, y: null }, { ...good, w: [] }, { ...good, h: -1 },
    { ...good, x: -24 }, good, { ...good, name: 'hidden', isPassword: true, automationId: 'secret' },
  ]
  const driver = { foreground: async () => fg, uia: async () => rows }
  const g = new Guard({ driver, bounds })
  const numbered = g.adoptSnapshot(rows, fg)
  const plain = await g.refreshItems({ force: true })
  const poll = await g.scanItems()
  for (const { items } of [numbered, plain, poll]) {
    assert.equal(items.length, 2)
    assert.deepEqual([items[0].x, items[0].y], [519, 325])
    assert.doesNotMatch(JSON.stringify(items), /hidden|secret/)
  }
  assert.equal(g.observation, plain)
  assert.notEqual(plain.id, numbered.id)
})

test('the policy hit test and physical move agree at the last pixel of a negative-origin monitor', async () => {
  const points = []
  const driver = {
    foreground: async () => fg,
    async windowAt(x, y) { points.push([x, y]); return { hwnd: fg.hwnd } },
    async move(x, y) { points.push([x, y]) },
  }
  const guard = new Guard({ driver, bounds })
  const engine = new Engine({ driver, guard })
  const step = { action: 'move', x: 1000, y: 1000, effect: 'none' }
  await guard.verifyObservation(guard.adoptSnapshot([], fg), { step })
  await engine.perform(step)
  assert.deepEqual(points, [[-1, 923], [-1, 923]])
  assert.deepEqual(guard.regionPx({ action: 'copy_region', x: 0, y: 0, w: 1000, h: 1000 }),
    { x: 0, y: 0, w: 1280, h: 1024 })
})

test('a fallback UIA scan cannot bind a different foreground to a screenshot', async () => {
  const driver = {
    snap: async () => ({ jpeg: Buffer.from('A'), foreground: fg }),
    foreground: async () => ({ ...fg, hwnd: '20' }), uia: async () => [good],
  }
  const guard = new Guard({ driver, bounds })
  guard.adoptSnapshot([good], fg)
  const frame = await makeRunner(driver, guard).annotatedSnap()
  assert.equal(frame.obsId, null)
  assert.equal(frame.controls, '')
  assert.equal(guard.observation, null)
  assert.equal(guard.numbered, null)
})

test('a fresh frame with omitted foreground never inherits the previous window', async () => {
  let n = 0
  const driver = {
    snap: async () => ({ jpeg: Buffer.from('frame'), items: [], foreground: ++n === 1 ? fg : undefined }),
    foreground: async () => ({ ...fg, hwnd: '21' }),
  }
  const guard = new Guard({ driver, bounds })
  const runner = makeRunner(driver, guard)
  await runner.annotatedSnap()
  await runner.annotatedSnap()
  assert.equal(guard.observation.window, '21')
})

test('the observation can expire while a foreground RPC is blocked', async () => {
  let now = 25
  const driver = { foreground: async () => { now += 70000; return fg } }
  const g = new Guard({ driver, bounds, now: () => now })
  await assert.rejects(g.verifyObservation(g.adoptSnapshot([], fg)), /expired/)
})

test('cancelled waiters return immediately, never execute and never release another desktop owner', { timeout: 1500 }, async () => {
  const queue = desktopQueue()
  let release
  const visits = []
  const current = queue(async () => { visits.push(1); await new Promise(resolve => { release = resolve }) })
  const ctrl = new AbortController()
  const waiting = queue(() => visits.push(2), ctrl.signal)
  const next = queue(() => visits.push(3))
  ctrl.abort()
  assert.equal(await waiting, false)
  assert.deepEqual(visits, [1])
  release()
  await Promise.all([current, next])
  assert.deepEqual(visits, [1, 3])
})

test('HUD interruption returns even when the model ignores abort; late output cannot dispatch', { timeout: 1500 }, async () => {
  const stop = new AbortController()
  const cancels = []
  let resume
  const driver = {
    snap: async () => ({ jpeg: Buffer.from('A') }),
    cancelPending: reason => cancels.push(reason),
  }
  const llm = { async *stream() {
    setImmediate(() => stop.abort(Error('HUD stop')))
    await new Promise(resolve => { resume = resolve })
    yield { type: 'tool-call-delta', index: 0, name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":8,"y":8,"effect":"none"}]}' }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  } }
  const runner = makeRunner(driver, null, llm)
  let actions = 0
  runner.engine.runSteps = async () => { actions++ }
  const out = await runner.run('test', { externalStop: stop.signal })
  assert.equal(out.reason, 'HUD stop')
  resume()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(actions, 0)
  assert.deepEqual(cancels, ['HUD stop'])
})

test('takeover and timeout never pull focus back to the previous window', () => {
  const signal = new AbortController().signal
  for (const reason of ['Paused · You took control', 'paused', 'timeout', 'cancelled']) {
    assert.equal(mayRestoreDesktop({ reason }, null, signal), false)
  }
  assert.equal(mayRestoreDesktop({ reason: 'done' }, {}, signal), false)
  assert.equal(mayRestoreDesktop({ reason: 'done' }, null, signal), true)
})

test('an error halfway through a turn preserves earlier receipts and skips later calls', async () => {
  let sent = 0
  const session = { check() {}, signal: new AbortController().signal }
  const { results, failure } = await dispatchRound({ calls: [{}, {}, {}] }, session, async () => {
    if (++sent === 2) throw Error('driver disconnected')
    return { res: { result: 'submitted once' } }
  })
  assert.equal(sent, 2)
  assert.equal(failure, 'driver disconnected')
  assert.equal(results[0].out.res.result, 'submitted once')
  assert.match(results[2].skipped, /Skipped/)
})

test('image budget retains the full grid after read-only rounds and keeps a zoom alongside it', () => {
  const runner = makeRunner({}, null)
  runner.keepImages = 1
  runner.lastSnap = { ref: 'current' }
  runner.currentObsId = 'obs_current'
  runner.latestZoom = 'crop'
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'goal' }] },
    { role: 'tool', content: [{ type: 'text', text: 'old' }, { type: 'image', attachment: 'old' }] },
    { role: 'tool', content: [{ type: 'text', text: 'zoom' }, { type: 'image', attachment: 'crop' }] },
  ]
  runner.pruneOldImages(messages)
  assert.deepEqual(messages.flatMap(m => m.content.filter(b => b.type === 'image').map(b => b.attachment)), ['crop', 'current'])
  assert.match(messages.at(-1).content.at(-2).text, /obs_current/)
  runner.invalidateSnapForFailure()
  runner.pruneOldImages(messages)
  assert.equal(messages.flatMap(m => m.content).some(b => b.type === 'image'), false)
})

test('reused screenshots appear only once; metadata stays paired with tool calls', () => {
  const runner = makeRunner({}, null)
  runner.lastSnap = { ref: 'same' }
  const messages = ['a', 'b'].map(id => ({
    role: 'tool', toolCallId: id, content: [{ type: 'text', text: id }, { type: 'image', attachment: 'same' }],
  }))
  runner.pruneOldImages(messages)
  assert.deepEqual(messages.map(m => m.content.length), [1, 2])
  assert.deepEqual(messages.map(m => [m.toolCallId, m.content[0].text]), [['a', 'a'], ['b', 'b']])
})

test('settling checks the requested monitor until two samples match and stops during a configured delay', async () => {
  const samples = ['one', 'two', 'two']
  const runner = makeRunner({
    async settleSample(monitor) { assert.equal(monitor, '2'); return samples.shift() },
    async snap() { throw Error('unexpected JPEG') },
  }, null)
  runner.monitor = '2'
  await runner.waitScreenSettled()
  assert.equal(samples.length, 0)
  runner.liveSettleMs = 1900
  const c = new AbortController()
  const wait = runner.waitScreenSettled({ signal: c.signal })
  c.abort()
  await assert.rejects(wait, { name: 'AbortError' })
})
