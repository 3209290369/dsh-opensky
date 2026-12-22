// Regression tests from the code review: validation consistency, URL quoting,
// coordinate-space bug in post-type click detection, and title-change handling.
import test from 'node:test'
import assert from 'node:assert/strict'
import { validate } from '../commands.js'
import { Guard } from '../guard.js'
import { Engine, isBuiltinCommand } from '../engine.js'
import { evaluatePolicy, OBSERVE_ACTIONS, matchesApp } from '../policy.js'
import { hedgedStream, FastOpenAIClient, GoogleGenerativeAIClient, ResponsesClient } from '../fast-client.js'
import { WorkflowRecorder, saveWorkflowDraft } from '../workflows.js'
import { WindowsDriver } from '../driver.js'
import { readConfig, bindDriverAbort, apply, assertImageModel } from '../index.js'
import { mkdtempSync, rmSync, writeFileSync, utimesSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'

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
  const obs = { window: '5', title: 'app', items: [] }
  guard.ocr = { at: now - 16000, window: '5', title: 'app', lines: [{ name: '发送', role: 'ocr-text', x: 500, y: 500, w: 80, h: 30 }] }
  assert.equal(guard.findLabel('发送', obs), null)
  guard.ocr.at = now - 1000
  assert.equal(guard.findLabel('发送', obs)?.name, '发送')
  assert.equal(guard.findLabel('发送'), null, 'OCR fallback requires a current observation to prove the window')
  assert.equal(guard.findLabel('发送', { window: '', items: [] }), null, 'missing observation window must fail closed')
  assert.equal(guard.findLabel('发送', { items: [] }), null, 'missing observation window must fail closed')
  guard.ocr.window = ''
  assert.equal(guard.findLabel('发送', obs), null, 'missing OCR window must fail closed')
  guard.ocr.window = '5'
  guard.ocr.title = ''
  guard.ocr.at = now - 1000
  assert.equal(guard.findLabel('发送', obs), null, 'empty OCR title must not match a titled observation')
  delete guard.ocr.title
  assert.equal(guard.findLabel('发送', obs), null, 'missing OCR title must fail closed')
  guard.ocr.title = 'app'
  guard.ocr.at = now - 1000
  assert.equal(guard.findLabel('发送', obs)?.name, '发送')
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
  const obs = { id: 'obs_1', at: guard.now(), expiresAt: guard.now() + 60000, window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items: [], app: { ...fg } }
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
  const obs = { id: 'obs_1', at: guard.now(), expiresAt: guard.now() + 60000, window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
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
  const obs = { id: 'obs_1', at: guard.now(), expiresAt: guard.now() + 60000, window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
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
  const obs = { id: 'obs_1', at: guard.now(), expiresAt: guard.now() + 60000, window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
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
  const obs = { id: 'obs_1', at: guard.now(), expiresAt: guard.now() + 60000, window: '9', pid: 4, title: 'Chrome', process: 'Chrome_WidgetWin_1', rect: [0, 0, 2000, 1000], dpi: 96, items: [], app: { ...fg } }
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
  const obs = { id: 'obs_1', at: guard.now(), expiresAt: guard.now() + 60000, window: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96, items, app: { ...fg } }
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

test('config autoApprove:false turns on approval (matters) while explicit settings keep precedence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-osk-config-'))
  const oldData = process.env.DSH_OPENSKY_DATA
  const oldReview = process.env.DSH_OPENSKY_REVIEW
  const write = (cfg) => writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg))
  try {
    process.env.DSH_OPENSKY_DATA = dir
    delete process.env.DSH_OPENSKY_REVIEW
    write({ autoApprove: false })
    assert.equal(readConfig().review, 'matters')
    write({ autoApprove: true })
    assert.equal(readConfig().review, 'never')
    write({ autoApprove: false, review: 'all' })
    assert.equal(readConfig().review, 'all')
    write({ autoApprove: false, approval: 'allow' })
    assert.equal(readConfig().review, 'never')
    write({})
    assert.equal(readConfig().review, 'matters')
    process.env.DSH_OPENSKY_REVIEW = 'hand'
    assert.equal(readConfig().review, 'hand')
  } finally {
    if (oldData === undefined) delete process.env.DSH_OPENSKY_DATA
    else process.env.DSH_OPENSKY_DATA = oldData
    if (oldReview === undefined) delete process.env.DSH_OPENSKY_REVIEW
    else process.env.DSH_OPENSKY_REVIEW = oldReview
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unmatched opensky_command input is rejected before any desktop driver starts', () => {
  for (const cmd of ['open notepad', 'scroll down', 'press ctrl+l', 'type hello', 'label hi', 'show numbers', 'click 3', 'list workflows', 'run workflow demo', '打开 Chrome']) {
    assert.equal(isBuiltinCommand(cmd), true, cmd)
  }
  for (const cmd of ['write me a poem', 'summarize this page', 'hello world', '']) {
    assert.equal(isBuiltinCommand(cmd), false, cmd)
  }
})

