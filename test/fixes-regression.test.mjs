import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, writeFileSync, existsSync, unlinkSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LiveRunner, compactStepLabel } from '../live.js'
import { WindowsDriver } from '../driver.js'
import { BrowserCDP } from '../browser-cdp.js'
import { Guard } from '../guard.js'
import { isSensitiveControl, safeControlName } from '../policy.js'
import { Engine } from '../engine.js'
import { WorkflowRecorder, workflow, saveWorkflowDraft, acquireWorkflowLock } from '../workflows.js'
import { validate } from '../commands.js'
import { sseData, ResponsesClient } from '../fast-client.js'
import { stepLabel } from '../index.js'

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

test('live formatControls redacts sensitive control names even without host isPassword flags', () => {
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard: null }, driver: {} })
  const byLabel = runner.formatControls([
    { id: 1, name: '请输入密码', role: 'edit', x: 100, y: 100, w: 200, h: 30, focused: true },
  ])
  assert.ok(!byLabel.includes('请输入密码'), 'raw password label must not reach the model')
  assert.match(byLabel, /password field - input blocked/)
  const byFlag = runner.formatControls([
    { id: 2, name: 'hunter2-secret', role: 'edit', isPassword: true, x: 100, y: 100, w: 200, h: 30 },
  ])
  assert.ok(!byFlag.includes('hunter2-secret'), 'raw value-like name must be masked when flagged sensitive')
  assert.match(byFlag, /password field - input blocked/)
})

test('live observationSnapshot redacts sensitive items and focused field names', () => {
  const guard = {
    observation: {
      id: 'obs-1', window: '1', title: 'Login',
      items: [{
        id: 1, token: 'e1_1', name: '请输入密码', role: 'edit', automationId: 'passwordInput',
        sensitive: true, isPassword: true, x: 100, y: 100, w: 200, h: 30,
      }],
      app: { title: 'Login', exe: 'app.exe', pid: 1 },
    },
    focusBefore: { field: { name: 'hunter2', role: 'edit', isPassword: true, sensitive: true } },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver: {} })
  const snap = runner.observationSnapshot()
  const text = JSON.stringify(snap)
  assert.ok(!text.includes('请输入密码'))
  assert.ok(!text.includes('hunter2'))
  assert.ok(!text.includes('passwordInput'), 'sensitive automationId must not be persisted in snapshots')
  assert.equal(snap.items[0].sensitive, true)
  assert.equal(snap.focus.field.sensitive, true)
})

test('noteLastInput refuses explicitly sensitive fields and sensitive automation ids', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  assert.equal(guard.noteLastInput({ kind: 'type', name: 'Account', role: 'textbox', sensitive: true, window: '1' }), null)
  assert.equal(guard.noteLastInput({ kind: 'type', name: 'Account', role: 'textbox', automationId: 'passwordInput', window: '1' }), null)
  assert.equal(guard.lastInput, null)
  assert.ok(guard.noteLastInput({ kind: 'type', name: 'Account', role: 'textbox', window: '1' }))
})

test('guard snapshots drop automation ids of sensitive fields but keep normal ids', () => {
  const guard = new Guard({
    driver: {},
    bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  const snap = guard.adoptSnapshot([
    { id: 1, name: 'Password', role: 'edit', automationId: 'passwordInput', isPassword: true, x: 0, y: 0, w: 50, h: 20 },
    { id: 2, name: '发送', role: 'button', automationId: 'btnSend', x: 0, y: 30, w: 50, h: 20 },
  ], { hwnd: '1' })
  assert.equal(snap.items[0].sensitive, true)
  assert.ok(!('automationId' in snap.items[0]), 'sensitive automationId must not be kept in adopted items')
  assert.equal(snap.items[1].automationId, 'btnSend')
})

test('browser typeRef empty-value Backspace failure is marked ambiguousInput', async () => {
  const b = Object.create(BrowserCDP.prototype)
  b.resolveRef = () => ({})
  b._focusRef = async () => {}
  b.cdp = async (method, params) => {
    if (params?.type === 'keyUp') throw Error('CDP timeout: Input.dispatchKeyEvent')
    return {}
  }
  await assert.rejects(() => b.typeRef('b1_1', ''), (e) => e.ambiguousInput === true)
})

test('browser typeRef insertText and clickRef mouse dispatch failures are marked ambiguousInput', async () => {
  const b = Object.create(BrowserCDP.prototype)
  b.resolveRef = () => ({})
  b._focusRef = async () => {}
  b._refRect = async () => ({ x: 10, y: 10 })
  b.cdp = async (method, params) => {
    if (method === 'Input.insertText') throw Error('CDP timeout: Input.insertText')
    return {}
  }
  await assert.rejects(() => b.typeRef('b1_1', 'hello'), (e) => e.ambiguousInput === true)
  b.cdp = async (method, params) => {
    if (params?.type === 'mouseReleased') throw Error('CDP timeout: Input.dispatchMouseEvent')
    return {}
  }
  await assert.rejects(() => b.clickRef('b1_1'), (e) => e.ambiguousInput === true)
})

test('sanitizeFocus strips automation ids of sensitive focused fields', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const out = guard.sanitizeFocus({
    hwnd: '1',
    field: { name: 'Password', role: 'edit', automationId: 'passwordInput', sensitive: true, isPassword: true, rect: [0, 0, 10, 10] },
  })
  assert.equal(out.field.sensitive, true)
  assert.ok(!('automationId' in out.field))
  assert.doesNotMatch(out.field.name, /passwordInput/i)
  const normal = guard.sanitizeFocus({ hwnd: '1', field: { name: 'Search', role: 'edit', automationId: 'searchBox' } })
  assert.equal(normal.field.automationId, 'searchBox')
})

test('guard snapshots reject padded string ids so they cannot drop a real id 1 control', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const snap = guard.adoptSnapshot([
    { id: ' 1 ', name: 'Padded', role: 'button', x: 0, y: 0, w: 40, h: 20 },
    { id: 1, name: 'Real', role: 'button', x: 0, y: 30, w: 40, h: 20 },
    { id: '2', name: 'Second', role: 'button', x: 0, y: 60, w: 40, h: 20 },
  ], { hwnd: '1' })
  assert.equal(snap.items.length, 3, 'padded row must not cause the real id-1 row to be dropped')
  assert.equal(snap.items.find((it) => it.name === 'Real').id, 1)
  assert.equal(snap.items.find((it) => it.name === 'Second').id, 2)
  assert.equal(snap.items.find((it) => it.name === 'Padded').id, 3)
})

test('approval labels never echo type/setValue text (password attempts stay redacted)', () => {
  const secret = 'hunter2-secret-value'
  const typed = stepLabel({ action: 'type', text: secret })
  const set = stepLabel({ action: 'setValue', text: secret, x: 10, y: 20 })
  assert.ok(!typed.includes(secret))
  assert.ok(!set.includes(secret))
  assert.match(set, /填入 20 个字符/)
  assert.match(set, /@ \(10, 20\)/)
})

test('memory step summaries store only the length of typed/setValue input', () => {
  const secret = 'private-message-body-123'
  const t = compactStepLabel({ action: 'type', text: secret })
  const s = compactStepLabel({ action: 'setValue', id: 4, text: secret })
  assert.ok(!t.includes(secret))
  assert.ok(!s.includes(secret))
  assert.equal(t, `type ${secret.length} chars`)
  assert.equal(s, `setValue #4 ${secret.length} chars`)
})

test('live annotatedSnap keeps Guard-sanitized items instead of raw host rows in lastSnap', async () => {
  const capture = { x: 0, y: 0, w: 100, h: 100, mode: 'full' }
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from('one'),
        items: [{ id: 1, name: 'raw-secret', role: 'edit', isPassword: true, x: 10, y: 10, w: 20, h: 20 }],
        capture,
        foreground: { hwnd: '1', title: 'Login', rect: [0, 0, 100, 100] },
      }
    },
  }
  const guard = {
    observation: null,
    setSurface() {},
    adoptSnapshot() {
      return {
        id: 'obs-1',
        items: [{
          id: 1, token: 'e1_1', name: 'Password field [password field - input blocked]',
          role: 'edit', isPassword: true, sensitive: true, x: 15, y: 15, w: 20, h: 20,
        }],
      }
    },
    attachSnapshot() {},
  }
  const runner = new LiveRunner({
    llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver,
  })
  await runner.annotatedSnap()
  assert.ok(!JSON.stringify(runner.lastSnap).includes('raw-secret'), 'raw host sensitive names must not be cached')
  assert.match(runner.lastSnap.fullItems[0].name, /input blocked/)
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

