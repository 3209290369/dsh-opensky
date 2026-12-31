import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner } from '../live.js'
import { desktopQueue, mayRestoreDesktop } from '../runtime/session.js'
import { dispatchRound } from '../live-round.js'
import { engineOpenHandlers } from '../runtime/engine-perform-open.js'
import { createActTool } from '../runtime/tool-act.js'
import { runActCall, runActOpenBatch } from '../runtime/tool-act-run.js'
import { planRound, openBatchPrefix } from '../runtime/live-round-plan.js'
import { createActSessions } from '../runtime/tool-act-session.js'
import { refreshCallSnapshot } from '../runtime/live-call-start-refresh.js'
import { prepareNotepadBlank, notepadFreshMessage, notepadFallbackMessage } from '../runtime/notepad-open-ready.js'
import { waitForSaveAsDialog } from '../runtime/live-save-dialog.js'
import { runGuardedCall } from '../runtime/live-call-start-batch.js'
import { liveCallStartMethods } from '../runtime/live-call-start.js'
import { finishDeferredReflection } from '../runtime/engine-steps.js'
import { appendDiag } from '../runtime/diagnostics.js'
import { toleranceSettle, parseSettleSample, settleDiffUnstable, settleWindowStart, deferToleranceSettle } from '../runtime/live-settle-diff.js'
import { acquireFrame, probeCaptureResult } from '../runtime/capture.js'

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

test('light annotatedSnap requests a plain frame without UIA and still rebinds the observation', async () => {
  const requests = []
  let uiaCalls = 0
  const driver = {
    snap: async (req) => {
      requests.push(req)
      return {
        jpeg: Buffer.from('plain-frame'), foreground: fg,
        width: 1280, height: 1024,
        screen: { x: fg.rect[0], y: fg.rect[1], width: fg.rect[2], height: fg.rect[3] },
        capture: { x: fg.rect[0], y: fg.rect[1], w: fg.rect[2], h: fg.rect[3], mode: 'window' },
        monitor: { index: 1 },
      }
    },
    foreground: async () => fg,
    uia: async () => { uiaCalls++; return [good] },
  }
  const guard = new Guard({ driver, bounds })
  const runner = makeRunner(driver, guard)
  const frame = await runner.annotatedSnap({ light: true })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].numbers, undefined, 'light snap must not request numbered UIA badges')
  assert.equal(uiaCalls, 0, 'light snap must not fall back to a guard UIA scan')
  assert.equal(frame.controls, '')
  assert.equal(frame.obsId, guard.observation.id)
  assert.equal(guard.observation.window, fg.hwnd)
  assert.equal(guard.observation.items.length, 0)
  assert.equal(runner.lastSnap.items.length, 0)
})

test('cold pure-keyboard action uses a light first frame, targeted or pointer steps keep full frame', async () => {
  const signal = new AbortController().signal
  const makeFake = ({ steps, expired = false, priorSnap = false }) => {
    const snaps = []
    const calls = []
    let n = 0
    const guard = {
      observation: expired ? { id: 'old-obs', expiresAt: 1 } : null,
      now: () => 1000,
    }
    const runner = {
      engine: { guard }, currentObsId: null, turnObsId: null, lastCallPerf: null, snapTrace: [],
      lastSnap: priorSnap ? { ref: { id: 'prev-shot' }, fg: { hwnd: '1', title: 'Editor' } } : null,
      async annotatedSnap(opts) {
        snaps.push(opts)
        n++
        const obsId = `obs-${n}`
        const ref = { id: `shot-${n}` }
        guard.observation = { id: obsId, expiresAt: Infinity }
        runner.lastSnap = { ref, fg: { hwnd: '1', title: 'Editor' } }
        runner.currentObsId = obsId
        return { ref, controls: '', obsId, fg: runner.lastSnap.fg, monitor: { index: 1 }, capture: { mode: 'full' } }
      },
      invalidateSnapForFailure() {
        guard.observation = null
        runner.lastSnap = null
        runner.currentObsId = null
      },
      startCall(block, actualSteps, actualSignal, opts) {
        calls.push({ block, steps: actualSteps, opts })
        return {
          promise: Promise.resolve({
            res: { result: 'keyboard done', notes: [], marks: [] },
            readOnly: false, ref: { id: 'after' }, attachImage: true, snapError: null,
            controls: '', browser: '', obsId: 'obs-after', keptObsId: null,
            monitor: { index: 1 }, capture: { mode: 'full' }, appCard: '',
            zoomRef: null, zoomMeta: null, fg: runner.lastSnap.fg,
          }),
        }
      },
      formatMonitorLine: () => 'Monitor 1',
      diag() {},
    }
    return { runner, snaps, calls, steps }
  }
  const run = async (opts) => {
    const fake = makeFake(opts)
    const out = await runActCall({ runner: fake.runner, steps: opts.steps, args: {}, signal })
    return { ...fake, out }
  }

  const keyboard = await run({ steps: [
    { action: 'press', text: 'ctrl+a', effect: 'none' },
    { action: 'press', text: 'down', repeat: 2, effect: 'none' },
    { action: 'type', text: 'hello', window: { hwnd: '1' }, effect: 'none' },
  ] })
  assert.equal(keyboard.snaps.length, 1)
  assert.equal(keyboard.snaps[0].light, true, 'cold plain keyboard action only needs a light first frame')
  assert.equal(keyboard.snaps[0].signal, signal)
  assert.equal(keyboard.calls.length, 1)
  assert.equal(keyboard.out.ok, true)

  const expired = await run({
    steps: [{ action: 'press', text: 'tab', effect: 'none' }], expired: true, priorSnap: true,
  })
  assert.equal(expired.snaps.length, 1)
  assert.equal(expired.snaps[0].light, true, 'expired observation refresh also stays light for plain keyboard steps')

  const click = await run({ steps: [{ action: 'click', x: 10, y: 20, effect: 'none' }] })
  assert.equal(click.snaps[0].light, undefined, 'pointer steps must keep the full numbered first frame')

  const browserType = await run({
    steps: [{ action: 'type', text: 'hello', browser_ref: 'b1_1', effect: 'none' }],
  })
  assert.equal(browserType.snaps[0].light, undefined, 'browser_ref typing keeps the full first frame')
})

test('runGuardedCall light intermediate keyboard batch skips settle and full snapshot extras', async () => {
  const events = []
  const host = {
    engine: {
      guard: { ocr: null }, lastOpenedWindow: null,
      async exclusive(fn) { return fn() },
      async runSteps() { return { result: 'type done', notes: [], mutated: true } },
    },
    async waitScreenSettled(opts) { events.push(['settle', opts?.skip === true]) },
    async annotatedSnap(opts) {
      events.push(['snap', opts?.light === true])
      return { ref: { id: 'r1' }, controls: '', obsId: 'obs1', fg, monitor: { index: 1 } }
    },
    async browserHint() { events.push(['browser']); return 'hint' },
    shortcutCardFor() { events.push(['shortcut']); return 'card' },
    observationSnapshot() { return { id: 'obs1' } },
    lastSnap: { ref: { id: 'r1' }, fg, key: 1, monitor: { index: 1 }, capture: null },
    diag() {},
  }
  const signal = new AbortController().signal
  const lightOut = await runGuardedCall(host, [{ action: 'type', text: 'hi', effect: 'none' }], signal, {
    boundObsId: null, beforeObs: null, monitorChanged: false, knownCount: 1,
    taskWindow: null, screenshot: 'auto', waitForSaveDialog: false, lightWhen: () => true,
  }, {})
  assert.deepEqual(events, [['settle', true], ['snap', true]])
  assert.equal(lightOut.controls, '')
  assert.equal(lightOut.browser, '')
  assert.equal(lightOut.appCard, '')

  events.length = 0
  const fullOut = await runGuardedCall(host, [{ action: 'type', text: 'hi', effect: 'none' }], signal, {
    boundObsId: null, beforeObs: null, monitorChanged: false, knownCount: 1,
    taskWindow: null, screenshot: 'auto', waitForSaveDialog: false, lightWhen: () => false,
  }, {})
  assert.deepEqual(events, [['settle', false], ['snap', false], ['browser'], ['shortcut']])
  assert.equal(fullOut.appCard, 'card')

  events.length = 0
  let consulted = false
  await runGuardedCall(host, [{ action: 'click', x: 10, y: 20, effect: 'none' }], signal, {
    boundObsId: null, beforeObs: null, monitorChanged: false, knownCount: 1,
    taskWindow: null, screenshot: 'auto', waitForSaveDialog: false,
    lightWhen: () => { consulted = true; return true },
  }, {})
  assert.equal(consulted, false, 'pointer batches never use the keyboard light path')
  assert.deepEqual(events.slice(0, 2), [['settle', false], ['snap', false]])
})

test('runGuardedCall defers live batch reflection until the full post-call snapshot is bound', async () => {
  const events = []
  const snapshotObservation = {
    id: 'obs-new', itemsScanned: true, app: fg,
    items: [{ name: 'Refresh', role: 'button', x: 500, y: 200, w: 80, h: 40, focused: false }],
  }
  const guard = {
    ocr: null, observation: null,
    controlsFromGrid(items) {
      return items.slice(0, 80).map((it) => ({ name: it.name, role: it.role, x: it.x, y: it.y, w: it.w, h: it.h, focused: it.focused === true }))
    },
    async reflectBatch(before, after, steps, opts) {
      events.push(['reflect', after.controls.map((c) => c.name), after.uiaCount])
      return { reflection: { classification: 'Changed', action: 'Continue', pause: false, stop: false }, message: 'Changed: refreshed.' }
    },
  }
  let stepsOpts = null
  const host = {
    engine: {
      guard, lastOpenedWindow: null,
      async exclusive(fn) { return fn() },
      async runSteps(steps, opts) {
        stepsOpts = opts
        events.push(['steps', opts.deferReflect])
        const res = { result: 'pressed', notes: [], mutated: true }
        if (opts.deferReflect === true) res.pendingReflect = { before: { obsId: 'before' }, after: { obsId: 'after', focus: { id: '', name: '', rect: null }, controls: [], uiaHash: '', uiaCount: 0, fg: { hwnd: '' } }, steps, targetRect: null }
        return res
      },
    },
    async waitScreenSettled(opts) { events.push(['settle', opts?.skip === true]) },
    async annotatedSnap() { events.push(['snap']); guard.observation = snapshotObservation; return { ref: { id: 'r1' }, controls: 'controls', obsId: 'obs-new', fg, monitor: { index: 1 } } },
    async browserHint() { return '' },
    shortcutCardFor() { return '' },
    observationSnapshot() { return { id: 'obs-new' } },
    lastSnap: { ref: { id: 'r1' }, fg, key: 1, monitor: { index: 1 }, capture: null },
    diag() {},
  }
  const signal = new AbortController().signal
  const opts = { boundObsId: null, beforeObs: null, monitorChanged: false, knownCount: 1, taskWindow: null, screenshot: 'auto', waitForSaveDialog: false }
  const full = await runGuardedCall(host, [{ action: 'press', text: 'a', effect: 'none' }], signal, opts, {})
  assert.equal(stepsOpts.deferReflect, true)
  assert.deepEqual(events.slice(0, 3), [['steps', true], ['settle', false], ['snap']])
  assert.deepEqual(events[3], ['reflect', ['Refresh'], 1])
  assert.equal(full.res.reflection.classification, 'Changed')
  assert.equal(full.res.notes.includes('Changed: refreshed.'), true)
  assert.equal('pendingReflect' in full.res, false)

  events.length = 0
  const light = await runGuardedCall(host, [{ action: 'press', text: 'a', effect: 'none' }], signal, { ...opts, lightWhen: () => false }, {})
  assert.equal(stepsOpts.deferReflect, undefined, 'light-capable calls keep the existing inline reflection path')
  assert.equal(light.res.reflection, undefined, 'no pending payload means no deferred work')
})

test('runGuardedCall open lead-in frame is light only for a verified-ready open result', async () => {
  const events = []
  let resultText = 'Opened Notepad with a fresh blank tab. If the task asks to save: ...'
  const host = {
    engine: {
      guard: { ocr: null }, lastOpenedWindow: null,
      async exclusive(fn) { return fn() },
      async runSteps() { return { result: resultText, notes: [], mutated: true } },
    },
    async waitScreenSettled(opts) { events.push(['settle', opts?.skip === true]) },
    async annotatedSnap(opts) {
      events.push(['snap', opts?.light === true])
      return { ref: { id: 'open-frame' }, controls: '', obsId: 'obs-open', fg, monitor: { index: 1 } }
    },
    async browserHint() { events.push(['browser']); return 'hint' },
    shortcutCardFor() { events.push(['shortcut']); return 'card' },
    observationSnapshot() { return { id: 'obs-open' } },
    lastSnap: { ref: { id: 'open-frame' }, fg, key: 1, monitor: { index: 1 }, capture: null },
    diag() {},
  }
  const signal = new AbortController().signal
  const lightFinalWhen = (res) => /^Opened Notepad with a fresh blank tab\./.test(String(res?.result || '').trim())
  const opts = {
    boundObsId: null, beforeObs: null, monitorChanged: false, knownCount: 1,
    taskWindow: null, screenshot: 'auto', waitForSaveDialog: false, lightFinalWhen,
  }
  const ready = await runGuardedCall(host, [{ action: 'open', text: 'notepad', effect: 'none' }], signal, opts, {})
  assert.deepEqual(events, [['settle', true], ['snap', true]], 'verified-ready open keeps only a plain lead-in frame')
  assert.equal(ready.controls, '')
  assert.equal(ready.browser, '')
  assert.equal(ready.appCard, '')

  events.length = 0
  resultText = 'Opened Notepad. A startup path alert or restored tab may still be present: inspect the fresh frame before typing.'
  const fallback = await runGuardedCall(host, [{ action: 'open', text: 'notepad', effect: 'none' }], signal, opts, {})
  assert.deepEqual(events, [['settle', false], ['snap', false], ['browser'], ['shortcut']], 'unverified open still returns a full settled numbered frame')
  assert.equal(fallback.appCard, 'card')
})