test('opensky_command local quick commands honor explicit review modes', async () => {
  const calls = []
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = {
    async foreground() { return { ...fg } },
    async focus() { return { hwnd: '9', rect: [0, 0, 2000, 1000], field: null } },
    async activate() { return true },
    async type(text) { calls.push(['type', text]) },
    async press(key, opts) { calls.push(['press', key, opts]) },
    async click(o) { calls.push(['click', o]) },
    async scroll(dy) { calls.push(['scroll', dy]) },
    async record() { calls.push(['record']); return { info: '1 frame' } },
    async markScreen() { return 'mark' },
    async captureFrame() { return null },
  }
  const make = (review, decision) => {
    const approvals = []
    const guard = new Guard({
      driver, bounds: BOUNDS, review, settle: 0,
      approve: async (proposal) => {
        approvals.push(proposal)
        return typeof decision === 'function' ? decision(proposal) : decision
      },
    })
    const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
    return { engine, approvals }
  }

  const never = make('never', 'denied')
  const outNever = await never.engine.runCommand('scroll down')
  assert.equal(outNever.matched, true)
  assert.equal(outNever.result, 'Scrolled down 600')
  assert.equal(never.approvals.length, 0, 'default review=never stays zero-prompt')
  assert.deepEqual(calls.at(-1), ['scroll', 600])

  const allDenied = make('all', 'denied')
  await assert.rejects(() => allDenied.engine.runCommand('type hello'), /Action cancelled/)
  assert.equal(allDenied.approvals.length, 1, 'review=all asks before local type')
  assert.ok(!calls.some((c) => c[0] === 'type'), 'denied local type must not execute')

  const allAllowed = make('all', 'allowed')
  const outAll = await allAllowed.engine.runCommand('scroll down')
  assert.equal(outAll.result, 'Scrolled down 600')
  assert.equal(allAllowed.approvals.length, 1, 'review=all asks before local scroll')
  assert.equal(allAllowed.approvals[0].step.action, 'scroll')

  const matters = make('matters', 'denied')
  await assert.rejects(() => matters.engine.runCommand('record 1'), /Action cancelled/)
  assert.equal(matters.approvals.length, 1, 'review=matters asks before risky local record')
  assert.ok(!calls.some((c) => c[0] === 'record'), 'denied local record must not execute')
})

test('policy friendly aliases resolve to executable identities for common Windows apps', () => {
  const cases = [
    ['word', { exe: 'WINWORD.EXE' }],
    ['Microsoft Word', { exe: 'WINWORD.EXE' }],
    ['edge', { exe: 'msedge.exe' }],
    ['vscode', { exe: 'Code.exe' }],
    ['teams', { exe: 'ms-teams.exe' }],
    ['记事本', { exe: 'notepad.exe' }],
    ['计算器', { exe: 'calc.exe' }],
    ['settings', { exe: 'SystemSettings.exe' }],
    ['设置', { exe: 'SystemSettings.exe' }],
    ['camera', { exe: 'WindowsCamera.exe' }],
    ['相机', { exe: 'WindowsCamera.exe' }],
    ['music', { exe: 'Microsoft.Media.Player.exe' }],
    ['音乐', { exe: 'wmplayer.exe' }],
  ]
  for (const [pattern, app] of cases) {
    assert.equal(matchesApp(pattern, app), true, pattern)
    const verdict = evaluatePolicy({ appPolicies: { [pattern]: 'readonly' } }, app, { action: 'type', text: 'x' })
    assert.equal(verdict.allowed, false, pattern)
    assert.equal(verdict.code, 'APP_READONLY', pattern)
  }
})