test('WindowsDriver stop still kills the host when stdin.end throws', () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  const child = fakeChild()
  child.stdin.end = () => { throw new Error('stdin already destroyed') }
  d.child = child
  d.stop()
  assert.equal(child.state.killed, 1)
  assert.equal(d.child, null)
  assert.equal(d.cancelled, true)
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
  const child = fakeChild()
  d.child = child
  const p = d.call('invoke', {}, 5000)
  assert.equal(d.pending.size, 1)
  d.cancelPending('Paused')
  await assert.rejects(p, /Paused/)
  assert.equal(d.cancelled, true)
  assert.equal(d.suppressBorrow, true)
  assert.equal(d.pending.size, 0)
  assert.equal(d.child, null, 'stuck helper handle is dropped')
  assert.equal(child.state.killed, 1, 'stuck helper process is killed immediately')
  assert.match(d.cancelReason, /Paused/)
})

test('cancelPending with no in-flight RPC keeps the host alive for borrow cleanup', () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  d.child = fakeChild()
  d.borrowed = true
  d.cancelPending('Paused')
  assert.equal(d.cancelled, false)
  assert.equal(d.suppressBorrow, false)
  assert.equal(d.pending.size, 0)
})

test('WindowsDriver invoke/setValue only downgrade definite no-op errors to false', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  d.call = async () => { throw Error('That control handle is stale.') }
  assert.equal(await d.invoke('7'), false)
  assert.equal(await d.setValue('7', 'x'), false)
  d.call = async () => { throw Error('Control has no InvokePattern.') }
  assert.equal(await d.invoke('7'), false)
  d.call = async () => { throw Error('timed out: invoke') }
  assert.equal(await d.invoke('7'), null)
  d.call = async () => { throw Error('desktop helper closed stdout') }
  await assert.rejects(() => d.invoke('7'), /helper closed/)
  await assert.rejects(() => d.setValue('7', 'x'), /helper closed/)
  d.call = async () => { throw Error('Paused · You took control') }
  await assert.rejects(() => d.invoke('7'), /Paused/)
})

test('WorkflowRecorder skips typing when focus is a sensitive field', () => {
  for (const field of [
    { name: '密码', role: 'Edit', sensitive: true, isPassword: true },
    { name: '短信验证码', role: 'edit' },
    { name: '动态码', role: 'textbox' },
    { name: 'CVV', role: 'edit' },
    { name: '信用卡号', role: 'edit' },
    { name: 'Card number', role: 'edit' },
    { name: '输入框', role: 'edit', automationId: 'creditCardNumber' },
  ]) {
    const r = new WorkflowRecorder({ goal: 't' })
    r.addCall({
      trace: [{ action: 'type', step: { action: 'type', text: 'secret' }, item: null }],
      beforeObs: { title: 'Login', focus: { field } },
      afterObs: { title: 'Login' },
    })
    assert.equal(r.steps.length, 0, `sensitive focus field must not be recorded: ${field.name}`)
  }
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
test('openProgram launches folders, documents and shortcuts through the shell but runs .exe directly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-open-'))
  const note = join(dir, 'note.txt')
  const exe = join(dir, 'demo.exe')
  writeFileSync(note, 'hello')
  writeFileSync(exe, '')
  const calls = []
  const spawnImpl = (file, args, opts) => {
    const ch = new EventEmitter()
    ch.unref = () => {}
    calls.push({ file, args, opts })
    queueMicrotask(() => ch.emit('spawn'))
    return ch
  }
  const d = new WindowsDriver({ dataDir: dir, spawnImpl })
  await d.openProgram(dir)
  await d.openProgram(note)
  await d.openProgram(exe)
  assert.equal(calls.length, 3)
  assert.match(String(calls[0].file), /explorer\.exe$/i, 'folders open in Explorer')
  assert.deepEqual(calls[0].args, [dir])
  assert.match(String(calls[1].file), /cmd\.exe$/i, 'documents go through the shell (cmd start) instead of failing spawn()')
  assert.equal(calls[1].opts?.windowsVerbatimArguments, true, 'shell start keeps the command line verbatim')
  assert.equal(calls[1].opts?.env?.DSH_OPENSKY_OPEN_TARGET, note, 'target is passed via env, not interpolated into cmd text')
  assert.equal(calls[1].args.at(-1).includes(note), false, 'document path must not be embedded in cmd /c arguments')
  assert.equal(calls[2].file, exe, '.exe paths still launch directly')
  assert.deepEqual(calls[2].args, [])
  await assert.rejects(() => d.openProgram(join(dir, 'missing.txt')), /does not exist/i)
})

test('openProgram shell-opens URLs with & and percent sequences via env target without cmd mangling', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-url-'))
  const calls = []
  const spawnImpl = (file, args, opts) => {
    const ch = new EventEmitter()
    ch.unref = () => {}
    calls.push({ file, args, opts })
    queueMicrotask(() => ch.emit('spawn'))
    return ch
  }
  const d = new WindowsDriver({ dataDir: dir, spawnImpl })
  const urls = [
    'https://example.com/search?q=hello&lang=zh',
    'https://example.com/a%20b',
    'https://example.com/%PATH%',
  ]
  for (const url of urls) await d.openProgram(url)
  assert.equal(calls.length, 3)
  for (let i = 0; i < urls.length; i++) {
    assert.match(String(calls[i].file), /cmd\.exe$/i)
    assert.equal(calls[i].opts?.windowsVerbatimArguments, true)
    assert.equal(calls[i].opts?.env?.DSH_OPENSKY_OPEN_TARGET, urls[i])
    assert.equal(calls[i].args.join(' ').includes(urls[i]), false, 'URL must not be expanded inside cmd /c text')
  }
})

test('stopping the desktop helper clears cached monitor info', () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-info-')) })
  d.infoCache = { at: Date.now(), value: { screen: { x: 0, y: 0, width: 1, height: 1 } } }
  d.stop()
  assert.equal(d.infoCache, null)
})

test('openProgram falls back to Explorer known-folder namespace when Desktop is redirected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-folder-'))
  const oldProfile = process.env.USERPROFILE
  const oldOneDrive = process.env.OneDrive
  const calls = []
  const spawnImpl = (file, args) => {
    const ch = new EventEmitter()
    ch.unref = () => {}
    calls.push({ file, args })
    queueMicrotask(() => ch.emit('spawn'))
    return ch
  }
  try {
    process.env.USERPROFILE = dir
    process.env.OneDrive = join(dir, 'OneDriveRedirected')
    const d = new WindowsDriver({ dataDir: dir, spawnImpl })
    await d.openProgram('desktop')
    assert.match(String(calls[0].file), /explorer\.exe$/i)
    assert.deepEqual(calls[0].args, ['shell:Desktop'])
  } finally {
    if (oldProfile == null) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile
    if (oldOneDrive == null) delete process.env.OneDrive; else process.env.OneDrive = oldOneDrive
  }
})

test('early live action promise rejection after pause is handled (no unhandledRejection)', async () => {
  const ac = new AbortController()
  let rejectRun
  const engine = {
    exclusive: (fn) => fn(),
    runSteps() {
      return new Promise((_, reject) => {
        rejectRun = reject
        queueMicrotask(() => ac.abort(new Error('cancelled by user')))
      })
    },
  }
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
        await new Promise((r) => setTimeout(r, 60))
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const runner = new LiveRunner({
      llm, route: ROUTE, attachments: fakeAttachments(), engine,
      driver: { async snap() { return { jpeg: Buffer.from('jpg') } }, async activity() { return { idle: 99999 } } },
    })
    const out = await runner.run('点一下', { signal: ac.signal })
    assert.equal(out.reason, 'cancelled')
    rejectRun?.(Error('late desktop RPC failure'))
    await delay(30)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('driver foreground change treats numeric and string hwnd as the same window', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'dsh-driver-')) })
  d.foreground = async () => ({ hwnd: 100, title: 'Same Window' })
  const got = await d.waitForForegroundChange({ hwnd: '100', title: 'Same Window' }, 180)
  assert.equal(got, null)
})