test('refreshCallSnapshot overlaps browser DOM observation with the native snapshot and falls back on a foreground mismatch', async () => {
  const events = []
  let releaseSnap; let releaseObserve
  const snapGate = new Promise((r) => { releaseSnap = r })
  const obsGate = new Promise((r) => { releaseObserve = r })
  const browser = {
    enabled: true,
    async observe(fg, opts) {
      events.push(['observe-start', opts.observationId])
      await obsGate
      events.push(['observe-done'])
      return { obsId: 'cdp_1', title: 'Page', url: 'https://example.test', elements: [] }
    },
    bindScreenObservation(obsId, token) { events.push(['bind', obsId, token]); return obsId === 'obs-9' && token === 'cdp_1' },
    invalidate() { events.push(['invalidate']) },
  }
  const host = {
    driver: { async foreground() { return { hwnd: '1', title: 'Page - Chrome' } } },
    browser,
    formatBrowserHint(page) { return `DOM:${page.title}` },
    async annotatedSnap() {
      events.push(['snap-start']); await snapGate; events.push(['snap-done'])
      return { ref: 'r1', controls: 'c', obsId: 'obs-9', fg: { hwnd: '1', title: 'Page - Chrome' }, monitor: { index: 1 } }
    },
    async browserHint() { events.push(['sequential']); return 'seq' },
    invalidateSnapForFailure() { events.push(['invalidate-fail']) },
  }
  const signal = new AbortController().signal
  const pending = refreshCallSnapshot(host, [], {}, null, false, signal)
  await new Promise((r) => setTimeout(r, 0))
  assert.ok(events.some((e) => Array.isArray(e) && e[0] === 'observe-start'), 'browser observation starts while the snapshot is pending')
  assert.equal(events.some((e) => Array.isArray(e) && e[0] === 'bind'), false)
  releaseObserve(); await new Promise((r) => setTimeout(r, 0)); releaseSnap()
  const out = await pending
  assert.equal(out.browser, 'DOM:Page')
  assert.equal(out.obsId, 'obs-9')
  assert.equal(out.snapError, null)
  assert.deepEqual(events.filter((e) => Array.isArray(e) && e[0] === 'bind'), [['bind', 'obs-9', 'cdp_1']])
  assert.equal(events.some((e) => Array.isArray(e) && e[0] === 'sequential'), false)

  const mismatchEvents = []
  const mismatchHost = {
    driver: { async foreground() { return { hwnd: '1', title: 'Old - Chrome' } } },
    browser: {
      enabled: true,
      async observe() { return { obsId: 'cdp_old', title: 'Old', url: 'https://old.test', elements: [] } },
      bindScreenObservation() { mismatchEvents.push('bind'); return true },
      invalidate() { mismatchEvents.push('invalidate') },
    },
    formatBrowserHint() { return 'stale DOM' },
    async annotatedSnap() { return { ref: 'r2', controls: '', obsId: 'obs-10', fg: { hwnd: '1', title: 'New - Chrome' }, monitor: null } },
    async browserHint(obsId, fg) { mismatchEvents.push(`sequential:${obsId}:${fg.title}`); return 'fresh' },
    invalidateSnapForFailure() { mismatchEvents.push('fail') },
  }
  const freshOut = await refreshCallSnapshot(mismatchHost, [], {}, null, false, signal)
  assert.equal(freshOut.browser, 'fresh')
  assert.deepEqual(mismatchEvents, ['invalidate', 'sequential:obs-10:New - Chrome'])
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
  assert.equal(results[1].skipped, 'Interrupted: driver disconnected. Some actions may have executed; verify before retrying.')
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

test('parseSettleSample reads the capture rect and rejects malformed samples', () => {
  assert.deepEqual(parseSettleSample('100:{X=-8,Y=10,Width=1280,Height=720}:0123456789abcdef'), {
    hwnd: '100', rect: { x: -8, y: 10, width: 1280, height: 720 },
  })
  assert.equal(parseSettleSample('one'), null)
  assert.equal(parseSettleSample('100:{X=0,Y=0,Width=0,Height=720}:0123456789abcdef'), null)
  assert.equal(parseSettleSample(null), null)
})

test('settling accepts a tolerance-stable active window without claiming reuse', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  let settles = 0; let marks = 0; let diffs = 0
  const driver = {
    async settleSample(monitor, crop) {
      assert.equal(monitor, 'auto'); assert.equal(crop, 'auto')
      settles++
      return base + 'a'
    },
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async markScreen(arg) {
      marks++
      assert.deepEqual(arg, { rect: { x: 0, y: 0, width: 1000, height: 800 } })
      return { left: 0, top: 0, width: 1000, height: 800 }
    },
    async diffMark() { diffs++; return { mismatch: false, changed: 100, total: 800000, ratio: 0.000125 } },
    async snap() { throw Error('unexpected JPEG') },
  }
  const runner = makeRunner(driver, null)
  await runner.waitScreenSettled()
  assert.equal(settles, 1)
  assert.equal(marks, 1)
  assert.equal(diffs, 1)
  assert.equal(runner._settleSampleReuse, false)
})

test('explicit liveSettleMs keeps adaptive tolerance settling and respects its minimum wait', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  let settles = 0; let marked = 0; let diffs = 0
  const driver = {
    hostKind: 'rust',
    async markSample(monitor, crop) {
      assert.equal(monitor, 'auto'); assert.equal(crop, 'auto')
      marked++
      return base + 'a'
    },
    async settleSample() { settles++; return base + settles.toString(16) },
    async markScreen() { throw Error('unexpected markScreen') },
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async diffMark() {
      diffs++
      return { mismatch: false, changed: 100, total: 800000, ratio: 0.000125 }
    },
    async snap() { throw Error('unexpected JPEG') },
  }
  const runner = makeRunner(driver, null)
  runner.liveSettleMs = 50
  const started = performance.now()
  await runner.waitScreenSettled()
  const elapsed = performance.now() - started
  assert.equal(marked, 1)
  assert.equal(settles, 0)
  assert.equal(diffs, 1)
  assert.ok(elapsed >= 40, `configured settleMs must keep its minimum wait (elapsed ${elapsed}ms)`)
  assert.ok(elapsed < 300, `configured settleMs must not fall back to the 480ms strict loop (elapsed ${elapsed}ms)`)
  assert.equal(runner._settleSampleReuse, false)
})

test('explicit liveSettleMs with deferFinal prefetches UIA and returns the deferred runner', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  let settles = 0; let marked = 0; let prefetched = 0
  const driver = {
    hostKind: 'rust',
    async markSample() { marked++; return base + 'a' },
    async prefetchUia(opts) {
      prefetched++
      assert.deepEqual(opts, { monitor: 'auto', crop: 'auto' })
      return { ok: true, items: 3 }
    },
    async settleSample() { settles++; return base + settles.toString(16) },
    async markScreen() {},
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async diffMark() { throw Error('unexpected diffMark') },
    async snap() { throw Error('unexpected JPEG') },
  }
  const runner = makeRunner(driver, null)
  runner.liveSettleMs = 30
  const pending = await runner.waitScreenSettled({ deferFinal: true })
  assert.ok(pending && typeof pending.run === 'function')
  assert.equal(marked, 1)
  assert.equal(prefetched, 1)
  assert.equal(settles, 0)
  const seen = []
  const stable = {
    ref: 'r1', fg: { hwnd: '100', rect: [0, 0, 1000, 800] },
    settleDiff: { mismatch: false, changed: 100, total: 800000 },
  }
  const out = await pending.run({
    async annotatedSnap(opts) { seen.push(opts); return stable },
  }, { signal: new AbortController().signal })
  assert.equal(out, stable)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].settleCheck, true)
  assert.equal(seen[0].usePrefetch, true)
})

test('settle window start credits only a small bounded post-action head start', () => {
  assert.equal(settleWindowStart(1000, 985), 985)
  assert.equal(settleWindowStart(1000, 900, 20), 980)
  assert.equal(settleWindowStart(1000, 1010), 1000)
  assert.equal(settleWindowStart(1000, null), 1000)
})

test('native tolerance baseline captures once through markSample instead of settleSample plus markScreen', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  let marked = 0; let settles = 0; let marks = 0; let diffs = 0
  const driver = {
    hostKind: 'rust',
    async markSample(monitor, crop) {
      assert.equal(monitor, 'auto'); assert.equal(crop, 'auto')
      marked++
      return base + 'a'
    },
    async settleSample() { settles++; throw Error('unexpected settleSample') },
    async markScreen() { marks++; throw Error('unexpected markScreen') },
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async diffMark() { diffs++; return { mismatch: false, changed: 50, total: 800000, ratio: 0.0000625 } },
  }
  const verdict = await toleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 400, delay: async () => {},
  })
  assert.equal(verdict, 'stable')
  assert.equal(marked, 1)
  assert.equal(settles, 0)
  assert.equal(marks, 0)
  assert.equal(diffs, 1)
})

test('deferred tolerance settle checks settleDiff inside the snapshot without a separate diffMark', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  let marked = 0; let marks = 0; let diffs = 0
  const driver = {
    hostKind: 'rust',
    async markSample(monitor, crop) {
      assert.equal(monitor, 'auto'); assert.equal(crop, 'auto')
      marked++
      return base + 'a'
    },
    async settleSample() { throw Error('unexpected settleSample') },
    async markScreen() { marks++; throw Error('unexpected markScreen') },
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async diffMark() { diffs++; throw Error('unexpected diffMark') },
  }
  const pending = await deferToleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 400, delay: async () => {},
  })
  assert.ok(pending && typeof pending.run === 'function')
  assert.equal(marked, 1)
  assert.equal(marks, 0)
  assert.equal(diffs, 0)
  const seen = []
  const stable = {
    ref: 'r1', fg: { hwnd: '100', rect: [0, 0, 1000, 800] },
    settleDiff: { mismatch: false, changed: 100, total: 800000 },
  }
  const out = await pending.run({
    async annotatedSnap(opts) { seen.push(opts); return stable },
    async waitScreenSettled() { throw Error('blocking settle should not run') },
  }, { keepOcr: false, signal: new AbortController().signal })
  assert.equal(out, stable)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].settleCheck, true)
  assert.equal(seen[0].deferUnstable, true)
  assert.equal(typeof seen[0].settleUnstable, 'function')
  assert.equal(typeof seen[0].settleDeadline, 'number')
  assert.equal(seen[0].keepOcr, false)
})

test('deferred tolerance settle prefetches native UIA during the settle wait and consumes it once', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  const fg = { hwnd: '100', rect: [0, 0, 1000, 800] }
  let prefetched = 0
  let pauses = 0
  const driver = {
    hostKind: 'rust',
    async markSample() { return base + 'a' },
    async prefetchUia(opts) {
      prefetched++
      assert.deepEqual(opts, { monitor: 'auto', crop: 'auto' })
      return { ok: true, items: 3 }
    },
    async settleSample() {}, async markScreen() {}, async diffMark() {},
    async foreground() { return fg },
  }
  const pending = await deferToleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 10, maxMs: 400,
    delay: async () => { pauses++ },
  })
  assert.equal(prefetched, 1)
  assert.ok(pauses >= 1, 'remaining settle wait should run after prefetch')
  const seen = []
  const snaps = [
    { ref: 'r1', fg, settleDiff: { mismatch: false, changed: 5000, total: 800000 } },
    { ref: 'r2', fg, settleDiff: { mismatch: false, changed: 10, total: 800000 } },
  ]
  const out = await pending.run({
    async annotatedSnap(o) { seen.push(o); return snaps.shift() },
  }, {})
  assert.equal(out.ref, 'r2')
  assert.equal(seen.length, 2)
  assert.equal(seen[0].settleCheck, true)
  assert.equal(seen[0].usePrefetch, true)
  assert.equal(seen[1].settleCheck, true)
  assert.equal('usePrefetch' in seen[1], false)

  const failing = {
    hostKind: 'rust',
    async markSample() { return base + 'b' },
    async prefetchUia() { throw Error('unknown action') },
    async foreground() { return fg },
    async settleSample() {}, async markScreen() {}, async diffMark() {},
  }
  const fallbackPending = await deferToleranceSettle(failing, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 400, delay: async () => {},
  })
  const calls = []
  await fallbackPending.run({
    async annotatedSnap(o) {
      calls.push(o)
      return { ref: 'r3', fg, settleDiff: { mismatch: false, changed: 1, total: 800000 } }
    },
  }, {})
  assert.equal(calls.length, 1)
  assert.equal('usePrefetch' in calls[0], false)
})