test('hedgedStream tries the next alternate after a hedge route fails before emitting', async () => {
  const stall = {
    provider: 'slow', model: 'm',
    client: {
      async *stream({ signal }) {
        await new Promise((_, reject) => {
          if (signal?.aborted) return reject(new Error('aborted'))
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      },
    },
  }
  const bad = (name) => ({
    provider: name, model: 'm',
    client: { async *stream() { throw new Error(`bad ${name}`) } },
  })
  const good = {
    provider: 'good', model: 'm',
    client: { async *stream() { yield { type: 'text-delta', index: 1, text: 'ok' } } },
  }
  const hedges = []
  const errors = []
  const chunks = []
  // hedgedStream unrefs its hedge timer (real runs have live sockets); keep the
  // test event loop alive long enough for the timeout to fire.
  const keepAlive = setInterval(() => {}, 50)
  try {
    for await (const chunk of hedgedStream({
      options: { messages: [] },
      primary: stall,
      alternates: [bad('bad-1'), bad('bad-2'), good],
      hedgeMs: 5,
      onHedge: (info) => hedges.push(info),
      onHedgeError: (info) => errors.push(info),
    })) chunks.push(chunk)
  } finally {
    clearInterval(keepAlive)
  }
  assert.deepEqual(chunks, [{ type: 'text-delta', index: 1, text: 'ok' }])
  assert.deepEqual(errors.map((e) => e.name), ['bad-1/m', 'bad-2/m'])
  assert.deepEqual(errors.map((e) => `${e.provider}/${e.model}`), ['bad-1/m', 'bad-2/m'])
  assert.deepEqual(hedges.map((h) => h.hedge), ['bad-1/m', 'bad-2/m', 'good/m'])
})

test('FastOpenAIClient fails closed on an unknown finish_reason', async () => {
  const client = new FastOpenAIClient({ baseURL: 'http://example.invalid', apiKey: 'k', model: 'm' })
  client.events = async function* () {
    yield { type: 'tool', index: 0, id: 'call_1', name: 'desktop', argumentsDelta: '{"steps":[]}' }
    yield { type: 'finish', finishReason: 'safety' }
  }
  const chunks = []
  for await (const chunk of client.stream({ messages: [] })) chunks.push(chunk)
  const finish = chunks.find((chunk) => chunk.type === 'finish')
  assert.equal(finish.reason.kind, 'error')
  assert.match(finish.reason.failure.message, /safety/)
})

test('GoogleGenerativeAIClient fails closed on an unknown finishReason', async () => {
  const client = new GoogleGenerativeAIClient({ baseURL: 'http://example.invalid', apiKey: 'k', model: 'gemini' })
  client.events = async function* () {
    yield { type: 'tool', index: 0, id: 'gemini_call_1', name: 'desktop', argumentsDelta: '{"steps":[]}' }
    yield { type: 'finish', finishReason: 'FUTURE_BLOCK_REASON' }
  }
  const chunks = []
  for await (const chunk of client.stream({ messages: [] })) chunks.push(chunk)
  const finish = chunks.find((chunk) => chunk.type === 'finish')
  assert.equal(finish.reason.kind, 'error')
  assert.match(finish.reason.failure.message, /FUTURE_BLOCK_REASON/)
})

test('FastOpenAIClient keeps parallel tool calls separate when delta index is omitted', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
    send({ choices: [{ delta: { tool_calls: [{ id: 'call_a', function: { name: 'desktop', arguments: '{"steps":[' } }] } }] })
    send({ choices: [{ delta: { tool_calls: [{ function: { arguments: '{"action":"open"}]}' } }] } }] })
    send({ choices: [{ delta: { tool_calls: [{ id: 'call_b', function: { name: 'desktop', arguments: '{"steps":[' } }] } }] })
    send({ choices: [{ delta: { tool_calls: [{ function: { arguments: '{"action":"press"}]}' } }] } }] })
    send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const chunk of client.stream({ messages: [] })) chunks.push(chunk)
    const starts = chunks.filter((chunk) => chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    assert.equal(starts.length, 2)
    assert.deepEqual(starts.map((s) => s.id), ['call_a', 'call_b'])
    assert.notEqual(starts[0].index, starts[1].index)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('browser policy alias matches Windows browser executables and keeps URL opens consistent', () => {
  for (const exe of ['chrome.exe', 'msedge.exe', 'firefox.exe', 'chromium.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe']) {
    const app = { exe, name: exe }
    assert.equal(matchesApp('browser', app), true, exe)
    assert.equal(matchesApp('浏览器', app), true, exe)
    const denied = evaluatePolicy({ denyApps: ['browser'] }, app, { action: 'click', x: 1, y: 1 })
    assert.equal(denied.allowed, false, exe)
    assert.match(denied.message, /denyApps/, exe)
    const allowed = evaluatePolicy({ allowedApps: ['browser'] }, app, { action: 'click', x: 1, y: 1 })
    assert.equal(allowed.allowed, true, exe)
  }
  const opened = evaluatePolicy({ allowedApps: ['browser'] }, { exe: 'doubao.exe', title: '豆包' }, { action: 'open', text: 'https://example.com' })
  assert.equal(opened.allowed, true)
})

test('mail and calendar policy aliases match Windows mail/calendar executables', () => {
  for (const alias of ['mail', 'calendar']) {
    for (const exe of ['olk.exe', 'HxOutlook.exe', 'OUTLOOK.EXE']) {
      const app = { exe, name: exe }
      assert.equal(matchesApp(alias, app), true, `${alias}/${exe}`)
      const denied = evaluatePolicy({ denyApps: [alias] }, app, { action: 'click', x: 1, y: 1 })
      assert.equal(denied.allowed, false, `${alias}/${exe}`)
      assert.match(denied.message, /denyApps/, `${alias}/${exe}`)
      const allowed = evaluatePolicy({ allowedApps: [alias] }, app, { action: 'click', x: 1, y: 1 })
      assert.equal(allowed.allowed, true, `${alias}/${exe}`)
    }
  }
})

test('URL open targets match browsers, not executable-looking path segments', () => {
  const chrome = { exe: 'chrome.exe', title: 'Chrome' }
  const url = 'https://example.com/notepad.exe'
  const notAllowed = evaluatePolicy({ allowedApps: ['notepad'] }, chrome, { action: 'open', text: url })
  assert.equal(notAllowed.allowed, false, 'a URL path must not satisfy allowedApps for an unrelated app')
  const notDenied = evaluatePolicy({ denyApps: ['notepad'] }, chrome, { action: 'open', text: url })
  assert.equal(notDenied.allowed, true, 'a URL path must not trigger denyApps for an unrelated app')
  const browserAllowed = evaluatePolicy({ allowedApps: ['browser'] }, { exe: 'doubao.exe', title: '豆包' }, { action: 'open', text: url })
  assert.equal(browserAllowed.allowed, true)
  const localDenied = evaluatePolicy({ denyApps: ['notepad'] }, chrome, { action: 'open', text: 'C:\\Windows\\System32\\notepad.exe' })
  assert.equal(localDenied.allowed, false, 'local executable paths still match denyApps')
})

test('FastOpenAIClient ignores negative or fractional tool indexes instead of colliding with text/reasoning blocks', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
    send({ choices: [{ delta: { tool_calls: [{ index: -2, id: 'call_neg', function: { name: 'desktop', arguments: '{"steps":[]}' } }] } }] })
    send({ choices: [{ delta: { tool_calls: [{ index: 0.5, id: 'call_frac', function: { name: 'desktop', arguments: '{"steps":[]}' } }] } }] })
    send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
    res.end('data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const client = new FastOpenAIClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const chunk of client.stream({ messages: [] })) chunks.push(chunk)
    const starts = chunks.filter((chunk) => chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    assert.equal(starts.length, 2)
    assert.deepEqual(starts.map((s) => s.id), ['call_neg', 'call_frac'])
    assert.deepEqual(starts.map((s) => s.index), [2, 3])
    assert.ok(starts.every((s) => s.index >= 2), 'tool blocks must never reuse live text/reasoning indexes')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})

test('ResponsesClient ignores negative or fractional output_index instead of colliding with text/reasoning blocks', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
    for (const [outputIndex, id, callId] of [[-1, 'fc_neg', 'call_neg'], [0.5, 'fc_frac', 'call_frac']]) {
      send({ type: 'response.output_item.added', output_index: outputIndex, item: { type: 'function_call', id, call_id: callId, name: 'desktop' } })
      send({ type: 'response.function_call_arguments.done', output_index: outputIndex, item_id: id, arguments: '{"steps":[]}' })
      send({ type: 'response.output_item.done', output_index: outputIndex, item: { type: 'function_call', id, call_id: callId, name: 'desktop', arguments: '{"steps":[]}' } })
    }
    send({ type: 'response.completed' })
    res.end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const client = new ResponsesClient({ baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k', model: 'm' })
    const chunks = []
    for await (const chunk of client.stream({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] })) chunks.push(chunk)
    const starts = chunks.filter((chunk) => chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    assert.equal(starts.length, 2)
    assert.deepEqual(starts.map((s) => s.id), ['call_neg', 'call_frac'])
    assert.deepEqual(starts.map((s) => s.index), [2, 3])
    assert.ok(starts.every((s) => s.index >= 2), 'tool blocks must never reuse live text/reasoning indexes')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
test('runSteps restores guard.review when stale observation returns before step execution', async () => {
  const fg = { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96 }
  const driver = { async foreground() { return { ...fg } } }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'ask', settle: 0 })
  const engine = new Engine({ driver, guard, dataDir: 'C:/tmp', overlay: () => true })
  const out = await engine.runSteps([{ action: 'click', x: 10, y: 10, effect: 'none' }], {
    skipReview: true, verify: false, requireObservation: true, observationId: 'obs_missing',
  })
  assert.equal(out.stale, true)
  assert.equal(guard.review, 'ask', 'temporary review override must not leak after the early stale return')
})

test('waitFor change falls back to snapshot comparison when markScreen fails', async () => {
  const frames = [Buffer.from('before-frame'), Buffer.from('after-frame')]
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    view: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    regionPx: (step) => ({ x: step.x, y: step.y, w: step.w, h: step.h }),
    surfaceMeta: {},
  }
  engine.driver = {
    async markScreen() { throw Error('screen capture unavailable') },
    async snap() { return { jpeg: frames.shift() || Buffer.from('after-frame') } },
  }
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { change: true }, timeoutMs: 500, intervalMs: 50 },
    () => {},
  )
  assert.equal(out.ok, true)
  assert.match(out.message, /screen changed/)
})

test('waitFor OCR fallback passes the fresh cached title to findLabel', async () => {
  const lookups = []
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    ocr: null,
    scanItems: async () => [{ name: 'other', role: 'button', x: 10, y: 10, w: 10, h: 10 }],
    refreshOcr: async () => ({ window: '9', title: 'Fresh Title', lines: [{ name: '完成', role: 'ocr-text' }] }),
    findLabel: (text, obs) => {
      lookups.push({ text, obs })
      return obs?.items?.length === 0 && obs.window === '9' && obs.title === 'Fresh Title'
        ? { name: '完成', role: 'ocr-text', x: 10, y: 10, w: 10, h: 10 }
        : null
    },
  }
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { text: '完成', ocr: true }, timeoutMs: 200, intervalMs: 50 },
    () => {},
  )
  assert.equal(out.ok, true)
  assert.ok(lookups.some(({ obs }) => obs?.window === '9' && obs?.title === 'Fresh Title'),
    'the OCR lookup observation must include the fresh OCR title proof')
})