test('browser attach reuses the connection when hwnd types differ but values match', async () => {
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    openSocket: async () => { throw Error('should not reconnect') },
  })
  browser.conn = { closed: false }
  const attached = {
    hwnd: '100', fgTitle: 'Google Chrome', at: 100000,
    id: 'target-1', pageTitle: 'Google Chrome', title: 'Google Chrome',
  }
  browser.attached = attached
  const got = await browser.attachForForeground({ hwnd: 100, title: 'Google Chrome' })
  assert.equal(got, attached)
})
test('guard stays accepts numeric and string hwnd for the same focused window', async () => {
  const guard = new Guard({
    driver: { async foreground() { return { hwnd: 100, title: 'Same Window', process: 'test.exe', pid: 1 } } },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  guard.focusBefore = { hwnd: '100' }
  await guard.stays()
})
test('zoomRegion coerces numeric string coordinates before adding width/height', async () => {
  let got = null
  const engine = Object.create(Engine.prototype)
  engine.driver = {
    async zoom({ rect }) {
      got = rect
      return { jpeg: Buffer.from('x'), width: 10, height: 10 }
    },
  }
  engine.guard = { lastZoom: null, toPx: (x, y) => ({ x, y }) }
  const out = await engine.zoomRegion({ action: 'zoom', x: '100', y: '150', w: '200', h: '120' }, () => {})
  assert.match(out, /Zoomed region/)
  assert.deepEqual(got, { x: 100, y: 150, w: 200, h: 120 })
})
test('waitFor change detection marks the current monitor view', async () => {
  let markArgs = null
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    view: () => ({ x: 1920, y: 0, width: 1000, height: 1000 }),
    regionPx: (step) => ({ x: step.x, y: step.y, w: step.w, h: step.h }),
  }
  engine.driver = {
    async markScreen(opts) { markArgs = opts; return { left: 1920, top: 0, width: 1000, height: 1000 } },
    async diffMark() { return { changed: 20, total: 100, mismatch: false } },
  }
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { change: true }, timeoutMs: 100, intervalMs: 50, x: 0, y: 0, w: 100, h: 100 },
    () => {},
  )
  assert.equal(out.ok, true)
  assert.deepEqual(markArgs, { rect: { x: 1920, y: 0, width: 1000, height: 1000 } })
})
test('rich replay resolves a recorded CDP type target by browserText', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cdp-type-'))
  const rec = new WorkflowRecorder({ goal: 'type in browser', name: 'cdp-type' })
  rec.addCall({
    beforeObs: { window: '1', title: 'app', items: [] },
    afterObs: { window: '1', title: 'app', items: [] },
    trace: [{
      action: 'type', result: 'Typed 5 characters into browser field', mutated: true,
      windowTitle: 'app', windowId: '1',
      step: { action: 'type', text: 'hello', effect: 'none' },
      item: { name: '搜索框', role: 'textbox', source: 'cdp' },
    }],
  })
  saveWorkflowDraft(dir, rec.build())
  const calls = []
  const guard = {
    observation: { window: '1', title: 'app', items: [] },
    ocr: null,
    async map() { return { window: '1', title: 'app', items: [] } },
  }
  await workflow('run workflow cdp-type', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => {
      if (step.action === 'waitFor') return { result: 'waitFor satisfied' }
      calls.push(step)
      return { result: 'Typed' }
    },
  })
  const type = calls.find((c) => c.action === 'type')
  assert.ok(type, 'type step should replay')
  assert.equal(type.browserText, '搜索框')
  assert.equal(type.browserRole, 'textbox')
})
test('browserText type does not inherit a sensitive OS focus guard', async () => {
  const guard = new Guard({
    driver: {
      async foreground() { return { hwnd: 100, title: 'Chrome', exe: 'chrome.exe', process: 'Chrome_WidgetWin_1', pid: 1 } },
      async focus() { return { field: { name: 'password', role: 'edit', sensitive: true } } },
    },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  const out = await guard.assertAllowed({ action: 'type', text: 'hello', browserText: '搜索框', effect: 'none' })
  assert.equal(out.allowed, true)
})
test('press step cannot bypass focused password guard with stray browser_text', async () => {
  const guard = new Guard({
    driver: {
      async foreground() { return { hwnd: 100, title: 'Chrome', exe: 'chrome.exe', process: 'Chrome_WidgetWin_1', pid: 1 } },
      async focus() { return { field: { name: 'password', role: 'edit', sensitive: true } } },
    },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  assert.throws(
    () => validate([{ action: 'press', text: 'a', browser_text: '搜索框', effect: 'none' }]),
    /browser_text/,
  )
  await assert.rejects(
    () => guard.assertAllowed({ action: 'press', text: 'a', browserText: '搜索框', effect: 'none' }),
    /SensitiveFieldRefused/,
  )
})

test('annotatedSnap ignores a capture region with a non-numeric y or invalid size', async () => {
  let surfaceCalls = 0
  const guard = { bounds: null, setSurface() { surfaceCalls++ } }
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from('x'),
        capture: { x: 10, y: 'bad', w: 100, h: 80 },
        foreground: { hwnd: 1, title: 'app', rect: [0, 0, 100, 80], dpi: 96 },
      }
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver })
  await runner.annotatedSnap()
  assert.equal(guard.bounds, null)
  assert.equal(surfaceCalls, 0)
  assert.equal(runner.lastSnap.capture, null)
})
test('annotatedSnap treats null/blank capture coordinates as missing instead of zero', async () => {
  let surface = null
  const guard = { bounds: null, setSurface(rect) { surface = { ...rect } } }
  const driver = {
    async snap() {
      return {
        jpeg: Buffer.from('x'),
        capture: { x: null, y: '  ', w: 100, h: 80 },
        screen: { left: 10, top: 20, width: 800, height: 600 },
        foreground: { hwnd: 1, title: 'app', rect: [10, 20, 810, 620], dpi: 96 },
      }
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver })
  await runner.annotatedSnap()
  assert.equal(runner.lastSnap.capture, null)
  assert.deepEqual(surface, { x: 10, y: 20, width: 800, height: 600 })
  assert.deepEqual(guard.bounds, { x: 10, y: 20, width: 800, height: 600 })
})
test('annotatedSnap resets the active surface when a fresh frame has no crop rect', async () => {
  let surface = null
  let n = 0
  const guard = {
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    setSurface(rect) { surface = { ...rect } },
  }
  const driver = {
    async snap() {
      n++
      const base = {
        jpeg: Buffer.from('frame' + n), screen: { left: 0, top: 0, width: 1000, height: 800 },
        foreground: { hwnd: 1, title: 'app', rect: [0, 0, 1000, 800], dpi: 96 },
      }
      return n === 1 ? { ...base, capture: { x: 10, y: 20, w: 300, h: 200 } } : base
    },
  }
  const runner = new LiveRunner({ llm: {}, route: ROUTE, attachments: fakeAttachments(), engine: { guard }, driver })
  await runner.annotatedSnap()
  assert.deepEqual(surface, { x: 10, y: 20, width: 300, height: 200 })
  await runner.annotatedSnap()
  assert.deepEqual(surface, { x: 0, y: 0, width: 1000, height: 800 })
  assert.deepEqual(guard.bounds, { x: 0, y: 0, width: 1000, height: 800 })
})
test('waitFor stable snaps the same monitor stored on the active surface', async () => {
  const snapOpts = []
  const engine = Object.create(Engine.prototype)
  engine.guard = { surfaceMeta: { monitor: { index: 2, mode: 'single' } } }
  engine.driver = {
    async snap(opts) {
      snapOpts.push(opts)
      return { jpeg: Buffer.from('same-frame') }
    },
  }
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { stable: true }, timeoutMs: 500, intervalMs: 50 },
    () => {},
  )
  assert.equal(out.ok, true)
  assert.ok(snapOpts.length >= 2)
  assert.equal(snapOpts[0].monitor, '2')
})
test('changing the active surface clears old observation tokens and OCR coordinates', () => {
  const guard = new Guard({
    driver: {}, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0,
  })
  guard.setSurface({ x: 0, y: 0, width: 100, height: 100 })
  guard.observation = { id: 'obs_old', window: '1', title: 'app', items: [{ name: '旧控件', x: 10, y: 20 }] }
  guard.ocr = {
    at: performance.now(), window: '1', title: 'app', screenKey: '0,0,100,100',
    lines: [{ name: '发送', role: 'ocr-text', x: 10, y: 20, w: 10, h: 10 }],
  }
  guard.setSurface({ x: 0, y: 0, width: 200, height: 100 })
  assert.equal(guard.observation, null)
  assert.equal(guard.ocr, null)
  assert.equal(guard.findLabel('发送'), null)
})
test('clearSurface clears observation, tokens, OCR and frame and null coords are rejected', () => {
  const guard = new Guard({
    driver: {}, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0,
  })
  guard.setSurface({ x: 10, y: 10, width: 80, height: 60 })
  guard.observation = { id: 'obs_old', window: '1', title: 'app', items: [{ name: '发送', x: 10, y: 20 }] }
  guard.numbered = [{ number: 1 }]
  guard.numbers = { at: 1, items: [{ number: 1 }] }
  guard.ocr = { at: performance.now(), window: '1', title: 'app', screenKey: '10,10,80,60', lines: [{ name: '发送', role: 'ocr-text', x: 10, y: 20 }] }
  guard.lastFrame = { left: 10, top: 10 }
  guard.clearSurface()
  assert.deepEqual(guard.view(), { x: 0, y: 0, width: 100, height: 100 })
  assert.equal(guard.observation, null)
  assert.equal(guard.numbered, null)
  assert.equal(guard.numbers, null)
  assert.equal(guard.ocr, null)
  assert.equal(guard.lastFrame, null)
  assert.equal(guard.findLabel('发送'), null)

  guard.setSurface({ x: 10, y: 10, width: 80, height: 60 })
  assert.deepEqual(guard.surfaceRect, { x: 10, y: 10, width: 80, height: 60 })
  guard.setSurface({ x: null, y: '', width: 80, height: 60 })
  assert.deepEqual(guard.surfaceRect, { x: 10, y: 10, width: 80, height: 60 }, 'null/blank coordinates must not snap to 0')
})
test('recorder keeps coordinates for a click on an unnamed control', () => {
  const rec = new WorkflowRecorder({ goal: 'click icon' })
  rec.addCall({
    beforeObs: { window: '1', title: 'app', items: [] },
    afterObs: { window: '1', title: 'app', items: [] },
    trace: [{
      action: 'click', result: 'Clicked', mutated: true,
      step: { action: 'click', id: 7, effect: 'none' },
      item: { name: '', role: 'button', x: 123, y: 456, w: 20, h: 20 },
    }],
  })
  const draft = rec.build()
  assert.equal(draft.steps.length, 1)
  assert.equal(draft.steps[0].action, 'click')
  assert.deepEqual(draft.steps[0].coords, { x: 123, y: 456 })
})
test('numberStep rejects show-numbers targets after the observation changes', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0 })
  guard.observation = { id: 'obs_1', window: '1', title: 'app', items: [] }
  guard.numbers = { at: performance.now(), obsId: 'obs_1', items: [{ number: 1, x: 10, y: 20 }] }
  guard.observation = null
  assert.throws(() => guard.numberStep(1), /screen changed/i)
  assert.equal(guard.numbers, null)
})
test('browser typeRef with empty text deletes the selected field value via Backspace', async () => {
  const calls = []
  const browser = Object.create(BrowserCDP.prototype)
  browser.resolveRef = () => ({})
  browser._focusRef = async () => ({ cleared: true })
  browser.cdp = async (method, params) => { calls.push({ method, params }) }
  await browser.typeRef('r1', '')
  assert.deepEqual(calls.map((c) => c.method), ['Input.dispatchKeyEvent', 'Input.dispatchKeyEvent'])
  assert.equal(calls[0].params.type, 'keyDown')
  assert.equal(calls[0].params.key, 'Backspace')
  assert.equal(calls[1].params.type, 'keyUp')
  calls.length = 0
  await browser.typeRef('r1', 'hello')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'Input.insertText')
  assert.equal(calls[0].params.text, 'hello')
})
test('rich replay resolves recorded CDP clicks DOM-first and keeps the recorded role', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cdp-click-'))
  const record = {
    version: 2, name: 'cdp-click', draft: false, goal: 'click link',
    windowTitle: 'app',
    steps: [{
      action: 'click', effect: 'none', windowTitle: 'app', windowId: '1',
      selector: { name: '登录', role: 'link', source: 'cdp' },
    }],
  }
  saveWorkflowDraft(dir, record)
  const calls = []
  let maps = 0
  const guard = {
    observation: { window: '1', title: 'app', items: [{ name: '登录', role: 'button', x: 10, y: 20 }] },
    ocr: null,
    async map() {
      maps++
      return { window: '1', title: 'app', items: [{ name: '登录', role: 'button', x: 10, y: 20 }] }
    },
  }
  await workflow('run workflow cdp-click', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => {
      if (step.action === 'waitFor') return { result: 'waitFor satisfied' }
      calls.push(step)
      return { result: 'Clicked' }
    },
  })
  const click = calls.find((c) => c.action === 'click')
  assert.ok(click, 'click step should replay')
  assert.equal(click.x, undefined, 'must not prefer a same-named UIA button over the recorded DOM control')
  assert.equal(click.text, '登录')
  assert.equal(click.browserRole, 'link')
  assert.ok(maps >= 1)
})
test('browserOnly recorded click fails closed when the attached page no longer has the element', async () => {
  let osCalls = 0
  const fg = { hwnd: '7', title: 'Page - Chrome', process: 'chrome.exe', exe: 'chrome.exe' }
  const guard = {
    observation: null, review: 'never',
    async assertAllowed() { osCalls++; throw Error('OS fallback must not run') },
    async before() { osCalls++; throw Error('OS fallback must not run') },
  }
  const browser = {
    enabled: true,
    async attachForForeground() { return { title: 'Page - Chrome' } },
    current() { return { elements: [] } },
    findRefByText() { return null },
  }
  const engine = new Engine({
    driver: { async foreground() { return fg } },
    guard, browser, overlay: () => {}, mode: 'local',
  })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', text: '登录', browserOnly: true, effect: 'none' }], { skipReview: true, verify: false }),
    /Browser element "登录" was not found in the current page/,
  )
  assert.equal(osCalls, 0, 'a recorded DOM click must not fall back to a same-named UIA/OCR control')
})

