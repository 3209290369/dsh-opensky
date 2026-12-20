import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LiveRunner } from '../live.js'
import { WindowsDriver } from '../driver.js'
import { WorkflowRecorder, workflow } from '../workflows.js'

const ROUTE = { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }

function fakeAttachments() {
  let n = 0
  return {
    async saveImages(list) {
      return list.map(() => ({ attachmentId: `att-${++n}`, mediaType: 'image/jpeg' }))
    },
  }
}

test('live snapshot clears fullItems when the new screen has zero controls', async () => {
  const reqs = []
  const responses = [
    {
      jpeg: Buffer.from('one'),
      items: [{ id: 1, name: 'A', role: 'button', x: 10, y: 20, w: 30, h: 40, invoke: false }],
      visualHash: 'h1', itemsSig: 's1',
      capture: { x: 0, y: 0, w: 100, h: 100, mode: 'full' },
      foreground: { hwnd: '1', title: 'T', rect: [0, 0, 100, 100] },
    },
    {
      jpeg: Buffer.from('two'),
      items: [],
      visualHash: 'h2', itemsSig: 's2',
      capture: { x: 0, y: 0, w: 100, h: 100, mode: 'full' },
      foreground: { hwnd: '1', title: 'T', rect: [0, 0, 100, 100] },
    },
    {
      jpeg: Buffer.from('three'),
      items: [],
      visualHash: 'h3', itemsSig: 's3',
      capture: { x: 0, y: 0, w: 100, h: 100, mode: 'full' },
      foreground: { hwnd: '1', title: 'T', rect: [0, 0, 100, 100] },
    },
  ]
  const driver = {
    async snap(req) {
      reqs.push(req)
      return responses[reqs.length - 1]
    },
    async activity() { return { idle: 999999 } },
  }
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(),
    engine: { guard: null }, driver,
  })
  await runner.annotatedSnap()
  assert.equal(runner.lastSnap.fullItems.length, 1)
  await runner.annotatedSnap()
  assert.equal(runner.lastSnap.fullItems.length, 0, 'empty items must replace previous fullItems')
  await runner.annotatedSnap()
  assert.equal(reqs[2].prevItems, undefined, 'stale items must not be sent after an empty snapshot')
})

test('live fallback to a plain snapshot uses refreshed guard items instead of stale previous items', async () => {
  const reqs = []
  let numbered = 0
  const baseCapture = { x: 0, y: 0, w: 100, h: 100, mode: 'full' }
  const driver = {
    async snap(req) {
      reqs.push(req)
      if (req.numbers) {
        numbered++
        if (numbered === 1) {
          return {
            jpeg: Buffer.from('one'),
            items: [{ id: 1, name: 'Old', role: 'button', x: 10, y: 20, w: 30, h: 40 }],
            visualHash: 'h1', pixelHash: 'p1', itemsSig: 's1',
            capture: baseCapture,
            foreground: { hwnd: '1', title: 'T', rect: [0, 0, 100, 100] },
          }
        }
        if (numbered === 2) throw Error('numbered snap failed')
        return {
          jpeg: Buffer.from('three'),
          items: [{ id: 43, name: 'Next', role: 'button', x: 15, y: 25, w: 30, h: 40 }],
          visualHash: 'h3', pixelHash: 'p3', itemsSig: 's3',
          capture: baseCapture,
          foreground: { hwnd: '1', title: 'T', rect: [0, 0, 100, 100] },
        }
      }
      return {
        jpeg: Buffer.from('plain'),
        capture: baseCapture,
        foreground: { hwnd: '1', title: 'T', rect: [0, 0, 100, 100] },
      }
    },
    async activity() { return { idle: 999999 } },
  }
  const guard = {
    bounds: null,
    observation: null,
    setSurface() {},
    adoptSnapshot(items) { return { id: 'obs-adopt', items } },
    attachSnapshot() {},
    async refreshItems() {
      return { id: 'obs-fresh', items: [{ id: 42, name: 'Fresh', role: 'button', x: 5, y: 6, w: 20, h: 20 }] }
    },
  }
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(),
    engine: { guard }, driver,
  })
  await runner.annotatedSnap()
  assert.deepEqual(runner.lastSnap.fullItems.map((it) => it.id), [1])

  await runner.annotatedSnap()
  assert.equal(reqs[1].numbers, true)
  assert.equal(reqs[2].numbers, undefined, 'fallback request must be a plain snapshot')
  assert.deepEqual(runner.lastSnap.fullItems.map((it) => it.id), [42])
  assert.deepEqual(runner.lastSnap.items.map((it) => it.id), [42])

  await runner.annotatedSnap()
  assert.deepEqual((reqs[3].prevItems || []).map((it) => it.id), [42], 'next numbered snapshot must carry the refreshed ids')
})

function eventChild() {
  const child = new EventEmitter()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killed = 0
  child.kill = () => { child.killed++ }
  return child
}

test('WindowsDriver start handles spawn error without leaking or crashing', async () => {
  const child = eventChild()
  const d = new WindowsDriver({
    dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')),
    spawnImpl: () => {
      queueMicrotask(() => child.emit('error', Error('spawn FAIL')))
      return child
    },
  })
  await assert.rejects(() => d.start(), /spawn FAIL/)
  assert.equal(d.cancelled, true)
  assert.equal(d.child, null)
  assert.equal(d.pending.size, 0)
  assert.equal(child.killed, 1)
})