test('waitFor change snapshot fallback crops to the requested region', async () => {
  let regionFrame = Buffer.from('region-before')
  const calls = []
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    view: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    regionPx: () => ({ x: 100, y: 100, w: 200, h: 200 }),
    surfaceMeta: {},
  }
  engine.driver = {
    async markScreen() { throw Error('screen capture unavailable') },
    async snap(opts) {
      calls.push(opts.rect || null)
      if (!opts.rect) return { jpeg: Buffer.from('full-screen-unrelated-change') }
      return {
        jpeg: regionFrame,
        capture: { x: opts.rect.x, y: opts.rect.y, w: opts.rect.width, h: opts.rect.height },
      }
    },
  }
  setTimeout(() => { regionFrame = Buffer.from('region-after') }, 70)
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { change: true }, x: 100, y: 100, w: 200, h: 200, timeoutMs: 800, intervalMs: 50 },
    () => {},
  )
  assert.equal(out.ok, true)
  assert.match(out.message, /screen changed/)
  assert.ok(calls.length >= 2)
  assert.ok(calls.every((r) => r && r.x === 100 && r.y === 100 && r.width === 200 && r.height === 200),
    'every baseline/poll snapshot must carry the requested region rect')
})

test('waitFor change snapshot fallback rejects an uncropped full-frame reply', async () => {
  const engine = Object.create(Engine.prototype)
  engine.guard = {
    view: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
    regionPx: () => ({ x: 100, y: 100, w: 200, h: 200 }),
    surfaceMeta: {},
  }
  let n = 0
  engine.driver = {
    async markScreen() { throw Error('screen capture unavailable') },
    async snap(opts) {
      n++
      // A host that ignores `rect` returns the full monitor and changes outside
      // the requested target on every poll; that must not satisfy a region wait.
      return { jpeg: Buffer.from(`full-frame-${n}`), capture: { x: 0, y: 0, w: 1000, h: 1000 } }
    },
  }
  const out = await engine.waitFor(
    { action: 'waitFor', expect: { change: true }, x: 100, y: 100, w: 200, h: 200, timeoutMs: 180, intervalMs: 50 },
    () => {},
  )
  assert.equal(out.ok, false)
  assert.match(out.message, /region snapshot unavailable/)
})