test('waitFor state=disappear fails closed when the UIA scan throws', async () => {
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    async scanItems() { throw Error('UIA unavailable') },
    findLabel() { return null },
    surfaceMeta: null,
  }
  engine.driver = {}
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { text: '处理中', state: 'disappear' }, timeoutMs: 160, intervalMs: 50 },
    () => {},
  )
  assert.equal(out.ok, false, 'a failed scan must not be treated as text disappearance')
  assert.match(out.message, /timed out/)
})

test('stored rich workflows are validated before a step reaches the engine', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-wf-invalid-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    bad: {
      version: 2, name: 'bad', draft: false, goal: 'validate',
      steps: [{ action: 'type', text: 'x'.repeat(5001), effect: 'none' }],
      fields: [],
    },
  }), 'utf8')
  const engine = new Engine({ driver: {}, guard: { dataDir: dir }, dataDir: dir, overlay: () => {} })
  await assert.rejects(() => engine.runCommand('run workflow bad'), /Invalid text/)
})

test('guard.map({fresh:true}) forces a new UIA scan while fresh:false reuses the cached tree', async () => {
  let scans = 0
  const fg = { hwnd: '1', title: 'app', process: 'App', rect: [0, 0, 100, 100], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async uia() { scans++; return [{ name: `按钮${scans}`, role: 'button', x: 10, y: 10, w: 20, h: 20 }] },
    async markScreen() { return {} },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0 })
  const first = await guard.map({ fresh: true })
  const second = await guard.map({ fresh: true })
  assert.equal(scans, 2, 'fresh:true must not reuse a recent TREE_TTL cache')
  assert.notEqual(first.id, second.id)
  assert.equal(second.items[0].name, '按钮2')
  await guard.map({ fresh: false })
  assert.equal(scans, 2, 'fresh:false may reuse the current observation')
})

test('guard risk classification uses the real executable name instead of the Win32 class', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0 })
  const term = guard.kindFor(
    { action: 'press', text: 'enter', effect: 'none' },
    { process: 'ConsoleWindowClass', exe: 'WindowsTerminal.exe', title: '终端' },
  )
  assert.equal(term.kind, 'run')
  const chat = guard.kindFor(
    { action: 'press', text: 'enter', effect: 'none' },
    { process: 'Chrome_WidgetWin_1', exe: 'Doubao.exe', title: '豆包' },
  )
  assert.equal(chat.kind, 'send')
})

