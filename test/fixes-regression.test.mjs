import test from 'node:test'
import assert from 'node:assert/strict'
import { hostSource } from './host-source.mjs'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtempSync, writeFileSync, existsSync, unlinkSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LiveRunner, compactStepLabel, normalizeMonitorArg } from '../live.js'
import { WindowsDriver } from '../driver.js'
import { BrowserCDP } from '../browser-cdp.js'
import { Guard } from '../guard.js'
import { isSensitiveControl, safeControlName, evaluatePolicy } from '../policy.js'
import { Engine } from '../engine.js'
import { WorkflowRecorder, workflow, saveWorkflowDraft, acquireWorkflowLock } from '../workflows.js'
import { validate, local } from '../commands.js'
import { sseData, ResponsesClient } from '../fast-client.js'
import { stepLabel, resolveLiveRoute } from '../index.js'

test('waitFor change region validation rejects degenerate regions and zero-area regions never diff the whole screen', async () => {
  assert.doesNotThrow(() => validate([{ action: 'waitFor', expect: { change: true }, x: 10, y: 20, w: 300, h: 200, effect: 'none' }]))
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 10, y: 20, w: 0, h: 200, effect: 'none' }]), /waitFor region/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 10, y: 20, w: 300, h: 0, effect: 'none' }]), /waitFor region/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 10, y: 20, w: -5, h: 200, effect: 'none' }]), /waitFor region/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 900, y: 20, w: 300, h: 200, effect: 'none' }]), /waitFor region/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { change: true }, x: 10, w: 300, h: 200, effect: 'none' }]), /waitFor region/)

  let diffCalls = 0
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    view: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    regionPx: () => ({ x: 1000, y: 0, w: 0, h: 100 }),
  }
  engine.driver = {
    async markScreen() { return { left: 0, top: 0, width: 1000, height: 1000 } },
    async diffMark() { diffCalls++; return { mismatch: false, changed: 500, total: 1000 } },
  }
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { change: true }, x: 1000, y: 0, w: 100, h: 100, timeoutMs: 140, intervalMs: 40 },
    () => {},
  )
  assert.equal(diffCalls, 0, 'a clamped-to-zero region must not fall back to whole-screen diffMark')
  assert.equal(out.ok, false, 'a zero-area region wait must fail closed instead of succeeding on unrelated changes')
  assert.match(out.message, /timed out/)
})

test('BrowserCDP.typeActive refuses when a focus handler redirects focus to a password or another field', async () => {
  const passwordEl = {
    tagName: 'INPUT', type: 'password', isConnected: true, isContentEditable: false, value: '',
    getAttribute() { return null }, getRootNode() { return null },
  }
  let redirectTo = passwordEl
  const otherEl = {
    tagName: 'INPUT', type: 'text', isConnected: true, isContentEditable: false, value: '',
    getAttribute(n) { return n === 'name' ? 'other-search' : null }, getRootNode() { return null },
  }
  const doc = {
    activeElement: null, body: {}, documentElement: {}, title: 'Test',
    getElementById() { return null },
  }
  const el = {
    tagName: 'INPUT', type: 'text', isConnected: true, isContentEditable: false, value: '', disabled: false, readOnly: false,
    getAttribute() { return null }, getRootNode() { return null },
    focus() { doc.activeElement = redirectTo }, select() {},
  }
  doc.activeElement = el
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.com/' })
  const browser = Object.create(BrowserCDP.prototype)
  browser.rawEvaluate = async (expr) => run(expr)
  const dispatched = []
  browser.cdp = async (method, params) => { dispatched.push({ method, params }) }

  await assert.rejects(
    () => browser.typeActive('hunter2'),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
    'focus redirected to a password field must be refused as sensitive',
  )
  assert.deepEqual(dispatched, [], 'no Input.insertText may be dispatched into the redirected password field')

  redirectTo = otherEl
  doc.activeElement = el
  await assert.rejects(
    () => browser.typeActive('hello'),
    /Refused: focus moved/,
    'focus redirected to another field must fail closed instead of falling back to OS typing',
  )
  assert.deepEqual(dispatched, [], 'no Input.insertText may be dispatched into a different field')
})

test('validate rejects type calls that specify both browser_ref and browser_text', () => {
  assert.throws(
    () => validate([{ action: 'type', browser_ref: 'b1_3', browser_text: '搜索框', text: 'hi', effect: 'none' }]),
    /browser_ref.*browser_text.*not both/,
  )
  assert.throws(
    () => validate([{ action: 'type', browserRef: 'b1_3', browserText: '搜索框', text: 'hi', effect: 'none' }]),
    /browser_ref.*browser_text.*not both/,
  )
  assert.doesNotThrow(() => validate([{ action: 'type', browser_ref: 'b1_3', text: 'hi', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'type', browser_text: '搜索框', text: 'hi', effect: 'none' }]))
})

test('win-host diffmark treats an explicit zero-size rect as no change instead of the whole mark', () => {
  const src = hostSource()
  const block = src.slice(src.indexOf("'diffmark' {"), src.indexOf("'zoom' {"))
  assert.match(block, /An explicit empty\/invalid rect is not a request for the whole mark/)
  assert.match(block, /if \(\$rw -le 0 -or \$rh -le 0\) \{ return \[pscustomobject\]@\{ mismatch = \$false; changed = 0; total = 1 \} \}/)
})

test('browser attach does not reuse a cached same-title tab after it becomes hidden', async () => {
  const browser = new BrowserCDP({
    disabled: false, now: () => 100000,
    openSocket: async () => { throw Error('should not reuse the hidden tab socket') },
    log: () => {},
  })
  browser.conn = { closed: false }
  const attached = {
    hwnd: '100', fgTitle: 'Google Chrome', at: 100000,
    id: 'old-tab', pageTitle: 'Google Chrome', title: 'Google Chrome',
    url: 'https://example.test/', wsUrl: 'ws://old',
  }
  browser.attached = attached
  let listCalls = 0
  browser.rawEvaluate = async () => ({ vis: 'hidden', title: 'Google Chrome', href: 'https://example.test/' })
  browser.listPages = async () => { listCalls++; return [] }
  const got = await browser.attachForForeground({ hwnd: 100, title: 'Google Chrome' })
  assert.equal(got, null)
  assert.equal(listCalls, 1, 'the stale cached tab must be dropped and target matching rerun')
  assert.equal(browser.attached, null)
})