test('opensky_live starts the desktop helper only inside the lock after model validation', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const start = src.indexOf("name: 'opensky_live'")
  assert.ok(start > 0)
  const block = src.slice(start, src.indexOf('ctx.systemPrompt.section', start))
  const assertPos = block.indexOf('await assertImageModel(')
  const lockPos = block.indexOf('await withDesktopLock(')
  const ensurePos = block.indexOf('await ensureDriver()')
  assert.ok(assertPos > 0 && lockPos > assertPos && ensurePos > lockPos,
    `expected assertImageModel < withDesktopLock < ensureDriver, got ${assertPos}, ${lockPos}, ${ensurePos}`)
})

test('setup.js does not create timestamped .bak manifests', () => {
  const src = readFileSync(new URL('../setup.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /writeFileSync\(temp\s*\+\s*['"]\.bak['"]/)
  assert.match(src, /fs\.writeFileSync\(temp, after, \{ flag: 'wx' \}\)/)
})

test('browser scroll reports the actual clamped distance instead of the requested delta', async () => {
  const driver = { foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }) }
  const guard = {
    review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
    ownInput: async () => {}, stays: async () => {},
    toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }),
    sanitizeFocus: (x) => x,
  }
  const browser = {
    enabled: true,
    attachForForeground: async () => ({ ok: true }),
    scrollBy: async (dy) => Math.max(-3000, Math.min(3000, dy)),
  }
  const dir = mkdtempSync(join(tmpdir(), 'eng-browser-scroll-'))
  try {
    const engine = new Engine({ driver, guard, browser, dataDir: dir })
    const out = await engine.runSteps([{ action: 'scroll', dy: 20000, effect: 'none' }], { skipReview: true, verify: false })
    assert.match(out.result, /Browser DOM scrolled down 3000/)
    assert.doesNotMatch(out.result, /20000/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('desktop helper prewarm goes through withDesktopLock and re-checks disposed', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const start = src.indexOf('prewarmTimer = setTimeout(')
  assert.ok(start > 0)
  const block = src.slice(start, src.indexOf('prewarmTimer.unref', start))
  assert.match(block, /withDesktopLock\(async \(\) => \{\s*if \(disposed\) return\s*await ensureDriver\(\)\s*\}\)/)
})

test('win-host truncates long non-sensitive control names instead of dropping them', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  const marker = "$displayName = ($name -replace '\\s+', ' ').Trim()"
  const start = src.indexOf(marker)
  assert.ok(start > 0, 'win-host displayName normalisation must exist')
  const block = src.slice(start, src.indexOf('if ($displayName.Length -gt 0)', start))
  assert.match(block, /\} elseif \(\$displayName\.Length -gt 96\) \{\s*\$displayName = \$displayName\.Substring\(0, 96\)\s*\}/)
  assert.doesNotMatch(block, /elseif \(\$displayName\.Length -gt 96\) \{\s*\$displayName = ''\s*\}/)
})