test('rich replay setValue on a CDP field types through browserText once without OS click/type', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cdp-setvalue-'))
  const record = {
    version: 2, name: 'cdp-set', draft: false, goal: 'clear field',
    windowTitle: 'app',
    steps: [{
      action: 'setValue', text: '', effect: 'none', windowTitle: 'app', windowId: '1',
      selector: { name: '备注', role: 'textbox', source: 'cdp' },
    }],
  }
  saveWorkflowDraft(dir, record)
  const calls = []
  const guard = {
    observation: { window: '1', title: 'app', items: [] },
    ocr: null,
    async map() {
      return {
        window: '1', title: 'app',
        items: [{ name: '备注', role: 'edit', settable: true, iid: 'uia-edit', x: 10, y: 10, w: 50, h: 20 }],
      }
    },
  }
  await workflow('run workflow cdp-set', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => {
      if (step.action === 'waitFor') return { result: 'waitFor satisfied' }
      calls.push(step)
      return { result: 'Typed' }
    },
  })
  assert.equal(calls.length, 1, 'no extra OS click/press/type fallback')
  assert.equal(calls[0].action, 'type')
  assert.equal(calls[0].text, '')
  assert.equal(calls[0].browserText, '备注')
  assert.equal(calls[0].browserRole, 'textbox')
})
test('OCR cache invalidates when the same window changes title', async () => {
  const driver = {}
  let calls = 0
  driver.foreground = async () => ({ hwnd: '100', title: calls ? 'new page' : 'old page' })
  driver.ocr = async () => { calls++; return { lines: [{ text: 'Fresh', x: 10, y: 10, w: 80, h: 20 }] } }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const first = await guard.refreshOcr()
  assert.equal(calls, 1)
  assert.equal(first.title, 'old page')
  const second = await guard.refreshOcr()
  assert.equal(calls, 2, 'title change must not reuse OCR lines from the old page')
  assert.equal(second.title, 'new page')
  guard.observation = { window: '100', title: 'different title', items: [] }
  assert.equal(guard.findLabel('Fresh', undefined, { allowOcr: true }), null)
})
test('adoptSnapshot skips null rows and fills missing ids without colliding', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const obs = guard.adoptSnapshot([
    null,
    { id: 2, name: 'A', x: 10, y: 10, w: 50, h: 20, role: 'button' },
    { name: 'B', x: 100, y: 10, w: 50, h: 20, role: 'button' },
  ], { hwnd: '1', title: 'app' })
  assert.deepEqual(obs.items.map((it) => [it.id, it.name]), [[2, 'A'], [1, 'B']])
  assert.equal(guard.resolveId(1, obs).name, 'B')
  assert.equal(guard.resolveId(2, obs).name, 'A')
})
test('showNumbers aligns desktop ids with displayed numbers and accepts numeric strings', async () => {
  const driver = {
    foreground: async () => ({ hwnd: '1', title: 'app' }),
    markScreen: async () => ({ left: 0, top: 0, width: 1000, height: 1000 }),
  }
  driver.uia = async () => [{ name: 'First', role: 'button', x: 0, y: 0, w: 100, h: 50, id: 9, iid: 'a' }]
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const items = await guard.showNumbers()
  assert.equal(items[0].number, 1)
  assert.equal(items[0].id, 1)
  assert.equal(guard.observation.items[0].id, 1)
  assert.equal(guard.numberStep('1').number, 1)
})
test('password fields are detected by descriptive labels even when IsPassword is false', () => {
  assert.equal(isSensitiveControl({ role: 'edit', name: '请输入密码' }), true)
  assert.equal(isSensitiveControl({ role: 'edit', name: 'Confirm password' }), true)
  assert.equal(isSensitiveControl({ role: 'edit', name: '当前密码' }), true)
  assert.equal(isSensitiveControl({ role: 'document', name: '当前密码' }), false, 'document titles are not editable password fields')
  assert.equal(isSensitiveControl({ role: 'edit', name: 'Shipping address' }), false)
  assert.equal(isSensitiveControl({ role: 'edit', name: 'Passport number' }), false)
  assert.equal(isSensitiveControl({ role: 'edit', name: 'Number', automationId: 'passportNumber' }), false)
  assert.equal(isSensitiveControl({ role: 'edit', name: 'Secret', automationId: 'passwordInput' }), true)
  assert.equal(safeControlName({ role: 'edit', name: '请输入密码' }), 'Password field [password field - input blocked]')
})

test('browser-targeted typing clears any OS focus cached by an earlier step', async () => {
  const driver = {
    async foreground() { return { hwnd: '1', title: 'app', process: 'chrome.exe', exe: 'chrome.exe' } },
    async focus() { return { hwnd: '1', field: { name: 'Password', role: 'edit', sensitive: true } } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  guard.focusBefore = { hwnd: '1', field: { name: 'old', role: 'edit' } }
  await guard.assertAllowed({ action: 'type', text: 'hi', browserRef: 'b1_1', effect: 'none' })
  assert.equal(guard.focusBefore, null)
  guard.focusBefore = { hwnd: '1', field: { name: 'old', role: 'edit' } }
  await guard.before({ action: 'type', text: 'hi', browserRef: 'b1_1', effect: 'none' }, { light: true })
  assert.equal(guard.focusBefore, null)
  guard.focusBefore = { hwnd: '1', field: { name: 'old', role: 'edit' } }
  await guard.assertAllowed({ action: 'click', x: 10, y: 10, effect: 'none' })
  assert.equal(guard.focusBefore, null, 'a click must not inherit cached keyboard focus')
  guard.focusBefore = { hwnd: '1', field: { name: 'old', role: 'edit' } }
  await guard.before({ action: 'move', x: 10, y: 10, effect: 'none' }, { light: true })
  assert.equal(guard.focusBefore, null, 'the light fast path must clear cached focus on non-keyboard actions')
})

test('reflectBatch does not report NoVisibleChange when pixel mark evidence is unavailable', async () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const base = {
    obsId: 'o1', at: 1,
    fg: { hwnd: '1', process: 'App', title: 'app' },
    focus: { hwnd: '1', field: null },
    controls: [], uiaHash: 'same', uiaCount: 0,
    mark: null,
  }
  const out = await guard.reflectBatch(base, { ...base, obsId: 'o2', at: 2 }, [{ action: 'click', x: 10, y: 10, effect: 'none' }])
  assert.equal(out.reflection.classification, 'Changed')
  assert.equal(out.pause, false)
  assert.equal(out.stop, false)
})

test('browser DOM focus rejects read-only fields', async () => {
  const browser = Object.create(BrowserCDP.prototype)
  browser.rawEvaluate = async () => ({ readonly: true })
  await assert.rejects(() => browser._focusRef('r1'), /read-only/)
})

test('open validates quoted absolute paths and a cancelled driver never serves stale cached info', async () => {
  const { validate } = await import('../commands.js')
  assert.throws(
    () => validate([{ action: 'open', text: 'C:\\temp\\a" & calc & "b.txt', effect: 'none' }]),
    /Invalid path/,
  )
  const driver = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'drv-info-')) })
  driver.cancelled = true
  driver.cancelReason = 'helper died'
  driver.infoCache = { at: Date.now(), value: { screen: { left: 0, top: 0, width: 100, height: 100 } } }
  await assert.rejects(() => driver.info(), /helper died/)
})

test('formatControls assigns gap ids without colliding with explicit ids later in the list', () => {
  const runner = Object.create(LiveRunner.prototype)
  const text = runner.formatControls([
    { name: 'NoId', role: 'button', x: 10, y: 10, w: 20, h: 20 },
    { id: 1, name: 'ExplicitOne', role: 'button', x: 50, y: 10, w: 20, h: 20 },
    { name: 'NoIdTwo', role: 'button', x: 90, y: 10, w: 20, h: 20 },
  ])
  assert.match(text, /^#2 NoId /)
  assert.match(text, /; #1 ExplicitOne /)
  assert.match(text, /; #3 NoIdTwo \(/)
})

test('Engine.type chunks do not split UTF-16 surrogate pairs at the 40-unit boundary', async () => {
  const chunks = []
  const driver = {
    async type(t) { chunks.push(t) },
    async foreground() { return { hwnd: '1', title: 'app' } },
    async focus() { return { field: { name: 'Editor', role: 'edit', rect: [0, 0, 100, 20] } } },
    async activity() { return { cursor: { x: 1, y: 1 } } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-type-')), overlay: () => {} })
  const text = 'a'.repeat(39) + '😀' + 'b'.repeat(50)
  await engine.perform({ action: 'type', text }, () => {}, {})
  assert.equal(chunks.join(''), text)
  assert.ok(chunks.every((c) => !/[\uD800-\uDBFF]$/.test(c) && !/^[\uDC00-\uDFFF]/.test(c)), JSON.stringify(chunks))
})

test('OS type fails closed when the focused-field probe fails instead of typing blind', async () => {
  const typed = []
  const driver = {
    async type(t) { typed.push(t) },
    async foreground() { return { hwnd: '1', title: 'Login' } },
    async focus() { throw Error('focus probe timed out') },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-type-focus-')), overlay: () => {} })
  await assert.rejects(
    () => engine.perform({ action: 'type', text: 'secret' }, () => {}, {}),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED' && /Could not verify the focused field/.test(e.message),
  )
  assert.deepEqual(typed, [], 'nothing may be typed when the sensitive-field guard cannot verify focus')
})

test('OS type still works when the focus probe succeeds with no focused field', async () => {
  const typed = []
  const driver = {
    async type(t) { typed.push(t) },
    async foreground() { return { hwnd: '1', title: 'Canvas' } },
    async focus() { return { hwnd: '1', field: null } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-type-nofield-')), overlay: () => {} })
  await engine.perform({ action: 'type', text: 'hello' }, () => {}, {})
  assert.equal(typed.join(''), 'hello')
})

test('coordinate click with descriptive text stays a coordinate click instead of failing label lookup', async () => {
  const clicks = []
  const driver = {
    async foreground() { return { hwnd: '1', title: 'app', process: 'app.exe' } },
    async click(p) { clicks.push(p) },
  }
  const obs = {
    id: 'obs_1', at: 1000, window: '1', title: 'app', process: 'app.exe',
    app: { hwnd: '1', title: 'app' }, items: [],
  }
  const guard = {
    review: 'never', observation: obs, bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    now: () => 1000,
    view() { return { ...this.bounds } },
    toPx(x, y) { return { x: Math.round((x / 1000) * 1000), y: Math.round((y / 1000) * 1000) } },
    hit() { return null },
    async verifyObservation() { return { ok: true } },
    async before() { return { item: null, app: { hwnd: '1', title: 'app' }, frame: null, mark: null, kind: null, policy: { mode: 'auto' } } },
    async after() { return {} },
    async ownInput() {},
    noteLastInput() {},
    findLabel() { return null },
  }
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-click-')), overlay: () => {} })
  const out = await engine.runSteps(
    [{ action: 'click', x: 100, y: 200, text: '发送', effect: 'none' }],
    { observationId: 'obs_1', requireObservation: true, verify: true },
  )
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].x, 100)
  assert.equal(clicks[0].y, 200)
  assert.match(out.result, /Clicked/)
  assert.ok(!out.notes.some((n) => /No control named/.test(n)), JSON.stringify(out.notes))
})

test('waitFor disappear fails closed when an attached browser page cannot be read', async () => {
  const driver = { foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }) }
  const guard = {
    scanItems: async () => [],
    findLabel: () => null,
    view: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  }
  const browser = {
    attachForForeground: async () => ({ ok: true }),
    hasText: async () => { throw Error('CDP timeout: Runtime.evaluate') },
  }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'eng-waittxt-')) })
  const out = await engine.waitFor({
    action: 'waitFor',
    expect: { text: '重要提示', state: 'disappear' },
    timeoutMs: 130,
    intervalMs: 60,
  })
  assert.equal(out.ok, false, 'a failed DOM read must not count as text disappearing')
})