test('waitFor success stops a later pointer step in the same batch from reusing pre-wait coordinates', async () => {
  let clicks = 0
  const guard = {
    review: 'never',
    observation: { id: 'obs_1', window: '100', title: 'App', items: [] },
    async verifyObservation() { return { ok: true, fg: { hwnd: '100', title: 'App' } } },
    async assertAllowed() { return { allowed: true, ask: false, fg: { hwnd: '100', title: 'App' } } },
    async ownInput() {},
    noteLastInput() {},
    findLabel() { return null },
  }
  const engine = new Engine({
    driver: { async foreground() { return { hwnd: '100', title: 'App' } } },
    guard,
    dataDir: mkdtempSync(join(tmpdir(), 'eng-waitfor-batch-')),
    overlay: () => {},
  })
  engine.waitFor = async () => ({ ok: true, ms: 1, message: 'waitFor satisfied after 1ms (change)' })
  engine.perform = async () => { clicks++; return 'Clicked' }
  const out = await engine.runSteps(
    [
      { action: 'waitFor', expect: { change: true }, effect: 'none' },
      { action: 'click', x: 500, y: 500, effect: 'none' },
    ],
    { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' },
  )
  assert.equal(clicks, 0, 'a coordinate click after waitFor must not run against the pre-wait screenshot')
  assert.equal(out.stale, true)
  assert.match(out.notes.join('\n'), /interface already changed earlier in this batch/)
})

test('waitFor title re-binds a strict batch to a same-process #32770 dialog and continues keyboard steps', async () => {
  const base = { hwnd: '100', pid: 40, title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe', rect: [0, 0, 800, 600], dpi: 96 }
  const dialog = { hwnd: '200', pid: 40, title: '另存为', process: '#32770', exe: 'Notepad.exe', rect: [100, 100, 600, 400], dpi: 96 }
  let fgNow = { ...base }
  const pressed = []
  const typed = []
  const driver = {
    async foreground() { return { ...fgNow } },
    async window(spec) {
      return String(spec?.hwnd ?? '') === String(fgNow.hwnd)
        ? { ...fgNow, exists: true, visible: true, foreground: true }
        : { exists: false }
    },
    async press(key) { pressed.push(key); return true },
    async type(text) { typed.push(text); return true },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 800, height: 600 }, review: 'never', settle: 0, now: () => 5000 })
  const obs = guard.installObservation({ fg: base, items: [], itemsAt: 5000 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-waitfor-rebind-')), overlay: () => {} })
  engine.waitFor = async () => {
    fgNow = { ...dialog }
    return { ok: true, ms: 4, message: 'waitFor satisfied after 4ms (title contains "另存为"): title matched' }
  }
  const out = await engine.runSteps([
    { action: 'type', text: 'focus196 test\nhello\n12345', effect: 'none' },
    { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
    { action: 'waitFor', expect: { title: '另存为' }, timeoutMs: 2500, intervalMs: 80, effect: 'none' },
    { action: 'press', text: 'ctrl+a', effect: 'none' },
    { action: 'type', text: 'C:\\Users\\User\\Desktop\\focus196-test.txt', effect: 'none' },
    { action: 'press', text: 'enter', effect: 'none' },
  ], { skipReview: true, verify: false, requireObservation: true, observationId: obs.id, taskWindow: { hwnd: '100' } })
  assert.deepEqual(pressed, ['ctrl+shift+s', 'ctrl+a', 'enter'])
  assert.equal(typed[0], 'focus196 test\nhello\n12345')
  assert.equal(typed.slice(1).join(''), 'C:\\Users\\User\\Desktop\\focus196-test.txt')
  assert.equal(out.stale, undefined)
  assert.equal(out.interrupted, undefined)
  assert.match(out.result, /waitFor satisfied after 4ms/)
  assert.match(out.notes.join('\n'), /waitFor rebound: foreground switched to dialog "另存为" \(hwnd 200\)/)
  assert.equal(guard.obsSeq, 2, 'one rebound observation was minted for the dialog')
})

test('waitFor title waits for a #32770 dialog to finish showing before re-binding', async () => {
  const base = { hwnd: '100', pid: 40, title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe', rect: [0, 0, 800, 600], dpi: 96 }
  const preShow = { hwnd: '200', pid: 40, title: '另存为', process: '#32770', exe: 'Notepad.exe', rect: [110, 110, 520, 330], dpi: 96 }
  const settledDialog = { ...preShow, rect: [100, 100, 600, 400] }
  let fgNow = { ...base }
  let phase = 0
  const pressed = []
  const typed = []
  const driver = {
    async foreground() {
      if (phase > 0) {
        phase++
        if (phase === 3) fgNow = { ...settledDialog }
      }
      return { ...fgNow }
    },
    async window(spec) {
      if (String(spec?.hwnd ?? '') !== String(fgNow.hwnd)) return { exists: false }
      const visible = String(fgNow.hwnd) !== '200' || phase >= 4
      return { ...fgNow, exists: true, visible, foreground: true }
    },
    async press(key) { pressed.push(key); return true },
    async type(text) { typed.push(text); return true },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1200, height: 900 }, review: 'never', settle: 0, now: () => 5000 })
  const obs = guard.installObservation({ fg: base, items: [], itemsAt: 5000 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-waitfor-settle-')), overlay: () => {} })
  engine.waitFor = async () => {
    phase = 1
    fgNow = { ...preShow }
    return { ok: true, ms: 3, message: 'waitFor satisfied after 3ms (title contains "另存为"): title matched' }
  }
  const out = await engine.runSteps([
    { action: 'type', text: 'focus196 test\nhello\n12345', effect: 'none' },
    { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
    { action: 'waitFor', expect: { title: '另存为' }, timeoutMs: 2500, intervalMs: 80, effect: 'none' },
    { action: 'press', text: 'ctrl+a', effect: 'none' },
    { action: 'type', text: 'C:\\Users\\User\\Desktop\\focus196-test.txt', effect: 'none' },
    { action: 'press', text: 'enter', effect: 'none' },
  ], { skipReview: true, verify: false, requireObservation: true, observationId: obs.id, taskWindow: { hwnd: '100' } })
  assert.deepEqual(pressed, ['ctrl+shift+s', 'ctrl+a', 'enter'], 'keyboard steps continue only after the dialog settles')
  assert.equal(typed[0], 'focus196 test\nhello\n12345')
  assert.equal(typed.slice(1).join(''), 'C:\\Users\\User\\Desktop\\focus196-test.txt')
  assert.equal(out.stale, undefined)
  assert.match(out.notes.join('\n'), /waitFor rebound: foreground switched to dialog "另存为" \(hwnd 200\)/)
})

test('waitFor title keeps the fail-closed path when a #32770 dialog never becomes visible', async () => {
  const base = { hwnd: '100', pid: 40, title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe', rect: [0, 0, 800, 600], dpi: 96 }
  const hidden = { hwnd: '200', pid: 40, title: '另存为', process: '#32770', exe: 'Notepad.exe', rect: [110, 110, 520, 330], dpi: 96 }
  let fgNow = { ...base }
  const pressed = []
  const driver = {
    async foreground() { return { ...fgNow } },
    async window(spec) {
      return String(spec?.hwnd ?? '') === '200'
        ? { ...hidden, exists: true, visible: false, foreground: true }
        : { ...fgNow, exists: true, visible: true, foreground: true }
    },
    async press(key) { pressed.push(key); return true },
    async type() { return true },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1200, height: 900 }, review: 'never', settle: 0, now: Date.now })
  const obs = guard.installObservation({ fg: base, items: [], itemsAt: guard.now() })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-waitfor-hidden-')), overlay: () => {} })
  engine.waitFor = async () => {
    fgNow = { ...hidden }
    return { ok: true, ms: 2, message: 'waitFor satisfied after 2ms (title contains "另存为"): title matched' }
  }
  const started = Date.now()
  const out = await engine.runSteps([
    { action: 'type', text: 'hi', effect: 'none' },
    { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
    { action: 'waitFor', expect: { title: '另存为' }, timeoutMs: 2500, intervalMs: 80, effect: 'none' },
    { action: 'press', text: 'ctrl+a', effect: 'none' },
    { action: 'type', text: 'C:\\Temp\\x.txt', effect: 'none' },
    { action: 'press', text: 'enter', effect: 'none' },
  ], { skipReview: true, verify: false, requireObservation: true, observationId: obs.id, taskWindow: { hwnd: '100' } })
  assert.deepEqual(pressed, ['ctrl+shift+s'], 'no keyboard step runs on a dialog that never became visible')
  assert.equal(out.stale, true)
  assert.match(out.notes.join('\n'), /StaleObservation/)
  assert.ok(Date.now() - started >= 800, `settle polling is bounded near its deadline (${Date.now() - started}ms)`)
})

test('waitFor title never re-binds to a foreign-process window or a non-dialog window', async () => {
  const base = { hwnd: '100', pid: 40, title: '无标题 - Notepad', process: 'Notepad', exe: 'Notepad.exe', rect: [0, 0, 800, 600], dpi: 96 }
  for (const other of [
    { hwnd: '300', pid: 99, title: '另存为', process: '#32770', exe: 'Other.exe', rect: [100, 100, 600, 400], dpi: 96 },
    { hwnd: '201', pid: 40, title: '另存为', process: 'Notepad', exe: 'Notepad.exe', rect: [100, 100, 600, 400], dpi: 96 },
  ]) {
    let fgNow = { ...base }
    const pressed = []
    const driver = {
      async foreground() { return { ...fgNow } },
      async press(key) { pressed.push(key); return true },
      async type() { return true },
    }
    const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 800, height: 600 }, review: 'never', settle: 0, now: () => 5000 })
    const obs = guard.installObservation({ fg: base, items: [], itemsAt: 5000 })
    const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-waitfor-rebind-neg-')), overlay: () => {} })
    engine.waitFor = async () => {
      fgNow = { ...other }
      return { ok: true, ms: 2, message: 'waitFor satisfied after 2ms (title contains "另存为"): title matched' }
    }
    const out = await engine.runSteps([
      { action: 'type', text: 'hi', effect: 'none' },
      { action: 'press', text: 'ctrl+shift+s', effect: 'none' },
      { action: 'waitFor', expect: { title: '另存为' }, timeoutMs: 2500, intervalMs: 80, effect: 'none' },
      { action: 'press', text: 'ctrl+a', effect: 'none' },
      { action: 'type', text: 'C:\\Temp\\x.txt', effect: 'none' },
      { action: 'press', text: 'enter', effect: 'none' },
    ], { skipReview: true, verify: false, requireObservation: true, observationId: obs.id, taskWindow: { hwnd: '100' } })
    assert.deepEqual(pressed, ['ctrl+shift+s'], 'no keyboard step may run on an unrelated window')
    assert.equal(out.stale, true)
    assert.match(out.notes.join('\n'), /StaleObservation/)
  }
})

test('observation verification fails closed when the observation itself lacks pid/process/rect/dpi', async () => {
  const fg = { hwnd: '100', title: 'App', process: 'app.exe', pid: 7, rect: [0, 0, 1000, 800], dpi: 96 }
  const guard = new Guard({
    driver: { async foreground() { return { ...fg } } },
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    review: 'never', settle: 0,
    now: () => 2000,
  })
  const base = {
    id: 'obs_1', window: '100', title: 'App', process: 'app.exe', pid: 7,
    rect: [0, 0, 1000, 800], dpi: 96, at: 1000, expiresAt: 5000, items: [],
  }
  guard.observation = base
  await assert.doesNotReject(() => guard.verifyObservation(base))

  for (const [field, bad] of [['pid', null], ['process', ''], ['rect', null], ['dpi', null]]) {
    const obs = { ...base, [field]: bad }
    guard.observation = obs
    await assert.rejects(
      () => guard.verifyObservation(obs),
      (e) => e?.code === 'STALE_OBSERVATION',
      `missing ${field || 'field'} on the observation must fail closed`,
    )
  }
})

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

test('browser typeRef evaluation failure is marked ambiguousInput', async () => {
  const b = Object.create(BrowserCDP.prototype)
  b.resolveRef = () => ({})
  b.rawEvaluate = async () => { throw Error('CDP timeout: Runtime.evaluate') }
  await assert.rejects(() => b.typeRef('b1_1', ''), (e) => e.ambiguousInput === true)
})

test('browser typeRef and clickRef dispatch failures are marked ambiguousInput', async () => {
  const b = Object.create(BrowserCDP.prototype)
  b.resolveRef = () => ({})
  b.rawEvaluate = async () => { throw Error('CDP timeout: Runtime.evaluate') }
  b._refRect = async () => ({ x: 10, y: 10 })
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

test('cancelPending keeps the helper alive briefly so an active borrow can be restored', async () => {
  const child = eventChild()
  child.stdin.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (!line.trim()) continue
      let req
      try { req = JSON.parse(line) } catch { continue }
      const reply = (result) => child.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n')
      if (req.action === 'info') reply({ screen: { left: 0, top: 0, width: 100, height: 100 } })
      else if (req.action === 'borrow_end') setTimeout(() => reply({ flags: 1, restoredForeground: true }), 10)
    }
  })
  const d = new WindowsDriver({
    dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')),
    spawnImpl: () => child,
  })
  await d.start()
  d.borrowed = true
  const pending = d.call('invoke', {}, 5000)
  assert.equal(d.pending.size, 1)
  d.cancelPending('Paused')
  await assert.rejects(pending, /Paused/)
  assert.equal(d.cancelled, false, 'helper stays available for borrow cleanup during the grace window')
  assert.equal(d.child, child)
  assert.equal(child.killed, 0)
  await assert.rejects(() => d.call('click', { x: 1, y: 1 }, 100), /Paused/, 'non-cleanup RPCs stay blocked during cancellation')
  const cleaned = await d.borrowEnd()
  assert.equal(cleaned.flags, 1)
  assert.equal(d.borrowed, false)
  assert.equal(d.cancelled, true, 'helper is restarted after borrow cleanup')
  assert.equal(child.killed, 1)
})

test('cancelPending still kills a helper that cannot complete borrow cleanup in time', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  const child = fakeChild()
  d.child = child
  d.borrowed = true
  d.borrowCleanupGraceMs = 20
  const pending = d.call('invoke', {}, 5000)
  d.cancelPending('Paused')
  await assert.rejects(pending, /Paused/)
  assert.equal(d.cancelled, false)
  assert.equal(child.state.killed, 0)
  await delay(50)
  assert.equal(d.cancelled, true)
  assert.equal(d.child, null)
  assert.equal(child.state.killed, 1)
})

async function inlineBorrowFixture(action) {
  const child = eventChild()
  const actions = []
  child.stdin.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (!line.trim()) continue
      let req
      try { req = JSON.parse(line) } catch { continue }
      actions.push(req.action)
      const reply = (result) => child.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n')
      if (req.action === 'info') reply({ screen: { left: 0, top: 0, width: 100, height: 100 } })
      else if (req.action === 'borrow_end') setTimeout(() => reply({ flags: 1, restoredForeground: true }), 10)
      // The inline borrow RPC (invoke/setvalue) intentionally never replies:
      // cancellation arrives while PowerShell is still restoring the window.
    }
  })
  const d = new WindowsDriver({
    dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')),
    spawnImpl: () => child,
  })
  await d.start()
  return { d, child, actions }
}

test('cancelPending lets an inline invoke borrow finish borrow_end before restarting helper', async () => {
  const { d, child, actions } = await inlineBorrowFixture('invoke')
  const pending = d.invoke('iid-1', { borrow: true, targetHwnd: '7' })
  assert.equal(d.inlineBorrowPending, 1)
  d.cancelPending('Paused')
  await assert.rejects(pending, /Paused/)
  assert.deepEqual(actions.slice(-2), ['invoke', 'borrow_end'])
  assert.equal(d.inlineBorrowPending, 0)
  assert.equal(d.pending.size, 0)
  assert.equal(d.cancelled, true)
  assert.equal(d.child, null)
  assert.equal(child.killed, 1)
})

test('cancelPending lets an inline setValue borrow finish borrow_end before restarting helper', async () => {
  const { d, child, actions } = await inlineBorrowFixture('setvalue')
  const pending = d.setValue('iid-2', 'hello', { borrow: true, targetHwnd: '7' })
  assert.equal(d.inlineBorrowPending, 1)
  d.cancelPending('Paused')
  await assert.rejects(pending, /Paused/)
  assert.deepEqual(actions.slice(-2), ['setvalue', 'borrow_end'])
  assert.equal(d.inlineBorrowPending, 0)
  assert.equal(d.pending.size, 0)
  assert.equal(d.cancelled, true)
  assert.equal(d.child, null)
  assert.equal(child.killed, 1)
})