test('cancelling the tool signal immediately cancels pending driver RPCs', () => {
  const ctrl = new AbortController()
  const reasons = []
  const off = bindDriverAbort(ctrl.signal, () => ({ cancelPending(reason) { reasons.push(reason) } }))
  ctrl.abort(Error('user cancelled'))
  assert.deepEqual(reasons, ['user cancelled'])
  off()
  // Already-aborted signals trigger immediately when bound.
  const already = new AbortController()
  already.abort(Error('too late'))
  const immediate = []
  bindDriverAbort(already.signal, () => ({ cancelPending(reason) { immediate.push(reason) } }))
  assert.deepEqual(immediate, ['too late'])
  // Unbinding stops further notifications.
  const third = new AbortController()
  let thirdCalls = 0
  const detach = bindDriverAbort(third.signal, () => ({ cancelPending() { thirdCalls++ } }))
  detach()
  third.abort()
  assert.equal(thirdCalls, 0)
})

test('ensureDriver short-circuits before spawning a helper once disposed', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const start = src.indexOf('async function ensureDriver()')
  const end = src.indexOf('function makeApprover', start)
  assert.ok(start > 0 && end > start)
  const block = src.slice(start, end)
  const early = block.indexOf("if (disposed) throw Error('dsh-opensky disposed')")
  const inner = block.indexOf("if (disposed || gen !== driverGeneration) throw Error('dsh-opensky disposed')")
  const spawn = block.indexOf('new WindowsDriver(')
  assert.ok(early > 0 && early < spawn, 'top-level disposed check must run before spawning')
  assert.ok(inner > 0 && inner < spawn, 'in-flight start must re-check disposed before spawning')
})