test('deferred settle retries unstable snapshot frames and falls back when the host cannot compare', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  const fg = { hwnd: '100', rect: [0, 0, 1000, 800] }
  const driver = {
    hostKind: 'rust',
    async markSample() { return base + 'a' },
    async foreground() { return fg },
    async settleSample() {}, async markScreen() {}, async diffMark() {},
  }
  const opts = { monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 400, delay: async () => {} }
  const pending = await deferToleranceSettle(driver, opts)
  pending.t0 = performance.now(); pending.maxMs = 500
  const snapshots = [
    { ref: 'r1', fg, settleDiff: { mismatch: false, changed: 5000, total: 800000 } },
    { ref: 'r2', fg, settleDiff: { mismatch: false, changed: 10, total: 800000 } },
  ]
  const seen = []
  const out = await pending.run({
    async annotatedSnap(o) { seen.push(o); return snapshots.shift() },
  }, {})
  assert.equal(out.ref, 'r2')
  assert.equal(seen.length, 2)
  assert.equal(seen.every((o) => o.settleCheck === true), true)

  const fallback = await deferToleranceSettle(driver, opts)
  const calls = []
  const plain = { ref: 'r3', fg }
  const signal = new AbortController().signal
  let settles = 0
  const out2 = await fallback.run({
    async annotatedSnap(o) {
      calls.push(o)
      return o.settleCheck ? { ref: 'bad', fg, settleDiff: { mismatch: true, changed: 1, total: 1 } } : plain
    },
    async waitScreenSettled(o) { settles++; assert.equal(o.signal, signal) },
  }, { signal })
  assert.equal(out2, plain)
  assert.equal(settles, 1)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].settleCheck, true)
  assert.equal('settleCheck' in calls[1], false)
})

test('settleDiffUnstable uses the same tolerance boundary as the deferred loop', () => {
  assert.equal(settleDiffUnstable(null), false)
  assert.equal(settleDiffUnstable({ mismatch: true, changed: 9999, total: 800000 }), false)
  assert.equal(settleDiffUnstable({ mismatch: false, changed: 9999, total: 0 }), false)
  assert.equal(settleDiffUnstable({ mismatch: false, changed: 400, total: 1000 }), false)
  assert.equal(settleDiffUnstable({ mismatch: false, changed: 401, total: 1000 }), true)
  assert.equal(settleDiffUnstable({ mismatch: false, changed: 1200, total: 800000 }), false)
  assert.equal(settleDiffUnstable({ mismatch: false, changed: 1201, total: 800000 }), true)
})

function deferredCaptureFixture(frames) {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  const fg = { hwnd: '100', pid: 1, title: 'Calc', rect: [0, 0, 1000, 800], dpi: 96 }
  const capture = { x: 0, y: 0, w: 1000, h: 800, mode: 'window' }
  const reqs = []
  const saved = []
  let n = 0
  const driver = {
    hostKind: 'rust',
    async markSample() { return base + 'a' },
    async settleSample() { return base + 'a' },
    async diffMark() { return { mismatch: false, changed: 0, total: 800000 } },
    async prefetchUia() { return { ok: true, items: 0 } },
    async foreground() { return fg },
    async snap(req) {
      reqs.push(req)
      const frame = frames[Math.min(n++, frames.length - 1)]
      if (frame.probe) {
        return {
          settleProbe: true, settleDiff: frame.settleDiff, foreground: fg, capture,
          monitor: { index: 1 }, monitors: [{ index: 1 }],
          timings: { prep: 1, capture: 2, settle: 3, uia: 0, render: 0 },
        }
      }
      if (frame.reused) {
        return {
          unchanged: true, items: [], foreground: fg, capture, monitor: { index: 1 }, monitors: [{ index: 1 }],
          visualHash: 'v1', pixelHash: 'p1', itemsSig: 's1',
          settleDiff: { mismatch: false, changed: 10, total: 800000 },
        }
      }
      return {
        jpeg: Buffer.from(frame.jpeg), items: [], foreground: fg, capture, width: 1000, height: 800,
        screen: { x: 0, y: 0, width: 1000, height: 800 }, monitor: { index: 1 }, monitors: [{ index: 1 }],
        visualHash: 'v1', pixelHash: 'p1', itemsSig: 's1', scaledWidth: 1000, scaledHeight: 800,
        settleDiff: frame.settleDiff,
      }
    },
  }
  const runner = new LiveRunner({
    route: { model: 'test', provider: 'local' }, llm: {},
    engine: { guard: null, exclusive: f => f() }, driver,
    attachments: {
      async saveImages(list) {
        saved.push(...list)
        return [`att-${saved.length}`]
      },
    },
  })
  runner.som = true
  runner.snapCrop = 'auto'
  return { driver, runner, reqs, saved }
}

test('deferred settle keeps unstable frames out of attachments and finalizes a pending reuse once', async () => {
  const fixture = deferredCaptureFixture([
    { jpeg: 'pending-frame', settleDiff: { mismatch: false, changed: 5000, total: 800000 } },
    { reused: true },
  ])
  const { driver, runner, reqs, saved } = fixture
  const state = await deferToleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 400, delay: async () => {},
  })
  const out = await state.run(runner, {})
  assert.equal(reqs.length, 2)
  assert.equal(reqs[0].numbers, true)
  assert.equal(reqs[1].reuse.visualHash, 'v1', 'pending frame must still offer native reuse hints')
  assert.equal(reqs[1].reuse.pixelHash, 'p1')
  assert.equal(saved.length, 1, 'the rejected unstable frame must not reach attachments')
  assert.equal(saved[0].data.toString(), 'pending-frame')
  assert.equal(out.ref, 'att-1')
  assert.equal(out.pending, false)
  assert.equal(runner.lastSnap.ref, 'att-1')
  assert.equal(runner.lastSnap.jpeg.toString(), 'pending-frame')
})

test('deferred settle drops a pending unstable frame when a later fresh frame becomes stable', async () => {
  const { driver, runner, reqs, saved } = deferredCaptureFixture([
    { jpeg: 'unstable-frame', settleDiff: { mismatch: false, changed: 5000, total: 800000 } },
    { jpeg: 'stable-frame', settleDiff: { mismatch: false, changed: 10, total: 800000 } },
  ])
  const state = await deferToleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 400, delay: async () => {},
  })
  const out = await state.run(runner, {})
  assert.equal(reqs.length, 2)
  assert.equal(reqs[1].reuse.visualHash, 'v1')
  assert.equal(saved.length, 1, 'only the accepted stable frame is saved')
  assert.equal(saved[0].data.toString(), 'stable-frame')
  assert.equal(out.ref, 'att-1')
  assert.equal(out.pending, false)
})

test('deferred save falls back to immediate saving near the settle deadline', async () => {
  const { runner, reqs, saved } = deferredCaptureFixture([
    { jpeg: 'near-deadline', settleDiff: { mismatch: false, changed: 5000, total: 800000 } },
  ])
  const out = await runner.captureFrame({
    settleCheck: true, deferUnstable: true, settleUnstable: settleDiffUnstable,
    settleDeadline: performance.now() + 10,
  })
  assert.equal(reqs.length, 1)
  assert.equal(saved.length, 1, 'a frame near the deadline must still receive a saved reference')
  assert.equal(out.ref, 'att-1')
  assert.equal(out.pending, false)
})

test('probe snapshots are accepted without jpeg and mapped to a pending probe result', async () => {
  const probe = {
    settleProbe: true, settleDiff: { mismatch: false, changed: 5000, total: 800000 },
    foreground: fg, monitor: { index: 1 }, capture: { x: 0, y: 0, w: 1000, h: 800, mode: 'window' },
    timings: { prep: 2, capture: 3, settle: 4, uia: 0, render: 0 },
  }
  let snaps = 0
  const driver = {
    async snap(req) {
      snaps++
      assert.equal(req.settleCheck, true)
      assert.equal(req.deferUnstable, true)
      return probe
    },
  }
  const img = await acquireFrame(driver, { settleCheck: true, deferUnstable: true }, {}, null, null, () => {})
  assert.equal(img, probe)
  assert.equal(snaps, 1)
  const events = []
  const out = probeCaptureResult({ diag: (e) => events.push(e) }, img, performance.now() - 5)
  assert.equal(out.probe, true)
  assert.equal(out.pending, true)
  assert.equal(out.ref, null)
  assert.equal(out.controls, '')
  assert.equal(out.obsId, null)
  assert.equal(out.fg, probe.foreground)
  assert.deepEqual(out.settleDiff, probe.settleDiff)
  assert.deepEqual(out.capture, probe.capture)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'snapshot-probe')
  assert.equal(events[0].perf.hostUiaMs, 0)
  assert.equal(events[0].perf.hostRenderMs, 0)
})

test('probe snapshots never count as stable and the deadline falls back to a plain full snapshot', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  const fgNow = { hwnd: '100', rect: [0, 0, 1000, 800] }
  const driver = {
    hostKind: 'rust',
    async markSample() { return base + 'a' },
    async foreground() { return fgNow },
    async settleSample() {}, async markScreen() {}, async diffMark() {},
  }
  const pending = await deferToleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 500, delay: async () => {},
  })
  pending.t0 = performance.now(); pending.maxMs = 500
  const seen = []
  const probe = { ref: null, probe: true, pending: true, fg: fgNow, settleDiff: { mismatch: false, changed: 5, total: 800000 } }
  const full = { ref: 'r2', fg: fgNow, settleDiff: { mismatch: false, changed: 5, total: 800000 } }
  const out = await pending.run({
    async annotatedSnap(o) { seen.push(o); return seen.length === 1 ? probe : full },
  }, {})
  assert.equal(out, full)
  assert.equal(seen.length, 2)
  assert.equal(seen[0].deferUnstable, true)
  assert.equal(seen[1].deferUnstable, true)

  const deadline = await deferToleranceSettle(driver, {
    monitor: 'auto', sampleCrop: 'auto', t0: performance.now(), minMs: 1, maxMs: 500, delay: async () => {},
  })
  deadline.t0 = performance.now() - deadline.maxMs - 100
  const fallback = []
  const plain = { ref: 'plain', fg: fgNow }
  const out2 = await deadline.run({
    async annotatedSnap(o) {
      fallback.push(o)
      return o.settleCheck ? { ref: null, probe: true, pending: true, fg: fgNow, settleDiff: { mismatch: false, changed: 1, total: 800000 } } : plain
    },
  }, {})
  assert.equal(out2, plain)
  assert.equal(fallback.length, 2)
  assert.equal(fallback[0].settleCheck, true)
  assert.equal(fallback[0].deferUnstable, false)
  assert.equal('settleCheck' in fallback[1], false)
})

test('captureFrame returns a probe result without saving or replacing lastSnap', async () => {
  const { runner, reqs, saved } = deferredCaptureFixture([
    { probe: true, settleDiff: { mismatch: false, changed: 5000, total: 800000 } },
  ])
  const out = await runner.captureFrame({ settleCheck: true, deferUnstable: true })
  assert.equal(reqs.length, 1)
  assert.equal(reqs[0].settleCheck, true)
  assert.equal(reqs[0].deferUnstable, true)
  assert.equal(out.probe, true)
  assert.equal(out.pending, true)
  assert.equal(out.ref, null)
  assert.equal(saved.length, 0)
  assert.equal(runner.lastSnap ?? null, null)
})

test('settling waits through changing frames, re-marks the baseline and accepts the next stable pair', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:'
  let settles = 0; let marks = 0; let diffs = 0
  const driver = {
    async settleSample() { settles++; return base + 'a' },
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async markScreen() { marks++; return { left: 0, top: 0, width: 1000, height: 800 } },
    async diffMark() {
      diffs++
      return { mismatch: false, changed: diffs === 1 ? 50000 : 120, total: 800000, ratio: 0.06 }
    },
    async snap() { throw Error('unexpected JPEG') },
  }
  const runner = makeRunner(driver, null)
  await runner.waitScreenSettled()
  assert.equal(settles, 1)
  assert.equal(marks, 2)
  assert.equal(diffs, 2)
  assert.equal(runner._settleSampleReuse, false)
})

test('settling restarts tolerance baseline when foreground changes during sampling', async () => {
  const base = (hwnd, hash) => `${hwnd}:{X=0,Y=0,Width=1000,Height=800}:${hash}`
  const samples = [base('100', 'a'), base('200', 'b')]
  let fgCalls = 0; let marks = 0; let diffs = 0
  const driver = {
    async settleSample() { return samples.shift() },
    async foreground() {
      fgCalls++
      return { hwnd: fgCalls === 1 ? '100' : '200', rect: [0, 0, 1000, 800] }
    },
    async markScreen() { marks++; return { left: 0, top: 0, width: 1000, height: 800 } },
    async diffMark() { diffs++; return { mismatch: false, changed: 0, total: 800000, ratio: 0 } },
    async snap() { throw Error('unexpected JPEG') },
  }
  const runner = makeRunner(driver, null)
  await runner.waitScreenSettled()
  assert.equal(samples.length, 0)
  assert.equal(marks, 2)
  assert.equal(diffs, 1)
  assert.equal(runner._settleSampleReuse, false)
})