test('cancelling borrowBegin still attempts borrowEnd so a raced activation is released', async () => {
  const ctrl = new AbortController()
  let ended = 0
  const driver = {
    async borrowBegin() {
      ctrl.abort(Error('stop'))
      throw Error('Paused')
    },
    async borrowEnd() { ended++; return { flags: 1 } },
  }
  const engine = new Engine({ driver, guard: {}, dataDir: mkdtempSync(join(tmpdir(), 'eng-borrow-abort-')), mode: 'borrow', signal: ctrl.signal })
  await assert.rejects(() => engine.withBorrow(null, async () => {}), /Paused/)
  assert.equal(ended, 1, 'borrowEnd must run when cancellation interrupts borrowBegin')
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

test('validate enforces the same browser_ref rules for camelCase browserRef', () => {
  assert.throws(() => validate([{ action: 'press', text: 'a', browserRef: 'b1_1', effect: 'none' }]), /browser_ref/)
  assert.throws(() => validate([{ action: 'click', browserRef: 'bad ref!', effect: 'none' }]), /browser_ref/)
  assert.throws(() => validate([{ action: 'click', browserRef: 'b1_1', id: 1, effect: 'none' }]), /browser_ref/)
  assert.throws(() => validate([{ action: 'type', text: '', browserRef: '', effect: 'none' }]), /browser_ref/)
  assert.throws(() => validate([{ action: 'click', browserRef: { ref: 'b1_1' }, effect: 'none' }]), /browser_ref/)
  const step = { action: 'click', browserRef: ' b1_1 ', effect: 'none' }
  validate([step])
  assert.equal(step.browser_ref, 'b1_1')
  assert.equal(step.browserRef, 'b1_1', 'camelCase alias is trimmed to the canonical ref too')
})

test('win-host snap reports the virtual-screen clamped rect used for capture', () => {
  const src = hostSource()
  assert.match(src, /public static int\[\] ClampRect\(int x, int y, int w, int h\)/)
  assert.match(src, /\$cr = \[OSK\]::ClampRect\(\[int\]\$req\.rect\[0\], \[int\]\$req\.rect\[1\], \[int\]\$req\.rect\[2\], \[int\]\$req\.rect\[3\]\)/)
  assert.match(src, /\$cx = \[int\]\$cr\[0\]; \$cy = \[int\]\$cr\[1\]/)
  assert.match(src, /\$bytes = \[OSK\]::SnapJpegRect\(\$cx, \$cy, \$cw, \$ch, \$maxEdge, \$quality\)/)
})

test('WindowsDriver snap forwards an explicit region rect to the host', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-drv-')) })
  let seen = null
  d.call = async (action, args) => { seen = { action, args }; return { jpeg: '', timings: { prep: 1, capture: 2, render: 3 } } }
  const out = await d.snap({ maxEdge: 360, quality: 25, rect: { x: 10, y: 20, width: 300, height: 400 } })
  assert.equal(seen.action, 'snap')
  assert.deepEqual(seen.args.rect, [10, 20, 300, 400])
  assert.equal(seen.args.maxEdge, 360)
  assert.equal(seen.args.timings, true)
  assert.deepEqual(out.timings, { prep: 1, capture: 2, render: 3 })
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
        { action: 'type', text: 'old-one', field: 'first', selector: { name: '输入框', role: 'edit' } },
        { action: 'type', text: 'old-two', field: 'second', selector: { name: '输入框', role: 'edit' } },
      ],
      fields: ['first', 'second'],
    },
  }), 'utf8')
  const typed = []
  const guard = {
    observation: null,
    async map() {
      guard.observation = { window: '1', title: '', items: [{ name: '输入框', role: 'edit', x: 100, y: 100, w: 100, h: 20, focused: true, target: { window: '1' } }] }
      return guard.observation
    },
  }
  const out = await workflow('run workflow greet with first=张三, second=hello, world', {
    directory: dir,
    guard,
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

test('pausing during the model stream executes no action and leaves no unhandled rejection', async () => {
  const ac = new AbortController()
  let actionRan = false
  const engine = {
    exclusive: (fn) => fn(),
    runSteps() {
      actionRan = true
      return Promise.reject(Error('the desktop action must not start before the stream ends'))
    },
  }
  const llm = {
    stream({ signal } = {}) {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":100,"y":200,"effect":"none"}]}' }
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 60)
          signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
        })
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
    const timer = setTimeout(() => ac.abort(new Error('cancelled by user')), 10)
    const out = await runner.run('点一下', { signal: ac.signal })
    clearTimeout(timer)
    assert.equal(out.reason, 'cancelled')
    assert.equal(actionRan, false, 'a complete tool call in the aborted stream must not execute')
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
  browser.rawEvaluate = async () => ({ vis: 'visible', title: 'Google Chrome', href: 'https://example.test/' })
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
test('zoomRegion previews a target window whole or as a window-local grid region', async () => {
  let got = null, policyInfo = null
  const engine = Object.create(Engine.prototype)
  engine.driver = {
    async window({ hwnd }) { return { exists: true, visible: true, iconic: false, hwnd, pid: 777, title: '计算器', exe: 'CalculatorApp.exe', rect: [100, 200, 800, 600] } },
    async zoom({ rect }) { got = rect; return { jpeg: Buffer.from('winjpeg'), width: 800, height: 600 } },
  }
  engine.guard = {
    lastZoom: null, toPx: (x, y) => ({ x, y }),
    policyFor: (info) => { policyInfo = info; return { allowed: true } },
  }
  const full = await engine.zoomRegion({ action: 'zoom', hwnd: '777', effect: 'none' }, () => {})
  assert.match(full, /Window preview "计算器" \(hwnd 777\) whole window/)
  assert.deepEqual(got, { x: 100, y: 200, w: 800, h: 600 })
  assert.equal(engine.guard.lastZoom.hwnd, '777')
  const sub = await engine.zoomRegion({ action: 'zoom', hwnd: '777', x: 100, y: 200, w: 300, h: 400, effect: 'none' }, () => {})
  assert.match(sub, /region x=100 y=200 w=300 h=400/)
  assert.deepEqual(got, { x: 180, y: 320, w: 240, h: 240 })
  assert.deepEqual(engine.guard.lastZoom.grid, { x: 100, y: 200, w: 300, h: 400 })
  assert.equal(policyInfo.hwnd, '777')
})

test('zoomRegion guards target windows and previews explicit screen rects', async () => {
  const make = (info) => {
    let zoomed = 0
    const engine = Object.create(Engine.prototype)
    engine.driver = {
      async window() { return info },
      async zoom({ rect }) { zoomed++; return { jpeg: Buffer.from('r'), width: rect.w, height: rect.h } },
    }
    engine.guard = { lastZoom: null, toPx: (x, y) => ({ x, y }), policyFor: () => ({ allowed: true }) }
    return { engine, zooms: () => zoomed }
  }
  const host = make({ exists: true, visible: true, hwnd: '9', title: 'DSH', exe: 'DeepSeek Harness.exe', pid: 9, rect: [0, 0, 600, 400] })
  assert.match(await host.engine.zoomRegion({ action: 'zoom', hwnd: '9', effect: 'none' }, () => {}), /SensitiveWindowBlocked/)
  assert.equal(host.zooms(), 0)
  const hidden = make({ exists: true, visible: true, iconic: true, hwnd: '8', title: '记事本', pid: 8, rect: [10, 10, 300, 200] })
  assert.match(await hidden.engine.zoomRegion({ action: 'zoom', hwnd: '8', effect: 'none' }, () => {}), /minimized or hidden/)
  const missing = make({ exists: false, hwnd: '7' })
  assert.match(await missing.engine.zoomRegion({ action: 'zoom', hwnd: '7', effect: 'none' }, () => {}), /was not found/)
  const denied = make({ exists: true, visible: true, hwnd: '6', title: '记事本', pid: 6, rect: [10, 10, 300, 200] })
  denied.engine.guard.policyFor = () => { throw Error('AppPolicyBlocked: denied') }
  assert.match(await denied.engine.zoomRegion({ action: 'zoom', hwnd: '6', effect: 'none' }, () => {}), /Zoom failed: AppPolicyBlocked/)
  const rects = make(null)
  let got = null
  rects.engine.driver.zoom = async ({ rect }) => { got = rect; return { jpeg: Buffer.from('r'), width: rect.w, height: rect.h } }
  const out = await rects.engine.zoomRegion({ action: 'zoom', rect: { x: 10, y: 20, w: 300, h: 200 }, effect: 'none' }, () => {})
  assert.match(out, /Captured screen region x=10 y=20 w=300 h=200/)
  assert.deepEqual(got, { x: 10, y: 20, w: 300, h: 200 })
  assert.equal(rects.engine.guard.lastZoom.hwnd, undefined)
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
      validate([step])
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
test('browser typeRef replaces and clears through one atomic page evaluate', async () => {
  const expressions = []
  const cdpCalls = []
  const browser = Object.create(BrowserCDP.prototype)
  browser.resolveRef = () => ({})
  browser.rawEvaluate = async (expr) => {
    expressions.push(expr)
    return { ok: true, editable: true, active: true, inserted: true }
  }
  browser.cdp = async (...args) => { cdpCalls.push(args) }
  await browser.typeRef('r1', '')
  await browser.typeRef('r1', 'hello')
  assert.equal(expressions.length, 2)
  assert.match(expressions[0], /const wanted = "";/)
  assert.match(expressions[1], /const wanted = "hello";/)
  assert.equal(cdpCalls.length, 0, 'typeRef must not send separate Input.insertText/Backspace commands')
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

test('browserOnly recorded click fails closed when CDP lookup throws', async () => {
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
    current() { return null },
    async observe() { throw Error('CDP connection lost') },
    findRefByText() { return null },
  }
  const engine = new Engine({
    driver: { async foreground() { return fg } },
    guard, browser, overlay: () => {}, mode: 'local',
  })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', text: '登录', browserOnly: true, effect: 'none' }], { skipReview: true, verify: false }),
    /Browser element "登录" could not be checked through CDP: CDP connection lost/,
  )
  assert.equal(osCalls, 0, 'a CDP error on a recorded DOM click must not fall back to UIA/OCR')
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
      validate([step])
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

test('reflectBatch skips pixel diff when before/after already show a visible change', async () => {
  let diffCalls = 0
  const driver = { diffMark: async () => { diffCalls += 1; return { changed: 1, total: 10, mismatch: false } } }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const base = {
    obsId: 'o1', at: 1,
    fg: { hwnd: '1', process: 'App', title: 'app' },
    focus: { hwnd: '1', field: null },
    controls: [], uiaHash: 'same', uiaCount: 2,
    mark: { left: 0, top: 0, width: 1000, height: 1000 },
  }
  const out = await guard.reflectBatch(base, { ...base, obsId: 'o2', at: 2, uiaHash: 'new', uiaCount: 3 }, [{ action: 'click', x: 10, y: 10, effect: 'none' }])
  assert.equal(diffCalls, 0)
  assert.equal(out.reflection.classification, 'Changed')
  assert.match(out.message, /UIA 2->3/)
  assert.equal(out.reflection.evidence.pixel.pixelChanged, false)
})

test('browser DOM focus rejects read-only fields', async () => {
  const browser = Object.create(BrowserCDP.prototype)
  browser.resolveRef = () => ({})
  browser.rawEvaluate = async () => ({ readonly: true })
  await assert.rejects(() => browser.typeRef('r1', 'x'), /read-only/)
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

test('formatControls ignores padded string ids like mapControls does', () => {
  const runner = Object.create(LiveRunner.prototype)
  const text = runner.formatControls([
    { id: ' 1 ', name: 'Padded', role: 'button', x: 10, y: 10, w: 20, h: 20 },
    { id: 1, name: 'RealOne', role: 'button', x: 50, y: 10, w: 20, h: 20 },
  ])
  assert.match(text, /^#2 Padded /)
  assert.match(text, /; #1 RealOne /)
})

test('Engine.type chunks do not split UTF-16 surrogate pairs at the 40-unit boundary', async () => {
  const chunks = []
  const driver = {
    async type(t) { chunks.push(t) },
    async foreground() { return { hwnd: '1', title: 'app' } },
    async focus() { return { hwnd: '1', field: { name: 'Editor', role: 'edit', rect: [0, 0, 100, 20] } } },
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

test('OS press fails closed when the focused-field probe fails instead of pressing blind', async () => {
  const pressed = []
  const driver = {
    async press(...args) { pressed.push(args) },
    async foreground() { return { hwnd: '1', title: 'Login' } },
    async focus() { throw Error('focus probe timed out') },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-press-focus-')), overlay: () => {} })
  await assert.rejects(
    () => engine.perform({ action: 'press', text: 'a', effect: 'none' }, () => {}, {}),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED' && /Could not verify the focused field before pressing/.test(e.message),
  )
  assert.deepEqual(pressed, [], 'nothing may be pressed when the sensitive-field guard cannot verify focus')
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
  const src = hostSource()
  assert.doesNotMatch(src, /if \(c == '\\r'\) continue;/, 'lone CR must not be dropped')
  const m = /public static void TypeText\(string s\) \{([\s\S]*?)\n  \}/.exec(src)
  assert.ok(m, 'TypeText exists')
  assert.match(m[1], /c == '\\r'[\s\S]*s\[i \+ 1\] == '\\n'[\s\S]*KeyEvent\(0x0D, true\)/)
  assert.match(m[1], /else if \(c == '\\n'\)[\s\S]*KeyEvent\(0x0D, true\)/)
})

test('win-host KeyEvent marks PrintScreen and NumLock as extended keys', () => {
  const src = hostSource()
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
  browser.rawEvaluate = async (expr) => {
    const id = /const id = "([^"]+)"/.exec(expr)?.[1]
    return expr.includes('window.addEventListener')
      ? { sensitive: false, guardId: id }
      : { blocked: null }
  }
  browser.cdp = async () => { throw Error('CDP WebSocket timeout') }
  await assert.rejects(() => browser.pressShortcut('a'), (e) => e?.ambiguousInput === true)
})

test('BrowserCDP.typeActive marks a failed page evaluate as ambiguousInput', async () => {
  const browser = new BrowserCDP({})
  browser.rawEvaluate = async () => { throw Error('CDP WebSocket timeout') }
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

test('CDP scroll without a readable starting offset falls back to one native wheel', async () => {
  let scrolled = 0
  let anchor = null
  const driver = {
    foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }),
    scroll: async (_dy, at) => { scrolled++; anchor = at },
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
    scrollBy: async () => null,
  }
  const dir = mkdtempSync(join(tmpdir(), 'eng-scroll-null-'))
  const engine = new Engine({ driver, guard, browser, dataDir: dir })
  const out = await engine.runSteps([{ action: 'scroll', dy: 600, effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /Scrolled down 600/)
  assert.doesNotMatch(out.result, /Browser DOM scrolled/)
  assert.equal(scrolled, 1, 'native wheel runs once when CDP did not dispatch')
  assert.deepEqual(anchor, { x: 500, y: 500 }, 'local-mode native wheel must anchor at the target centre instead of the user pointer')
})

test('BrowserCDP.scrollBy marks failed wheel dispatch as ambiguousInput', async () => {
  const browser = new BrowserCDP({})
  browser._viewport = async () => ({ width: 1000, height: 800 })
  browser._scrollOffset = async () => 0
  browser.cdp = async () => { throw Error('CDP WebSocket timeout') }
  await assert.rejects(() => browser.scrollBy(500), (e) => e?.ambiguousInput === true)
})

test('host setvalue keeps success even if restoring the background window fails', () => {
  const src = hostSource()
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

test('afterMark ignores a passed before.frame when the in-memory mark is lost', async () => {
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
  assert.equal(compared, 0, 'mark verification never captures a before frame; do not diff a stale/impossible one')
  assert.equal(out.changed, false)
  assert.equal(out.status, 'skipped')
  assert.equal(guard.unverified, true)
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
    host: 'powershell',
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

test('driver shortcuts defaults to the native one-shot flag when a native binary exists', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drv-shortcut-rust-'))
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  let spawned = null
  let stdinRaw = ''
  child.stdin.on('data', (c) => { stdinRaw += c.toString() })
  const driver = new WindowsDriver({
    dataDir: dir,
    nativeBin: process.execPath,
    spawnImpl: (file, args, opts) => {
      spawned = { file, args, opts }
      queueMicrotask(() => {
        child.stdout.write(JSON.stringify({ shortcuts: [], scanned: 1, expanded: 0, ms: 12 }) + '\n')
        child.emit('close', 0)
      })
      return child
    },
  })
  const out = await driver.shortcuts({ hwnd: '77', maxMs: 800 })
  assert.equal(spawned.file, process.execPath)
  assert.deepEqual(spawned.args, ['--shortcuts'])
  assert.deepEqual(JSON.parse(stdinRaw.trim()), { maxItems: 160, maxNodes: 600, maxMs: 800, hwnd: '77' })
  assert.equal(out.scanned, 1)
  assert.equal(driver.child, null)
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
  const src = hostSource()
  assert.match(src, /function Get-NumberedItems\(\[int\]\$maxItems, \$cap = \$null, \[long\]\$hwnd = 0, \[long\[\]\]\$extraHwnds = @\(\), \[switch\]\$Prewarm, \[int\]\$ScanCap = 0\)/)
  assert.match(src, /if \(\$ScanCap -le 0\) \{ \$ScanCap = \[Math\]::Min\(\$scanCapLimit, \[Math\]::Max\(12, \$maxItems \+ 10\)\) \}/)
  assert.match(src, /\$scan = if \(\$Prewarm\) \{ Uia-Items 300 \$ScanCap \$lh -Prewarm -BudgetMs 900 \} else \{ Uia-Items 300 \$ScanCap \$lh \}\s*\$scanItems = @\(\$scan\)\s*if \(\$scanItems\.Count -ge \$ScanCap\) \{ \$hitCap = \$true \}\s*\$filtered = \[OSK\]::FilterVisibleItems\(\$scanItems, \$bx, \$by, \$bw, \$bh, \$lh, \[bool\]\$multiOwner\)\s*if \(\$filtered\.Count -gt 0\) \{ \$raw\.AddRange\(\$filtered\) \}/)
  assert.match(src, /if \(-not \$Prewarm -and \$ScanCap -lt \$scanCapLimit -and \$out\.Count -lt \$maxItems -and \$hitCap\) \{\s*return \(Get-NumberedItems \$maxItems \$cap \$hwnd \$extraHwnds -ScanCap \$scanCapLimit\)/)
  assert.match(src, /\$prefiltered = \(-not \$multiOwner -and \[long\]\$hwnd -ne 0\)/)
  assert.match(src, /\$out = \[OSK\]::BuildNumberedItems\(\$raw, \$maxItems, \$bx, \$by, \$bw, \$bh, \[long\]\$hwnd, \[bool\]\$prefiltered\)/)
  assert.match(src, /if \(\$explicitMon -and \(\$mraw -eq 'primary' -or \$mraw -eq 'main'\)\) \{\s*try \{\s*\$fgMon = Resolve-MonitorSpec 'fg' \$fgSnap\s*if \(\[int\]\$fgMon\.index -eq \[int\]\$mon\.index\) \{ \$skipPrimaryExtras = \$true \}/)
  assert.match(src, /if \(\$explicitMon -and -not \$skipPrimaryExtras\) \{\s*try \{\s*\$extraHwnds = @\(\[OSK\]::WindowsInRect/)
  assert.match(src, /public static bool PointVisibleFromWindow\(long hwnd, int px, int py\)/)
  assert.match(src, /public static bool IsCloakedWindow\(IntPtr hwnd\)/)
  assert.match(src, /public static bool IsClickThrough\(IntPtr hwnd\)/)
  assert.match(src, /GetWindowLong\(hwnd, -20\)/)
  assert.match(src, /GetLayeredWindowAttributes\(IntPtr hwnd, out uint key, out byte alpha, out uint flags\)/)
  assert.match(src, /static bool IsFallbackTransparent\(IntPtr hwnd\)/)
  assert.match(src, /IsCloakedWindow\(hw\) \|\| IsClickThrough\(hw\) \|\| IsFallbackTransparent\(hw\)/)
  assert.match(src, /public static long WindowAt\(int x, int y\)/)
  assert.match(src, /public static bool PointVisibleFromWindow\(long hwnd, int px, int py\) \{\s*if \(hwnd == 0\) return true;\s*try \{\s*return WindowAt\(px, py\) == hwnd;/)
  assert.match(src, /bool visible = true;\s*try \{ visible = PointVisibleFromWindow\(hwnd, cx, cy\); \} catch \{ visible = false; \}/)
  assert.match(src, /IsClickThrough\(hw\)/)
  assert.match(src, /DwmGetWindowAttribute\(hwnd, 14, out cloaked, 4\)/)
  assert.match(src, /if \(outH\.Count > 8\) \{/)
  assert.doesNotMatch(src, /found\.Count > 4/, 'visible helper windows are no longer capped at four')
  assert.match(src, /'windowat' \{/)
  assert.match(src, /\$ow = \$it\.TargetWindowOr\(\[long\]\$hwnd\)/)
  assert.match(src, /if \(multiOwner\) it\.SetTargetWindow\(hwnd\);/)
  assert.match(src, /\$groups = @\{\}/)
  assert.match(src, /\$inter = New-Object System\.Collections\.ArrayList/)
  assert.match(src, /if \(\$inter\.Count -gt 0\) \{ \$raw = \$inter \}/)
  assert.match(src, /if \(!isAuto && picked == null\) \{\s*int cnt = mons\.Count;/)
  assert.match(src, /throw new Exception\("Invalid monitor '" \+ raw \+ "': this PC has " \+ cnt \+ " " \+ word \+ "; use 1-" \+ cnt \+ ", 'primary', 'all' or 'auto'\."\)/)
  assert.match(src, /\$items = @\(Get-NumberedItems 30 \$cap \(\[long\]\$fgSnap\.hwnd\) \$extraHwnds\)/)
  assert.match(src, /public static long\[\] WindowsInRect\(int x, int y, int w, int h\)/)
  assert.match(src, /\[string\]\$reuse\.maxEdge -eq "\$maxEdge"/)
  assert.match(src, /\[string\]\$reuse\.quality -eq "\$quality"/)
  assert.match(src, /function Get-FocusedFieldInfo\(\[long\]\$HwndHint = 0\)/)
  assert.match(src, /if \(\$fgPid -gt 0 -and \$fhPid -gt 0 -and \$fgPid -ne \$fhPid\) \{ return \$null \}/)
  assert.match(src, /field = \(Get-FocusedFieldInfo \$hwnd\)/)
  assert.match(src, /\$field = Get-FocusedFieldInfo \$hwnd/)
})

test('win-host warm action prewarms capture and scan without consuming the cold-scan budget', () => {
  const src = hostSource()
  assert.match(src, /if \(uiaWarmed \|\| prewarm\) budget = budgetMs; else uiaWarmed = true;/)
  assert.match(src, /'warm' \{[\s\S]{0,1800}Get-NumberedItems 30 \$null \(\[long\]\$fg\.hwnd\) @\(\) -Prewarm[\s\S]{0,700}SnapPendingHashes\(\)[\s\S]{0,260}SnapPendingJpeg\(900, 68/)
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
  const src = hostSource()
  assert.doesNotMatch(src, /-not \$isPass -and \(\$role -eq 'edit' -or \$role -eq 'document'\)/)
  assert.match(src, /-not \$isPass -and \(\$role -eq 'edit' -or \$role -eq 'combobox'\)/)
  // UIA item formatting and focus reports share one expanded sensitive-field heuristic.
  assert.match(src, /function Test-SensitiveField\(\[string\]\$aid, \[string\]\$label\)/)
  assert.match(src, /return \[OSK\]::IsSensitiveField\(\$aid, \$label\)/)
  assert.match(src, /Test-SensitiveField \$aid \$name/)
  assert.match(src, /card\\s\*number/)
  // Sensitive field automation ids never leave the host process.
  assert.match(src, /item\.automationId = sensitive \? "" : autoId;/)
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
  const src = hostSource()
  const line = src.split(/\r?\n/).find((l) => l.includes('$s -notmatch'))
  assert.ok(line, 'Normalize-AccelText validator must exist')
  for (const key of ['capslock', 'numlock', 'scrolllock', 'pause', 'menu', 'insert', 'printscreen']) {
    assert.match(line, new RegExp('\\|' + key + '(?:\\||\\)|$|\\$)'), `win-host chord regex must allow ${key}`)
  }
})

test('win-host invoke keeps success even if restoring the background window fails', () => {
  const src = hostSource()
  const block = src.slice(src.indexOf("'invoke' {"), src.indexOf("'setvalue' {"))
  assert.match(block, /\$pat\.Invoke\(\)/)
  assert.match(block, /if \(\$borrow\) \{ try \{ Start-Sleep -Milliseconds 60; \[OSK\]::RestoreAfterBackground\(\$target\) \} catch \{\} \}/)
  assert.doesNotMatch(block, /\$pat\.Invoke\(\)\s*\r?\n\s*if \(\$borrow\) \{ Start-Sleep -Milliseconds 60; \[OSK\]::RestoreAfterBackground\(\$target\) \}/)
})

test('validate rejects targetless click-family steps from model batches', () => {
  for (const action of ['click', 'double_click', 'right_click']) {
    assert.throws(
      () => validate([{ action, effect: 'none' }]),
      /provide x,y or text or id or token or browser_ref/,
      `${action} without any target must not pass whole-batch validation`,
    )
  }
  assert.doesNotThrow(() => validate([{ action: 'click', x: 10, y: 20, effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'click', text: '发送', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'click', id: 1, effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'click', token: 'e1_1', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'click', browser_ref: 'b1_1', effect: 'none' }]))
})

test('local cursor click commands keep their internal marker through validation only', () => {
  for (const [text, action] of [['click', 'click'], ['double-click', 'double_click'], ['right-click', 'right_click']]) {
    const step = local(text)
    assert.deepEqual(step, { action }, `${text} keeps the public step shape`)
    assert.doesNotThrow(() => validate([step]), `${text} local command must remain usable`)
    assert.throws(() => validate([{ ...step }]), /provide x,y/, 'spreading the step must drop the internal marker')
    assert.throws(() => validate([JSON.parse(JSON.stringify(step))]), /provide x,y/, 'model JSON must not carry the marker')
  }
})

test('driver shortcut scan decodes UTF-8 split across stdout chunks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drv-shortcut-utf8-'))
  const child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  child.kill = () => {}
  const payload = Buffer.from(JSON.stringify({
    shortcuts: [{ keys: 'Ctrl+S', use: '保存并关闭', role: 'menuitem' }],
    scanned: 4, expanded: 1, truncated: false, stale: false, ms: 25,
  }) + '\n', 'utf8')
  const cut = payload.indexOf(Buffer.from('保', 'utf8')) + 1
  const driver = new WindowsDriver({
    dataDir: dir,
    spawnImpl: () => {
      setTimeout(() => child.stdout.write(payload.subarray(0, cut)), 5)
      setTimeout(() => {
        child.stdout.write(payload.subarray(cut))
        setTimeout(() => child.emit('close', 0), 5)
      }, 10)
      return child
    },
  })
  const out = await driver.shortcuts({ hwnd: '77', maxMs: 800 })
  assert.equal(out.shortcuts[0].use, '保存并关闭', 'multibyte UTF-8 split across chunks must not be garbled')
  assert.equal(out.shortcuts[0].keys, 'Ctrl+S')
})

test('classic workflow replay preserves the internal cursor-click marker through binding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cursor-click-'))
  await workflow('save workflow cursor-clicks ["click","double-click","right-click"]', { directory: dir })
  const actions = []
  const out = await workflow('run workflow cursor-clicks', {
    directory: dir,
    guard: {},
    check: () => {},
    runStep: async (step) => {
      validate([step])
      actions.push(step.action)
      return { result: 'Done' }
    },
  })
  assert.equal(out, 'Workflow complete')
  assert.deepEqual(actions, ['click', 'double_click', 'right_click'])
})

test('strict mode blocks stale move and region actions before reusing old coordinates', async () => {
  const makeEngine = (calls, { staleAfterFirstVerify = false, waitForSuccess = true } = {}) => {
    let verifyCount = 0
    const guard = {
      review: 'never',
      observation: { id: 'obs_1', window: '100', title: 'App', items: [] },
      async verifyObservation() {
        verifyCount += 1
        if (staleAfterFirstVerify && verifyCount >= 2)
          throw Object.assign(Error('StaleObservation: observation expired'), { code: 'STALE_OBSERVATION' })
        return { ok: true, fg: { hwnd: '100', title: 'App' } }
      },
      async assertAllowed() { return { allowed: true, ask: false, fg: { hwnd: '100', title: 'App' } } },
      async ownInput() {},
      noteLastInput() {},
      findLabel() { return null },
    }
    const engine = new Engine({
      driver: { async foreground() { return { hwnd: '100', title: 'App' } } },
      guard,
      dataDir: mkdtempSync(join(tmpdir(), 'eng-stale-spatial-')),
      overlay: () => {},
    })
    if (waitForSuccess)
      engine.waitFor = async () => ({ ok: true, ms: 1, message: 'waitFor satisfied after 1ms (change)' })
    engine.perform = async (step) => { calls.push(step.action); return 'Done' }
    engine.zoomRegion = async () => { calls.push('zoom'); return 'Zoomed' }
    engine.zoomToRegion = async () => { calls.push('zoomTo'); return 'Zoomed' }
    return engine
  }
  const opts = { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' }
  const waitStep = { action: 'waitFor', expect: { change: true }, effect: 'none' }

  const moveBlocked = []
  const moveEngine = makeEngine(moveBlocked)
  assert.equal(moveEngine.isSpatialPointer({ action: 'move', x: 10, y: 20 }), true)
  const outMove = await moveEngine.runSteps(
    [waitStep, { action: 'move', x: 500, y: 500, effect: 'none' }],
    opts,
  )
  assert.equal(moveBlocked.length, 0, 'stale move after waitFor must not touch the pointer')
  assert.equal(outMove.stale, true)
  assert.match(outMove.notes.join('\n'), /interface already changed earlier in this batch/)

  const moveExpired = []
  const expiredEngine = makeEngine(moveExpired, { staleAfterFirstVerify: true, waitForSuccess: false })
  const outExpired = await expiredEngine.runSteps([{ action: 'move', x: 100, y: 100, effect: 'none' }], opts)
  assert.equal(moveExpired.length, 0, 'strict move must re-verify the observation before moving')
  assert.equal(outExpired.stale, true)

  for (const [action, extra] of [
    ['zoom', { w: 100, h: 100 }],
    ['zoomTo', { text: '确定' }],
    ['copy_region', { w: 100, h: 100 }],
  ]) {
    const calls = []
    const engine = makeEngine(calls)
    const out = await engine.runSteps(
      [waitStep, { action, x: 0, y: 0, ...extra, effect: 'none' }],
      opts,
    )
    assert.equal(calls.length, 0, `stale ${action} after waitFor must not capture old coordinates`)
    assert.equal(out.stale, true)
    assert.match(out.notes.join('\n'), /interface already changed earlier in this batch/)
  }
})

test('win-host borrow keeps a newly opened foreground through later steps and clears failed borrow state', () => {
  const src = hostSource()
  assert.match(src, /bHaveInvokeFg = false, bHoldRestore = false;/)
  const begin = src.slice(src.indexOf('public static bool BorrowBegin'), src.indexOf('public static int BorrowEnd'))
  assert.ok(begin.length > 0)
  assert.match(begin, /if \(!ok\) \{[\s\S]*bActive = false;[\s\S]*bUserFg = IntPtr\.Zero;[\s\S]*bTargetFg = IntPtr\.Zero;[\s\S]*bHaveOrigCursor = false;[\s\S]*bHoldRestore = false;/)
  const end = src.slice(src.indexOf('public static int BorrowEnd'), src.indexOf('public static int BorrowRelease'))
  assert.ok(end.length > 0)
  assert.match(end, /if \(popup \|\| newWindow\) \{[\s\S]*bHoldRestore = true;[\s\S]*flags \|= 4;[\s\S]*return flags;/)
  assert.match(end, /if \(bHoldRestore\) \{[\s\S]*flags \|= 4;[\s\S]*\} else if \(bUserFg != IntPtr\.Zero\)/)
  const release = src.slice(src.indexOf('public static int BorrowRelease'), src.indexOf('// Background InvokePattern'))
  assert.match(release, /bTargetFg = IntPtr\.Zero;[\s\S]*bHoldRestore = false;/)
})

test('OS type retry persists the recovered focus probe so guard.stays stops mid-text', async () => {
  const typed = []
  let focusCalls = 0
  let stayChecks = 0
  const driver = {
    async type(t) { typed.push(t) },
    async focus() {
      focusCalls += 1
      if (focusCalls === 1) throw Error('transient focus probe failure')
      return { hwnd: '77', field: { name: 'Editor', role: 'edit', rect: [0, 0, 100, 20] } }
    },
    async foreground() {
      if (typed.length === 0) return { hwnd: '77', title: 'App' }
      stayChecks += 1
      return stayChecks === 1 ? { hwnd: '77', title: 'App' } : { hwnd: '88', title: 'Other' }
    },
    async activity() { return { cursor: { x: 1, y: 1 } } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-type-reprobe-')), overlay: () => {} })
  const step = { action: 'type', text: 'a'.repeat(120) }
  await guard.assertAllowed(step)
  assert.equal(guard.focusBefore, null, 'the first failed probe must leave focusBefore empty')
  await assert.rejects(() => engine.perform(step, () => {}, {}), /Paused · The target changed/)
  assert.equal(guard.focusBefore.hwnd, '77')
  assert.equal(typed.join('').length, 80, 'the third 40-character chunk must not be sent after focus moved')
})

test('copy_region is read-only for verification and classic screenshot workflows complete', async () => {
  const guard = new Guard({
    driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  assert.equal(guard.shouldVerify({ action: 'copy_region' }), false)
  const dir = mkdtempSync(join(tmpdir(), 'wf-screenshot-'))
  await workflow('save workflow shot ["screenshot"]', { directory: dir })
  const out = await workflow('run workflow shot', {
    directory: dir,
    guard,
    check: () => {},
    runStep: async (step) => {
      assert.equal(step.action, 'copy_region')
      if (guard.shouldVerify(step)) guard.unverified = true
      return { result: 'Done' }
    },
  })
  assert.equal(guard.unverified, false)
  assert.equal(out, 'Workflow complete')
})

test('approvalDecision treats read-only copy_region and record as non-mutating', () => {
  const guard = new Guard({
    driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
  })
  for (const step of [
    { action: 'copy_region', x: 0, y: 0, w: 100, h: 100, effect: 'none' },
    { action: 'record', seconds: 5, effect: 'none' },
  ]) {
    const decision = guard.approvalDecision(step, { policy: {}, review: 'all' })
    assert.equal(decision.mutating, false, `${step.action} must not count as mutating`)
    assert.equal(decision.ask, false, `${step.action} must not trigger review=all approval`)
  }
  const click = guard.approvalDecision({ action: 'click', x: 10, y: 10, effect: 'none' }, { policy: {}, review: 'all' })
  assert.equal(click.mutating, true)
  assert.equal(click.ask, true)
})

test('UIA reuse fails closed when window rect or DPI evidence is missing', async () => {
  let scans = 0
  const driver = {
    async foreground() { return { hwnd: '10', title: 'Doc', process: 'App' } },
    async focus() { return null },
    async uia() {
      scans += 1
      return [{ name: 'OK', role: 'button', x: 10, y: 10, w: 40, h: 20, iid: '', invoke: false, settable: false }]
    },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 700 }, review: 'never', settle: 0 })
  await guard.refreshItems({ force: true, newObservation: true })
  await guard.refreshItems({ newObservation: true })
  assert.equal(scans, 2, 'missing rect/DPI must force a fresh UIA scan instead of reusing old grid coordinates')
})

test('press RPC timeout covers max repeat/hold and host key-up is wrapped in finally', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-press-timeout-')) })
  let seen = null
  d.call = async (action, args, timeoutMs) => { seen = { action, args, timeoutMs }; return true }
  await d.press('ctrl+shift+a', { repeat: 20, hold: 2000 })
  assert.equal(seen.action, 'press')
  assert.equal(seen.args.repeat, 20)
  assert.equal(seen.args.hold, 2000)
  assert.equal(seen.args.vks.length, 3)
  // 20 * (3 keys * 16 ms + 2000 ms hold) + 19 * 50 ms gap = 41910 ms + 5 s margin.
  assert.equal(seen.timeoutMs, 46910)
  assert.ok(seen.timeoutMs >= 42000, 'timeout must exceed the worst valid key chord duration')
  const src = hostSource()
  const chord = src.slice(src.indexOf('public static void KeyChordEx'), src.indexOf('public static string CropPng'))
  assert.match(chord, /try \{[\s\S]*while \(down < vks\.Length\)[\s\S]*\} finally \{[\s\S]*KeyEvent\(\(ushort\)vks\[i\], false\)/)
})

test('cancelled/taken-over borrow state is reset without restoring stale focus or cursor', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-borrow-reset-')) })
  let seen = null
  d.call = async (action, args, timeoutMs, opts) => {
    seen = { action, args, timeoutMs, opts }
    return { reset: true }
  }
  assert.deepEqual(await d.borrowReset(), { reset: true })
  assert.equal(seen.action, 'borrow_reset')
  assert.equal(seen.opts.borrowCleanup, true)
  const host = hostSource()
  const reset = host.slice(host.indexOf('public static void BorrowReset'), host.indexOf('// Background InvokePattern'))
  assert.ok(reset.length > 0)
  assert.match(reset, /bUserFg = IntPtr\.Zero;[\s\S]*bTargetFg = IntPtr\.Zero;[\s\S]*bHaveOrigCursor = false;[\s\S]*bHoldRestore = false;/)
  assert.match(host, /'borrow_reset' \{[\s\S]*\[OSK\]::BorrowReset\(\)/)
  const index = [
    readFileSync(new URL('../runtime/tool-command.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/tool-live.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/tool-live-borrow.js', import.meta.url), 'utf8'),
  ].join('\n')
  const resetCalls = index.match(/drv\.borrowReset\(\)/g) || []
  assert.ok(resetCalls.length >= 2, 'both opensky_command and opensky_live cleanup paths must call borrowReset on cancel/stop')
})

test('guard.before skips markScreen/captureFrame for copy_region and record', async () => {
  let marks = 0
  let frames = 0
  const fg = { hwnd: '1', title: 'App', exe: 'app.exe', process: 'App', pid: 1, rect: [0, 0, 100, 100], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async markScreen() { marks += 1; return { at: 1 } },
    async captureFrame() { frames += 1; return { at: 1 } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0 })
  await guard.before({ action: 'copy_region', x: 0, y: 0, w: 100, h: 100, effect: 'none' })
  await guard.before({ action: 'record', seconds: 2, effect: 'none' })
  assert.equal(marks, 0)
  assert.equal(frames, 0)
  await guard.before({ action: 'click', x: 50, y: 50, effect: 'none' })
  assert.equal(marks, 1, 'screen-changing actions still capture a before mark')
})

test('drag documentation matches absolute endpoint semantics', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const decl = [
    readFileSync(new URL('../live.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/live-contract.js', import.meta.url), 'utf8'),
  ].join('\n')
  assert.match(readme, /drag 拖动.*起点 `\(x,y\)`、终点 `\(w,h\)`/)
  assert.doesNotMatch(readme, /drag 拖动.*终点 `\(x\+w, y\+h\)`/)
  assert.match(decl, /drag \(x,y start → w,h end\)/)
})
test('model tool input cannot spoof internal item data', () => {
  assert.throws(
    () => validate([{ action: 'click', x: 50, y: 50, effect: 'none', item: { name: 'OK', role: 'button', target: { window: '999' } } }]),
    /internal control data/,
  )
  assert.throws(
    () => validate([{ action: 'setValue', id: 1, text: 'x', effect: 'none', item: { name: 'Edit', iid: 'fake' } }]),
    /internal control data/,
  )
  assert.doesNotThrow(() => validate(
    [{ action: 'setValue', text: 'x', effect: 'none', item: { name: 'Edit', iid: 'real' } }],
    { allowInternalItem: true },
  ))
})

test('setValue is not treated as typing for Send-click to Enter rewriting', async () => {
  const fg = { hwnd: '1', title: 'Chat', exe: 'chat.exe', process: 'Chat', pid: 1, rect: [0, 0, 100, 100], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async focus() { return { hwnd: '1', field: { name: 'Editor', role: 'edit', rect: [0, 0, 100, 20] } } },
    async type() {},
    async press() {},
    async activity() { return { idle: 1 } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'opensky-send-rewrite-')), overlay: () => {} })
  const send = { action: 'click', x: 50, y: 50, text: '发送', item: { name: '发送', role: 'button' }, effect: 'none' }

  const afterSetValue = []
  engine.perform = async (step) => { afterSetValue.push(step.action); return 'ok' }
  await engine.runSteps(
    [{ action: 'setValue', text: 'draft', item: { name: 'Editor', role: 'edit' }, effect: 'none' }, { ...send }],
    { skipReview: true, verify: false },
  )
  assert.deepEqual(afterSetValue, ['setValue', 'click'], 'background setValue must keep the explicit Send click')

  const afterType = []
  engine.perform = async (step) => { afterType.push(step.action); return 'ok' }
  await engine.runSteps(
    [{ action: 'type', text: 'hello', effect: 'none' }, { ...send }],
    { skipReview: true, verify: false },
  )
  assert.deepEqual(afterType, ['type', 'press'], 'real typing still allows the Send-to-Enter optimization')
})

test('scroll verification region follows explicit anchor coordinates', () => {
  const guard = new Guard({
    driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
    surfaceRect: { x: 0, y: 0, width: 1000, height: 1000 },
  })
  const frame = { left: 0, top: 0, width: 1000, height: 1000 }
  const centered = guard.regionPx({ action: 'scroll' }, frame)
  assert.deepEqual(centered, { x: 0, y: 250, w: 1000, h: 500 })
  const anchored = guard.regionPx({ action: 'scroll', x: 500, y: 850 }, frame)
  assert.equal(anchored.h, 500)
  assert.equal(anchored.y, 500, 'bottom-anchored scroll must compare the bottom band, not just the centre')
  assert.ok(anchored.y <= 850 && anchored.y + anchored.h >= 850)
})

test('browser scroll offset includes all scrollable ancestors for chained scroll', async () => {
  const browser = new BrowserCDP({ disabled: false, fetchImpl: null })
  const outer = { scrollTop: 100, scrollHeight: 1000, clientHeight: 500, parentElement: null }
  const inner = { scrollTop: 300, scrollHeight: 800, clientHeight: 300, parentElement: outer }
  const center = { parentElement: inner }
  const se = { scrollTop: 0 }
  const doc = {
    scrollingElement: se,
    documentElement: {},
    body: {},
    elementFromPoint: () => center,
  }
  const getComputedStyle = (node) => ({ overflowY: node === inner || node === outer ? 'auto' : 'visible' })
  browser.rawEvaluate = async (expr) =>
    new Function('document', 'scrollY', 'innerWidth', 'innerHeight', 'getComputedStyle', `return ${expr}`)(
      doc, 50, 1000, 800, getComputedStyle,
    )
  const offset = await browser._scrollOffset()
  assert.equal(offset, 450, 'page scrollY + inner scrollTop + outer scrollTop must all be counted')
})

test('cancellation during an in-flight borrow cleanup keeps the waiter alive for the grace period', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-borrow-cancel-cleanup-')), borrowCleanupGraceMs: 150 })
  d.child = { stdin: { write() {} } }
  let aborted = 0
  d.abortHost = () => { aborted += 1 }
  const pendingCall = d.call('borrow_end', {}, 8000, { borrowCleanup: true })
  pendingCall.catch(() => {})
  assert.equal(d.pending.size, 1)
  d.cancelPending('Esc stop')
  assert.equal(aborted, 0, 'an in-flight cleanup must not immediately kill the helper')
  assert.equal(d.cancelled, false)
  assert.equal(d.cancelPendingActive, true)
  assert.equal(d.pending.size, 1, 'the cleanup waiter must stay pending so borrow_end can restore foreground/cursor')
  const [id, waiter] = [...d.pending][0]
  d.pending.delete(id)
  waiter.resolve({ ok: true })
  assert.deepEqual(await pendingCall, { ok: true })
  d.clearBorrowAbortTimer()
})

test('mark-verified guard.before invalidates stale lastFrame cache', async () => {
  const fg = { hwnd: '1', title: 'App', exe: 'app.exe', process: 'App', pid: 1, rect: [0, 0, 100, 100], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async markScreen() { return { left: 0, top: 0, width: 100, height: 100 } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 100, height: 100 }, review: 'never', settle: 0 })
  guard.lastFrame = { at: performance.now(), left: 0, top: 0, width: 100, height: 100, png: Buffer.from('old') }
  const before = await guard.before({ action: 'click', x: 50, y: 50, effect: 'none' })
  assert.ok(before.mark, 'mark path should be used')
  assert.equal(guard.lastFrame, null, 'a pre-mutation cached frame must not survive a mark-verified action')
})

test('browser scroll that leaves native offset unchanged is reported as unverified, not a definite no-op', async () => {
  const browser = new BrowserCDP({ disabled: false, fetchImpl: null })
  browser._viewport = async () => ({ width: 1000, height: 800 })
  let offset = 500
  browser._scrollOffset = async () => offset
  browser.cdp = async () => ({})
  assert.equal(await browser.scrollBy(600), 0)
  assert.equal(browser.scrollUnverified, true)

  offset = 500
  let reads = 0
  browser._scrollOffset = async () => (++reads === 1 ? 500 : 1100)
  assert.equal(await browser.scrollBy(600), 600)
  assert.equal(browser.scrollUnverified, false, 'a real native offset change clears the unverified flag')

  const fg = { hwnd: '1', title: 'Page - Chrome', exe: 'chrome.exe', process: 'Chrome_WidgetWin_1', pid: 1, rect: [0, 0, 1000, 800], dpi: 96 }
  const guard = {
    review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
    ownInput: async () => {}, stays: async () => {}, toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }), sanitizeFocus: (x) => x,
  }
  const driver = { foreground: async () => fg, activity: async () => ({ idle: 1 }) }
  const engine = new Engine({ driver, guard, browser, dataDir: mkdtempSync(join(tmpdir(), 'opensky-custom-scroll-')) })
  engine.browserAttached = async () => ({ ok: true })
  engine.browser.scrollUnverified = true
  engine.browser.scrollBy = async () => 0
  const out = await engine.runSteps([{ action: 'scroll', dy: 600, effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /native scroll offset did not change/)
  assert.doesNotMatch(out.result, /Browser DOM scroll had no effect/)
})

test('adoptSnapshot drops malformed UIA rows instead of collapsing them to (0,0)', () => {
  const guard = new Guard({ driver: {}, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  const obs = guard.adoptSnapshot([
    { name: 'NullX', role: 'button', x: null, y: 10, w: 20, h: 20 },
    { name: 'MissingDims', role: 'button' },
    { name: 'ZeroWidth', role: 'button', x: 10, y: 10, w: 0, h: 20 },
    { name: 'Good', role: 'button', x: 10, y: 10, w: 20, h: 20 },
  ], { hwnd: '1' })
  assert.deepEqual(obs.items.map((it) => it.name), ['Good'])
  assert.equal(obs.items[0].id, 1)
})

test('workflow recorder persists the focused field selector and UIA type replay refocuses or refuses', async () => {
  const rec = new WorkflowRecorder({ goal: 'type into search' })
  rec.addCall({
    beforeObs: { window: '1', title: 'App', items: [] },
    afterObs: { window: '1', title: 'App', items: [] },
    trace: [{
      action: 'type', step: { action: 'type', text: 'hello', effect: 'none' }, item: null,
      focus: { name: '搜索框', role: 'edit', automationId: 'searchBox', sensitive: false, isPassword: false },
      result: 'Typed 5 characters', mutated: true, windowTitle: 'App', windowId: '1',
    }],
  })
  const draft = rec.build()
  assert.deepEqual(draft.steps[0].selector, { name: '搜索框', role: 'edit', automationId: 'searchBox' })

  const dir = mkdtempSync(join(tmpdir(), 'wf-uia-type-focus-'))
  saveWorkflowDraft(dir, { ...draft, name: 'search-type', draft: false })
  const makeGuard = (items) => ({
    observation: { window: '1', title: 'App', items: [] },
    ocr: null,
    async map() { return { window: '1', title: 'App', items } },
    async refreshOcr() { return null },
  })
  const runWorkflow = async (guard) => {
    const calls = []
    await workflow('run workflow search-type', {
      directory: dir, guard, check: () => {},
      runStep: async (step) => {
        if (step.action === 'waitFor') return { result: 'waitFor satisfied' }
        validate([step], { allowInternalItem: true })
        calls.push(step)
        return { result: step.action === 'type' ? 'Typed 5 characters' : 'Clicked' }
      },
    })
    return calls
  }
  const unfocused = await runWorkflow(makeGuard([
    { name: '搜索框', role: 'edit', automationId: 'searchBox', focused: false, x: 500, y: 300, w: 200, h: 40, target: { window: '1' }, source: 'uia' },
  ]))
  assert.deepEqual(unfocused.map((c) => c.action), ['click', 'type'], 'drifted focus must be restored before typing')
  assert.equal(unfocused[0].x, 500)
  assert.equal(unfocused[1].text, 'hello')

  const focused = await runWorkflow(makeGuard([
    { name: '搜索框', role: 'edit', automationId: 'searchBox', focused: true, x: 500, y: 300, w: 200, h: 40, target: { window: '1' }, source: 'uia' },
  ]))
  assert.deepEqual(focused.map((c) => c.action), ['type'], 'already-focused field needs no click')

  const missingCalls = []
  await assert.rejects(
    () => workflow('run workflow search-type', {
      directory: dir, guard: makeGuard([]), check: () => {},
      runStep: async (step) => {
        if (step.action === 'waitFor') return { result: 'waitFor satisfied' }
        missingCalls.push(step)
        return { result: 'Done' }
      },
    }),
    /refusing to type into an unverified field/,
  )
  assert.equal(missingCalls.some((c) => c.action === 'type'), false, 'missing recorded target must not fall back to blind typing')
})

test('monitor specs are validated, reported as tool errors and never stored when invalid', async () => {
  assert.equal(normalizeMonitorArg(' 2 ', 2), '2')
  assert.equal(normalizeMonitorArg('display2', 2), 'display2')
  assert.throws(() => normalizeMonitorArg('monitor-2', 2), /Invalid monitor/)
  assert.throws(() => normalizeMonitorArg('3', 2), /this PC has 2 monitors/)

  let rounds = 0
  const streamOptions = []
  let engineRan = 0
  const llm = {
    stream(options) {
      rounds++
      streamOptions.push(options)
      const n = rounds
      return (async function* () {
        if (n === 2) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'done' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: JSON.stringify({ monitor: 'bogus', steps: [{ action: 'wait', seconds: 0.01, effect: 'none' }] }) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = { guard: null, exclusive: (fn) => fn(), async runSteps() { engineRan++; return { result: 'Waited', notes: [], marks: [] } } }
  const driver = { async snap() { return { jpeg: Buffer.from('jpg') } }, async activity() { return { idle: 999999 } } }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(engineRan, 0)
  assert.equal(runner.monitor, 'auto', 'an invalid monitor argument must not overwrite the runner preference')
  const toolErr = streamOptions[1].messages.find((m) => m.role === 'tool')
  assert.equal(toolErr.isError, true)
  assert.match(toolErr.content[0].text, /Invalid monitor/)
})

test('unknown live.mode is a configuration error instead of silently running auto', async () => {
  await assert.rejects(
    () => resolveLiveRoute({
      sessionProvider: 's', sessionModel: 'm',
      cfg: { live: { mode: 'sesion' } }, env: {}, canUse: async () => true,
    }),
    /live\.mode "sesion" is not supported/,
  )
})

test('mixed valid/invalid rounds never dispatch and exhaust the same retry budget as invalid rounds', async () => {
  let rounds = 0
  let ran = 0
  const llm = {
    stream() {
      rounds++
      const n = rounds
      return (async function* () {
        if (n === 6) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'ok' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        const invalid = JSON.stringify({ steps: Array.from({ length: 9 }, () => ({ action: 'wait', effect: 'none' })) })
        const valid = JSON.stringify({ steps: [{ action: 'wait', seconds: 0.01, effect: 'none' }] })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'bad', name: 'desktop', argumentsDelta: invalid }
        yield { type: 'block-start', index: 1, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 1, id: 'good', name: 'desktop', argumentsDelta: valid }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = { guard: null, exclusive: (fn) => fn(), async runSteps() { ran++; return { result: 'Waited', notes: [], marks: [] } } }
  const driver = { async snap() { return { jpeg: Buffer.from('jpg') } }, async activity() { return { idle: 999999 } } }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'error')
  assert.match(out.error, /Invalid tool call/)
  assert.equal(out.rounds, 4)
  assert.equal(ran, 0, 'no part of an invalid round may execute')
})

test('a normal app title mentioning DeepSeek Harness is not treated as the protected host', () => {
  const normal = { exe: 'notepad.exe', exePath: 'C:\\Windows\\System32\\notepad.exe', title: 'DeepSeek Harness 笔记 - 记事本' }
  assert.equal(evaluatePolicy({}, normal, { action: 'click', x: 10, y: 10 }).allowed, true)
  assert.equal(evaluatePolicy({}, normal, { action: 'type', text: 'hello' }).allowed, true)
  assert.equal(evaluatePolicy({}, { title: 'DeepSeek Harness' }, { action: 'click' }).code, 'SENSITIVE_WINDOW_BLOCKED')
})

test('explicit non-foreground monitor cannot send pointer actions outside the observed foreground window', async () => {
  const fg = { hwnd: '100', title: 'Allowed App', process: 'Notepad', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 }
  const driver = { async foreground() { return fg } }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 2000, height: 1000 }, review: 'never', settle: 0 })
  const obs = {
    id: 'obs-monitor-1', at: performance.now(), window: '100', pid: 42,
    process: 'Notepad', title: 'Allowed App', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  guard.setSurface({ x: 1000, y: 0, width: 1000, height: 1000 }, { monitor: 2 })
  guard.observation = obs
  await assert.rejects(
    () => guard.verifyObservation(obs, { id: 'obs-monitor-1', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
    /outside the observed foreground window/,
  )
  await assert.rejects(
    () => guard.verifyObservation(obs, { id: 'obs-monitor-1', step: { action: 'drag', x: 10, y: 10, w: 500, h: 500, effect: 'none' } }),
    /outside the observed foreground window/,
  )
  await assert.rejects(
    () => guard.verifyObservation(obs, { id: 'obs-monitor-1', step: { action: 'scroll', dy: 300, effect: 'none' } }),
    /outside the observed foreground window/,
  )
  guard.setSurface({ x: 0, y: 0, width: 1000, height: 1000 })
  guard.observation = obs
  await assert.doesNotReject(
    () => guard.verifyObservation(obs, { id: 'obs-monitor-1', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
  )
})

test('normalizeMonitorArg rejects arrays, objects and booleans instead of coercing them', () => {
  assert.equal(normalizeMonitorArg('2', 2), '2')
  assert.equal(normalizeMonitorArg(2, 2), '2')
  for (const bad of [['2'], ['primary'], { toString: () => '2' }, true, false]) {
    assert.throws(() => normalizeMonitorArg(bad, 2), /expected a string/)
  }
})

test('pointer actions verify the actual top-level window and enforce that window\'s policy', async () => {
  const fg = { hwnd: '100', title: 'Allowed App', process: 'Notepad', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 }
  const obs = {
    id: 'obs-hit-test', at: performance.now(), window: '100', pid: 42,
    process: 'Notepad', title: 'Allowed App', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  let hits = 0
  const target = { exists: true, visible: true, iconic: false, hwnd: '200', title: 'Topmost Overlay', process: 'Chrome_WidgetWin_1', exe: 'evil.exe', pid: 77 }
  const makeDriver = (windowInfo) => ({
    async foreground() { return fg },
    async windowAt() { hits++; return { hwnd: '200' } },
    async window() { return windowInfo },
  })
  const denied = new Guard({
    driver: makeDriver(target),
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0, security: { denyApps: ['evil.exe'] },
  })
  denied.observation = obs
  await assert.rejects(
    () => denied.verifyObservation(obs, { id: 'obs-hit-test', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
    /denyApps/,
  )
  assert.ok(hits > 0)
  const asking = new Guard({
    driver: makeDriver(target),
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0, security: { appPolicies: { 'evil.exe': 'ask' } },
  })
  asking.observation = obs
  await assert.rejects(
    () => asking.verifyObservation(obs, { id: 'obs-hit-test', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
    /requires approval/,
  )
  const allowed = new Guard({
    driver: makeDriver({ ...target, exe: 'notepad.exe', title: 'Other Editor' }),
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0,
  })
  allowed.observation = obs
  await assert.doesNotReject(
    () => allowed.verifyObservation(obs, { id: 'obs-hit-test', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
  )
  const hidden = new Guard({
    driver: makeDriver({ ...target, iconic: true }),
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0,
  })
  hidden.observation = obs
  await assert.rejects(
    () => hidden.verifyObservation(obs, { id: 'obs-hit-test', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
    /hidden or minimized/,
  )
})

test('verified cross-monitor targets are actionable and keep their owning window hwnd', async () => {
  const fg = { hwnd: '100', title: 'Monitor 1 App', process: 'Notepad', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async windowAt() { return { hwnd: '200' } },
    async window() {
      return { exists: true, visible: true, iconic: false, hwnd: '200', title: 'Monitor 2 App', process: 'Chrome_WidgetWin_1', exe: 'notepad.exe', pid: 7 }
    },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 2000, height: 1000 }, review: 'never', settle: 0 })
  const obs = {
    id: 'obs-cross-monitor', at: performance.now(), window: '100', pid: 42,
    process: 'Notepad', title: 'Monitor 1 App', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  guard.setSurface({ x: 1000, y: 0, width: 1000, height: 1000 }, { monitor: 2 })
  guard.observation = obs
  await assert.doesNotReject(
    () => guard.verifyObservation(obs, { id: 'obs-cross-monitor', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
  )
  const snap = guard.adoptSnapshot([
    { id: 1, name: 'Other button', role: 'button', x: 1100, y: 100, w: 120, h: 40, window: 200, iid: 'b1', invoke: true },
  ], fg)
  assert.equal(snap.items[0].target.window, '200')
})

test('pointer boundary is exclusive and unverifiable hit tests fail closed', async () => {
  const fg = { hwnd: '100', title: 'App', process: 'Notepad', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  const obs = {
    id: 'obs-boundary', at: performance.now(), window: '100', pid: 1,
    process: 'Notepad', title: 'App', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  const hits = []
  const okDriver = {
    async foreground() { return fg },
    async windowAt(x, y) { hits.push([x, y]); return { hwnd: '100' } },
    async window() { return { ...fg, exists: true, visible: true, iconic: false } },
  }
  const guard = new Guard({ driver: okDriver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  guard.observation = obs
  await guard.verifyObservation(obs, { id: 'obs-boundary', step: { action: 'click', x: 1000, y: 500, effect: 'none' } })
  assert.deepEqual(hits, [[999, 500]], 'target must be the last interior pixel, never the exclusive right edge')
  const failing = new Guard({
    driver: { async foreground() { return fg }, async windowAt() { throw Error('helper failed') } },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0,
  })
  failing.observation = obs
  await assert.rejects(
    () => failing.verifyObservation(obs, { id: 'obs-boundary', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
    /could not be mapped to a top-level window/,
  )
  const zero = new Guard({
    driver: { async foreground() { return fg }, async windowAt() { return { hwnd: '0' } } },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    review: 'never', settle: 0,
  })
  zero.observation = obs
  await assert.rejects(
    () => zero.verifyObservation(obs, { id: 'obs-boundary', step: { action: 'click', x: 500, y: 500, effect: 'none' } }),
    /could not be mapped to a top-level window/,
  )
})

test('first call numeric monitor is validated against the live monitor count', async () => {
  let rounds = 0
  let engineRan = 0
  let infoCalls = 0
  const streamOptions = []
  const llm = {
    stream(options) {
      rounds++
      streamOptions.push(options)
      const n = rounds
      return (async function* () {
        if (n === 2) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'done' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: JSON.stringify({ monitor: '99', steps: [{ action: 'wait', seconds: 0.01, effect: 'none' }] }) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = { guard: null, exclusive: (fn) => fn(), async runSteps() { engineRan++; return { result: 'Waited', notes: [], marks: [] } } }
  const driver = {
    async info() { infoCalls++; return { monitors: [{ index: 1, name: 'DISPLAY1', primary: true }] } },
    async snap() { return { jpeg: Buffer.from('jpg') } },
    async activity() { return { idle: 999999 } },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(engineRan, 0)
  assert.equal(infoCalls, 1)
  assert.equal(runner.monitor, 'auto')
  const toolErr = streamOptions[1].messages.find((m) => m.role === 'tool')
  assert.equal(toolErr.isError, true)
  assert.match(toolErr.content[0].text, /this PC has 1 monitor/)
})

test('cross-window setValue and item-bound clicks validate the owning window policy', async () => {
  const fg = { hwnd: '100', title: 'Allowed App', process: 'Notepad', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 }
  const obs = {
    id: 'obs-item-owner', at: performance.now(), window: '100', pid: 42,
    process: 'Notepad', title: 'Allowed App', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  const info = (hwnd, exe, title) => ({ exists: true, visible: true, iconic: false, hwnd, title, process: 'Chrome_WidgetWin_1', exe, pid: 9 })
  const driver = {
    async foreground() { return fg },
    async windowAt() { return { hwnd: '300' } },
    async window({ hwnd } = {}) {
      if (String(hwnd) === '200') return info('200', 'evil.exe', 'Denied Background Window')
      if (String(hwnd) === '300') return info('300', 'notepad.exe', 'Allowed Covering Window')
      return { exists: false }
    },
  }
  const makeGuard = (security) => new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0, security })
  const deny = makeGuard({ denyApps: ['evil.exe'] })
  deny.observation = obs
  const sv = { action: 'setValue', text: 'x', item: { id: 1, name: 'Field', role: 'edit', target: { window: '200' }, settable: true, iid: '5' } }
  await assert.rejects(
    () => deny.verifyObservation(obs, { id: 'obs-item-owner', step: sv }),
    /denyApps/,
    'setValue must validate item.target.window even without pointer coordinates',
  )
  const click = { action: 'click', x: 500, y: 500, effect: 'none', item: { name: 'Hidden', role: 'button', target: { window: '200' } } }
  await assert.rejects(
    () => deny.verifyObservation(obs, { id: 'obs-item-owner', step: click }),
    /denyApps/,
    'item target policy is checked even when an allowed covering window is under the pointer',
  )
  const ask = makeGuard({ appPolicies: { 'evil.exe': 'ask' } })
  ask.observation = obs
  await assert.rejects(
    () => ask.verifyObservation(obs, { id: 'obs-item-owner', step: click }),
    (err) => err?.code === 'APP_POLICY_BLOCKED' && /requires approval/.test(err.message),
  )
  const allow = makeGuard({})
  allow.observation = obs
  await assert.doesNotReject(() => allow.verifyObservation(obs, { id: 'obs-item-owner', step: click }))
})

test('non-strict local pointer actions still validate target window policy', async () => {
  const fg = { hwnd: '100', title: 'Allowed App', process: 'Notepad', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async windowAt() { return { hwnd: '200' } },
    async window({ hwnd } = {}) {
      return String(hwnd) === '200'
        ? { exists: true, visible: true, iconic: false, hwnd: '200', title: 'Denied', process: 'X', exe: 'evil.exe', pid: 9 }
        : { exists: false }
    },
  }
  const denied = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0, security: { denyApps: ['evil.exe'] } })
  await assert.rejects(() => denied.assertPointerTargets({ action: 'click', x: 500, y: 500, effect: 'none' }), /denyApps/)
  await assert.rejects(() => denied.assertPointerTargets({ action: 'setValue', item: { target: { window: '200' } } }), /denyApps/)
  const allowed = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  await assert.doesNotReject(() => allowed.assertPointerTargets({ action: 'click', x: 500, y: 500, effect: 'none' }))
  const engineSrc = [
    readFileSync(new URL('../engine.js', import.meta.url), 'utf8'),
    ...['engine-core.js', 'engine-core-borrow.js', 'engine-core-runtime.js', 'engine-core-window.js', 'engine-core-steps.js', 'engine-wait.js', 'engine-zoom.js', 'engine-steps.js', 'engine-perform.js', 'engine-commands.js',
      'engine-perform-pointer.js', 'engine-perform-open.js', 'engine-perform-click.js', 'engine-perform-motion.js',
      'engine-perform-input.js', 'engine-perform-press.js',
      'engine-perform-type.js', 'engine-perform-type-browser.js', 'engine-perform-type-focus.js', 'engine-perform-type-os.js', 'engine-perform-set-value.js', 'engine-perform-media.js']
      .map((name) => readFileSync(new URL(`../runtime/${name}`, import.meta.url), 'utf8')),
  ].join('\n')
  assert.match(engineSrc, /if \(!strict && \['click', 'double_click', 'right_click', 'drag', 'scroll', 'move', 'setValue'\]\.includes\(current\.action\) && typeof this\.guard\.assertPointerTargets === 'function'\)/)
})

test('cross-window APP_POLICY_BLOCKED is returned as a skipped-step note instead of killing the run', async () => {
  const fg = { hwnd: '100', title: 'Allowed App', process: 'Notepad', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return fg },
    async windowAt() { return { hwnd: '200' } },
    async window() { return { exists: true, visible: true, iconic: false, hwnd: '200', title: 'Asking App', process: 'X', exe: 'evil.exe', pid: 9 } },
    async focus() { return null },
  }
  const guard = new Guard({
    driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0,
    security: { appPolicies: { 'evil.exe': 'ask' } },
  })
  const obs = {
    id: 'obs-ask-block', at: performance.now(), window: '100', pid: 42,
    process: 'Notepad', title: 'Allowed App', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  guard.setSurface({ x: 0, y: 0, width: 1000, height: 1000 })
  guard.observation = obs
  const engine = new Engine({ driver, guard, dataDir: mkdtempSync(join(tmpdir(), 'eng-blocked-note-')), overlay: () => {}, mode: 'local' })
  const out = await engine.runSteps(
    [{ action: 'click', x: 500, y: 500, effect: 'none' }],
    { requireObservation: true, verify: false },
  )
  assert.equal(out.result, 'Nothing executed')
  const notes = out.notes.join('\n')
  assert.match(notes, /requires approval/)
  assert.match(notes, /Stopped before step 1/)
})

test('coordinate click UIA invoke only uses controls owned by the observed foreground window', () => {
  const src = [
    readFileSync(new URL('../engine.js', import.meta.url), 'utf8'),
    ...['engine-core.js', 'engine-core-borrow.js', 'engine-core-runtime.js', 'engine-core-window.js', 'engine-core-steps.js', 'engine-wait.js', 'engine-zoom.js', 'engine-steps.js', 'engine-perform.js', 'engine-commands.js',
      'engine-perform-pointer.js', 'engine-perform-open.js', 'engine-perform-click.js', 'engine-perform-motion.js',
      'engine-perform-input.js', 'engine-perform-press.js',
      'engine-perform-type.js', 'engine-perform-type-browser.js', 'engine-perform-type-focus.js', 'engine-perform-type-os.js', 'engine-perform-set-value.js', 'engine-perform-media.js']
      .map((name) => readFileSync(new URL(`../runtime/${name}`, import.meta.url), 'utf8')),
  ].join('\n')
  assert.match(src, /const obsWindow = ctx\?\.obsWindow \?\? target \?\? null/)
  assert.match(src, /String\(candidate\.target\.window\) === String\(obsWindow\)/)
  assert.match(src, /obsWindow: roundObs\?\.window \|\| this\.guard\.observation\?\.window \|\| null/)
})

test('stale cached monitor count is refreshed before a numeric monitor is accepted', async () => {
  let rounds = 0
  let engineRan = 0
  const infoArgs = []
  const streamOptions = []
  const llm = {
    stream(options) {
      rounds++
      streamOptions.push(options)
      const n = rounds
      return (async function* () {
        if (n === 2) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'done' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: JSON.stringify({ monitor: '2', steps: [{ action: 'wait', seconds: 0.01, effect: 'none' }] }) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const engine = { guard: null, exclusive: (fn) => fn(), async runSteps() { engineRan++; return { result: 'Waited', notes: [], marks: [] } } }
  const driver = {
    async info(opts) { infoArgs.push(opts); return { monitors: [{ index: 1, name: 'DISPLAY1', primary: true }] } },
    async snap() { return { jpeg: Buffer.from('jpg'), monitors: [{ index: 1 }, { index: 2 }, { index: 3 }] } },
    async activity() { return { idle: 999999 } },
  }
  const runner = new LiveRunner({ llm, route: ROUTE, attachments: fakeAttachments(), engine, driver })
  runner.knownMonitorCount = 3
  runner.knownMonitorCountAt = Date.now()
  const out = await runner.run('x', {})
  assert.equal(out.reason, 'done')
  assert.equal(engineRan, 0)
  assert.equal(infoArgs.length, 1)
  assert.equal(infoArgs[0]?.fresh, true)
  assert.equal(runner.monitor, 'auto')
  const toolErr = streamOptions[1].messages.find((m) => m.role === 'tool')
  assert.equal(toolErr.isError, true)
  assert.match(toolErr.content[0].text, /this PC has 1 monitor/)
})

test('browser type recording keeps the resolved CDP selector for browser_text and browser_ref steps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-browser-type-trace-'))
  const driver = {
    async foreground() { return { hwnd: '100', title: 'Browser', process: 'Chrome', pid: 7, rect: [0, 0, 1000, 1000], dpi: 96 } },
    async focus() { return null },
    async uia() { return [] },
    async snap() { return { jpeg: Buffer.from('jpg') } },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 }, review: 'never', settle: 0 })
  guard.dataDir = dir
  const browser = {
    enabled: true,
    async attachForForeground() { return {} },
    current() { return { refs: new Map([['b1_3', { name: '搜索框', role: 'textbox' }]]) } },
    resolveRef(ref) { return { item: { ref, name: '搜索框', role: 'textbox' } } },
    findRefByText() { return { ref: 'b1_3', name: '搜索框', role: 'textbox' } },
    async typeRef() {},
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  const outText = await engine.runSteps(
    [{ action: 'type', text: 'hello', browser_text: '搜索框', effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.equal(outText.trace?.[0]?.item?.source, 'cdp')
  assert.equal(outText.trace?.[0]?.item?.name, '搜索框')
  assert.equal(outText.trace?.[0]?.item?.role, 'textbox')
  const outRef = await engine.runSteps(
    [{ action: 'type', text: 'world', browser_ref: 'b1_3', effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.equal(outRef.trace?.[0]?.item?.source, 'cdp')
  assert.equal(outRef.trace?.[0]?.item?.name, '搜索框')

  const rec = new WorkflowRecorder({ goal: 'type into browser field' })
  rec.addCall({
    beforeObs: { window: '100', title: 'Browser', items: [] },
    afterObs: { window: '100', title: 'Browser', items: [] },
    trace: [{ action: 'type', step: { action: 'type', text: 'hello', browser_text: '搜索框', effect: 'none' }, item: null }],
  })
  assert.deepEqual(rec.build().steps[0].selector, { name: '搜索框', role: 'textbox', source: 'cdp' })
})

test('legacy type steps without a selector fail closed instead of typing into the current focus', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-legacy-type-refuse-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    legacy: {
      version: 2, name: 'legacy', draft: false, goal: 'type blind',
      windowTitle: 'app',
      steps: [{ action: 'type', text: 'secret', effect: 'none', windowTitle: 'app', windowId: '1' }],
      fields: [],
    },
  }), 'utf8')
  const calls = []
  const guard = {
    observation: null, ocr: null,
    async map() {
      guard.observation = {
        window: '1', title: 'app',
        items: [{ name: '输入框', role: 'edit', x: 100, y: 100, w: 200, h: 30, focused: true, target: { window: '1' } }],
      }
      return guard.observation
    },
    async refreshOcr() { return { lines: [] } },
  }
  await assert.rejects(
    () => workflow('run workflow legacy', {
      directory: dir, guard, check: () => {},
      runStep: async (step) => { calls.push(step); return { result: 'Done' } },
    }),
    /no recorded selector/,
  )
  assert.equal(calls.some((c) => c.action === 'type'), false, 'must not dispatch an unverified type step')
})