test('opensky_live and opensky_command skip borrowRelease and reset borrow state after cancellation', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(src, /if \(config\.mode === 'borrow'\) \{\s*if \(!commandSignal\.aborted && !drv\.cancelled && typeof drv\.borrowRelease === 'function'\)/)
  assert.match(src, /if \(config\.mode === 'borrow'\) \{\s*if \(mayRestoreDesktop\(out, helperStop, signal\) && !drv\.cancelled && typeof drv\.borrowRelease === 'function'\)/)
  assert.equal((src.match(/await drv\.borrowReset\(\)/g) || []).length, 2)
  assert.match(src, /offDriverAbort = bindDriverAbort\(signal, \(\) => drv\)/)
})

test('already-cancelled opensky_live returns before route resolution or preconnect', async () => {
  const tools = {}
  const effects = []
  let gets = 0
  const prev = process.env.DSH_OPENSKY_PREWARM
  process.env.DSH_OPENSKY_PREWARM = '0'
  try {
    apply({
      tools: { register: (t) => { tools[t.name] = t } },
      systemPrompt: { section: () => {} },
      effect: (fn) => { effects.push(fn) },
      get: () => { gets++; throw Error('a cancelled call must not resolve services') },
    })
  } finally {
    if (prev === undefined) delete process.env.DSH_OPENSKY_PREWARM
    else process.env.DSH_OPENSKY_PREWARM = prev
  }
  const ctrl = new AbortController()
  ctrl.abort(Error('cancelled before start'))
  const exec = {
    signal: ctrl.signal,
    agent: { options: { provider: 'p', model: 'm' }, session: { requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) } },
  }
  const out = await tools.opensky_live.execute({ goal: '看看屏幕' }, exec)
  assert.equal(out.reason, 'cancelled')
  assert.equal(out.rounds, 0)
  assert.match(out.notes[0], /Cancelled by user/)
  assert.equal(gets, 0, 'ctx.get / model routing must not run for an already-cancelled call')
  for (const fn of effects) {
    try {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanup()
    } catch {}
  }
})

test('fastStream honours retryWithDsh=false instead of retrying via the DSH model', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const start = src.indexOf('fastStream = (opts)')
  assert.ok(start > 0)
  const block = src.slice(start, src.indexOf('const cancelledOut =', start))
  const bail = block.indexOf('if (err?.retryWithDsh === false) throw err')
  const dsh = block.indexOf('yield* llm.stream(dshOptions)')
  assert.ok(bail > 0 && dsh > bail, 'retryWithDsh=false must throw before the DSH fallback')
  assert.doesNotMatch(block, /attempt === 1 \|\| err\?\.retryWithDsh === false/)
})