test('waitFor appear succeeds on a DOM match even when UIA has no such label', async () => {
  const driver = { foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }) }
  let scans = 0
  const guard = {
    scanItems: async () => { scans += 1; return { items: [] } },
    findLabel: () => null,
    view: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  }
  const browser = {
    attachForForeground: async () => ({ ok: true }),
    hasText: async () => true,
  }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'eng-waittxt-')) })
  const out = await engine.waitFor({
    action: 'waitFor',
    expect: { text: '操作完成', state: 'appear' },
    timeoutMs: 500,
    intervalMs: 60,
  })
  assert.equal(out.ok, true, 'a DOM match alone must satisfy state=appear')
  assert.match(out.message, /waitFor satisfied/)
  assert.match(out.message, /DOM text found/)
  assert.equal(scans, 0, 'a DOM hit makes the UIA fallback unnecessary')
})

test('waitFor disappear fails closed while the attached DOM still contains the text', async () => {
  const driver = { foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }) }
  const guard = {
    scanItems: async () => [],
    findLabel: () => null,
    view: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  }
  const browser = {
    attachForForeground: async () => ({ ok: true }),
    hasText: async () => false,
  }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'eng-waittxt-')) })
  const out = await engine.waitFor({
    action: 'waitFor',
    expect: { text: '重要提示', state: 'disappear' },
    timeoutMs: 130,
    intervalMs: 60,
  })
  assert.equal(out.ok, false, 'DOM still containing the text must not count as disappearance')
})

test('waitFor disappear does not succeed while the label remains under another role', async () => {
  const driver = { foreground: async () => ({ hwnd: '8', title: '记事本', exe: 'notepad.exe' }) }
  const guard = {
    scanItems: async () => ({ items: [{ name: '保存', role: 'text', x: 10, y: 10 }] }),
    findLabel: () => ({ name: '保存', role: 'text', x: 10, y: 10 }),
    view: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  }
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-waitrole-')) })
  const out = await engine.waitFor({
    action: 'waitFor',
    expect: { text: '保存', role: 'button', state: 'disappear' },
    timeoutMs: 130,
    intervalMs: 60,
  })
  assert.equal(out.ok, false, 'text still visible with a different role must not count as disappeared')
})

test('workflow lock release never deletes a lock owned by another process', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-lock-'))
  const file = join(dir, 'workflows.json')
  const lock = file + '.lock'
  const release = acquireWorkflowLock(file)
  assert.equal(existsSync(lock), true)
  assert.equal(existsSync(lock + '.reap'), false, 'stale-lock reaper lock must only exist during reaping')
  // Simulate stale cleanup + acquisition by another process.
  writeFileSync(lock, 'other-process token', 'utf8')
  release()
  assert.equal(existsSync(lock), true, 'stale owner release must leave the new lock intact')
  unlinkSync(lock)

  const release2 = acquireWorkflowLock(file)
  assert.equal(existsSync(lock), true)
  release2()
  assert.equal(existsSync(lock), false, 'the matching owner still releases its own lock')

  // A crashed reaper that left both the stale lock and its stale .reap file
  // must still recover without blocking forever.
  writeFileSync(lock, 'dead-owner token', 'utf8')
  writeFileSync(lock + '.reap', 'dead-reaper', 'utf8')
  const old = new Date(Date.now() - 60000)
  utimesSync(lock, old, old)
  utimesSync(lock + '.reap', old, old)
  const release3 = acquireWorkflowLock(file)
  assert.equal(existsSync(lock), true)
  assert.equal(existsSync(lock + '.reap'), false)
  release3()
  assert.equal(existsSync(lock), false)
})

test('win-host TypeText turns lone CR into Enter and treats CRLF as a single Enter', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /if \(c == '\\r'\) continue;/, 'lone CR must not be dropped')
  const m = /public static void TypeText\(string s\) \{([\s\S]*?)\n  \}/.exec(src)
  assert.ok(m, 'TypeText exists')
  assert.match(m[1], /c == '\\r'[\s\S]*s\[i \+ 1\] == '\\n'[\s\S]*KeyEvent\(0x0D, true\)/)
  assert.match(m[1], /else if \(c == '\\n'\)[\s\S]*KeyEvent\(0x0D, true\)/)
})

test('win-host KeyEvent marks PrintScreen and NumLock as extended keys', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  const m = /static bool Extended\(ushort vk\) \{([\s\S]*?)\n  \}/.exec(src)
  assert.ok(m, 'Extended() helper exists')
  assert.match(m[1], /vk == 0x2C/, 'PrintScreen must carry KEYEVENTF_EXTENDEDKEY')
  assert.match(m[1], /vk == 0x90/, 'NumLock must carry KEYEVENTF_EXTENDEDKEY')
})

test('step signature keeps nested window fields distinct and order-independent', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const base = { action: 'click', x: 10, y: 10 }
  const a = guard.signature({ ...base, window: { hwnd: '1', extra: { a: 1, b: 2 } } }, '100')
  const aReordered = guard.signature({ ...base, window: { extra: { b: 2, a: 1 }, hwnd: '1' } }, '100')
  const b = guard.signature({ ...base, window: { hwnd: '1', extra: { a: 9, b: 2 } } }, '100')
  assert.equal(a, aReordered)
  assert.notEqual(a, b, 'nested window fields must not collapse to {} in the repeat signature')
})

test('probeTransition treats an in-place title change as a UI transition for later spatial steps', async () => {
  const driver = {
    foreground: async () => ({ hwnd: '100', process: 'Chrome_WidgetWin_1', title: 'New page' }),
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const before = { fg: { hwnd: '100', process: 'Chrome_WidgetWin_1', title: 'Old page' } }
  const got = await guard.probeTransition(before, { delayMs: 0 })
  assert.equal(got?.transition, 'WindowChanged')
  assert.match(got.detail, /title changed/)
})

test('ResponsesClient keeps a text placeholder for a user image whose bytes are unavailable', () => {
  const client = new ResponsesClient({ baseURL: 'http://127.0.0.1:1/v1', apiKey: 'k', model: 'm' })
  const body = client.bodyFor({
    messages: [
      { role: 'user', content: [{ type: 'image', attachment: 'missing-ref' }] },
    ],
    tools: [],
    imageData: new Map(),
  })
  assert.equal(body.input.length, 1, 'an image-only user turn must not disappear from history')
  assert.deepEqual(body.input[0], { role: 'user', content: [{ type: 'input_text', text: '[screenshot unavailable]' }] })
})

test('waitForForegroundChange checks the foreground immediately instead of sleeping first', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-fg-')) })
  d.foreground = async () => ({ hwnd: '20', title: 'New' })
  const t0 = performance.now()
  const got = await d.waitForForegroundChange({ hwnd: '10', title: 'Old' }, 5000)
  const elapsed = performance.now() - t0
  assert.equal(got.hwnd, '20')
  assert.ok(elapsed < 120, `first foreground poll must happen before any wait (took ${Math.round(elapsed)}ms)`)
})

test('ambiguous CDP insertText failure does not fall back to OS typing and duplicate text', async () => {
  let typed = 0
  const driver = {
    foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }),
    type: async () => { typed++ },
    focus: async () => ({ field: null }),
  }
  const guard = {
    review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
    ownInput: async () => {}, stays: async () => {},
    toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }),
    sanitizeFocus: (x) => x,
  }
  const browser = {
    enabled: true,
    attachForForeground: async () => ({ ok: true }),
    typeActive: async () => {
      const e = Error('CDP timeout: Input.insertText')
      e.ambiguousInput = true
      throw e
    },
  }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'eng-ambig-type-')) })
  await assert.rejects(
    () => engine.runSteps([{ action: 'type', text: 'hello', effect: 'none' }], { skipReview: true, verify: false }),
    /CDP timeout: Input\.insertText/,
  )
  assert.equal(typed, 0, 'OS keyboard fallback must not re-type text after an ambiguous CDP insert')
})

