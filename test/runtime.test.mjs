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
    assert.deepEqual([items[0].x, items[0].y], [519, 324])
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

test('a settled lightweight screen sample is offered to the next snapshot exactly once', async () => {
  const requests = []
  const sampleArgs = []
  const driver = {
    async settleSample(monitor, crop) { sampleArgs.push([monitor, crop]); return 'stable' },
    async snap(req) { requests.push(req); return { jpeg: Buffer.from('frame'), items: [] } },
  }
  const runner = makeRunner(driver, null)
  runner.liveSettleMs = 1
  await runner.waitScreenSettled()
  assert.deepEqual(sampleArgs[0], ['auto', 'auto'], 'settling samples the same auto crop the snapshot requests')
  await runner.captureFrame()
  await runner.captureFrame()
  assert.equal(requests[0].reuseSample, true)
  assert.equal(requests[1].reuseSample, undefined)
  runner._settleSampleReuse = true
  await runner.waitScreenSettled({ skip: true })
  await runner.captureFrame()
  assert.equal(requests[2].reuseSample, undefined)
})

import { WindowsDriver } from '../driver.js'

function focusDriver({ windows = ['20'], active = fg, status = 'activated', targetPid = 2 } = {}) {
  const calls = []
  const target = { hwnd: '20', pid: targetPid }
  const d = Object.create(WindowsDriver.prototype)
  d.openProgram = async () => assert.fail('existing windows must not be launched again')
  d.window = async () => target
  d.call = async (method, args) => {
    calls.push(method)
    if (method === 'appwindows') return { handles: windows, foreground: active }
    assert.equal(method, 'focusapp')
    assert.equal(args.source, fg.hwnd)
    assert.equal(args.sourcePid, fg.pid)
    if (status === 'activated') active = target
    return status
  }
  return { d, calls, target }
}

test('resume uses the original process, verifies focus and never launches another Notepad', async () => {
  const {d,calls,target} = focusDriver({ windows: ['20','30'] })
  d.lastEditor = target
  assert.equal(await d.openVerified('resume notepad',fg),target)
  assert.deepEqual(calls,['appwindows','appwindows','focusapp','appwindows'])
  for (const options of [{windows: []}, {targetPid: 99}]) {
    const next = focusDriver(options)
    next.d.lastEditor = target
    await assert.rejects(next.d.openVerified('resume notepad',fg))
    assert.ok(!next.calls.includes('focusapp'))
  }
})

test('window activation stops on changed foreground, lost process or cancellation', async () => {
  for (const status of ['changed','lost']) {
    const {d,calls} = focusDriver({ status })
    await assert.rejects(d.openVerified('calculator',fg), /StaleObservation/)
    assert.equal(calls.filter(c => c === 'focusapp').length,1)
  }
  const {d,calls} = focusDriver()
  let checks=0
  await assert.rejects(d.openVerified('calculator',fg,()=>{if (++checks === 4) throw Error('cancelled')}), /cancelled/)
  assert.ok(!calls.includes('focusapp'))
})
test('equal JPEG bytes share storage but never share an observation or inherit a monitor', async () => {
  let saves = 0, count = 0
  const jpeg = Buffer.from('same')
  const driver = { snap: async () => ++count === 1
    ? { jpeg, items: [good], foreground: fg, monitor: { index: 2 } }
    : { jpeg, items: [], foreground: { ...fg, hwnd: '91' } } }
  const guard = new Guard({ driver, bounds })
  const runner = makeRunner(driver, guard)
  runner.attachments.saveImages = async () => [`frame-${++saves}`]
  const a = await runner.annotatedSnap(), b = await runner.annotatedSnap()
  assert.equal(a.ref, b.ref)
  assert.notEqual(a.obsId, b.obsId)
  assert.equal(guard.observation.window, '91')
  assert.deepEqual(guard.observation.items, [])
  assert.equal(b.monitor, null)
  jpeg[0]++
  assert.notEqual((await runner.annotatedSnap()).ref, a.ref)
  runner.invalidateSnapForFailure()
  await runner.annotatedSnap()
  assert.equal(saves, 3)
})

test('switching to Calculator remembers the actual Notepad left after Ctrl+N', async () => {
  const { d } = focusDriver()
  d.lastEditor = { hwnd: '99', pid: 17 }
  const editor = { ...fg, process: 'Notepad', exe: 'Notepad.EXE' }
  await d.openVerified('calculator', editor)
  assert.deepEqual(d.lastEditor, { hwnd: fg.hwnd, pid: fg.pid })
  const other = focusDriver()
  await other.d.openVerified('calculator', { ...editor, exe: 'Other.exe' })
  assert.equal(other.d.lastEditor, undefined)
})

