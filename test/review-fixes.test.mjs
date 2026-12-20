// Regression tests from the code review: validation consistency, URL quoting,
// coordinate-space bug in post-type click detection, and title-change handling.
import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../commands.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { evaluatePolicy, OBSERVE_ACTIONS } from '../policy.js'
import { WorkflowRecorder, saveWorkflowDraft } from '../workflows.js'
import { WindowsDriver } from '../driver.js'
import { mkdtempSync, rmSync, writeFileSync, utimesSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BOUNDS = { x: 0, y: 0, width: 2000, height: 1000 }

test('open rejects URLs that can break out of cmd start quoting', () => {
  assert.throws(() => validate([{ action: 'open', text: 'https://example.com/" & calc & "' }]), /Invalid URL/)
  assert.throws(() => validate([{ action: 'open', text: 'https://example.com/\nfoo' }]), /Invalid URL/)
  const ok = validate([{ action: 'open', text: 'https://example.com/search?a=1&b=2' }])
  assert.equal(ok[0].text, 'https://example.com/search?a=1&b=2')
})

test('zoom validation clamps rounding overflow and rejects duplicate zoom actions', () => {
  const steps = validate([{ action: 'zoom', x: 0.5, y: 0.5, w: 999.5, h: 999.5 }])
  assert.ok(steps[0].x + steps[0].w <= 1000)
  assert.ok(steps[0].y + steps[0].h <= 1000)
  assert.throws(() => validate([
    { action: 'zoom', x: 400, y: 400 },
    { action: 'zoomTo', text: '发送' },
  ]), /at most one/)
})

test('zoomTo/get_state go through generic validation and are read-only in policy', () => {
  assert.equal(validate([{ action: 'zoomTo', id: 3 }])[0].action, 'zoomTo')
  assert.throws(() => validate([{ action: 'zoomTo', text: '发送', token: 'e1_1' }]), /Invalid token/)
  assert.throws(() => validate([{ action: 'get_state', id: 2 }]), /Invalid id/)
  assert.ok(OBSERVE_ACTIONS.has('zoomTo'))
  assert.ok(OBSERVE_ACTIONS.has('get_state'))
  const readonly = evaluatePolicy({ appPolicies: { notepad: 'readonly' } }, { exe: 'notepad.exe', process: 'Notepad' }, { action: 'zoomTo', text: '保存' })
  assert.equal(readonly.allowed, true)
  const state = evaluatePolicy({ appPolicies: { notepad: 'readonly' } }, { exe: 'notepad.exe', process: 'Notepad' }, { action: 'get_state' })
  assert.equal(state.allowed, true)
})

test('verifyObservation allows a title change only after the batch has mutated the UI', async () => {
  let now = 1000
  let title = 'Untitled - Notepad'
  const driver = { async foreground() { return { hwnd: '7', pid: 3, title, process: 'Notepad', rect: [0, 0, 2000, 1000], dpi: 96 } } }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => now })
  const obs = { id: 'obs_1', at: now, window: '7', pid: 3, title: 'Untitled - Notepad', process: 'Notepad', rect: [0, 0, 2000, 1000], dpi: 96, items: [] }
  guard.observation = obs
  now += 100
  title = 'Untitled* - Notepad'
  await assert.rejects(guard.verifyObservation(obs), /title changed/)
  await guard.verifyObservation(obs, { allowTitleChange: true })
})

test('findLabel ignores OCR lines older than 15s but accepts a recent OCR pass', () => {
  let now = 10000
  const guard = new Guard({ driver: {}, bounds: BOUNDS, review: 'never', now: () => now })
  const obs = { window: '5', items: [] }
  guard.ocr = { at: now - 16000, window: '5', lines: [{ name: '发送', role: 'ocr-text', x: 500, y: 500, w: 80, h: 30 }] }
  assert.equal(guard.findLabel('发送', obs), null)
  guard.ocr.at = now - 1000
  assert.equal(guard.findLabel('发送', obs)?.name, '发送')
  assert.equal(guard.findLabel('发送'), null, 'OCR fallback requires a current observation to prove the window')
  assert.equal(guard.findLabel('发送', { window: '', items: [] }), null, 'missing observation window must fail closed')
  assert.equal(guard.findLabel('发送', { items: [] }), null, 'missing observation window must fail closed')
  guard.ocr.window = ''
  assert.equal(guard.findLabel('发送', obs), null, 'missing OCR window must fail closed')
  guard.ocr.window = '5'
  guard.ocr.title = 'app'
  guard.ocr.at = now - 1000
  guard.observation = { window: '5', title: 'app', items: [] }
  assert.equal(guard.ocrHint()?.window, '5')
  delete guard.ocr.at
  assert.equal(guard.ocrHint(), null, 'OCR hint without a timestamp must expire')
  guard.ocr.at = now - 1000
  guard.observation = { window: '', title: 'app', items: [] }
  assert.equal(guard.ocrHint(), null, 'OCR hint without a proof window must fail closed')
})