test('ambiguous CDP press failure does not fall back to the OS keyboard and duplicate the key', async () => {
  let pressed = 0
  const driver = {
    foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }),
    press: async () => { pressed++ },
  }
  const guard = {
    review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
    ownInput: async () => {}, stays: async () => {},
    toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }),
    sanitizeFocus: (x) => x,
  }
  const browser = {
    enabled: true,
    attachForForeground: async () => ({ ok: true }),
    supportsShortcut: () => true,
    pressShortcut: async () => {
      const e = Error('CDP timeout: Input.dispatchKeyEvent')
      e.ambiguousInput = true
      throw e
    },
  }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'eng-ambig-press-')) })
  await assert.rejects(
    () => engine.runSteps([{ action: 'press', text: 'enter', effect: 'none' }], { skipReview: true, verify: false }),
    /CDP timeout: Input\.dispatchKeyEvent/,
  )
  assert.equal(pressed, 0, 'OS keyboard fallback must not press the same key after an ambiguous CDP dispatch')
})

test('BrowserCDP.pressShortcut marks failed input dispatch as ambiguousInput', async () => {
  const browser = new BrowserCDP({})
  browser.rawEvaluate = async () => ({ sensitive: false })
  browser.cdp = async () => { throw Error('CDP WebSocket timeout') }
  await assert.rejects(() => browser.pressShortcut('a'), (e) => e?.ambiguousInput === true)
})

test('BrowserCDP.typeActive marks a failed insertText as ambiguousInput', async () => {
  const browser = new BrowserCDP({})
  browser.rawEvaluate = async () => ({ ok: true })
  browser.cdp = async () => { throw Error('CDP WebSocket timeout') }
  await assert.rejects(() => browser.typeActive('hello'), (e) => e?.ambiguousInput === true)
})

test('ambiguous CDP scroll failure does not fall back to the OS wheel and scroll twice', async () => {
  let scrolled = 0
  const driver = {
    foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }),
    scroll: async () => { scrolled++ },
  }
  const guard = {
    review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
    ownInput: async () => {}, stays: async () => {},
    toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }),
    sanitizeFocus: (x) => x,
  }
  const browser = {
    enabled: true,
    attachForForeground: async () => ({ ok: true }),
    scrollBy: async () => {
      const e = Error('CDP timeout: Input.dispatchMouseEvent mouseWheel')
      e.ambiguousInput = true
      throw e
    },
  }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'eng-ambig-scroll-')) })
  await assert.rejects(
    () => engine.runSteps([{ action: 'scroll', dy: 600, effect: 'none' }], { skipReview: true, verify: false }),
    /CDP timeout: Input\.dispatchMouseEvent/,
  )
  assert.equal(scrolled, 0, 'OS wheel fallback must not repeat a scroll after an ambiguous CDP dispatch')
})

test('BrowserCDP.scrollBy marks failed wheel dispatch as ambiguousInput', async () => {
  const browser = new BrowserCDP({})
  browser.rawEvaluate = async () => ({ width: 1000, height: 800 })
  browser.cdp = async () => { throw Error('CDP WebSocket timeout') }
  await assert.rejects(() => browser.scrollBy(500), (e) => e?.ambiguousInput === true)
})

test('host setvalue keeps success even if restoring the background window fails', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  const start = src.indexOf("'setvalue' {")
  assert.ok(start > 0)
  const block = src.slice(start, start + 2200)
  const setAt = block.indexOf('$pat.SetValue')
  assert.ok(setAt > 0)
  const afterSet = block.slice(setAt, setAt + 500)
  assert.match(afterSet, /if \(\$borrow\) \{\s*try \{[^}]*RestoreAfterBackground[^}]*\} catch \{\}\s*\}/,
    'RestoreAfterBackground after SetValue must be inside its own try/catch so a restore error cannot return false')
})

test('takeover and overlay stale-pid cleanup verifies the process is still our helper before killing it', () => {
  for (const [name, script] of [['takeover.ps1', 'takeover'], ['overlay.ps1', 'overlay']]) {
    const src = readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8')
    const kill = src.indexOf('Stop-Process -Id $old -Force')
    assert.ok(kill > 0, `${name} still replaces a previous helper`)
    const guard = src.slice(Math.max(0, kill - 700), kill)
    assert.match(guard, /Get-CimInstance Win32_Process/, `${name} inspects the old PID before stopping it`)
    assert.ok(guard.includes(`CommandLine -match '${script}\\.ps1'`), `${name} only kills a process whose command line is the ${script} helper`)
  }
})

test('afterMark still reports a mid-action window switch when diffMark is lost', async () => {
  const driver = {
    foreground: async () => ({ hwnd: '200', title: 'Other', rect: [0, 0, 1000, 1000] }),
    diffMark: async () => null,
  }
  const guard = new Guard({
    driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0, now: () => 1000,
  })
  guard.focusBefore = { hwnd: '100' }
  const step = { action: 'type', text: 'hello', effect: 'none' }
  const before = { mark: { left: 0, top: 0, width: 1000, height: 1000 }, app: { hwnd: '100' }, frame: null }
  const out = await guard.after(step, before, { actedAt: 900 })
  assert.equal(out.status, 'strayed')
  assert.equal(out.stop, true)
  assert.equal(guard.focusBefore, null)
})

test('afterMark falls back to frame compare when the in-memory mark is lost', async () => {
  let compared = 0
  const driver = {
    foreground: async () => ({ hwnd: '100', title: 'App', rect: [0, 0, 1000, 1000] }),
    diffMark: async () => null,
    captureFrame: async () => ({ png: Buffer.from('after'), left: 0, top: 0, width: 1000, height: 1000 }),
    compare: async () => { compared++; return { changed: 40, mismatch: false } },
  }
  const guard = new Guard({
    driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0, now: () => 1000,
  })
  const step = { action: 'click', x: 500, y: 500, effect: 'none' }
  const before = {
    mark: { left: 0, top: 0, width: 1000, height: 1000 },
    frame: { png: Buffer.from('before'), left: 0, top: 0, width: 1000, height: 1000 },
    app: { hwnd: '100' },
  }
  const out = await guard.after(step, before, { actedAt: 900 })
  assert.equal(compared, 1)
  assert.equal(out.changed, true)
  assert.equal(out.status, 'changed')
})

test('afterMark marks verification unverified when the mark is lost and no frame fallback exists', async () => {
  const driver = {
    foreground: async () => ({ hwnd: '100', title: 'App', rect: [0, 0, 1000, 1000] }),
    diffMark: async () => null,
  }
  const guard = new Guard({
    driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0, now: () => 1000,
  })
  const step = { action: 'click', x: 500, y: 500, effect: 'none' }
  const before = {
    mark: { left: 0, top: 0, width: 1000, height: 1000 },
    frame: null,
    app: { hwnd: '100' },
  }
  const out = await guard.after(step, before, { actedAt: 900 })
  assert.equal(out.status, 'skipped')
  assert.equal(out.changed, false)
  assert.equal(guard.unverified, true)
})

test('driver shortcuts runs in a one-shot process and never occupies the RPC host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drv-shortcut-'))
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  let killed = 0
  child.kill = () => { killed++ }
  let stdinRaw = ''
  child.stdin.on('data', (c) => { stdinRaw += c.toString() })
  let spawned = null
  const driver = new WindowsDriver({
    dataDir: dir,
    spawnImpl: (file, args, opts) => {
      spawned = { file, args, opts }
      queueMicrotask(() => {
        child.stdout.write(JSON.stringify({
          shortcuts: [{ keys: 'Ctrl+S', use: '保存', role: 'menuitem' }],
          scanned: 4, expanded: 1, truncated: false, stale: false, ms: 25,
        }) + '\n')
        child.emit('close', 0)
      })
      return child
    },
  })
  const out = await driver.shortcuts({ hwnd: '77', maxMs: 800 })
  assert.equal(driver.child, null, 'shortcut scan must not start or reuse the long-lived RPC host')
  assert.equal(driver.shortcutScan, null)
  assert.ok(spawned.args.includes('-Shortcuts'))
  assert.deepEqual(JSON.parse(stdinRaw.trim()), { maxItems: 160, maxNodes: 600, maxMs: 800, hwnd: '77' })
  assert.equal(killed, 0)
  assert.equal(out.shortcuts[0].keys, 'Ctrl+S')
  assert.equal(out.scanned, 4)
  assert.equal(out.expanded, 1)
})