test('old Notepad foreground is not proof of a new document', async () => {
  const ambiguous = focusDriver({ windows: [fg.hwnd, '33'] })
  const single = focusDriver({ windows: [fg.hwnd] })
  let launches = 0
  ambiguous.d.openProgram = single.d.openProgram = async () => { launches++ }
  const [, result] = await Promise.all([
    assert.rejects(ambiguous.d.openVerified('notepad', fg), /Multiple Notepad/),
    single.d.openVerified('notepad', fg),
  ])
  assert.equal(result.existingEditor, true)
  assert.equal(ambiguous.d.lastEditor, undefined)
  assert.equal(launches, 2)
})

test('get_state detects a window move during its scan and stops the remaining batch', async () => {
  let scans = 0, presses = 0
  const driver = { foreground: async () => fg, focus: async () => null, press: async () => { presses++ } }
  const guard = new Guard({ driver, bounds })
  const obs = guard.adoptSnapshot([], fg)
  guard.scanItems = async () => ({ items: [], app: ++scans === 1 ? fg : { ...fg, rect: [5, 10, 900, 600] } })
  const engine = new Engine({ driver, guard })
  assert.equal((await guard.stateInfo()).needsFrame, false)
  const out = await engine.runSteps([{ action: 'get_state', effect: 'none' }, { action: 'press', text: 'enter', effect: 'none' }], { requireObservation: true, observationId: obs.id, verify: false })
  assert.equal(out.stale, true)
  assert.equal(presses, 0)
  assert.match(out.notes.join(' '), /1 remaining/)
})

test('stable wait needs consecutive valid samples on one monitor and resets on capture failure', async () => {
  const guard = { surfaceMeta: { monitor: { index: 2 } } }
  const seen = []
  const driver = {
    async settleSample(monitor) {
      seen.push(monitor)
      if (seen.length === 1) guard.surfaceMeta.monitor.index = 3
      if (seen.length === 3) throw Error('sample lost')
      return 'a'
    },
    async snap({ monitor }) {
      seen.push(`jpeg-${monitor}`)
      if (seen.length === 5) throw Error('capture failed')
      return { jpeg: Buffer.from('a') }
    },
  }
  const out = await new Engine({ driver, guard }).waitFor({ expect: { stable: true }, intervalMs: 50, timeoutMs: 2000 }, () => {})
  assert.ok(out.ok)
  assert.deepEqual(seen, ['2', '3', '3', 'jpeg-3', 'jpeg-3', 'jpeg-3', 'jpeg-3'])
})

test('stable wait honors cancellation while sampling without issuing a fallback capture', async () => {
  let cancelled = false, reads = 0
  const driver = {
    async settleSample() { cancelled = true; throw Error('interrupted') },
    async snap() { reads++ },
  }
  await assert.rejects(new Engine({ driver, guard: {} }).waitFor({ expect: { stable: true } }, () => {
    if (cancelled) throw Error('cancelled')
  }), /cancelled/)
  assert.equal(reads, 0)
})

test('lost change mark uses the exact region and ignores empty or unrelated frames', async () => {
  let reads = 0
  const driver = {
    async markScreen() { return { left: 0, top: 0, width: 1000, height: 1000 } },
    async diffMark() { return undefined },
    async snap({ rect }) {
      assert.deepEqual(rect, { x: 100, y: 200, width: 300, height: 300 })
      reads++
      return {
        capture: { x: reads === 3 ? 0 : rect.x, y: rect.y, w: rect.width, h: rect.height },
        jpeg: Buffer.from(['', 'A', '', 'B', 'A', 'C'][reads]),
      }
    },
  }
  const guard = new Guard({driver, bounds: {x:0,y:0,width:1000,height:1000}})
  const out = await new Engine({ driver, guard }).waitFor({ expect: { change: true }, x: 100, y: 200, w: 300, h: 300, intervalMs: 50, timeoutMs: 900 }, () => {})
  assert.ok(out.ok)
  assert.equal(reads, 5)
})

import { RoundHistory } from '../runtime/memory.js'