test('WindowsDriver start stops the child when the info handshake fails', async () => {
  const child = eventChild()
  const d = new WindowsDriver({
    dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')),
    spawnImpl: () => child,
  })
  const realCall = d.call.bind(d)
  d.call = async (action, args, timeoutMs) => {
    if (action === 'info') throw Error('info handshake failed')
    return realCall(action, args, timeoutMs)
  }
  await assert.rejects(() => d.start(), /info handshake failed/)
  assert.equal(d.cancelled, true)
  assert.equal(d.child, null)
  assert.equal(d.pending.size, 0)
  assert.equal(child.killed, 1)
})

test('WindowsDriver async stdin error rejects the in-flight RPC and kills the host', async () => {
  const child = eventChild()
  const d = new WindowsDriver({
    dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')),
    spawnImpl: () => child,
  })
  const realCall = d.call.bind(d)
  d.call = async (action, args, timeoutMs) => {
    if (action === 'info') return { screen: { left: 0, top: 0, width: 100, height: 100 } }
    return realCall(action, args, timeoutMs)
  }
  await d.start()
  const p = d.call('invoke', {}, 5000)
  assert.equal(d.pending.size, 1)
  child.stdin.emit('error', Error('EPIPE'))
  await assert.rejects(p, /stdin error: EPIPE/)
  assert.equal(d.cancelled, true)
  assert.equal(d.child, null)
  assert.equal(d.pending.size, 0)
  assert.equal(child.killed, 1)
})

test('WindowsDriver stop rejects in-flight RPCs before a detached child exits', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  d.child = fakeChild()
  const p = d.call('invoke', {}, 5000)
  assert.equal(d.pending.size, 1)
  d.stop()
  await assert.rejects(p, /desktop helper stopped/)
  assert.equal(d.pending.size, 0)
  assert.equal(d.child, null)
  assert.equal(d.cancelled, true, 'direct stop must let ensureDriver cold-start a fresh helper')
})

function fakeChild({ throwWrite = false } = {}) {
  const state = { killed: 0, ended: 0 }
  return {
    state,
    stdin: {
      on() {},
      write() { if (throwWrite) throw new Error('EPIPE') },
      end() { state.ended++ },
    },
    stdout: {},
    stderr: { on() {} },
    on() {},
    kill() { state.killed++ },
  }
}

test('WindowsDriver write failure clears pending, cancels host and rejects', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  const child = fakeChild({ throwWrite: true })
  d.child = child
  await assert.rejects(() => d.call('invoke', {}, 5000), /write failed \(invoke\)/)
  assert.equal(d.cancelled, true)
  assert.equal(d.pending.size, 0)
  assert.equal(child.state.killed, 1)
})

test('WindowsDriver RPC timeout kills the helper and marks it for restart', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  const child = fakeChild()
  d.child = child
  await assert.rejects(() => d.call('invoke', {}, 20), /timed out: invoke/)
  assert.equal(d.cancelled, true)
  assert.equal(d.pending.size, 0)
  assert.equal(child.state.killed, 1)
})

test('cancelPending marks a host with an in-flight RPC for restart', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  d.child = fakeChild()
  const p = d.call('invoke', {}, 5000)
  assert.equal(d.pending.size, 1)
  d.cancelPending('Paused')
  await assert.rejects(p, /Paused/)
  assert.equal(d.cancelled, true)
  assert.equal(d.pending.size, 0)
})

test('WorkflowRecorder skips typing when focus is a sensitive field', () => {
  const r = new WorkflowRecorder({ goal: 't' })
  r.addCall({
    trace: [{ action: 'type', step: { action: 'type', text: 'secret' }, item: null }],
    beforeObs: { title: 'Login', focus: { field: { name: '密码', role: 'Edit', sensitive: true, isPassword: true } } },
    afterObs: { title: 'Login' },
  })
  assert.equal(r.steps.length, 0)
})

test('workflow replay wait honors seconds and stops promptly on abort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-wf-wait-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    slow: {
      version: 2, name: 'slow', draft: false, goal: 'wait',
      steps: [{ action: 'wait', seconds: 15 }, { action: 'press', text: 'enter' }],
      fields: [],
    },
  }), 'utf8')
  const ac = new AbortController()
  let ranAfterWait = false
  const started = Date.now()
  const running = workflow('run workflow slow', {
    directory: dir,
    guard: {},
    signal: ac.signal,
    runStep: async () => { ranAfterWait = true; return { result: 'ok', notes: [] } },
  })
  await delay(80)
  ac.abort(Error('Paused by user'))
  await assert.rejects(() => running, /Paused by user/)
  assert.equal(ranAfterWait, false, 'steps after an aborted wait must not run')
  assert.ok(Date.now() - started < 1500, 'abort must interrupt a 15s workflow wait immediately')
})

test('workflow replay accepts named "with key=value" inputs for multiple variables', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-wf-inputs-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    greet: {
      version: 2, name: 'greet', draft: false, goal: 'fill two fields',
      steps: [
        { action: 'type', text: 'old-one', field: 'first' },
        { action: 'type', text: 'old-two', field: 'second' },
      ],
      fields: ['first', 'second'],
    },
  }), 'utf8')
  const typed = []
  const out = await workflow('run workflow greet with first=张三, second=hello, world', {
    directory: dir,
    guard: {},
    runStep: async (step) => { if (step.action === 'type') typed.push(step.text); return { result: 'ok', notes: [] } },
  })
  assert.deepEqual(typed, ['张三', 'hello, world'])
  assert.match(out, /Workflow complete/)
})