test('driver stop cancels a pending one-shot shortcut scan', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drv-shortcut-stop-'))
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  let killed = 0
  child.kill = () => { killed++ }
  const driver = new WindowsDriver({ dataDir: dir, spawnImpl: () => child })
  const pending = driver.shortcuts({ hwnd: '77' })
  await delay(5)
  driver.stop()
  assert.equal(await pending, null)
  assert.equal(killed, 1)
  assert.equal(driver.shortcutScan, null)
})

test('sseData stops reading immediately after [DONE] even if the connection stays open', async () => {
  let closed = false
  const res = {
    setEncoding() {},
    [Symbol.asyncIterator]() {
      return {
        async next() { return { done: false, value: 'data: [DONE]\n\n' } },
        async return() { closed = true; return { done: true, value: undefined } },
      }
    },
  }
  const gen = sseData(res)
  const first = await gen.next()
  assert.equal(first.value, '[DONE]')
  const second = await Promise.race([
    gen.next().then((r) => ({ r })),
    delay(500).then(() => ({ timeout: true })),
  ])
  assert.equal(second.timeout, undefined, 'generator must finish after [DONE] without waiting for EOF')
  assert.equal(second.r.done, true)
  assert.equal(closed, true)
})

test('guard signature distinguishes browser refs, browser text and window bindings', () => {
  const guard = new Guard({
    driver: {
      async foreground() { return { hwnd: 1, title: 'Chrome', exe: 'chrome.exe', process: 'Chrome_WidgetWin_1' } },
      async focus() { return null },
    },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  assert.notEqual(
    guard.signature({ action: 'click', browserRef: 'e1' }, 1),
    guard.signature({ action: 'click', browserRef: 'e2' }, 1),
  )
  assert.notEqual(
    guard.batchSignature([{ action: 'click', browser_ref: 'e1', effect: 'none' }]),
    guard.batchSignature([{ action: 'click', browser_ref: 'e2', effect: 'none' }]),
  )
  assert.notEqual(
    guard.batchSignature([{ action: 'type', browser_text: '搜索框', effect: 'none' }]),
    guard.batchSignature([{ action: 'type', browser_text: '发送', effect: 'none' }]),
  )
  assert.notEqual(
    guard.batchSignature([{ action: 'click', x: 10, y: 10, window: '1' }]),
    guard.batchSignature([{ action: 'click', x: 10, y: 10, window: '2' }]),
  )
  assert.notEqual(
    guard.batchSignature([{ action: 'click', x: 10, y: 10, window: { title: 'Chat', hwnd: '1' } }]),
    guard.batchSignature([{ action: 'click', x: 10, y: 10, window: { title: 'Chat', hwnd: '2' } }]),
    'object window targets must not collapse to [object Object] in the signature',
  )
  assert.notEqual(
    guard.signature({ action: 'click', x: 10, y: 10, window: { title: 'Chat', hwnd: '1' } }, 1),
    guard.signature({ action: 'click', x: 10, y: 10, window: { title: 'Chat', hwnd: '2' } }, 1),
  )
})

test('win-host scan and snapshot reuse bind the measured foreground hwnd and JPEG options', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  assert.match(src, /function Get-NumberedItems\(\[int\]\$maxItems, \$cap = \$null, \[long\]\$hwnd = 0\)/)
  assert.match(src, /\$raw = Uia-Items 300 64 \$hwnd/)
  assert.match(src, /\$items = @\(Get-NumberedItems 30 \$cap \(\[long\]\$fgSnap\.hwnd\)\)/)
  assert.match(src, /\[string\]\$reuse\.maxEdge -eq "\$maxEdge"/)
  assert.match(src, /\[string\]\$reuse\.quality -eq "\$quality"/)
  assert.match(src, /function Get-FocusedFieldInfo\(\[long\]\$HwndHint = 0\)/)
  assert.match(src, /if \(\$fgPid -gt 0 -and \$fhPid -gt 0 -and \$fgPid -ne \$fhPid\) \{ return \$null \}/)
  assert.match(src, /field = \(Get-FocusedFieldInfo \$hwnd\)/)
  assert.match(src, /\$field = Get-FocusedFieldInfo \$hwnd/)
})

test('guard UIA refresh/scan binds the scan to the measured foreground window', async () => {
  const uiaArgs = []
  const driver = {
    async foreground() { return { hwnd: '4242', title: 'Doc', rect: [0, 0, 1000, 700], dpi: 96 } },
    async focus() { return null },
    async uia(opts) { uiaArgs.push(opts); return [] },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 700 }, review: 'never', settle: 0 })
  await guard.refreshItems({ force: true, newObservation: true })
  await guard.scanItems()
  assert.equal(uiaArgs.length, 2)
  assert.equal(uiaArgs[0].hwnd, '4242')
  assert.equal(uiaArgs[1].hwnd, '4242')
})

test('waitForForegroundChange surfaces abort checks instead of waiting out the timeout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drv-wait-abort-'))
  const driver = new WindowsDriver({ dataDir: dir, spawnImpl: () => { throw Error('unused') } })
  driver.foreground = async () => ({ hwnd: '1', title: 'same' })
  const t0 = Date.now()
  let checks = 0
  await assert.rejects(
    () => driver.waitForForegroundChange({ hwnd: '1', title: 'same' }, 5000, () => {
      checks += 1
      const e = new Error('aborted by user'); e.name = 'AbortError'; throw e
    }),
    /aborted by user/,
  )
  assert.ok(checks >= 1)
  assert.ok(Date.now() - t0 < 1000, 'abort must not wait for the full 5s timeout')
})

test('win-host focused-field password label heuristic excludes document nodes', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /-not \$isPass -and \(\$role -eq 'edit' -or \$role -eq 'document'\)/)
  assert.match(src, /-not \$isPass -and \(\$role -eq 'edit' -or \$role -eq 'combobox'\)/)
  // UIA item and focus reports share one expanded sensitive-field heuristic.
  assert.match(src, /function Test-SensitiveField\(\[string\]\$aid, \[string\]\$label\)/)
  assert.match(src, /Test-SensitiveField \$autoId \$name/)
  assert.match(src, /Test-SensitiveField \$aid \$name/)
  assert.match(src, /card\\s\*number/)
  // Sensitive field automation ids never leave the host process.
  assert.match(src, /automationId = \$\(if \(\$sensitive\) \{ '' \} else \{ \$autoId \}\)/)
  assert.match(src, /automationId = \$\(if \(\$isPass\) \{ '' \} else \{ \$aid \}\)/)
})

test('normalizeShortcut dedupes primary and ctrl as the same modifier', async () => {
  const { normalizeShortcut } = await import('../commands.js')
  assert.equal(normalizeShortcut('Ctrl + Primary + A'), 'ctrl+a')
  assert.equal(normalizeShortcut('Command + Ctrl + C'), 'primary+c')
  assert.equal(normalizeShortcut('Primary + Shift + S'), 'primary+shift+s')
})

test('first-step workflow setValue verifies the recorded window before writing through UIA', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-first-setvalue-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'first-setvalue', goal: 'x', windowTitle: '主窗口',
    steps: [{ action: 'setValue', text: 'hello', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '输入框', role: 'edit' }, expect: { stable: true } }],
  })
  const field = { name: '输入框', role: 'edit', x: 100, y: 100, w: 200, h: 30, settable: true, iid: 'iid-1', target: { window: '999' } }
  const guard = {
    observation: null, ocr: null,
    async map() {
      guard.observation = { window: '999', title: '其他窗口', items: [field] }
      return guard.observation
    },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow first-setvalue', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'setValue' || c.action === 'type'), false, 'must not write into a different window')
})

test('win-host shortcut scanner accepts every named key the Node chord validator accepts', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  const line = src.split(/\r?\n/).find((l) => l.includes('$s -notmatch'))
  assert.ok(line, 'Normalize-AccelText validator must exist')
  for (const key of ['capslock', 'numlock', 'scrolllock', 'pause', 'menu', 'insert', 'printscreen']) {
    assert.match(line, new RegExp('\\|' + key + '(?:\\||\\)|$|\\$)'), `win-host chord regex must allow ${key}`)
  }
})

test('win-host invoke keeps success even if restoring the background window fails', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  const block = src.slice(src.indexOf("'invoke' {"), src.indexOf("'setvalue' {"))
  assert.match(block, /\$pat\.Invoke\(\)/)
  assert.match(block, /if \(\$borrow\) \{ try \{ Start-Sleep -Milliseconds 60; \[OSK\]::RestoreAfterBackground\(\$target\) \} catch \{\} \}/)
  assert.doesNotMatch(block, /\$pat\.Invoke\(\)\s*\r?\n\s*if \(\$borrow\) \{ Start-Sleep -Milliseconds 60; \[OSK\]::RestoreAfterBackground\(\$target\) \}/)
})