test('workflow recorder truncates long recordings instead of failing to save the draft', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-osk-review-'))
  try {
    const rec = new WorkflowRecorder({ goal: 'long task' })
    const trace = Array.from({ length: 125 }, () => ({ action: 'press', step: { action: 'press', text: 'enter', effect: 'none' }, mutated: true }))
    rec.addCall({ trace })
    const draft = rec.build()
    assert.equal(draft.steps.length, 120)
    assert.equal(draft.truncated, true)
    const saved = saveWorkflowDraft(dir, draft)
    assert.equal(saved.steps.length, 120)
    assert.equal(saved.truncated, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('workflow saves take a lock, release it, and recover a stale lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-osk-lock-'))
  try {
    const rec = new WorkflowRecorder({ goal: 'locked task' })
    rec.addCall({ trace: [{ action: 'press', step: { action: 'press', text: 'enter', effect: 'none' } }] })
    const draft = rec.build()
    saveWorkflowDraft(dir, draft)
    assert.equal(existsSync(join(dir, 'workflows.json.lock')), false)
    // A crashed process leaving a stale lock must not block future saves.
    const lock = join(dir, 'workflows.json.lock')
    writeFileSync(lock, '999999 0')
    const old = new Date(Date.now() - 60000)
    utimesSync(lock, old, old)
    const second = new WorkflowRecorder({ goal: 'locked task two' })
    second.addCall({ trace: [{ action: 'press', step: { action: 'press', text: 'enter', effect: 'none' } }] })
    assert.ok(saveWorkflowDraft(dir, second.build()).name)
    assert.equal(existsSync(lock), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('after typing, a plain coordinate click is refused until a fresh screenshot (send-like still becomes Enter)', async () => {
  const calls = []
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
    async type(text) { calls.push(['type', text]); fg.title = 'Chat *' },
    async press(key, opts) { calls.push(['press', key, opts]) },
    async click(o) { calls.push(['click', o]) },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const obs = { id: 'obs_1', at: guard.now(), window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items: [], app: { ...fg } }
  guard.observation = obs
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps(
    [{ action: 'type', text: 'hello', effect: 'none' }, { action: 'click', x: 640, y: 640, effect: 'none' }],
    { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' },
  )
  assert.ok(!calls.some((c) => c[0] === 'click'), JSON.stringify(calls))
  assert.ok(out.notes.some((n) => /already changed earlier in this batch/.test(n)), JSON.stringify(out.notes))
})

test('missing label after an earlier step ran does not claim nothing was executed', async () => {
  const calls = []
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
    async type(text) { calls.push(['type', text]) },
    async press(key, opts) { calls.push(['press', key, opts]) },
    async click(o) { calls.push(['click', o]) },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const items = [{ id: 1, name: '确定', role: 'button', x: 250, y: 300, w: 160, h: 80, token: 'e1_1', target: { window: '9' } }]
  const obs = { id: 'obs_1', at: guard.now(), window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
  guard.observation = obs
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps(
    [
      { action: 'click', token: 'e1_1', effect: 'none' },
      { action: 'click', text: '不存在的按钮', effect: 'none' },
    ],
    { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' },
  )
  assert.ok(calls.some((c) => c[0] === 'click'), 'first step should have executed')
  const joined = out.notes.join('\n')
  assert.match(joined, /No control named "不存在的按钮"/)
  assert.doesNotMatch(joined, /Nothing was executed/)
  assert.match(joined, /Earlier steps in this batch already executed/)
})

test('stale token/id/browser_ref after an earlier step does not claim nothing ran', async () => {
  const calls = []
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
    async type(text) { calls.push(['type', text]) },
    async press(key, opts) { calls.push(['press', key, opts]) },
    async click(o) { calls.push(['click', o]) },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const items = [{ id: 1, name: '确定', role: 'button', x: 250, y: 300, w: 160, h: 80, token: 'e1_1', target: { window: '9' } }]
  const obs = { id: 'obs_1', at: guard.now(), window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
  guard.observation = obs
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps(
    [
      { action: 'click', token: 'e1_1', effect: 'none' },
      { action: 'click', token: 'e1_999', effect: 'none' },
    ],
    { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' },
  )
  assert.ok(calls.some((c) => c[0] === 'click'), 'first step should have executed')
  const joined = out.notes.join('\n')
  assert.doesNotMatch(joined, /Nothing was executed/)
  assert.match(joined, /Earlier steps in this batch already executed/)
})

test('mid-batch verifyObservation staleness says earlier steps already ran', async () => {
  const calls = []
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
    async type(text) { calls.push(['type', text]) },
    async click(o) { calls.push(['click', o]) },
    async press(key, opts) { calls.push(['press', key, opts]) },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const items = [{ id: 1, name: '确定', role: 'button', x: 250, y: 300, w: 160, h: 80, token: 'e1_1', invokable: true, invoke: false, target: { window: '9' } }]
  const obs = { id: 'obs_1', at: guard.now(), window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
  guard.observation = obs
  const original = guard.verifyObservation.bind(guard)
  let verifyCalls = 0
  guard.verifyObservation = async (...args) => {
    verifyCalls += 1
    if (verifyCalls >= 3) throw Object.assign(Error('StaleObservation: screen changed'), { code: 'STALE_OBSERVATION' })
    return original(...args)
  }
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps(
    [
      { action: 'click', token: 'e1_1', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
    ],
    { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' },
  )
  assert.ok(calls.some((c) => c[0] === 'click'), 'first step should have executed')
  assert.ok(!calls.some((c) => c[0] === 'type'), 'the second step must not type after the observation went stale')
  const joined = out.notes.join('\n')
  assert.doesNotMatch(joined, /Nothing was executed/)
  assert.match(joined, /Earlier steps in this batch already executed/)
})

test('stale browser_ref as the first step still says nothing was executed', async () => {
  const fg = { hwnd: '9', pid: 4, title: 'Chrome', process: 'Chrome_WidgetWin_1', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const obs = { id: 'obs_1', at: guard.now(), window: '9', pid: 4, title: 'Chrome', process: 'Chrome_WidgetWin_1', rect: [0, 0, 2000, 1000], dpi: 96, items: [], app: { ...fg } }
  guard.observation = obs
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps(
    [{ action: 'click', browser_ref: 'b1_1', effect: 'none' }],
    {
      skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1',
      browser: null,
    },
  ).catch((e) => ({ error: e }))
  // Engine without a browser lane rejects the ref outright; with a lane the
  // stale branch should still report nothing executed.
  if (out.notes) {
    const joined = out.notes.join('\n')
    assert.match(joined, /Nothing was executed/)
    assert.doesNotMatch(joined, /Earlier steps/)
  } else {
    assert.match(String(out.error?.message || ''), /browser_ref|Browser CDP/i)
  }
})

test('type + coordinate click on Send uses grid coords for hit() and converts to Enter', async () => {
  const calls = []
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
    async type(text) { calls.push(['type', text]); fg.title = 'Chat *' },
    async press(key, opts) { calls.push(['press', key, opts]) },
    async click(o) { calls.push(['click', o]) },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const items = [{ id: 1, name: '发送', role: 'button', x: 250, y: 300, w: 160, h: 80, token: 'e1_1', target: { window: '9' } }]
  const obs = { id: 'obs_1', at: guard.now(), window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
  guard.observation = obs
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps(
    [{ action: 'type', text: 'hello', effect: 'none' }, { action: 'click', x: 250, y: 300, effect: 'send' }],
    { skipReview: true, verify: false, requireObservation: true, observationId: 'obs_1' },
  )
  assert.ok(calls.some((c) => c[0] === 'press' && c[1] === 'enter'), JSON.stringify(calls))
  assert.ok(!calls.some((c) => c[0] === 'click'), JSON.stringify(calls))
  assert.match(out.result, /Pressed enter/)
  assert.ok(out.notes.some((n) => /Used Enter instead of clicking/.test(n)), JSON.stringify(out.notes))
})

test('only send-message buttons are converted to Enter; publish/submit/search clicks stay clicks', () => {
  for (const label of ['发送', '發送', '发送消息', 'Send', 'Send message', 'send now', '发送（Enter）']) {
    assert.equal(Engine.isSendLike(label), true, `expected send-like: ${label}`)
  }
  for (const label of ['发布', '分享', '提交', '搜索', 'reply', '回复', 'post', 'share', 'submit', 'search']) {
    assert.equal(Engine.isSendLike(label), false, `must not be converted to Enter: ${label}`)
  }
})

test('WindowsDriver.type chunks large text without splitting surrogate pairs', async () => {
  const driver = new WindowsDriver({ dataDir: 'C:/tmp' })
  const chunks = []
  driver.call = async (action, args) => { chunks.push([action, args.text]) }
  const text = 'a'.repeat(3999) + '😀' + 'b'.repeat(3998) + '中'.repeat(10)
  await driver.type(text)
  assert.equal(chunks.map((c) => c[1]).join(''), text)
  assert.ok(chunks.every(([action, chunk]) => action === 'type' && chunk.length <= 4000))
  assert.ok(chunks.every(([, chunk]) => !/[\uD800-\uDBFF]$/.test(chunk) && !/^[\uDC00-\uDFFF]/.test(chunk)))
})