test('hedgedStream stops opening fallback routes once the caller aborts', async () => {
  const opened = []
  const errors = []
  const waiter = (name) => ({
    provider: name, model: 'm',
    client: {
      async *stream({ signal }) {
        opened.push(name)
        await new Promise((_, reject) => {
          if (signal?.aborted) return reject(new Error('aborted'))
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      },
    },
  })
  const stall = waiter('primary')
  const alt1 = waiter('alt-1')
  const alt2 = waiter('alt-2')
  const ctrl = new AbortController()
  const keepAlive = setInterval(() => {}, 50)
  try {
    const it = hedgedStream({
      options: { messages: [], signal: ctrl.signal },
      primary: stall,
      alternates: [alt1, alt2],
      hedgeMs: 5,
      onHedgeError: (info) => errors.push(info),
    })
    const pending = it.next()
    for (let i = 0; i < 100 && !opened.includes('alt-1'); i++) await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(opened, ['primary', 'alt-1'], 'first alternate should be open before the abort')
    ctrl.abort(new Error('cancelled'))
    await assert.rejects(pending, /cancelled/)
    assert.deepEqual(opened, ['primary', 'alt-1'], 'remaining alternates must not be opened after abort')
    assert.equal(errors.length, 0, 'cancellation must not surface as a hedge route error')
  } finally {
    clearInterval(keepAlive)
  }
})

test('browser scroll reports no effect when the page cannot actually move', async () => {
  const driver = { foreground: async () => ({ hwnd: '8', title: 'Chrome', exe: 'chrome.exe' }) }
  const guard = {
    review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
    ownInput: async () => {}, stays: async () => {},
    toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }),
    sanitizeFocus: (x) => x,
  }
  const browser = {
    enabled: true,
    attachForForeground: async () => ({ ok: true }),
    scrollBy: async () => 0,
  }
  const dir = mkdtempSync(join(tmpdir(), 'eng-browser-scroll-zero-'))
  try {
    const engine = new Engine({ driver, guard, browser, dataDir: dir })
    const out = await engine.runSteps([{ action: 'scroll', dy: 1000, effect: 'none' }], { skipReview: true, verify: false })
    assert.match(out.result, /scroll had no effect/)
    assert.doesNotMatch(out.result, /scrolled down 1000/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('assertImageModel preserves cancellation instead of reporting verification failure', async () => {
  const ctrl = new AbortController()
  const ctx = {
    get: (k) => k === 'llm' ? {
      async resolveModelInfo() {
        ctrl.abort(Error('user cancelled'))
        throw Object.assign(Error('aborted'), { name: 'AbortError' })
      },
    } : null,
  }
  await assert.rejects(
    () => assertImageModel(ctx, { signal: ctrl.signal }, 'p', 'm'),
    /user cancelled/,
  )
  const pending = new AbortController()
  const tools = new Map()
  const llm = {
    stream() { assert.fail('cancelled lookup reached the model') },
    async resolveModelInfo() { pending.abort(); throw Error('cancelled') },
  }
  apply({
    tools: { register(tool) { tools.set(tool.name, tool) } },
    systemPrompt: { section() {} },
    get: key => key === 'llm' ? llm : {},
  })
  const result = await tools.get('opensky_live').execute({ goal: 'test' }, {
    signal: pending.signal, agent: { options: { provider: 'test', model: 'test' } },
  })
  assert.equal(result.reason, 'cancelled')
})

test('assertImageModel turns a non-cancelled AbortError into a route verification failure', async () => {
  const ctrl = new AbortController()
  const ctx = {
    get: (k) => k === 'llm' ? {
      async resolveModelInfo() {
        throw Object.assign(Error('gateway timeout'), { name: 'AbortError' })
      },
    } : null,
  }
  await assert.rejects(
    () => assertImageModel(ctx, { signal: ctrl.signal }, 'p', 'm'),
    /current model route could not be verified/,
  )
})

test('waitFor cancellation interrupts the polling interval promptly', async () => {
  const ctrl = new AbortController()
  const guard = {
    observation: null, ocr: null, surfaceMeta: null,
    view: () => BOUNDS,
    scanItems: async () => [],
    findLabel: () => null,
  }
  const driver = { foreground: async () => ({ hwnd: '1', title: 'Test' }) }
  const dir = mkdtempSync(join(tmpdir(), 'opensky-waitfor-abort-'))
  try {
    const engine = new Engine({ driver, guard, dataDir: dir })
    setTimeout(() => ctrl.abort(Error('stop waiting')), 30)
    const t0 = performance.now()
    await assert.rejects(
      () => engine.waitFor(
        { expect: { text: 'missing' }, timeoutMs: 5000, intervalMs: 1000 },
        () => { if (ctrl.signal.aborted) throw ctrl.signal.reason },
      ),
      /stop waiting/,
    )
    assert.ok(performance.now() - t0 < 400, 'abort should not wait out the 1000ms interval')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('host invoke normalizes unsupported InvokePattern errors to a locale-independent message', () => {
  const src = readFileSync(new URL('../scripts/win-host.ps1', import.meta.url), 'utf8')
  const start = src.indexOf("'invoke' {")
  assert.ok(start > 0)
  const block = src.slice(start, start + 1800)
  assert.match(block, /try \{[^}]*\$pat = \$entry\.el\.GetCurrentPattern\(\[System\.Windows\.Automation\.InvokePattern\]::Pattern\)\s*\} catch \[System\.InvalidOperationException\] \{[\s\S]{0,260}throw 'Control has no InvokePattern\.'/)
})