test('history counts long tool arguments, keeps complete pairs and clears failed frame identity', () => {
  const history = new RoundHistory({ memoryMaxChars: 5000 }, () => {})
  const memory = history.createMemory('never submit', { fg, obsId: 'obs_previous' })
  memory.baseUserText = 'Goal: never submit'
  memory.initialMessage = { role: 'user' }
  memory.systemMessage = { role: 'system', content: [] }
  for (const round of [1, 2]) {
    const id = `call-${round}`
    history.recordMemoryRound(memory, {
      round, results: [{ block: { steps: [{action:'type',text:'x'.repeat(3000)}] }, out: round === 1
        ? { readOnly: true, res: {result: 'Inspected'} }
        : { snapError: Error('lost'), res: {result: 'Typed'} } }],
      groupMessages: [
        { role: 'assistant', content: [{ type: 'tool-call', id, arguments: JSON.stringify({text: 'x'.repeat(3000)}) }] },
        { role: 'tool', toolCallId: id, content: [{type:'text',text:'Done'}] },
      ],
    })
  }
  const messages = []
  history.prepareMemoryMessages(messages, memory, 3)
  assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'assistant', 'tool'])
  assert.equal(messages[2].content[0].id, messages[3].toolCallId)
  assert.equal(messages[3].toolCallId, 'call-2')
  assert.match(messages[1].content[0].text, /never submit/)
  assert.doesNotMatch(memory.summary, /obs_previous|Editor|xxxx/)
})

test('memory budget trimming drops unselected rounds from the working window permanently', () => {
  const history = new RoundHistory({ workingMemoryRounds: 4, memorySummaryEvery: 3, memoryMaxChars: 1500 }, () => {})
  const memory = history.createMemory('Goal', { fg })
  memory.baseUserText = 'Goal'
  memory.systemMessage = { role: 'system', content: [] }
  memory.initialMessage = { role: 'user', content: [] }
  for (let round = 1; round <= 4; round++) {
    history.recordMemoryRound(memory, {
      round,
      groupMessages: [
        { role: 'assistant', content: [{ type: 'text', text: `round-${round}-` + 'x'.repeat(700) }] },
        { role: 'tool', toolCallId: `call-${round}`, content: [{ type: 'text', text: `result-${round}` }] },
      ],
    })
  }
  const messages = []
  history.prepareMemoryMessages(messages, memory, 5)
  const kept = memory.groups.map((g) => g.round)
  assert.ok(kept.length >= 1 && kept.length < 4, `budget trimming should shrink the working window (got ${kept.length})`)
  assert.deepEqual(
    messages.filter((m) => m.role === 'assistant').map((m) => m.content[0].text.match(/^round-(\d+)-/)?.[1]),
    kept.map(String),
  )
  const dropped = [1, 2, 3, 4].filter((r) => !kept.includes(r))
  assert.ok(dropped.length > 0)

  history.recordMemoryRound(memory, {
    round: 5,
    groupMessages: [{ role: 'assistant', content: [{ type: 'text', text: 'round-5-' + 'y'.repeat(100) }] }],
  })
  messages.length = 0
  history.prepareMemoryMessages(messages, memory, 6)
  const roundsAfter = memory.groups.map((g) => g.round)
  assert.ok(roundsAfter.every((r) => !dropped.includes(r)), `dropped rounds resurfaced: ${roundsAfter}`)
  const renderedTexts = messages.filter((m) => m.role === 'assistant').map((m) => m.content[0].text)
  for (const r of dropped) {
    assert.ok(!renderedTexts.some((t) => t.startsWith(`round-${r}-`)), `round ${r} must not be rendered again`)
  }
})


test('memory budget trimming does not resurrect the initial screenshot after groups are pruned', () => {
  const history = new RoundHistory({ workingMemoryRounds: 4, memorySummaryEvery: 99, memoryMaxChars: 4000 }, () => {})
  const memory = history.createMemory('Goal', { fg, ref: 'img_initial' })
  memory.baseUserText = 'Goal'
  memory.systemMessage = { role: 'system', content: [] }
  memory.initialMessage = { role: 'user', content: [] }
  for (let round = 1; round <= 4; round++) {
    const heavy = round <= 2
    // The two oldest rounds carry huge tool arguments (counted toward the
    // budget but clipped out of the summary); the two newest are tiny.
    history.recordMemoryRound(memory, {
      round,
      groupMessages: [
        { role: 'assistant', content: [heavy
          ? { type: 'tool-call', id: `call-${round}`, name: 'desktop', arguments: 'x'.repeat(4050) }
          : { type: 'text', text: `round-${round}-` + 'x'.repeat(40) }] },
        { role: 'tool', toolCallId: `call-${round}`, content: [{ type: 'text', text: `result-${round}` }] },
      ],
    })
  }
  const messages = []
  history.prepareMemoryMessages(messages, memory, 5)
  assert.equal(memory.groups.length, 2, 'budget trimming should keep only the two small rounds')
  assert.equal(memory.initialOmitted, true)
  assert.equal(messages[1].content.some((b) => b.type === 'image'), false, 'initial screenshot omitted once the working window shrinks')
  history.recordMemoryRound(memory, {
    round: 5,
    groupMessages: [{ role: 'assistant', content: [{ type: 'text', text: 'round-5-' + 'y'.repeat(40) }] }],
  })
  messages.length = 0
  history.prepareMemoryMessages(messages, memory, 6)
  assert.equal(messages[1].content.some((b) => b.type === 'image'), false, 'initial screenshot must not return after budget trimming')
  assert.equal(memory.initialMessage.content.some((b) => b.type === 'image'), false)
})