test('toleranceSettle fails back on unsupported input and reports a timeout at the deadline', async () => {
  const base = '100:{X=0,Y=0,Width=1000,Height=800}:0123456789abcdef'
  const driver = {
    async settleSample() { return 'bad' },
    async foreground() { return { hwnd: '100', rect: [0, 0, 1000, 800] } },
    async markScreen() { return { left: 0, top: 0, width: 1000, height: 800 } },
    async diffMark() { throw Error('should not run') },
  }
  const opts = { monitor: 'auto', sampleCrop: 'auto', minMs: 90, maxMs: 480, delay: async () => {} }
  assert.equal(await toleranceSettle(driver, { ...opts, t0: performance.now() }), 'unsupported')
  driver.settleSample = async () => base
  assert.equal(await toleranceSettle(driver, { ...opts, t0: performance.now() - 500 }), 'timeout')
})

test('live snapshots reuse each window cache and invalidate on title change', async () => {
  const winA = { hwnd: '100', pid: 10, title: '计算器', exe: 'CalculatorApp.exe', process: 'Calculator', rect: [0, 0, 400, 500], dpi: 96 }
  const winB = { hwnd: '200', pid: 20, title: '记事本', exe: 'notepad.exe', process: 'notepad', rect: [500, 0, 500, 600], dpi: 96 }
  let fg = { ...winA }
  const snaps = []
  const saved = []
  const driver = {
    async foreground() { return { ...fg } },
    async snap(req) {
      snaps.push(req)
      const reuse = req.reuse?.hwnd === fg.hwnd && req.reuse?.title === fg.title ? req.reuse : null
      if (reuse) return { unchanged: true, foreground: { ...fg }, items: [], monitor: { index: 1 }, capture: reuse.capture }
      return {
        jpeg: Buffer.from(`frame-${fg.hwnd}-${fg.title}`), foreground: { ...fg }, items: [],
        capture: { x: fg.rect[0], y: fg.rect[1], w: fg.rect[2], h: fg.rect[3], mode: 'window' },
        monitor: { index: 1 }, visualHash: `v-${fg.hwnd}-${fg.title}`, pixelHash: `p-${fg.hwnd}-${fg.title}`, itemsSig: `sig-${fg.hwnd}-${fg.title}`,
      }
    },
  }
  const guard = new Guard({ driver, bounds, settle: 0 })
  let refN = 0
  const runner = new LiveRunner({
    route: { model: 'test', provider: 'local' }, llm: {},
    engine: { guard, exclusive: (f) => f() }, driver,
    attachments: { async saveImages() { saved.push(++refN); return [`img-ref-${refN}`] } },
  })
  const a1 = await runner.annotatedSnap()
  assert.equal(a1.ref, 'img-ref-1')
  fg = { ...winB }
  const b1 = await runner.annotatedSnap()
  assert.equal(b1.ref, 'img-ref-2')
  assert.equal(snaps[1].reuse?.hwnd, '100', 'the previous window preview is offered, and the host rejects the mismatch')
  fg = { ...winA }
  const a2 = await runner.annotatedSnap()
  assert.equal(a2.ref, 'img-ref-1', 'switching back reuses window A screenshot')
  assert.equal(snaps[2].reuse?.hwnd, '100')
  assert.equal(snaps[2].reuse?.itemsSig, 'sig-100-计算器')
  assert.equal(saved.length, 2)
  fg = { ...winA, title: '计算器 - 已修改' }
  const a3 = await runner.annotatedSnap()
  assert.equal(snaps[3].reuse, undefined, 'changed title must not send stale reuse hint')
  assert.equal(a3.ref, 'img-ref-3')
  assert.equal(saved.length, 3)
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

test('resume notepad falls back to launching a fresh window when none exists', async () => {
  const calls = []
  let launched = false
  const fresh = { ...fg, hwnd: '40', pid: 40, title: 'Untitled - Notepad', process: 'notepad', exe: 'notepad.exe' }
  let active = fg
  const d = Object.create(WindowsDriver.prototype)
  d.openProgram = async (name) => { calls.push(['openProgram', name]); launched = true }
  d.window = async ({ hwnd }) => ({ hwnd, pid: fresh.pid })
  d.call = async (method, args) => {
    calls.push(method)
    if (method === 'appwindows') return { handles: launched ? [fresh.hwnd] : [], foreground: active }
    assert.equal(method, 'focusapp')
    assert.equal(args.hwnd, fresh.hwnd)
    assert.equal(args.source, fg.hwnd)
    active = fresh
    return 'activated'
  }
  const result = await d.openVerified('resume notepad', fg)
  assert.equal(result.hwnd, fresh.hwnd)
  assert.equal(result.fallbackLaunch, true)
  assert.deepEqual(calls.filter(c => Array.isArray(c)), [['openProgram', 'notepad']])
  assert.equal(calls.filter(c => c === 'focusapp').length, 1)
  assert.ok(calls.findIndex(c => Array.isArray(c)) < calls.indexOf('focusapp'))
  assert.deepEqual(d.lastEditor, { hwnd: fresh.hwnd, pid: fresh.pid })
})

test('resume notepad still reuses a sole window and refuses ambiguous windows without launching', async () => {
  const multiple = focusDriver({ windows: ['20', '30'] })
  await assert.rejects(multiple.d.openVerified('resume notepad', fg), /Previous Notepad window not identified/)
  assert.deepEqual(multiple.calls, ['appwindows'])
  const single = focusDriver({ windows: ['20'] })
  assert.equal(await single.d.openVerified('resume notepad', fg), single.target)
  assert.deepEqual(single.calls, ['appwindows', 'appwindows', 'focusapp', 'appwindows'])
})

test('resume notepad fallback open returns fresh Notepad blank-tab guidance', async () => {
  const ctx = {}
  const fallback = await engineOpenHandlers.open.call(ctx, { text: 'resume notepad' }, null, {}, {}, {
    foreground: async () => fg,
    openVerified: async () => ({ ...fg, hwnd: '40', fallbackLaunch: true }),
    openProgram: async () => { throw Error('unexpected') },
  })
  assert.match(fallback, /^Opened Notepad\. A startup path alert or restored tab may still be present/)
  assert.match(fallback, /dismiss a path alert by invoking its 确定\/OK button/)
  assert.match(fallback, /press ctrl\+n once for a blank tab/)
  assert.equal(ctx.lastOpenedWindow.hwnd, '40')
  const existing = await engineOpenHandlers.open.call({}, { text: 'resume notepad' }, null, {}, {}, {
    foreground: async () => fg,
    openVerified: async () => ({ ...fg }),
    openProgram: async () => { throw Error('unexpected') },
  })
  assert.equal(existing, 'Notepad focused. Verify document before appending.')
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

test('openVerified polls a launched Notepad at 40ms instead of the old 90ms cadence', async () => {
  const waits = []
  const target = { hwnd: '20', pid: 2 }
  let launched = false
  let active = fg
  const d = Object.create(WindowsDriver.prototype)
  d.openProgram = async () => { launched = true }
  d.call = async (method) => {
    assert.equal(method, 'appwindows')
    return { handles: launched ? ['20'] : [], foreground: active }
  }
  const result = await d.openVerified('notepad', fg, null, async (ms) => {
    waits.push(ms)
    active = target
  })
  assert.equal(result.hwnd, '20')
  assert.deepEqual(waits, [40])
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

test('captureBatchState skipFocus skips focus probes on both state and fallback paths', async () => {
  const seen = []
  let focusCalls = 0
  const liveFocus = { hwnd: fg.hwnd, field: { id: 'f1', name: 'Editor', rect: [1, 2, 3, 4] } }
  const driver = {
    async state(options) {
      seen.push(options)
      return { foreground: fg, focus: options.skipFocus ? { hwnd: fg.hwnd, field: null } : liveFocus, items: [] }
    },
    async focus() { focusCalls++; return liveFocus },
    async markScreen() { return { left: 0, top: 0, width: 10, height: 10 } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const normal = await guard.captureBatchState({ full: true, mark: false })
  assert.equal(seen[0].skipFocus, false)
  assert.equal(normal.focus.name, 'Editor')
  const skipped = await guard.captureBatchState({ full: true, mark: false, skipFocus: true })
  assert.equal(seen[1].skipFocus, true)
  assert.equal(focusCalls, 0)
  assert.deepEqual(skipped.focus, { id: '', name: '', rect: null })
  const broken = new Guard({
    driver: { ...driver, async state() { throw Error('legacy state unavailable') } },
    bounds,
    review: 'never',
  })
  const fallback = await broken.captureBatchState({ full: true, mark: true, skipFocus: true })
  assert.equal(focusCalls, 0, 'fallback must not re-probe focus when skipFocus is requested')
  assert.deepEqual(fallback.focus, { id: '', name: '', rect: null })
  assert.equal(fallback.mark.width, 10)
})

test('captureBatchState skipUia omits the UIA scan on state and fallback paths while keeping focus', async () => {
  const seen = []
  let focusCalls = 0
  let uiaCalls = 0
  const liveFocus = { hwnd: fg.hwnd, field: { id: 'f1', name: 'Editor', rect: [1, 2, 3, 4] } }
  const driver = {
    async state(options) {
      seen.push(options)
      return { foreground: fg, focus: liveFocus, items: [{ role: 'button', name: 'Wrong', x: -1220, y: 0, w: 20, h: 20 }] }
    },
    async focus() { focusCalls++; return liveFocus },
    async uia() { uiaCalls++; return [] },
    async markScreen() { return { left: 0, top: 0, width: 10, height: 10 } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const out = await guard.captureBatchState({ full: true, mark: false, skipUia: true })
  assert.equal(seen[0].uia, false)
  assert.equal(out.focus.name, 'Editor')
  assert.deepEqual(out.controls, [])
  assert.equal(out.uiaCount, 0)
  assert.equal(uiaCalls, 0)
  const broken = new Guard({
    driver: { ...driver, async state() { throw Error('legacy state unavailable') } },
    bounds,
    review: 'never',
  })
  const fallback = await broken.captureBatchState({ full: true, mark: true, skipUia: true })
  assert.equal(focusCalls, 1)
  assert.equal(uiaCalls, 0, 'fallback must not scan UIA when skipUia is requested')
  assert.deepEqual(fallback.controls, [])
  assert.equal(fallback.focus.name, 'Editor')
  assert.equal(fallback.mark.width, 10)
})

test('deferred live reflection waits for snapshot controls instead of rescanning UIA after the action', async () => {
  const field = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  const stateCalls = []
  let pressCalls = 0
  const driver = {
    async foreground() { return fg },
    async state(options) {
      stateCalls.push(options)
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field },
        items: [{ role: 'button', name: 'StaleControl', x: -1220, y: 0, w: 30, h: 20 }],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async press() { pressCalls++ },
    async diffMark() { return { changed: 25, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  const out = await engine.runSteps(
    [{ action: 'press', text: 'a', effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true, deferReflect: true },
  )
  assert.equal(pressCalls, 1)
  assert.equal(stateCalls.length, 2)
  assert.equal(stateCalls[0].uia, false, 'before-state reuses fresh observation controls')
  assert.equal(stateCalls[1].uia, false, 'deferred after-state skips its UIA scan')
  assert.equal(out.reflection, undefined, 'reflection is not computed before the fresh snapshot')
  assert.ok(out.pendingReflect?.after, 'deferred reflection payload is carried on the result')
  const seenAfter = []
  const origReflect = guard.reflectBatch.bind(guard)
  guard.reflectBatch = async (before, after, steps, opts) => {
    seenAfter.push(after)
    return origReflect(before, after, steps, opts)
  }
  guard.adoptSnapshot([
    { id: 1, name: 'Save', role: 'button', x: -1200, y: 60, w: 100, h: 40, invoke: true, iid: 'i1', window: fg.hwnd },
    { id: 2, name: 'Cancel', role: 'button', x: -1020, y: 60, w: 100, h: 40, invoke: true, iid: 'i2', window: fg.hwnd },
  ], fg)
  await finishDeferredReflection(guard, out)
  assert.equal(out.pendingReflect, undefined)
  assert.deepEqual(seenAfter[0].controls.map((c) => c.name), ['Save', 'Cancel'])
  assert.equal(seenAfter[0].uiaCount, 2)
  assert.equal(out.reflection.classification, 'Changed')
  assert.equal(out.notes.includes(out.reflection.message), true)
  assert.equal(out.reflection.evidence.uia.afterCount, 2)
  assert.equal(out.reflection.evidence.uia.afterCount === 1, false, 'stale state items must not leak into reflection')
})

test('deferred live reflection compares pixels against the saved batch before-mark', async () => {
  const field = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  let screen = 0
  let mark = null
  let before = null
  let pairCalls = 0
  let diffCalls = 0
  const driver = {
    async foreground() { return fg },
    async state(options) {
      if (options.mark) { mark = screen; before = screen }
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async press() { screen = 1 },
    async markScreen() { mark = screen; return { left: -1280, top: -100, width: 1280, height: 1024 } },
    async diffMark() {
      diffCalls += 1
      return { mismatch: false, changed: screen === mark ? 0 : 100, total: 100 }
    },
    async diffMarkPair(rect) {
      pairCalls += 1
      assert.equal(rect, null)
      const changed = before !== null && screen !== before ? 100 : 0
      return { mismatch: false, changed, total: 100, target: { mismatch: false, changed: 0, total: 0 } }
    },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  const out = await engine.runSteps(
    [{ action: 'press', text: 'a', effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true, deferReflect: true },
  )
  // Settle baseline overwrites the host's current mark after the action.
  await driver.markScreen()
  guard.adoptSnapshot([], fg)
  await finishDeferredReflection(guard, out)
  assert.equal(pairCalls, 1)
  assert.equal(diffCalls, 0, 'deferred reflection must not use the settle-overwritten current mark')
  assert.equal(out.reflection.classification, 'Changed')
  assert.equal(out.reflection.evidence.pixel.pixelChanged, true)
  assert.match(out.reflection.message, /pixels 100\.0%/)
})

test('refreshCallSnapshot forwards beforeDiff request and returns snapshot markDiff', async () => {
  let seen = null
  const diff = { mismatch: false, changed: 12, total: 100, target: { mismatch: false, changed: 2, total: 16 } }
  const host = {
    async annotatedSnap(opts) {
      seen = opts
      return { ref: { id: 'r1' }, controls: '', obsId: 'obs-1', fg: { hwnd: '1', title: 'App' }, monitor: null, beforeDiff: diff }
    },
    async browserHint() { return '' },
  }
  const out = await refreshCallSnapshot(host, [], {}, null, false, new AbortController().signal, {
    beforeDiff: true, beforeTarget: { x: 1, y: 2, w: 3, h: 4 },
  })
  assert.equal(seen.beforeDiff, true)
  assert.deepEqual(seen.beforeTarget, { x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(out.markDiff, diff)
})

test('refreshCallSnapshot delegates to the deferred settle snapshot runner', async () => {
  let called = 0; let seenHost = null; let seenArgs = null
  const host = {
    async annotatedSnap() { throw Error('should use settle runner') },
    async browserHint() { return '' },
    async waitScreenSettled() { throw Error('should not fallback') },
  }
  const settle = {
    async run(h, args) {
      called++; seenHost = h; seenArgs = args
      return { ref: 'r', controls: '', obsId: 'o', fg: null, monitor: null, beforeDiff: { changed: 1, total: 2 } }
    },
  }
  const out = await refreshCallSnapshot(host, [], {}, null, true, new AbortController().signal, {
    settle, beforeDiff: true, beforeTarget: { x: 1, y: 2, w: 3, h: 4 },
  })
  assert.equal(called, 1)
  assert.equal(seenHost, host)
  assert.equal(seenArgs.beforeDiff, true)
  assert.deepEqual(seenArgs.beforeTarget, { x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(out.markDiff, { changed: 1, total: 2 })
})

test('deferred reflection uses snapshot beforeDiff without another pixel capture', async () => {
  const field = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  let screen = 0
  let mark = null
  let pairCalls = 0
  let diffCalls = 0
  const driver = {
    async foreground() { return fg },
    async state(options) {
      if (options.mark) mark = screen
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async press() { screen = 1 },
    async markScreen() { mark = screen; return { left: -1280, top: -100, width: 1280, height: 1024 } },
    async diffMark() { diffCalls += 1; return { mismatch: false, changed: screen === mark ? 0 : 100, total: 100 } },
    async diffMarkPair() {
      pairCalls += 1
      return { mismatch: false, changed: 0, total: 100, target: { mismatch: false, changed: 0, total: 0 } }
    },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  const out = await engine.runSteps(
    [{ action: 'press', text: 'a', effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true, deferReflect: true },
  )
  await driver.markScreen()
  guard.adoptSnapshot([], fg)
  const snapshotDiff = { mismatch: false, changed: 100, total: 100, target: { mismatch: false, changed: 0, total: 0 } }
  await finishDeferredReflection(guard, out, snapshotDiff)
  assert.equal(pairCalls, 0)
  assert.equal(diffCalls, 0)
  assert.equal(out.reflection.classification, 'Changed')
  assert.equal(out.reflection.evidence.pixel.pixelChanged, true)
  assert.match(out.reflection.message, /pixels 100\.0%/)
})

test('live press defers focus to recheckBeforeInput, backfills before focus, and keeps focus diff accurate', async () => {
  const field = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  const stateCalls = []
  let focusCalls = 0
  let pressCalls = 0
  const driver = {
    async foreground() { return fg },
    async state(options) {
      stateCalls.push(options)
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field } },
    async press() { pressCalls++ },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  const out = await engine.runSteps(
    [{ action: 'press', text: 'a', effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true },
  )
  assert.equal(stateCalls[0].skipFocus, true, 'before-state should let the deferred keyboard check own focus')
  assert.equal(stateCalls[1].skipFocus, false, 'after-state still captures post-action focus')
  assert.equal(focusCalls, 1, 'only recheckBeforeInput probes focus on a deferred live press')
  assert.equal(pressCalls, 1)
  assert.equal(guard.focusDeferred, false)
  assert.equal(out.reflection.evidence.focus.before.name, 'Editor Field')
  assert.equal(out.reflection.evidence.focus.after.name, 'Editor Field')
  assert.equal(out.reflection.evidence.focus.changed, false)
})

test('deferred live press still refuses a sensitive field before sending any key', async () => {
  const field = { id: 'pw-1', name: 'Password', role: 'edit', rect: [20, 30, 400, 60], sensitive: true, isPassword: true }
  let focusCalls = 0
  let pressCalls = 0
  const driver = {
    async foreground() { return fg },
    async state(options) {
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field } },
    async press() { pressCalls++ },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  await assert.rejects(
    () => engine.runSteps(
      [{ action: 'press', text: 'a', effect: 'none' }],
      { requireObservation: true, observationId: obs.id, verify: false, reflect: false },
    ),
    (err) => err?.code === 'SENSITIVE_FIELD_REFUSED' || /SensitiveFieldRefused/.test(String(err?.message || '')),
  )
  assert.equal(focusCalls, 1, 'one fresh pre-input probe is enough to refuse the sensitive field')
  assert.equal(pressCalls, 0, 'no key may be pressed into a sensitive field')
})

test('deferred recheck still rejects a foreground switch from guard.before', async () => {
  const guard = new Guard({
    driver: { async focus() { return { hwnd: '8', field: { name: 'Editor' } } } },
    bounds,
    review: 'never',
  })
  guard.focusBefore = null
  guard.focusDeferred = true
  guard.focusDeferredHwnd = '7'
  await assert.rejects(
    () => guard.recheckBeforeInput({ action: 'press', text: 'a' }, { allowMissingBefore: true }),
    /The target changed/,
  )
  guard.focusDeferredHwnd = '8'
  const current = await guard.recheckBeforeInput({ action: 'press', text: 'a' }, { allowMissingBefore: true })
  assert.equal(current.hwnd, '8')
  assert.equal(guard.focusBefore.hwnd, '8')
  assert.equal(guard.focusDeferred, false)
  assert.equal(guard.focusDeferredHwnd, null)
})

test('live type defers focus to recheckBeforeInput, backfills before focus, and keeps focus diff accurate', async () => {
  const field = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  const stateCalls = []
  let focusCalls = 0
  const typed = []
  const driver = {
    async foreground() { return fg },
    async state(options) {
      stateCalls.push(options)
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field } },
    async type(text) { typed.push(text) },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  const out = await engine.runSteps(
    [{ action: 'type', text: 'hello', effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true },
  )
  assert.equal(stateCalls[0].skipFocus, true, 'before-state should let the deferred keyboard check own focus')
  assert.equal(stateCalls[1].skipFocus, false, 'after-state still captures post-action focus')
  assert.equal(focusCalls, 1, 'guard.before defers; only pre-input recheck probes and final stays reuses after-state focus')
  assert.equal(typed.join(''), 'hello')
  assert.equal(guard.focusDeferred, false)
  assert.equal(out.reflection.evidence.focus.before.name, 'Editor Field')
  assert.equal(out.reflection.evidence.focus.after.name, 'Editor Field')
  assert.equal(out.reflection.evidence.focus.changed, false)
})

test('live type refuses a focus change during typing from the deferred after-state stay check', async () => {
  const initial = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  const changed = { id: 'field-2', name: 'Other Field', role: 'edit', rect: [20, 120, 400, 60], sensitive: false, isPassword: false }
  let current = initial
  let focusCalls = 0
  const noted = []
  const driver = {
    async foreground() { return fg },
    async state(options) {
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : current },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field: current } },
    async type() { current = changed },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const origNote = guard.noteLastInput.bind(guard)
  guard.noteLastInput = (note) => { noted.push(note); return origNote(note) }
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  await assert.rejects(
    () => engine.runSteps(
      [{ action: 'type', text: 'hello', effect: 'none' }],
      { requireObservation: true, observationId: obs.id, verify: false, reflect: true },
    ),
    /focused field changed while typing/,
  )
  assert.equal(focusCalls, 1, 'the changed field is detected from after-state focus, not a second probe')
  assert.equal(noted.length, 0, 'last-input note waits until the deferred stay check succeeds')
})

test('live multi-chunk type keeps intermediate stays and defers only the final focus check', async () => {
  const field = { id: 'field-1', name: 'Editor Field', role: 'edit', rect: [20, 30, 400, 60], sensitive: false, isPassword: false }
  const stateCalls = []
  let focusCalls = 0
  const typed = []
  const driver = {
    async foreground() { return fg },
    async state(options) {
      stateCalls.push(options)
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field } },
    async type(text) { typed.push(text) },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  const text = 'a'.repeat(45)
  const out = await engine.runSteps(
    [{ action: 'type', text, effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true },
  )
  assert.equal(focusCalls, 2, 'pre-input recheck plus one between-chunk stay; final stay uses after-state focus')
  assert.deepEqual(typed.map((s) => s.length), [40, 5])
  assert.equal(stateCalls[1].skipFocus, false)
  assert.equal(out.reflection.evidence.focus.before.name, 'Editor Field')
  assert.equal(out.reflection.evidence.focus.changed, false)
})

test('deferred live type still refuses a sensitive field before typing any character', async () => {
  const field = { id: 'pw-1', name: 'Password', role: 'edit', rect: [20, 30, 400, 60], sensitive: true, isPassword: true }
  let focusCalls = 0
  const typed = []
  const driver = {
    async foreground() { return fg },
    async state(options) {
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field } },
    async type(text) { typed.push(text) },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([], fg)
  const engine = new Engine({ driver, guard })
  await assert.rejects(
    () => engine.runSteps(
      [{ action: 'type', text: 'secret', effect: 'none' }],
      { requireObservation: true, observationId: obs.id, verify: false, reflect: false },
    ),
    (err) => err?.code === 'SENSITIVE_FIELD_REFUSED' || /SensitiveFieldRefused/.test(String(err?.message || '')),
  )
  assert.equal(focusCalls, 1, 'one fresh pre-input probe is enough to refuse the sensitive field')
  assert.equal(typed.length, 0, 'no character may be typed into a sensitive field')
})

test('live type keeps the early focus probe when background ValuePattern can still apply', async () => {
  const field = { id: 'field-1', name: '搜索框', role: 'edit', automationId: 'searchBox', sensitive: false, isPassword: false }
  let focusCalls = 0
  const sets = []
  const typed = []
  const driver = {
    async foreground() { return fg },
    async state(options) {
      return {
        foreground: fg,
        focus: { hwnd: fg.hwnd, field: options.skipFocus ? null : field },
        items: [],
        mark: options.mark ? { left: -1280, top: -100, width: 1280, height: 1024 } : null,
      }
    },
    async focus() { focusCalls++; return { hwnd: fg.hwnd, field } },
    async setValue(iid, text, opts) { sets.push({ iid, text, opts }); return true },
    async type(text) { typed.push(text) },
    async diffMark() { return { changed: 0, total: 100, mismatch: false } },
  }
  const guard = new Guard({ driver, bounds, review: 'never' })
  const obs = guard.adoptSnapshot([
    { id: 1, name: '搜索框', role: 'edit', x: -1000, y: 200, w: 300, h: 40, settable: true, valueEmpty: true, focused: true, automationId: 'searchBox', iid: 'e1' },
  ], fg)
  const engine = new Engine({ driver, guard })
  engine.typeMode = 'auto'
  const out = await engine.runSteps(
    [{ action: 'type', text: 'hello', effect: 'none' }],
    { requireObservation: true, observationId: obs.id, verify: false, reflect: true },
  )
  assert.equal(focusCalls, 1, 'guard.before keeps its focus probe when background fill is possible')
  assert.equal(sets.length, 1)
  assert.match(out.result, /background ValuePattern/)
  assert.equal(typed.length, 0)
})

test('opensky_act validates before desktop access and runs guarded steps with screenshot projection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-act-test-'))
  const prevData = process.env.DSH_OPENSKY_DATA
  const prevMode = process.env.DSH_OPENSKY_MODE
  process.env.DSH_OPENSKY_DATA = dir
  process.env.DSH_OPENSKY_MODE = 'local'
  try {
    let locks = 0, stacks = 0
    const store = { snapshots: 0 }
    const driver = { cancelled: false }
    const host = {
      desktopSeq: 0,
      async withDesktopLock(fn, signal) {
        locks++
        if (signal?.aborted) return false
        try { await fn(); return true } finally { this.desktopSeq++ }
      },
      async ensureDriver() { return { driver, bounds } },
      makeApprover: () => () => 'allowed',
      getShortcutRegistry: () => ({}), getShortcutCache: () => null, getLaunchIndex: () => ({}),
      clearPending() {}, isDisposed: () => false, onDispose(fn) { host.disposeHook = fn },
    }
    const buildStack = () => {
      stacks++
      const guard = { observation: null }
      const runner = {
        engine: { guard }, lastSnap: null, currentObsId: null, taskWindows: new Map(),
        async annotatedSnap() {
          store.snapshots++
          const obsId = `obs-initial-${store.snapshots}`
          guard.observation = { id: obsId }
          runner.lastSnap = { ref: { id: `shot-initial-${store.snapshots}` } }
          return { ref: runner.lastSnap.ref, controls: '1. OK button', obsId, fg: {}, monitor: { index: 1 }, capture: { mode: 'full' } }
        },
        invalidateSnapForFailure() { guard.observation = null; runner.lastSnap = null; runner.currentObsId = null },
        startCall(block, steps) {
          const readOnly = steps.every((s) => ['get_state', 'list_windows'].includes(s.action))
          const out = readOnly
            ? { res: { result: 'Foreground: Editor', notes: [] }, readOnly: true, ref: null, attachImage: false, controls: '', obsId: null, keptObsId: runner.currentObsId, snapError: null, monitor: null, capture: null, browser: '', appCard: '' }
            : { res: { result: `Ran ${steps.length} steps`, notes: [] }, readOnly: false, ref: { id: `shot-after-${steps.length}` }, attachImage: true, controls: '2. Save button', obsId: 'obs-after', keptObsId: null, snapError: null, monitor: { index: 1 }, capture: { mode: 'full' }, browser: '', appCard: '' }
          return { promise: Promise.resolve(out) }
        },
        formatMonitorLine() { return 'Monitor 1' },
      }
      return { guard, engine: { guard }, runner, browserLane: { close() {} } }
    }
    const attachments = { saveImages: async () => [] }
    const ctx = { get: (name) => name === 'attachments' ? attachments : undefined }
    const act = createActTool(host, ctx, { buildStack })
    const session = {}
    const exec = (n) => ({ name: 'opensky_act', callId: `a${n}`, signal: new AbortController().signal, agent: { session } })

    await assert.rejects(() => act.execute({}, exec(1)), /steps is required/)
    await assert.rejects(() => act.execute({ steps: [{ action: 'press', text: 'win+r', effect: 'none' }] }, exec(2)), /Blocked system shortcut/)
    let emptyLocks = 0
    const noAttachAct = createActTool({
      withDesktopLock: async (fn) => { emptyLocks++; return fn() },
      onDispose() {},
    }, { get: () => undefined }, { buildStack })
    await assert.rejects(() => noAttachAct.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, exec(3)), /attachment store/)
    assert.equal(emptyLocks, 0)
    assert.equal(locks, 0)
    const aborted = new AbortController()
    aborted.abort()
    assert.equal((await act.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, { ...exec(4), signal: aborted.signal })).result, 'Cancelled by user.')
    assert.equal(locks, 0)

    const exec1 = exec(5)
    const first = await act.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, exec1)
    assert.equal(first.ok, true)
    assert.equal(first.image, 'attached')
    assert.match(first.result, /Observation ID: obs-initial-1/)
    const proj1 = act.projectContent(exec1, first)
    assert.equal(proj1[0].type, 'text')
    assert.deepEqual(proj1[1], { type: 'image', attachment: { id: 'shot-initial-1' } })

    const exec2 = exec(6)
    const second = await act.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, exec2)
    assert.equal(second.image, 'not-attached: no screenshot')
    assert.match(second.result, /Observation ID unchanged: obs-initial-1/)
    assert.equal(act.projectContent(exec2, second), undefined)
    assert.equal(stacks, 1, 'second call should reuse the cached act session')
    assert.equal(store.snapshots, 1, 'read-only follow-up should not recapture when observation is valid')

    const exec3 = exec(7)
    const third = await act.execute({ steps: [{ action: 'click', x: 500, y: 500, effect: 'none' }] }, exec3)
    assert.equal(third.ok, true)
    assert.equal(third.image, 'attached')
    assert.match(third.result, /Ran 1 steps/)
    assert.equal(act.projectContent(exec3, third)[1].attachment.id, 'shot-after-1')
    assert.equal(stacks, 1)

    host.desktopSeq++
    const exec4 = exec(8)
    const fourth = await act.execute({ steps: [{ action: 'click', x: 500, y: 500, effect: 'none' }] }, exec4)
    assert.equal(fourth.image, 'attached')
    assert.equal(stacks, 2, 'another desktop tool must invalidate cached observation state')
    assert.equal(store.snapshots, 2)
    host.disposeHook?.()
  } finally {
    if (prevData === undefined) delete process.env.DSH_OPENSKY_DATA
    else process.env.DSH_OPENSKY_DATA = prevData
    if (prevMode === undefined) delete process.env.DSH_OPENSKY_MODE
    else process.env.DSH_OPENSKY_MODE = prevMode
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opensky_act refreshes an expired observation and clears stale takeover baseline before running', async () => {
  const calls = []
  const guard = {
    now: () => 10000,
    observation: { id: 'old', expiresAt: 5000 },
    lastOwnAt: 120, lastTakeoverCheckAt: 100, ownCursor: { x: 10, y: 10 }, ownCursorAt: 90,
  }
  const runner = {
    engine: { guard }, lastSnap: { ref: { id: 'old-shot' } }, currentObsId: 'old', taskWindows: new Map(),
    invalidateSnapForFailure() {
      calls.push('invalidate')
      guard.observation = null
      this.lastSnap = null
      this.currentObsId = null
    },
    async annotatedSnap() {
      calls.push('snap')
      guard.observation = { id: 'obs-refreshed', expiresAt: 30000 }
      this.lastSnap = { ref: { id: 'shot-new' } }
      return { ref: this.lastSnap.ref, controls: '1. Blank', obsId: 'obs-refreshed', fg: {}, monitor: { index: 1 }, capture: { mode: 'full' } }
    },
    startCall(block, steps) {
      calls.push(`start:${steps[0].action}`)
      return { promise: Promise.resolve({
        res: { result: 'Ran', notes: [] }, readOnly: false, ref: { id: 'shot-after' }, attachImage: true,
        controls: '', obsId: 'obs-after', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
    formatMonitorLine() { return '' },
  }
  const out = await runActCall({ runner, steps: [{ action: 'press', text: 'ctrl+a', effect: 'none' }], args: {}, signal: new AbortController().signal })
  assert.deepEqual(calls, ['invalidate', 'snap', 'start:press'])
  assert.equal(guard.lastOwnAt, null)
  assert.equal(guard.lastTakeoverCheckAt, null)
  assert.equal(guard.ownCursor, null)
  assert.equal(guard.ownCursorAt, 0)
  assert.equal(out.ok, true)
})

test('appendDiag keeps only numeric perf fields and drops free text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-perf-diag-'))
  const file = join(dir, 'live.log')
  try {
    appendDiag(file, {
      type: 'act-perf',
      perf: { totalMs: 123.456, rpcBy: { snap: 12.34, state: 4 }, title: 'Secret title', nested: { text: 'secret' } },
    })
    const row = JSON.parse(readFileSync(file, 'utf8').trim())
    assert.deepEqual(row.perf, { totalMs: 123.5, rpcBy: { snap: 12.3, state: 4 } })
    assert.equal(JSON.stringify(row).includes('Secret'), false)
    appendDiag(file, { type: 'run-end', reason: 'handoff', rounds: 1 })
    const handoffRow = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').pop())
    assert.equal(handoffRow.reason, 'handoff', 'handoff must not be normalized to paused in live.log')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot diagnostics include a numeric perf breakdown with host timings', async () => {
  const events = []
  const driver = {
    async foreground() { return { ...fg } },
    async snap() {
      return {
        jpeg: Buffer.from('frame'), items: [], foreground: { ...fg },
        capture: { x: 0, y: 0, w: 10, h: 10, mode: 'full' }, monitor: { index: 1 },
        timings: { prep: 1, capture: 2, render: 3 },
      }
    },
  }
  const runner = makeRunner(driver, null)
  runner.diag = (entry) => events.push(entry)
  await runner.captureFrame()
  const snapEvent = events.find((entry) => entry.type === 'snapshot')
  assert.ok(snapEvent?.perf)
  assert.equal(typeof snapEvent.perf.totalMs, 'number')
  assert.equal(typeof snapEvent.perf.acquireMs, 'number')
  assert.equal(snapEvent.perf.hostPrepMs, 1)
  assert.equal(snapEvent.perf.hostCaptureMs, 2)
  assert.equal(snapEvent.perf.hostRenderMs, 3)
})

test('opensky_act logs a numeric act-perf breakdown from snapshot and RPC traces', async () => {
  const events = []
  const driver = { rpcTrace: [] }
  const runner = {
    engine: { guard: { observation: { id: 'obs' } } },
    driver, lastSnap: { ref: { id: 'shot' }, fg: { title: 'Editor' } }, currentObsId: 'obs', turnObsId: null, taskWindows: new Map(),
    diag(entry) { events.push(entry) },
    formatMonitorLine() { return '' },
    startCall() {
      driver.rpcTrace.push({ t: performance.now(), a: 'snap', ms: 20, ok: 1 }, { t: performance.now(), a: 'press', ms: 4, ok: 1 })
      runner.snapTrace.push({ totalMs: 30, acquireMs: 25, bindMs: 2, saveMs: 1, ctlMs: 1, hostPrepMs: 1, hostCaptureMs: 10, hostUiaMs: 12, hostRenderMs: 5 })
      runner.lastCallPerf = { callMs: 88, stepsMs: 40, zoomMs: 0, settleMs: 25, refreshMs: 20 }
      return { promise: Promise.resolve({
        res: { result: 'Ran', notes: [] }, readOnly: false, ref: { id: 'shot-after' }, attachImage: false,
        controls: '', obsId: 'obs-after', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
  }
  await runActCall({ runner, steps: [{ action: 'press', text: 'enter', effect: 'none' }], args: {}, signal: new AbortController().signal })
  const event = events.find((entry) => entry.type === 'act-perf')
  assert.ok(event?.perf)
  assert.equal(event.perf.snapCount, 1)
  assert.equal(event.perf.snapMs, 30)
  assert.equal(event.perf.hostUiaMs, 12)
  assert.equal(event.perf.rpcCount, 2)
  assert.equal(event.perf.rpcMs, 24)
  assert.deepEqual(event.perf.rpcBy, { snap: 20, press: 4 })
  assert.equal(event.perf.batchMs, 88)
  assert.equal(event.perf.stepsMs, 40)
  assert.equal(event.perf.settleMs, 25)
  assert.equal(event.perf.refreshMs, 20)
  assert.equal(typeof event.perf.totalMs, 'number')
})

test('cached act session drops takeover baseline after the idle threshold but keeps it within an active task', () => {
  let clock = 1000
  let built = 0
  const host = { desktopSeq: 0, makeApprover: () => null }
  const sessions = createActSessions({
    host,
    now: () => clock,
    buildStack: () => {
      built++
      return {
        engine: { signal: null, mode: 'full', typeMode: 'foreground' },
        guard: { lastOwnAt: 50, lastTakeoverCheckAt: 40, ownCursor: { x: 1, y: 1 }, ownCursorAt: 20 },
        runner: {}, browserLane: null,
      }
    },
  })
  const config = { dataDir: 'd', mode: 'full', typeMode: 'foreground', review: 'none', settle: null }
  const drv = {}
  const call = () => sessions.acquire({ owner: 's1', drv, bounds: {}, config, exec: {}, signal: new AbortController().signal, attachments: {} })
  const first = call()
  sessions.finish(first)
  assert.equal(first.guard.lastOwnAt, 50)
  clock += 1000
  const active = call()
  assert.equal(active, first)
  assert.equal(active.guard.lastOwnAt, 50, 'consecutive calls inside the same task keep takeover detection')
  sessions.finish(active)
  clock += 5000
  const next = call()
  assert.equal(next, first)
  assert.equal(built, 1)
  assert.equal(first.guard.lastOwnAt, null, 'a new prompt after an idle gap must not treat the user action as takeover')
  assert.equal(first.guard.lastTakeoverCheckAt, null)
  assert.equal(first.guard.ownCursor, null)
  assert.equal(first.guard.ownCursorAt, 0)
  sessions.finish(next)
  sessions.disposeAll()
})

test('opensky_act open keeps earlier task windows and read-only first frame attaches the initial screenshot', async () => {
  const calls = []
  const runner = {
    engine: { guard: { observation: { id: 'old' }, windowObjects: new Map() } },
    taskWindows: new Map([['123', { hwnd: '123', pid: 9, title: 'Old' }]]),
    taskWindowsClosed: false, lastSnap: { ref: { id: 'old-shot' } }, currentObsId: 'old', turnObsId: null,
    invalidateSnapForFailure() {
      calls.push('invalidate')
      this.engine.guard.observation = null
      this.lastSnap = null
      this.currentObsId = null
    },
    async annotatedSnap() {
      calls.push('snap')
      const obsId = 'obs-new'
      this.engine.guard.observation = { id: obsId }
      this.lastSnap = { ref: { id: 'shot-new' } }
      return { ref: this.lastSnap.ref, controls: '1. Blank tab', obsId, fg: {}, monitor: { index: 1 }, capture: { mode: 'full' } }
    },
    startCall(block, steps) {
      calls.push(`start:${steps[0].action}`)
      return { promise: Promise.resolve({
        res: { result: 'Opened Notepad', notes: [] }, readOnly: false, ref: { id: 'shot-after-open' },
        attachImage: true, controls: '', obsId: 'obs-after-open', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
    formatMonitorLine() { return '' },
  }
  const out = await runActCall({ runner, steps: [{ action: 'open', text: 'notepad', effect: 'none' }], args: {}, signal: new AbortController().signal })
  assert.deepEqual(calls, ['invalidate', 'snap', 'start:open'])
  assert.equal(runner.taskWindows.has('123'), true, 'an open joins the task window set instead of wiping earlier windows')
  assert.equal(runner.taskWindows.size, 1)
  assert.equal(runner.taskWindowsClosed, false)
  assert.equal(out.ok, true)
  assert.equal(out.image, 'attached')
  assert.equal(out.ref.id, 'shot-after-open')
  assert.match(out.result, /Local time: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \(UTC[+-][\d.]+\)\./)
  assert.match(out.result, /Desktop folder: .*Desktop\./)
})

test('opensky_act refreshes a stale observation silently for a read-only query after another tool changed the desktop', async () => {
  const calls = []
  let staleCheck = true
  const guard = {
    now: () => 10000,
    observation: { id: 'obs-old', window: '657296', expiresAt: 30000 },
    async verifyObservation(obs) {
      calls.push(`verify:${obs.id}`)
      if (staleCheck) {
        const e = Error('StaleObservation: foreground window changed (657296 -> 460824)')
        e.code = 'STALE_OBSERVATION'
        throw e
      }
      return { ok: true }
    },
  }
  const runner = {
    engine: { guard }, lastSnap: { ref: { id: 'old-shot' } }, currentObsId: 'obs-old', turnObsId: null, taskWindows: new Map(),
    invalidateSnapForFailure() {
      calls.push('invalidate')
      guard.observation = null
      runner.lastSnap = null
      runner.currentObsId = null
    },
    async annotatedSnap() {
      calls.push('snap')
      guard.observation = { id: 'obs-fresh', window: '460824', expiresAt: 40000 }
      runner.lastSnap = { ref: { id: 'shot-fresh' } }
      return { ref: runner.lastSnap.ref, controls: '1. Close button', obsId: 'obs-fresh', fg: {}, monitor: { index: 1 }, capture: { mode: 'full' } }
    },
    startCall(block, steps) {
      calls.push(`start:${steps.map((s) => s.action).join('+')}:${runner.turnObsId}`)
      return { promise: Promise.resolve({
        res: { result: 'Visible windows (3): ...', notes: [] }, readOnly: true, ref: null, attachImage: false,
        controls: '', obsId: null, keptObsId: runner.turnObsId, snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
    formatMonitorLine() { return '' },
  }
  const out = await runActCall({ runner, steps: [{ action: 'list_windows', effect: 'none' }], args: {}, signal: new AbortController().signal })
  assert.deepEqual(calls, ['verify:obs-old', 'invalidate', 'snap', 'start:list_windows:obs-fresh'])
  assert.equal(out.ok, true)
  assert.equal(out.image, 'attached', 'the refreshed screenshot is attached to the query result')
  assert.equal(out.ref.id, 'shot-fresh')
  assert.match(out.result, /Visible windows \(3\)/)
  assert.match(out.result, /A fresh screenshot of the screen after those actions is attached\./)
  assert.match(out.result, /Observation ID: obs-fresh\./)

  staleCheck = false
  calls.length = 0
  const again = await runActCall({ runner, steps: [{ action: 'get_state', effect: 'none' }], args: {}, signal: new AbortController().signal })
  assert.deepEqual(calls, ['verify:obs-fresh', 'start:get_state:obs-fresh'], 'a still-valid observation is reused without a new capture')
  assert.equal(again.image, 'not-attached: no screenshot')
  assert.match(again.result, /Observation ID unchanged: obs-fresh\. Read-only; keep the current screenshot\./)
})

test('opensky_act read-only screenshot:"always" attaches the cached frame through object-form args', async () => {
  const guard = { observation: { id: 'obs-1', expiresAt: Infinity } }
  let snaps = 0
  const runner = {
    engine: {
      guard, lastOpenedWindow: null, lastActionAt: null,
      exclusive: (fn) => fn(),
      async runSteps(steps) { return { result: 'Foreground: 计算器', notes: [], marks: [], mutated: false } },
    },
    lastSnap: { ref: { id: 'shot-1' }, key: 'frame-1', fg: { hwnd: '100', title: '计算器' } },
    currentObsId: 'obs-1', turnObsId: null, taskWindows: new Map(), busy: false, baseline: null,
    observationSnapshot: () => ({ id: 'obs-1' }),
    async waitScreenSettled() { throw Error('read-only calls must not settle') },
    async takeBaseline() {},
    async annotatedSnap() { snaps++; throw Error('read-only calls must not recapture') },
    saveFrame: async () => { throw Error('read-only calls must not save a frame') },
    formatMonitorLine: () => 'Monitor 1',
  }
  runner.startCall = liveCallStartMethods.startCall.bind(runner)
  const out = await runActCall({ runner, steps: [{ action: 'get_state', effect: 'none' }], args: { screenshot: 'always' }, signal: new AbortController().signal })
  assert.equal(snaps, 0)
  assert.equal(out.ok, true)
  assert.equal(out.image, 'attached')
  assert.equal(out.ref.id, 'shot-1')
  assert.match(out.result, /Observation ID unchanged: obs-1\. Read-only; current screenshot attached without a new capture\./)
})

test('fresh Notepad open auto-dismisses stale path alerts and opens a blank tab', async () => {
  const base = { hwnd: '400', pid: 40, title: '记事本', process: 'Notepad', exe: 'C:\\Windows\\System32\\Notepad.exe' }
  let fgNow = { ...base, title: 'openskyd-win-1.txt - Notepad' }
  let alert = 1
  const invoked = []
  const pressed = []
  const driver = {
    foreground: async () => fgNow,
    uia: async () => {
      if (alert === 1) return [{ role: 'text', name: '系统找不到指定的路径。' }, { role: 'button', name: '确定', invoke: true, iid: 'ok-1' }]
      if (alert === 2) return [{ role: 'text', name: '找不到 C:\\Users\\User\\Desktop\\focus196-test.txt 文件。' }, { role: 'button', name: 'OK', invoke: true, iid: 'ok-2' }]
      return [{ role: 'document', name: '无标题' }, { role: 'text', name: '0 个字符' }]
    },
    invoke: async (iid) => { invoked.push(iid); alert++; fgNow = { ...base, title: '*材料4_第6章 - Notepad' }; return true },
    press: async (key) => { pressed.push(key); fgNow = { ...base, title: '无标题 - Notepad' }; return true },
    openVerified: async () => fgNow,
    openProgram: async () => { throw Error('unexpected') },
  }
  const ctx = {}
  const res = await engineOpenHandlers.open.call(ctx, { text: 'notepad' }, null, {}, {}, driver)
  assert.deepEqual(invoked, ['ok-1', 'ok-2'])
  assert.deepEqual(pressed, ['ctrl+n'])
  assert.equal(ctx.lastOpenedWindow.title, '无标题 - Notepad')
  assert.match(res, /Auto-dismissed 2 stale path alert/)
  assert.match(res, /restored old tabs may stay in the tab bar, untouched — keep the new blank tab active\./)
  assert.match(res, /ALL lines in ONE type action/)
  assert.match(res, /do not add wait or get_state/)
  assert.match(res, /ONE opensky_act call \(6 steps\)/)
  assert.match(res, /"action":"waitFor","expect":\{"title":"另存为"\}/)
  assert.match(res, /re-binds this same batch to the Save As dialog/)
  assert.match(res, /If the task asks to save:/)
  assert.match(res, /If the task does not ask to save, just type your lines and continue with the task\./)
})

test('Notepad cleanup refuses unknown dialogs and never presses keys into them', async () => {
  const base = { hwnd: '400', pid: 40, title: '保存更改？', process: 'Notepad', exe: 'Notepad.exe' }
  let pressed = 0
  const driver = {
    foreground: async () => base,
    uia: async () => [{ role: 'button', name: '保存', invoke: true, iid: 's' }, { role: 'button', name: '取消', invoke: true, iid: 'c' }],
    invoke: async () => { throw Error('unexpected invoke') },
    press: async () => { pressed++; return true },
  }
  const result = await prepareNotepadBlank(driver, base)
  assert.deepEqual(result, { attempted: true, blank: false, dismissed: 0, fg: base })
  assert.equal(pressed, 0)
  assert.match(notepadFallbackMessage, /dismiss a path alert by invoking its 确定\/OK button/)
  assert.match(notepadFreshMessage({ dismissed: 0 }), /fresh blank tab/)
})

test('prepareNotepadBlank trusts an already-blank foreground title without a UIA scan', async () => {
  const blank = { hwnd: '401', pid: 41, title: '无标题 - Notepad', process: 'Notepad', exe: 'C:\\Windows\\System32\\Notepad.exe' }
  let scans = 0
  const driver = {
    foreground: async () => blank,
    uia: async () => { scans++; return [] },
    invoke: async () => true,
    press: async () => true,
  }
  const res = await prepareNotepadBlank(driver, blank)
  assert.deepEqual(res, { attempted: true, blank: true, dismissed: 0, fg: blank })
  assert.equal(scans, 0, 'a blank title proves a fresh tab without paying for a UIA scan')
})

test('waitForSaveAsDialog polls briefly until the Save As dialog reaches the foreground', async () => {
  let calls = 0
  const host = { driver: { foreground: async () => (++calls < 3 ? { process: 'Notepad.exe', title: '无标题 - Notepad' } : { process: '#32770', title: '另存为' }) } }
  const started = performance.now()
  assert.equal(await waitForSaveAsDialog(host, undefined, 800), true)
  assert.equal(calls, 3)
  const host2 = { driver: { foreground: async () => ({ process: 'Notepad.exe', title: '无标题 - Notepad' }) } }
  assert.equal(await waitForSaveAsDialog(host2, undefined, 130), false)
  assert.ok(performance.now() - started < 1000)
})

test('opensky_act asks live runner to wait for Save As only when Ctrl+Shift+S ends the batch', async () => {
  const fg = { title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe' }
  const guard = { observation: { id: 'obs-untitled', title: fg.title, app: fg }, windowObjects: new Map() }
  const seen = []
  const runner = {
    engine: { guard }, taskWindows: new Map(), taskWindowsClosed: false,
    lastSnap: { fg, ref: { id: 'shot-untitled' } }, currentObsId: 'obs-untitled', turnObsId: null,
    invalidateSnapForFailure() { throw Error('unexpected invalidate') },
    startCall(block, steps, signal, options) {
      seen.push(options)
      return { promise: Promise.resolve({
        res: { result: 'Executed', notes: [] }, readOnly: false, ref: { id: 'shot-next' },
        attachImage: true, controls: '', obsId: 'obs-next', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
    formatMonitorLine() { return '' },
  }
  const signal = new AbortController().signal
  await runActCall({ runner, args: {}, signal, steps: [{ action: 'type', text: 'hi', effect: 'none' }, { action: 'press', text: 'ctrl+shift+s', effect: 'none' }] })
  guard.observation = { id: 'obs-untitled', title: fg.title, app: fg }
  runner.lastSnap = { fg, ref: { id: 'shot-untitled' } }
  await runActCall({ runner, args: {}, signal, steps: [{ action: 'click', id: 1, effect: 'none' }] })
  assert.deepEqual(seen.map((o) => o.waitForSaveDialog), [true, false])
})

test('opensky_act notes a completed Save As (including overwrite confirm) and drops the stale dialog warning', async () => {
  const dialogFg = { title: '确认另存为', process: '#32770', exe: 'Notepad.exe', pid: 40 }
  const savedFg = { title: 'focus196-test.txt - Notepad', process: 'Notepad', exe: 'Notepad.exe', pid: 40 }
  const guard = { observation: { id: 'obs-confirm', title: '确认另存为', app: dialogFg }, windowObjects: new Map() }
  const runner = {
    engine: { guard },
    taskWindows: new Map(), taskWindowsClosed: false,
    lastSnap: { fg: dialogFg, ref: { id: 'shot-confirm' } }, currentObsId: 'obs-confirm', turnObsId: null,
    invalidateSnapForFailure() { throw Error('unexpected invalidate') },
    startCall() {
      this.lastSnap = { fg: savedFg, ref: { id: 'shot-saved' } }
      guard.observation = { id: 'obs-saved', title: savedFg.title, app: savedFg }
      return { promise: Promise.resolve({
        res: {
          result: 'Clicked 3 (invoked "是(Y)")',
          notes: ['BlockedByDialog: A dialog/alert appeared ("另存为"). Inspect the fresh screenshot.', 'Clicked 3 (invoked "是(Y)")'],
          reflection: {
            classification: 'BlockedByDialog', action: 'InspectDialog', pause: false, stop: true,
            message: 'BlockedByDialog: A dialog/alert appeared ("另存为"). Inspect the fresh screenshot and handle it explicitly before continuing.',
          },
        },
        readOnly: false, ref: { id: 'shot-saved' }, attachImage: true, controls: '', obsId: 'obs-saved', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
    formatMonitorLine() { return '' },
  }
  const out = await runActCall({
    runner, args: {}, signal: new AbortController().signal,
    steps: [{ action: 'click', id: 3, effect: 'agree' }],
  })
  assert.match(out.result, /Save dialog closed; active Notepad title is "focus196-test\.txt - Notepad"/)
  assert.match(out.result, /do not run PowerShell, a read tool, or another get_state/)
  assert.doesNotMatch(out.result, /BlockedByDialog/, 'a closing Save As frame must not leave a stale BlockedByDialog reflection')
  assert.doesNotMatch(out.result, /handle it explicitly before continuing/)
})

test('opensky_act notes a completed Save As done in one batch without waiting for a trailing Ctrl+Shift+S', async () => {
  const untitled = { title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe', pid: 40 }
  const savedFg = { title: 'focus196-test.txt - Notepad', process: 'Notepad', exe: 'Notepad.exe', pid: 40 }
  const guard = { observation: { id: 'obs-untitled', title: untitled.title, app: untitled }, windowObjects: new Map() }
  const seen = []
  const runner = {
    engine: { guard }, taskWindows: new Map(), taskWindowsClosed: false,
    lastSnap: { fg: untitled, ref: { id: 'shot-untitled' } }, currentObsId: 'obs-untitled', turnObsId: null,
    invalidateSnapForFailure() { throw Error('unexpected invalidate') },
    startCall(block, steps, signal, options) {
      seen.push(options)
      this.lastSnap = { fg: savedFg, ref: { id: 'shot-saved' } }
      guard.observation = { id: 'obs-saved', title: savedFg.title, app: savedFg }
      return { promise: Promise.resolve({
        res: { result: 'Typed 25 characters; Pressed ctrl+shift+s; waitFor satisfied after 61ms (title contains "另存为"): title matched; Pressed ctrl+a; Typed 44 characters; Pressed enter', notes: [] },
        readOnly: false, ref: { id: 'shot-saved' }, attachImage: true, controls: '', obsId: 'obs-saved', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
      }) }
    },
    formatMonitorLine() { return '' },
  }
  const out = await runActCall({
    runner, args: {}, signal: new AbortController().signal,
    steps: [
      { action: 'type', text: 'focus196 test\nhello\n12345', effect: 'none' },
      { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
      { action: 'waitFor', expect: { title: '另存为' }, intervalMs: 80, timeoutMs: 2500, effect: 'none' },
      { action: 'press', text: 'ctrl+a', effect: 'none' },
      { action: 'type', text: 'C:\\Users\\User\\Desktop\\focus196-test.txt', effect: 'none' },
      { action: 'press', text: 'enter', effect: 'none' },
    ],
  })
  assert.deepEqual(seen.map((o) => o.waitForSaveDialog), [false], 'the batch handles the Save As dialog itself')
  assert.match(out.result, /Save dialog closed; active Notepad title is "focus196-test\.txt - Notepad"/)
  assert.match(out.result, /do not run PowerShell, a read tool, or another get_state/)
})

test('open batch prefix allows only ready notepad/calculator opens with a keyboard-only tail', () => {
  const notepad = [
    { action: 'open', text: 'notepad', effect: 'none' },
    { action: 'type', text: 'line 1\nline 2', effect: 'none' },
    { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
    { action: 'waitFor', expect: { title: '另存为' }, intervalMs: 80, timeoutMs: 2500, effect: 'none' },
    { action: 'press', text: 'enter', effect: 'none' },
  ]
  const call = (steps) => [{ id: 'open-batch', index: 0, name: 'desktop', args: JSON.stringify({ steps }) }]
  assert.deepEqual(openBatchPrefix(notepad), { app: 'notepad' })
  assert.deepEqual(openBatchPrefix([
    { action: 'open', text: 'calculator', effect: 'none' },
    { action: 'type', text: '238*47+156', effect: 'none' },
  ]), { app: 'calculator' })
  assert.equal(openBatchPrefix([notepad[0], { action: 'click', x: 10, y: 10, effect: 'none' }]), null)
  assert.equal(openBatchPrefix([{ action: 'open', text: 'resume notepad', effect: 'none' }, notepad[1]]), null)
  assert.equal(openBatchPrefix([{ action: 'open', text: 'word', effect: 'none' }, notepad[1]]), null)
  const denied = planRound(call(notepad), 1, () => {})
  assert.match(denied.error, /Inspect the new window/)
  const allowed = planRound(call(notepad), 1, () => {}, { allowOpenBatch: true })
  assert.equal(allowed.error, undefined)
  assert.equal(allowed.calls[0].steps.length, notepad.length)
})

test('open batch continues only after verified ready and stops on the open receipt otherwise', async () => {
  const fgOpen = { hwnd: '50', pid: 5, title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe' }
  const makeRunner = (openResult, readyResult = 'Typed lines and saved.') => {
    const calls = []
    const guard = { observation: { id: 'obs-old', app: fgOpen, title: fgOpen.title, expiresAt: Infinity } }
    const runner = {
      engine: { guard }, taskWindows: new Map(), taskWindowsClosed: false,
      lastSnap: { fg: fgOpen, ref: { id: 'shot-old' } }, currentObsId: 'obs-old', turnObsId: null,
      invalidateSnapForFailure() { guard.observation = null; this.lastSnap = null; this.currentObsId = null },
      async annotatedSnap() {
        guard.observation = { id: 'obs-pre', app: fgOpen, expiresAt: Infinity }
        runner.lastSnap = { fg: fgOpen, ref: { id: 'shot-pre' } }
        return { ref: runner.lastSnap.ref, controls: '', obsId: 'obs-pre', fg: fgOpen, monitor: null, capture: null }
      },
      startCall(block, steps) {
        calls.push(steps.map((s) => s.action).join('+'))
        if (steps[0].action === 'open') {
          guard.observation = { id: 'obs-open', app: fgOpen, expiresAt: Infinity }
          runner.lastSnap = { fg: fgOpen, ref: { id: 'shot-open' } }
          runner.currentObsId = 'obs-open'
          return { promise: Promise.resolve({
            res: { result: openResult, notes: [] }, readOnly: false, ref: { id: 'shot-open' }, attachImage: true,
            controls: '', obsId: 'obs-open', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
          }) }
        }
        guard.observation = { id: 'obs-done', app: fgOpen, expiresAt: Infinity }
        runner.lastSnap = { fg: fgOpen, ref: { id: 'shot-done' } }
        runner.currentObsId = 'obs-done'
        return { promise: Promise.resolve({
          res: { result: readyResult, notes: [] }, readOnly: false, ref: { id: 'shot-done' }, attachImage: true,
          controls: '', obsId: 'obs-done', snapError: null, monitor: null, capture: null, browser: '', appCard: '',
        }) }
      },
      formatMonitorLine() { return '' },
    }
    return { calls, runner }
  }
  const steps = [
    { action: 'open', text: 'notepad', effect: 'none' },
    { action: 'type', text: 'hello', effect: 'none' },
    { action: 'press', text: 'ctrl+s', effect: 'none' },
  ]
  const ok = makeRunner('Opened Notepad with a fresh blank tab. If the task asks to save: ...')
  const first = await runActOpenBatch({ runner: ok.runner, steps, args: { steps, screenshot: 'auto' }, signal: new AbortController().signal })
  assert.deepEqual(ok.calls, ['open', 'type+press'])
  assert.match(first.result, /^Opened Notepad with a fresh blank tab; continued with the remaining actions in the same call\./)
  assert.match(first.result, /Typed lines and saved\./)
  assert.equal(first.ok, true)
  assert.equal(first.image, 'attached')
  assert.equal(first.ref.id, 'shot-done')

  const fallback = makeRunner('Opened Notepad. A startup path alert or restored tab may still be present: inspect the fresh frame before typing.')
  const stopped = await runActOpenBatch({ runner: fallback.runner, steps, args: { steps, screenshot: 'auto' }, signal: new AbortController().signal })
  assert.deepEqual(fallback.calls, ['open'], 'unverified Notepad must stop after open')
  assert.match(stopped.result, /^Opened Notepad\. A startup path alert/)
  assert.doesNotMatch(stopped.result, /Typed lines and saved/)
})

test('opensky_act runs an eligible open batch inside one desktop lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-act-open-'))
  const prevData = process.env.DSH_OPENSKY_DATA
  const prevMode = process.env.DSH_OPENSKY_MODE
  process.env.DSH_OPENSKY_DATA = dir
  process.env.DSH_OPENSKY_MODE = 'local'
  try {
    let locks = 0
    const calls = [], callOpts = [], snapOpts = []
    const host = {
      desktopSeq: 0,
      async withDesktopLock(fn) { locks++; try { await fn(); return true } finally { this.desktopSeq++ } },
      async ensureDriver() { return { driver: { cancelled: false }, bounds } },
      makeApprover: () => () => 'allowed',
      getShortcutRegistry: () => ({}), getShortcutCache: () => null, getLaunchIndex: () => ({}),
      clearPending() {}, isDisposed: () => false,
    }
    const buildStack = () => {
      const fgOpen = { hwnd: '60', pid: 6, title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe' }
      const guard = { observation: { id: 'obs-old', app: fgOpen, expiresAt: Infinity } }
      const runner = {
        engine: { guard }, lastSnap: { fg: fgOpen, ref: { id: 'shot-old' } }, currentObsId: 'obs-old', taskWindows: new Map(), taskWindowsClosed: false,
        invalidateSnapForFailure() { guard.observation = null; this.lastSnap = null; this.currentObsId = null },
        async annotatedSnap(opts) {
          snapOpts.push(opts)
          guard.observation = { id: 'obs-pre', app: fgOpen, expiresAt: Infinity }
          runner.lastSnap = { fg: fgOpen, ref: { id: 'shot-pre' } }
          return { ref: runner.lastSnap.ref, controls: '', obsId: 'obs-pre', fg: fgOpen, monitor: null, capture: null }
        },
        startCall(block, steps, signal, options) {
          calls.push(steps.map((s) => s.action).join('+'))
          callOpts.push(options)
          const open = steps[0].action === 'open'
          const id = open ? 'obs-open' : 'obs-done'
          guard.observation = { id, app: fgOpen, expiresAt: Infinity }
          runner.lastSnap = { fg: fgOpen, ref: { id: `shot-${id}` } }
          runner.currentObsId = id
          return { promise: Promise.resolve({
            res: { result: open ? 'Opened Notepad with a fresh blank tab. If the task asks to save: ...' : 'Typed lines and saved.', notes: [] },
            readOnly: false, ref: runner.lastSnap.ref, attachImage: true, controls: '', obsId: id,
            snapError: null, monitor: null, capture: null, browser: '', appCard: '',
          }) }
        },
        formatMonitorLine() { return '' },
      }
      return { guard, engine: { guard }, runner, browserLane: { close() {} } }
    }
    const ctx = { get: (name) => name === 'attachments' ? { saveImages: async () => [] } : undefined }
    const act = createActTool(host, ctx, { buildStack })
    const exec = { name: 'opensky_act', callId: 'open-batch-1', signal: new AbortController().signal, agent: { session: {} } }
    const steps = [
      { action: 'open', text: 'notepad', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
    ]
    const res = await act.execute({ steps, screenshot: 'auto' }, exec)
    assert.equal(locks, 1, 'both phases stay inside one desktop lock')
    assert.equal(snapOpts[0]?.light, true, 'the pre-open observation uses a plain frame, not a numbered snapshot of the old screen')
    assert.deepEqual(calls, ['open', 'type+press'])
    assert.equal(callOpts.length, 2)
    assert.equal(typeof callOpts[0].lightFinalWhen, 'function')
    assert.equal(callOpts[0].lightFinalWhen({ result: 'Opened Notepad with a fresh blank tab. If the task asks to save: ...' }), true)
    assert.equal(callOpts[0].lightFinalWhen({ result: 'Opened Notepad. Restored tab needs inspection.' }), false)
    assert.equal(callOpts[1].lightFinalWhen, undefined, 'only the open lead-in phase uses the light final frame')
    assert.match(res.result, /Opened Notepad with a fresh blank tab; continued/)
    assert.match(res.result, /Typed lines and saved\./)
    assert.equal(res.image, 'attached')
    assert.equal(act.projectContent(exec, res)[1].attachment.id, `shot-obs-done`)
  } finally {
    if (prevData === undefined) delete process.env.DSH_OPENSKY_DATA
    else process.env.DSH_OPENSKY_DATA = prevData
    if (prevMode === undefined) delete process.env.DSH_OPENSKY_MODE
    else process.env.DSH_OPENSKY_MODE = prevMode
    rmSync(dir, { recursive: true, force: true })
  }
})