test('omitting the initial screenshot drops its stale controls and shortcut hints from the initial message', () => {
  const history = new RoundHistory({ workingMemoryRounds: 2, memorySummaryEvery: 99 }, () => {})
  const memory = history.createMemory('do it', { fg, ref: 'img_initial' })
  memory.baseUserText = 'Goal: do it\n\nNamed controls: stale first controls\n\nApp shortcuts: stale first keys'
  memory.goalText = 'Goal: do it'
  memory.systemMessage = { role: 'system', content: [] }
  memory.initialMessage = { role: 'user', content: [] }
  for (let round = 1; round <= 2; round++) {
    history.recordMemoryRound(memory, {
      round,
      groupMessages: [{ role: 'assistant', content: [{ type: 'text', text: `round-${round}` }] }],
    })
  }
  const messages = []
  history.prepareMemoryMessages(messages, memory, 3)
  assert.equal(memory.initialOmitted, true)
  assert.equal(messages[1].content[0].text, 'Goal: do it')
  assert.doesNotMatch(messages[1].content[0].text, /stale first controls|stale first keys/)
})

test('memory summary footer reflects the working window after the summary triggers another trim', () => {
  const history = new RoundHistory({ workingMemoryRounds: 4, memorySummaryEvery: 2, memoryMaxChars: 2600 }, () => {})
  const memory = history.createMemory('Goal', { fg, ref: 'img_initial' })
  memory.baseUserText = 'Goal'
  memory.systemMessage = { role: 'system', content: [] }
  memory.initialMessage = { role: 'user', content: [] }
  for (let round = 1; round <= 2; round++) {
    history.recordMemoryRound(memory, {
      round,
      groupMessages: [
        { role: 'assistant', content: [{ type: 'text', text: `round-${round}-` + 'x'.repeat(260) }] },
        { role: 'tool', toolCallId: `call-${round}`, content: [{ type: 'text', text: `result-${round}` }] },
      ],
    })
  }
  const messages = []
  history.prepareMemoryMessages(messages, memory, 3)
  assert.equal(memory.groups.length, 1, 'the summary itself should push the context over budget and trim one round')
  assert.match(memory.summary, /Last 1 round\(s\) stay verbatim/)
  assert.doesNotMatch(memory.summary, /Last 2 round\(s\) stay verbatim/)
})


test('get_state verifies the combined scan and rejects cross-window focus', async () => {
  let current = fg, owner = fg.hwnd, calls = 0
  const driver = {
    async state() {
      calls++
      return { foreground: fg, focus: { hwnd: owner, field: { role: 'edit', name: 'Local editor' } }, items: [] }
    },
    async foreground() { calls++; return current },
  }
  const guard = new Guard({ driver, bounds })
  const obs = guard.adoptSnapshot([], fg)
  const good = await guard.stateInfo({ cdpWindow: { ...fg, pid: 99 }, cdpFocus: { label: 'Foreign browser', editable: true } })
  assert.equal(calls, 2)
  assert.equal(good.needsFrame, false)
  assert.match(good.text, /Local editor/)
  assert.doesNotMatch(good.text, /Foreign browser/)
  for (const change of [{ pid: 2 }, { title: 'Other' }, { dpi: 96 }, { className: 'Dialog' }, { rect: [0,0,10,10] }, null]) {
    current = change ? { ...fg, ...change } : null
    const result = await guard.stateInfo()
    assert.equal(result.needsFrame, true)
    assert.doesNotMatch(result.text, /Local editor/)
  }
  current = fg
  owner = '1234'
  assert.equal((await guard.stateInfo()).needsFrame, true)
  assert.equal(guard.observation.id, obs.id)
})

test('native verified state takes one call and never replaces a failed verification with a later read', async () => {
  let reads = 0, verifiedForeground = fg
  const driver = {
    async state(options) {
      reads++
      return { foreground: fg, items: [], focus: { hwnd: fg.hwnd },
        ...(options.verifyForeground ? { verifiedForeground } : {}) }
    },
    async foreground() { reads++; return fg },
  }
  const guard = new Guard({ driver, bounds })
  guard.adoptSnapshot([], fg)
  assert.equal((await guard.stateInfo()).needsFrame, false)
  verifiedForeground = null
  assert.equal((await guard.stateInfo()).needsFrame, true)
  assert.equal(reads, 2)
})
