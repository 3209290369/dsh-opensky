// Regression tests from the code review: validation consistency, URL quoting,
// coordinate-space bug in post-type click detection, and title-change handling.
import test from 'node:test'
import assert from 'node:assert/strict'
import { hostSource } from './host-source.mjs'
import { validate } from '../commands.js'
import { Guard } from '../guard.js'
import { Engine, isBuiltinCommand } from '../engine.js'
import { evaluatePolicy, OBSERVE_ACTIONS, matchesApp, normalizeSecurityConfig, isSensitiveFocusField } from '../policy.js'
import { hedgedStream, abortableRelay, FastOpenAIClient, GoogleGenerativeAIClient, ResponsesClient, sseData } from '../fast-client.js'
import { BrowserCDP } from '../browser-cdp.js'
import { LiveSession } from '../runtime/session.js'
import { readReply } from '../live-round.js'
import { WorkflowRecorder, saveWorkflowDraft, saveWorkflowDraftAsync, acquireWorkflowLock } from '../workflows.js'
import { WindowsDriver } from '../driver.js'
import { LiveRunner } from '../live.js'
import { readConfig, bindDriverAbort, apply, assertImageModel } from '../index.js'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import http from 'node:http'
import { mapControls } from '../runtime/observation.js'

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

test('opensky_live validates the image model before entering the desktop lock and starting the helper', () => {
  const src = readFileSync(new URL('../runtime/tool-live.js', import.meta.url), 'utf8')
  const prepare = readFileSync(new URL('../runtime/tool-live-prepare.js', import.meta.url), 'utf8')
  const assertPos = prepare.indexOf('await assertImageModel(')
  const streamPos = prepare.indexOf('await buildFastStream(')
  const prepareCall = src.indexOf('await prepareLiveCall(')
  const lockPos = src.indexOf('await host.withDesktopLock(')
  const ensurePos = src.indexOf('await host.ensureDriver()')
  assert.ok(assertPos > 0 && streamPos > assertPos,
    `expected assertImageModel before buildFastStream in prepare module, got ${assertPos}, ${streamPos}`)
  assert.ok(prepareCall > 0 && lockPos > prepareCall && ensurePos > lockPos,
    `expected prepareLiveCall < withDesktopLock < ensureDriver, got ${prepareCall}, ${lockPos}, ${ensurePos}`)
})

test('setup.js does not create timestamped .bak manifests', () => {
  const src = readFileSync(new URL('../setup.js', import.meta.url), 'utf8')
  const helper = readFileSync(new URL('../runtime/setup-manifest.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src + helper, /writeFileSync\(temp\s*\+\s*['"]\.bak['"]/)
  assert.match(helper, /fs\.writeFileSync\(temp, after, \{ flag: 'wx' \}\)/)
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
  const src = readFileSync(new URL('../runtime/plugin-host.js', import.meta.url), 'utf8')
  const start = src.indexOf('prewarmTimer = setTimeout(')
  assert.ok(start > 0)
  const block = src.slice(start, src.indexOf('prewarmTimer.unref', start))
  assert.match(block, /withDesktopLock\(async \(\) => \{\s*if \(disposed\) return\s*const \{ driver: drv \} = await ensureDriver\(\)\s*if \(!disposed\) await drv\.call\('warm'\)\.catch\(\(\) => \{\}\)\s*\}\)/)
})

test('win-host truncates long non-sensitive control names instead of dropping them', () => {
  const src = hostSource()
  const marker = 'static string UiaDisplayName(string name, string autoId, bool editable, bool sensitive)'
  const start = src.indexOf(marker)
  assert.ok(start > 0, 'win-host displayName normalisation must exist')
  const block = src.slice(start, src.indexOf('\n  struct UiaScanNode', start))
  assert.match(block, /\} else if \(displayName\.Length > 96\) \{\s*displayName = displayName\.Substring\(0, 96\);\s*\}/)
  assert.doesNotMatch(block, /displayName = "";/)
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
  const src = readFileSync(new URL('../runtime/plugin-host.js', import.meta.url), 'utf8')
  const start = src.indexOf('async function ensureDriver()')
  const end = src.indexOf('function makeApprover', start)
  assert.ok(start > 0 && end > start)
  const block = src.slice(start, end)
  const early = block.indexOf("if (disposed) throw Error('dsh-opensky disposed')")
  const inner = block.indexOf("if (disposed || gen !== driverGeneration) throw Error('dsh-opensky disposed')")
  const spawn = block.indexOf('new Driver(')
  assert.ok(early > 0 && early < spawn, 'top-level disposed check must run before spawning')
  assert.ok(inner > 0 && inner < spawn, 'in-flight start must re-check disposed before spawning')
})

test('opensky_live and opensky_command skip borrowRelease and reset borrow state after cancellation', () => {
  const src = [
    readFileSync(new URL('../runtime/tool-command.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/tool-live.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/tool-live-borrow.js', import.meta.url), 'utf8'),
  ].join('\n')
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
  const src = readFileSync(new URL('../runtime/live-transport.js', import.meta.url), 'utf8')
  const start = src.indexOf('fastStream = (opts)')
  assert.ok(start > 0)
  const end = src.indexOf('return { fastStream, transport }', start)
  assert.ok(end > start)
  const block = src.slice(start, end)
  const bail = block.indexOf('if (err?.retryWithDsh === false) throw err')
  const dsh = block.indexOf('abortableRelay(llm.stream(dshOptions)')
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
  const src = hostSource()
  const start = src.indexOf("'invoke' {")
  assert.ok(start > 0)
  const block = src.slice(start, start + 1800)
  assert.match(block, /try \{[^}]*\$pat = \$entry\.el\.GetCurrentPattern\(\[System\.Windows\.Automation\.InvokePattern\]::Pattern\)\s*\} catch \[System\.InvalidOperationException\] \{[\s\S]{0,260}throw 'Control has no InvokePattern\.'/)
})

test('driver RPC protocol id/action cannot be overridden by caller arguments', async () => {
  const d = new WindowsDriver({ dataDir: mkdtempSync(join(tmpdir(), 'opensky-rpc-fields-')), spawnImpl: () => { throw Error('unused') } })
  let line = ''
  d.child = { stdin: { write(text) { line += text } } }
  const pending = d.call('snap', { id: 999999, action: 'hijacked', maxEdge: 12 }, 1000)
  const id = d.nextId - 1
  d.pending.get(id).resolve({ ok: true })
  d.pending.delete(id)
  assert.deepEqual(await pending, { ok: true })
  const req = JSON.parse(line)
  assert.equal(req.id, id)
  assert.equal(req.action, 'snap')
  assert.equal(req.maxEdge, 12)
})

test('normalizeSecurityConfig reuses an already normalized policy object', () => {
  const normalized = normalizeSecurityConfig({ allowedApps: ['notepad*'], denyApps: ['cmd.exe'] })
  assert.equal(normalizeSecurityConfig(normalized), normalized)
  assert.equal(evaluatePolicy(normalized, { exe: 'notepad.exe' }, { action: 'click' }).allowed, true)
  assert.equal(evaluatePolicy(normalized, { exe: 'cmd.exe' }, { action: 'click' }).code, 'APP_POLICY_BLOCKED')
})

test('saveWorkflowDraftAsync waits for a held lock without blocking the event loop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-wf-async-lock-'))
  const record = new WorkflowRecorder({ goal: 'async lock' })
  record.addCall({ trace: [{ action: 'press', step: { action: 'press', text: 'enter' }, mutated: true }] })
  const release = acquireWorkflowLock(join(dir, 'workflows.json'))
  let timerFired = false
  const timer = setTimeout(() => { timerFired = true; release() }, 80)
  try {
    const saved = await saveWorkflowDraftAsync(dir, record.build())
    assert.ok(saved.name)
    assert.equal(timerFired, true, 'the lock wait must yield to timers instead of Atomics.wait')
    assert.equal(existsSync(join(dir, 'workflows.json.lock')), false)
  } finally {
    clearTimeout(timer)
    try { release() } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
})

test('live saveFrame reuses host-encoded snapshot Base64 when available', async () => {
  const runner = Object.create(LiveRunner.prototype)
  runner.fastStream = () => {}
  runner.imageData = new Map()
  runner.diag = () => {}
  runner.attachments = { async saveImages() { return ['att-1'] } }
  const saved = await runner.saveFrame(Buffer.from('jpeg-bytes'), null, 'PRE_ENCODED_BASE64')
  assert.equal(saved, 'att-1')
  assert.equal(runner.imageData.get('att-1'), 'PRE_ENCODED_BASE64')
})

test('win-host capture worker uses the thread pool and invalidates late captures on clear', () => {
  const src = hostSource()
  assert.doesNotMatch(src, /new System\.Threading\.Thread\(/)
  assert.doesNotMatch(src, /new System\.Threading\.ManualResetEvent/)
  assert.match(src, /ThreadPool\.QueueUserWorkItem/)
  assert.match(src, /snapGen\+\+;\s*pFinished = true;/)
  assert.match(src, /settleFrame\.Refresh\(rect, true, out reused\)/)
  assert.match(src, /static bool settleHashValid = false;\s*static string settleHashLine = null;/)
  assert.match(src, /if \(reused && settleHashValid && settleHashX == rect\.X && settleHashY == rect\.Y &&\s*settleHashW == rect\.Width && settleHashH == rect\.Height\) \{[\s\S]{0,180}return settleHashLine;/)
  assert.match(src, /settleHashLine = line;\s*settleHashValid = true;/)
  assert.match(src, /bmp\.Refresh\(capRect, true\);/)
  assert.match(src, /#if UNSAFE\s+[\s\S]{0,260}unsafe \{\s+byte\* basePtr = \(byte\*\)settleFrame\.Bits\.ToPointer\(\);[\s\S]{0,420}v \^= rp\[off \+ 2\]; v \*= P;/)
  assert.match(src, /#else\s+int rowBytes = W \* 3;[\s\S]{0,260}Marshal\.Copy\(IntPtr\.Add\(settleFrame\.Bits, sy \* stride\), row, 0, rowBytes\);/)
  assert.match(src, /settleValid = false;\s*if \(settleFrame == null \|\| settleFrame\.Disposed/)
  assert.match(src, /if \(!BitBlt\(ddc, 0, 0, Width, Height, cdc, sx, sy, 0x00CC0020\)\)/)
  assert.match(src, /public static bool SnapAdoptSample\(int x, int y, int w, int h, int maxEdge = 0, bool beforeDiff = false, int brx = 0, int bry = 0, int brw = 0, int brh = 0, bool settleCheck = false\)/)
  assert.match(src, /public static void SnapStart\(int x, int y, int w, int h, int maxEdge = 0, bool beforeDiff = false, int brx = 0, int bry = 0, int brw = 0, int brh = 0, bool settleCheck = false\)/)
  assert.match(src, /PreScaleInto\(bmp, nw, nh\)/)
  assert.match(src, /static byte\[\] preScaleBuf = null;/)
  assert.match(src, /bool pre = preScaledGen == snapGen && preScaledW == nw && preScaledH == nh/)
  assert.match(src, /using \(var small = pre \? WrapPreScaled\(nw, nh\) : MakeScaled\(pBmp, nw, nh\)\)/)
  assert.match(src, /TryPreScaleForGen\(bmp, maxEdge, localGen\)/)
  assert.equal((src.match(/TryPreScaleForGen\(bmp, maxEdge, localGen\)/g) || []).length, 2)
  assert.equal((src.match(/Task preTask = maxEdge > 0 \? Task\.Run\(\(\) => TryPreScaleForGen\(bmp, maxEdge, localGen\)\) : null;/g) || []).length, 2)
  assert.equal((src.match(/if \(preTask != null\) \{ try \{ preTask\.Wait\(\); \} catch \{\} \}/g) || []).length, 2)
  assert.match(src, /#if UNSAFE\s+static unsafe void BoxScaleChunk\(/)
  assert.match(src, /byte\* sp = srcBase \+ yy \* sstride \+ a \* 3;/)
  assert.match(src, /static unsafe void BoxScale24\(IntPtr sbits, int sstride, int sw, int sh, byte\[\] dst, int dstride, int nw, int nh\)/)
  assert.match(src, /#if UNSAFE\s+[\s\S]{0,400}static unsafe void BoxScaleBgraChunk\(/)
  assert.match(src, /byte\* sp = srcBase \+ yy \* sstride \+ a \* 4;/)
  assert.match(src, /static unsafe void BoxScaleBgra24\(IntPtr sbits, int sstride, int sw, int sh, byte\[\] dst, int dstride, int nw, int nh\)/)
  assert.match(src, /#else\s+static void BoxScale24\(IntPtr sbits, int sstride, int sw, int sh, byte\[\] dst, int dstride, int nw, int nh\)/)
  assert.match(src, /\[OSK\]::SnapAdoptSample\(\[int\]\$cap\.x, \[int\]\$cap\.y, \[int\]\$cap\.w, \[int\]\$cap\.h, \$maxEdge, \$wantBD, \$brx, \$bry, \$brw, \$brh, \$wantSettle\)/)
  assert.match(src, /public static void WarmSettleSample\(int x, int y, int w, int h\)/)
  assert.match(src, /\[OSK\]::WarmSettleSample\(\[int\]\$scap\.x, \[int\]\$scap\.y, \[int\]\$scap\.w, \[int\]\$scap\.h\)/)
  assert.match(src, /if \(\$req\.reuseSample\) \{/)
  assert.match(src, /\$cap = Get-CaptureRect \$fg \$cropMode \$mon[\s\S]{0,160}\[OSK\]::SettleSample\(\$sx, \$sy, \$sw, \$sh\)/)
  assert.match(src, /bool direct = rect\.X == settleX && rect\.Y == settleY &&\s*rect\.Width == settleFrame\.Width && rect\.Height == settleFrame\.Height;/)
  assert.match(src, /!ReferenceEquals\(pBmp, snapBuf\) && !ReferenceEquals\(pBmp, settleFrame\)/)
  assert.match(src, /if \(-not \$adopted\) \{ \[OSK\]::SnapStart\(\[int\]\$cap\.x, \[int\]\$cap\.y, \[int\]\$cap\.w, \[int\]\$cap\.h, \$maxEdge, \$wantBD, \$brx, \$bry, \$brw, \$brh, \$wantSettle\) \}/)
  assert.match(src, /uiaEls\.Count > 512/)
  assert.match(src, /NewGuid\(\)\.ToString\(["']N["']\)/)
  const mark = src.slice(src.indexOf('public static void MarkStart'), src.indexOf('public static int[] MarkFinish'))
  assert.match(mark, /Monitor\.PulseAll\(amSync\)/)
  assert.match(mark, /bool queued = System\.Threading\.ThreadPool\.QueueUserWorkItem/)
  assert.match(mark, /if \(!queued && gen == amGen\) \{[\s\S]{0,160}amErr = "screen capture worker queue unavailable";[\s\S]{0,120}amFinished = true;[\s\S]{0,120}Monitor\.PulseAll\(amSync\);/)
  assert.match(src, /if \(timedOut\) \{ amGen\+\+; amFinished = true; \}/)
  assert.match(src, /static DibFrame syncCapBuf = null;\s*static DibFrame CaptureSync\(Rectangle r, bool allowCachedFrame = false\)/)
  assert.equal((src.match(/CaptureSync\(/g) || []).length, 5)
  assert.match(src, /public static byte\[\] SnapJpegRect[\s\S]{0,900}TryCaptureScaled\(b, nw, nh, scaleDstBuf, dstride\)[\s\S]{0,700}var full = CaptureSync\(b, true\);/)
  assert.match(src, /public static string ZoomJpeg[\s\S]{0,1200}TryCaptureScaled\(src, nw, nh, scaleDstBuf, dstride\)[\s\S]{0,1000}var full = CaptureSync\(src, true\);/)
  assert.match(src, /public static void SaveCapturePng[\s\S]{0,160}var full = CaptureSync\(new Rectangle\(x, y, w, h\), true\);/)
  assert.match(src, /public static byte\[\] SnapJpegMarked[\s\S]{0,180}var full = CaptureSync\(b\);/)
  assert.match(src, /if \(allowCachedFrame\) syncCapBuf\.Refresh\(r, true\); else syncCapBuf\.Refresh\(r\);/)
})

test('win-host reuses a settle sample only for the foreground window that was sampled', () => {
  const src = hostSource()
  assert.match(src, /function Test-SettleOwner\(\$fg\) \{/)
  assert.match(src, /\$script:settleOwner = \[pscustomobject\]@\{[\s\S]{0,220}hwnd = \[string\]\$fg\.hwnd/)
  assert.match(src, /if \(\[string\]\$fg\.hwnd -ne \[string\]\$so\.hwnd\) \{ return \$false \}/)
  assert.match(src, /\(@\(\$fg\.rect\) -join ','\) -eq \[string\]\$so\.rect/)
  assert.match(src, /if \(\$req\.reuseSample\) \{\s*if \(Test-SettleOwner \$fgSnap\) \{[\s\S]{0,180}\[OSK\]::SnapAdoptSample\(\[int\]\$cap\.x/)
})

test('win-host shares capture request resolution and reuses per-thread hash buffers', () => {
  const src = hostSource()
  assert.match(src, /function Resolve-CaptureRequest\(\$req\) \{/)
  assert.match(src, /return \[pscustomobject\]@\{ mode = \$cropMode; explicitMon = \$explicitMon; mraw = \$mraw \}/)
  assert.equal((src.match(/\$cropReq = Resolve-CaptureRequest \$req/g) || []).length, 2)
  assert.match(src, /\[ThreadStatic\] static long\[\] hashWords = null;/)
  assert.match(src, /\[ThreadStatic\] static byte\[\] hashRow = null;/)
  assert.doesNotMatch(src, /long\[\] wb = new long\[words\];/)
  assert.match(src, /if \(wb == null \|\| wb\.Length < words\) \{ wb = new long\[words\]; hashWords = wb; \}/)
  assert.match(src, /if \(row == null \|\| row\.Length < rowBytes\) \{ row = new byte\[rowBytes\]; hashRow = row; \}/)
  assert.match(src, /bool current;\s*lock \(pSync\) \{ current = localGen == snapGen; \}/)
})

test('win-host pre-filters numbered controls before visibility probes and normalizes UIA roles in C#', () => {
  const src = hostSource()
  assert.match(src, /ProgrammaticName\.Replace\("ControlType\.", ""\)\.ToLowerInvariant\(\)/)
  assert.match(src, /try \{ scan = ScanUia\(hwnd, maxNodes, maxItems, budget, useCache\); \} catch \{ scan = null; \}/)
  assert.match(src, /function Uia-Items\(\[int\]\$maxNodes, \[int\]\$maxItems, \[long\]\$hwnd, \[switch\]\$NoCache, \[int\]\$BudgetMs = 100, \[switch\]\$Prewarm\) \{\s*return \[OSK\]::ScanUiaItems\(\[long\]\$hwnd, \$maxNodes, \$maxItems, \$BudgetMs, \[bool\]\(-not \$NoCache\), \[bool\]\$Prewarm\)\s*\}/)
  assert.doesNotMatch(src, /\$script:uiaRoleCache/)
  assert.match(src, /if \(!multiOwner && hwnd != 0\) \{\s*string qn = it\.name \?\? "";\s*if \(qn\.Length == 0 \|\| qn\.Length > 48\) continue;/)
  assert.match(src, /if \(\(double\)qw \* qh > \(double\)bw \* bh \* 0\.8\) continue;\s*int qcx = it\.x \+ \(int\)Math\.Round\(qw \/ 2\.0\);\s*int qcy = it\.y \+ \(int\)Math\.Round\(qh \/ 2\.0\);/)
  assert.match(src, /if \(multiOwner\) it\.SetTargetWindow\(hwnd\);/)
  assert.match(src, /\$filtered = \[OSK\]::FilterVisibleItems\(\$scanItems, \$bx, \$by, \$bw, \$bh, \$lh, \[bool\]\$multiOwner\)\s*if \(\$filtered\.Count -gt 0\) \{ \$raw\.AddRange\(\$filtered\) \}/)
  assert.match(src, /if \(\$multiOwner -and \$raw\.Count -gt 0\) \{/)
})

test('win-host C# UIA walker preserves cache fallback, budget caps and display-name filtering', () => {
  const src = hostSource()
  assert.match(src, /public static UiaScanResult ScanUia\(long hwnd, int maxNodes, int maxItems, int budgetMs, bool useCache\)/)
  assert.match(src, /walker\.GetFirstChild\(el, cache\)[\s\S]{0,300}res\.cacheAvailable = false/)
  assert.match(src, /try \{ info = child\.Cached; \}[\s\S]{0,200}itemCached = false; info = child\.Current;/)
  assert.match(src, /while \(queue\.Count > 0 && res\.items\.Count < maxItems && visited < maxNodes && \(sw == null \|\| sw\.ElapsedMilliseconds < budgetMs\)\)/)
  assert.match(src, /bool smallTree = IsSmallUiaTree\(hwnd\);/)
  assert.match(src, /if \(cache != null\) \{ try \{ childCache = GetUiaChildrenCacheRequest\(\); \} catch \{ childCache = null; \} \}/)
  assert.match(src, /if \(smallTree && childCache != null\) \{ try \{ helpCache = GetUiaChildrenHelpCacheRequest\(\); \} catch \{ helpCache = null; \} \}/)
  assert.match(src, /static bool IsBigUiaRole\(string role\)[\s\S]{0,400}role == "list"[\s\S]{0,160}role == "tree"[\s\S]{0,160}role == "table"[\s\S]{0,160}role == "document"[\s\S]{0,160}role == "datagrid"/)
  assert.match(src, /struct UiaScanNode[\s\S]{0,220}bool cacheKids;[\s\S]{0,120}bool helpKids;/)
  assert.match(src, /queue\.Enqueue\(new UiaScanNode\(root, 0, childCache != null, smallTree && helpCache != null\)\);/)
  assert.match(src, /if \(node\.cacheKids\) \{[\s\S]{0,360}el\.GetUpdatedCache\(useHelp \? helpCache : childCache\)/)
  assert.match(src, /static bool UiaPreferBulkChildren\(string role\)[\s\S]{0,260}role == "button"[\s\S]{0,120}role == "hyperlink"[\s\S]{0,180}role == "separator"/)
  assert.match(src, /bool cacheKids = childCache != null && UiaPreferBulkChildren\(role\) && \(smallTree \|\| \(role\.Length > 0 && !IsBigUiaRole\(role\)\)\);\s*bool helpKids = cacheKids && smallTree && helpCache != null && \(role == "pane" \|\| role == "window"\);\s*queue\.Enqueue\(new UiaScanNode\(child, depth \+ 1, cacheKids, helpKids\)\);/)
  assert.match(src, /if \(depth < 6\) \{\s*bool cacheKids = childCache != null && UiaPreferBulkChildren\(role\) && \(smallTree \|\| \(role\.Length > 0 && !IsBigUiaRole\(role\)\)\);/)
  assert.match(src, /bool editable = role == "edit" \|\| role == "document" \|\| role == "combobox";/)
  assert.match(src, /if \(!\(string\.IsNullOrWhiteSpace\(name\) && !editable && string\.IsNullOrWhiteSpace\(autoId\)\)\) \{/)
  assert.match(src, /if \(result\.Count == 0 && scan\.cacheAvailable && \(sw == null \|\| sw\.ElapsedMilliseconds < budget\)\) \{\s*int left = 0;\s*if \(budget > 0\) left = Math\.Max\(1, budget - \(int\)sw\.ElapsedMilliseconds\);\s*return ScanUiaItems\(hwnd, maxNodes, maxItems, left, false, false\);\s*\}/)
  assert.match(src, /static CacheRequest GetUiaChildrenCacheRequest\(\)[\s\S]{0,900}c\.TreeScope = TreeScope\.Children;/)
  assert.match(src, /static CacheRequest GetUiaChildrenHelpCacheRequest\(\)[\s\S]{0,1100}c\.Add\(AutomationElement\.HelpTextProperty\);/)
  const baseReqBlock = src.slice(src.indexOf('static CacheRequest GetUiaCacheRequest()'), src.indexOf('static CacheRequest uiaChildrenHelpCacheRequest'))
  assert.doesNotMatch(baseReqBlock, /AutomationElement\.HelpTextProperty/)
  assert.match(src, /if \(itemCached && cachedKids != null && kidsHaveHelp\) name = info\.HelpText \?\? "";\s*else name = \(itemCached \? child\.Current\.HelpText : info\.HelpText\) \?\? "";/)
  assert.match(src, /static bool IsSmallUiaTree\(long hwnd\)[\s\S]{0,400}Chrome_WidgetWin[\s\S]{0,200}Chrome_RenderWidgetHost[\s\S]{0,200}Electron/)
  assert.match(src, /if \(cache != null && childCache != null\) \{[\s\S]{0,500}el\.GetUpdatedCache\(useHelp \? helpCache : childCache\)[\s\S]{0,300}updated\.CachedChildren/)
  assert.match(src, /if \(cachedKids == null\) \{ cache = null; childCache = null; res\.cacheAvailable = false; \}/)
  assert.match(src, /while \(kidIdx < cachedKids\.Length\) \{[\s\S]{0,220}AutomationElement cand = cachedKids\[kidIdx\+\+\];[\s\S]{0,120}if \(cand != null\) \{ next = cand; break; \}/)
  assert.match(src, /public class UiaOutItem[\s\S]{0,800}public bool invoke \{ get; set; \}[\s\S]{0,120}public bool settable \{ get; set; \}/)
  assert.match(src, /public static bool IsSensitiveField\(string aid, string label\)/)
  assert.match(src, /static string UiaDisplayName\(string name, string autoId, bool editable, bool sensitive\)/)
  assert.match(src, /static bool IsInvokeRole\(string role\)[\s\S]{0,420}role == "pane"[\s\S]{0,80}role == "custom"/)
  assert.match(src, /static bool HasUiaPattern\(AutomationElement el, AutomationPattern pattern, bool cached\)[\s\S]{0,80}if \(el == null\) return false;[\s\S]{0,300}if \(cached\) return el\.TryGetCachedPattern\(pattern, out p\) && p != null;[\s\S]{0,100}return el\.TryGetCurrentPattern\(pattern, out p\) && p != null;[\s\S]{0,40}\} catch \{ return false; \}/)
  assert.match(src, /bool sensitive = isPassword;\s*if \(!sensitive && \(role == "edit" \|\| role == "combobox"\)\) sensitive = IsSensitiveField\(autoId, name\);/)
  assert.match(src, /item\.invoke = IsInvokeRole\(role\) && HasUiaPattern\(child, InvokePattern\.Pattern, itemCached\);/)
  assert.match(src, /item\.settable = editable && !sensitive && HasUiaPattern\(child, ValuePattern\.Pattern, itemCached\);/)
  assert.match(src, /item\.automationId = sensitive \? "" : autoId;/)
  assert.match(src, /if \(it\.invoke \|\| it\.settable\) \{\s*uiaSeq\+\+;\s*string iid = uiaSeq\.ToString\(CultureInfo\.InvariantCulture\);\s*uiaEls\[iid\] = new UiaHandleEntry \{ el = it\.GetElement\(\), at = now, sensitive = it\.sensitive \};\s*it\.iid = iid;/)
  assert.match(src, /public static void PruneUiaHandles\(\)[\s\S]{0,300}if \(uiaEls\.Count > 512\)[\s\S]{0,300}long keepAfter = uiaSeq - 512;[\s\S]{0,500}if \(\(now - uiaCleanupAt\)\.TotalSeconds >= 1\.0\) \{\s*DateTime cutoff = now\.AddSeconds\(-60\);/)
})

test('win-host UIA handle registry and cleanup run in C#', () => {
  const src = hostSource()
  assert.match(src, /public class UiaHandleEntry \{[\s\S]*?public object el \{ get; set; \}[\s\S]*?public DateTime at \{ get; set; \}[\s\S]*?public bool sensitive \{ get; set; \}/)
  assert.match(src, /static readonly Dictionary<string, UiaHandleEntry> uiaEls = new Dictionary<string, UiaHandleEntry>\(\);/)
  assert.match(src, /public static void PruneUiaHandles\(\)/)
  assert.match(src, /public static List<UiaOutItem> RegisterUiaItems\(UiaScanResult scan\)/)
  assert.match(src, /public static UiaHandleEntry FindUiaHandle\(string iid\)/)
  assert.match(src, /public static void RemoveUiaHandle\(string iid\)/)
  assert.match(src, /public static List<UiaOutItem> ScanUiaItems\(long hwnd, int maxNodes, int maxItems, int budgetMs, bool useCache, bool prewarm\)/)
  assert.match(src, /try \{ PruneUiaHandles\(\); \} catch \{\}/)
  assert.match(src, /List<UiaOutItem> result = RegisterUiaItems\(scan\);/)
  assert.match(src, /return \[OSK\]::ScanUiaItems\(\[long\]\$hwnd, \$maxNodes, \$maxItems, \$BudgetMs, \[bool\]\(-not \$NoCache\), \[bool\]\$Prewarm\)/)
  assert.match(src, /\$entry = \[OSK\]::FindUiaHandle\(\$iid\)/)
  assert.match(src, /try \{ \[OSK\]::RemoveUiaHandle\(\$iid\) \} catch \{\}/)
  assert.doesNotMatch(src, /\$script:uiaEls|\$script:uiaSeq|\$script:uiaCleanupAt/)
  const uia = src.slice(src.indexOf('function Uia-Items('), src.indexOf('function Normalize-AccelText('))
  assert.doesNotMatch(uia, /foreach \(\$it in \$scan\.items\)/)
  assert.doesNotMatch(uia, /\[DateTime\]::UtcNow|ArrayList/)
})

test('win-host stable-id assignment and hot UIA helpers avoid PowerShell New-Object allocations', () => {
  const src = hostSource()
  assert.match(src, /function Assign-StableIds\(\$items, \$prev\) \{\s*return \[OSK\]::AssignStableIds\(\$items, \$prev\)\s*\}/)
  assert.match(src, /\$raw = \[System\.Collections\.ArrayList\]::new\(\)/)
  assert.match(src, /\$out = \[OSK\]::BuildNumberedItems\(\$raw, \$maxItems, \$bx, \$by, \$bw, \$bh, \[long\]\$hwnd, \[bool\]\$prefiltered\)/)
  assert.match(src, /function Get-MonitorList \{\s*return \[OSK\]::MonitorList\(\)\s*\}/)
  assert.match(src, /function Get-ItemsSignature\(\$items\) \{\s*return \[OSK\]::ItemSignature\(\$items\)\s*\}/)
  const assignBlock = src.slice(src.indexOf('function Assign-StableIds('), src.indexOf('function Get-ItemsSignature('))
  assert.doesNotMatch(assignBlock, /New-Object/)
  assert.doesNotMatch(assignBlock, /\$pn = |\$byNameRole = |\$taken = /)
})

test('win-host stable-id assignment runs in C# and reads JSON PSObject prev items', () => {
  const src = hostSource().replace(/\r\n/g, '\n')
  assert.match(src, /using System\.Management\.Automation;/)
  assert.match(src, /public static List<NumberedOutItem> AssignStableIds\(object itemsArg, object prevArg\)/)
  assert.match(src, /static System\.Collections\.IEnumerable StableSeq\(object value\) \{[\s\S]{0,300}if \(value is string \|\| value is System\.Collections\.IDictionary\) return new object\[\] \{ value \};/)
  assert.match(src, /static object StableProp\(object o, string name\) \{[\s\S]{0,400}System\.Collections\.IDictionary dict = o as System\.Collections\.IDictionary;[\s\S]{0,260}PSObject ps = o as PSObject;\s*if \(ps == null\) ps = PSObject\.AsPSObject\(o\);\s*PSPropertyInfo p = ps\.Properties\[name\];\s*return p != null \? p\.Value : null;/)
  assert.match(src, /pcx\[i\] = \(double\)StableInt\(pv, "x"\) \+ \(double\)StableInt\(pv, "w"\) \/ 2\.0;\s*pcy\[i\] = \(double\)StableInt\(pv, "y"\) \+ \(double\)StableInt\(pv, "h"\) \/ 2\.0;/)
  assert.match(src, /string key = string\.Format\(CultureInfo\.CurrentCulture, "\{0\}\|\{1\}\|\{2\}\|\{3\}", pn\[i\], pr\[i\], Math\.Round\(pcx\[i\] \/ 8\.0\), Math\.Round\(pcy\[i\] \/ 8\.0\)\);/)
  assert.match(src, /if \(head\.ContainsKey\(key\)\) \{ nxt\[tail\[key\]\] = i; tail\[key\] = i; \}\s*else \{ head\[key\] = i; tail\[key\] = i; \}/)
  assert.match(src, /double d = Math\.Abs\(pcx\[idx\] - icx\) \+ Math\.Abs\(pcy\[idx\] - icy\);\s*if \(d <= 32\.0 && d < bestD\) \{ best = idx; bestD = d; \}/)
  assert.match(src, /if \(prevId >= 1 && prevId <= 60 && !used\[prevId\]\) \{\s*taken\[best\] = true; used\[prevId\] = true; it\.id = prevId; assigned\[ii\] = true;\s*\}/)
  assert.match(src, /while \(next <= 60 && used\[next\]\) next\+\+;\s*if \(next <= 60\) \{ list\[ii\]\.id = next; used\[next\] = true; next\+\+; \}/)
  assert.match(src, /\$items = @\(\[OSK\]::AssignStableIds\(\$items, \$prevList\)\)/)
  assert.match(src, /\[void\]\[OSK\]::AssignStableIds\(\$warmItems, \$null\)/)
  assert.match(src, /Add-CachedType -Source \$cs -Name 'osk' -ReferencedAssemblies System\.Core, System\.Drawing, System\.Windows\.Forms, Accessibility, UIAutomationClient, UIAutomationTypes, System\.Management\.Automation, WindowsBase -Unsafe/)
})

test('win-host foreground info, monitor list and snapshot signature stay on hot C# path', () => {
  const src = hostSource()
  assert.match(src, /public class ForegroundInfo \{[\s\S]*?public string hwnd \{ get; set; \}[\s\S]*?public string defaultBrowser \{ get; set; \}/)
  assert.match(src, /public static ForegroundInfo GetForegroundInfo\(string defaultBrowser\)/)
  assert.match(src, /bool secure = desk\.Length > 0 && !string\.Equals\(desk, "Default", StringComparison\.OrdinalIgnoreCase\);/)
  assert.match(src, /public class MonitorInfo \{[\s\S]*?public int index \{ get; set; \}[\s\S]*?public MonitorRect bounds \{ get; set; \}[\s\S]*?public MonitorRect workArea \{ get; set; \}/)
  assert.match(src, /public static List<MonitorInfo> MonitorList\(\)/)
  assert.match(src, /function Get-ForegroundInfo \{[\s\S]{0,800}if \(\$refresh\) \{ \$br = Get-DefaultBrowserExe \}\s*return \[OSK\]::GetForegroundInfo\(\[string\]\$br\)/)
  assert.match(src, /function Get-MonitorList \{\s*return \[OSK\]::MonitorList\(\)\s*\}/)
  assert.match(src, /public static MonitorSelection ResolveMonitorSpec\(object specArg, object fgArg\) \{\s*List<MonitorInfo> mons = MonitorList\(\);/)
  assert.match(src, /\$itemsSig = \[OSK\]::ItemSignature\(\$items\)/)
  assert.match(src, /\[void\]\[OSK\]::ItemSignature\(\$warmItems\)/)
})

test('win-host snapshot visibility pre-filter and item signature run in C#', () => {
  const src = hostSource()
  assert.match(src, /public static List<UiaOutItem> FilterVisibleItems\(System\.Collections\.IEnumerable scan, int bx, int by, int bw, int bh, long hwnd, bool multiOwner\)/)
  assert.match(src, /if \(!multiOwner && hwnd != 0\) \{\s*string qn = it\.name \?\? "";\s*if \(qn\.Length == 0 \|\| qn\.Length > 48\) continue;\s*int qw = it\.w, qh = it\.h;\s*if \(qw < 8 \|\| qh < 8\) continue;\s*if \(\(double\)qw \* qh > \(double\)bw \* bh \* 0\.8\) continue;\s*int qcx = it\.x \+ \(int\)Math\.Round\(qw \/ 2\.0\);\s*int qcy = it\.y \+ \(int\)Math\.Round\(qh \/ 2\.0\);\s*if \(qcx < bx \|\| qcy < by \|\| qcx > bx \+ bw \|\| qcy > by \+ bh\) continue;\s*\}/)
  assert.match(src, /int cx = \(int\)Math\.Round\(\(double\)it\.x \+ \(double\)it\.w \/ 2\.0\);\s*int cy = \(int\)Math\.Round\(\(double\)it\.y \+ \(double\)it\.h \/ 2\.0\);\s*bool visible = true;\s*try \{ visible = PointVisibleFromWindow\(hwnd, cx, cy\); \} catch \{ visible = false; \}\s*if \(!visible\) continue;/)
  assert.match(src, /if \(multiOwner\) it\.SetTargetWindow\(hwnd\);\s*res\.Add\(it\);/)
  assert.match(src, /static System\.Security\.Cryptography\.SHA1 itemSigSha = null;\s*public static string ItemSignature\(System\.Collections\.IEnumerable items\) \{/)
  assert.match(src, /sb\.Append\(it\.id\)\.Append\('\|'\)\.Append\(\(it\.name \?\? ""\)\.ToLowerInvariant\(\)\)\.Append\('\|'\)\.Append\(it\.role \?\? ""\)\.Append\('\|'\);\s*sb\.Append\(it\.x\)\.Append\(','\)\.Append\(it\.y\)\.Append\(','\)\.Append\(it\.w\)\.Append\(','\)\.Append\(it\.h\)\.Append\('\|'\);\s*sb\.Append\(it\.focused \? '1' : '0'\)\.Append\(it\.invoke \? '1' : '0'\)\.Append\(it\.settable \? '1' : '0'\)\.Append\(it\.sensitive \? '1' : '0'\)\.Append\('\|'\);\s*sb\.Append\(it\.automationId \?\? ""\)\.Append\(';'\);/)
  assert.match(src, /hex\.Append\(hash\[i\]\.ToString\("x2", CultureInfo\.InvariantCulture\)\);/)
  assert.match(src, /return "err:" \+ Guid\.NewGuid\(\)\.ToString\("N"\);/)
  assert.doesNotMatch(src, /\$script:sigSha/)
  const gn = src.slice(src.indexOf('function Get-NumberedItems('), src.indexOf('# ---- Multi-monitor geometry ----'))
  assert.doesNotMatch(gn, /\$isVisible = \[OSK\]::PointVisibleFromWindow/)
  assert.doesNotMatch(gn, /\$it\.SetTargetWindow/)
})

test('win-host numbered-item filtering and assembly run in C# with the same dedupe and window contract', () => {
  const src = hostSource()
  assert.match(src, /public class NumberedOutItem \{[\s\S]*?public int id \{ get; set; \}[\s\S]*?public string name \{ get; set; \}[\s\S]*?public string role \{ get; set; \}[\s\S]*?public bool focused \{ get; set; \}[\s\S]*?public int x \{ get; set; \}[\s\S]*?public int y \{ get; set; \}[\s\S]*?public int w \{ get; set; \}[\s\S]*?public int h \{ get; set; \}[\s\S]*?public bool invoke \{ get; set; \}[\s\S]*?public bool settable \{ get; set; \}[\s\S]*?public bool sensitive \{ get; set; \}[\s\S]*?public bool isPassword \{ get; set; \}[\s\S]*?public string automationId \{ get; set; \}[\s\S]*?public string iid \{ get; set; \}[\s\S]*?public string source \{ get; set; \}[\s\S]*?public long window \{ get; set; \}/)
  assert.match(src, /public static List<NumberedOutItem> BuildNumberedItems\(System\.Collections\.IEnumerable raw, int maxItems, int bx, int by, int bw, int bh, long hwnd, bool prefiltered\)/)
  assert.match(src, /int cx = it\.x \+ \(int\)Math\.Round\(w \/ 2\.0\);\s*int cy = it\.y \+ \(int\)Math\.Round\(h \/ 2\.0\);/)
  assert.match(src, /if \(!prefiltered\) \{\s*if \(name\.Length == 0 \|\| name\.Length > 48\) continue;\s*if \(w < 8 \|\| h < 8\) continue;\s*if \(\(double\)w \* h > \(double\)bw \* bh \* 0\.8\) continue;\s*if \(cx < bx \|\| cy < by \|\| cx > bx \+ bw \|\| cy > by \+ bh\) continue;\s*\}/)
  assert.match(src, /string key = name\.ToLowerInvariant\(\) \+ "@" \+\s*\(\(long\)Math\.Round\(cx \/ 28\.0\)\)\.ToString\(CultureInfo\.InvariantCulture\) \+ ":" \+\s*\(\(long\)Math\.Round\(cy \/ 28\.0\)\)\.ToString\(CultureInfo\.InvariantCulture\);/)
  assert.match(src, /if \(index\.TryGetValue\(key, out at\)\) \{\s*if \(!cand\[at\]\.invoke && it\.invoke\) \{ cand\[at\] = it; names\[at\] = name; \}\s*continue;\s*\}\s*if \(cand\.Count >= maxItems\) continue;/)
  assert.match(src, /o\.automationId = it\.automationId \?\? "";\s*o\.iid = it\.iid;\s*o\.source = "uia";\s*o\.window = it\.TargetWindowOr\(hwnd\);/)
  assert.match(src, /public void SetTargetWindow\(long hwnd\) \{ targetWindow = hwnd; hasTargetWindow = true; \}\s*public long TargetWindowOr\(long fallback\) \{ return hasTargetWindow \? targetWindow : fallback; \}/)
  const gn = src.slice(src.indexOf('function Get-NumberedItems('), src.indexOf('# ---- Multi-monitor geometry ----'))
  assert.doesNotMatch(gn, /\$cand = \[System\.Collections\.ArrayList\]/)
  assert.doesNotMatch(gn, /\[pscustomobject\]@\{/)
})

test('win-host monitor/capture geometry and numbered-item scan orchestration run in C#', () => {
  const src = hostSource()
  assert.match(src, /public class MonitorSelection \{[\s\S]*?public int left \{ get; set; \}[\s\S]*?public string mode \{ get; set; \}[\s\S]*?public List<MonitorInfo> monitors \{ get; set; \}/)
  assert.match(src, /public class CaptureRectInfo \{[\s\S]*?public int x \{ get; set; \}[\s\S]*?public string mode \{ get; set; \}/)
  assert.match(src, /public static MonitorSelection ResolveMonitorSpec\(object specArg, object fgArg\)/)
  assert.match(src, /if \(!isAuto && picked == null\) \{\s*int cnt = mons\.Count;\s*string word = cnt == 1 \? "monitor" : "monitors";\s*throw new Exception\("Invalid monitor '" \+ raw \+ "': this PC has " \+ cnt \+ " " \+ word/)
  assert.match(src, /public static CaptureRectInfo GetCaptureRect\(object fgArg, string mode, object areaArg\)/)
  assert.match(src, /function Resolve-MonitorSpec\(\$spec, \$fg\) \{\s*try \{\s*return \[OSK\]::ResolveMonitorSpec\(\$spec, \$fg\)\s*\} catch \[System\.Management\.Automation\.MethodInvocationException\] \{[\s\S]{0,180}throw \$inner\.Message/)
  assert.match(src, /function Get-CaptureRect\(\$fg, \[string\]\$mode, \$area = \$null\) \{\s*return \[OSK\]::GetCaptureRect\(\$fg, \$mode, \$area\)\s*\}/)
  assert.match(src, /static bool uiaWarmed = false;/)
  assert.match(src, /if \(uiaWarmed \|\| prewarm\) budget = budgetMs; else uiaWarmed = true;/)
  assert.match(src, /public static List<UiaOutItem> ScanUiaItems\(long hwnd, int maxNodes, int maxItems, int budgetMs, bool useCache, bool prewarm\)/)
  assert.match(src, /public static List<NumberedOutItem> ScanNumberedItemsSingle\(long hwnd, int maxItems, int bx, int by, int bw, int bh, int budgetMs, bool prewarm\)/)
  assert.match(src, /if \(prewarm \|\| scanCap >= scanCapLimit \|\| res\.Count >= maxItems \|\| !hitCap\) break;\s*scanCap = scanCapLimit;/)
  assert.match(src, /\$autoCap = \(\$ScanCap -le 0\)/)
  assert.match(src, /if \(\$autoCap -and -not \$multiOwner\) \{\s*\$budgetMs = 100\s*if \(\$Prewarm\) \{ \$budgetMs = 900 \}\s*return \[OSK\]::ScanNumberedItemsSingle\(\[long\]\$hwnd, \$maxItems, \$bx, \$by, \$bw, \$bh, \$budgetMs, \[bool\]\$Prewarm\)\s*\}/)
  assert.doesNotMatch(src, /\$script:uiaWarmed/)
})

test('win-host snapshot scan and render avoid extra PowerShell array and string copies', () => {
  const src = hostSource()
  assert.match(src, /public class SnapJpegResult \{[\s\S]*?public int width \{ get; set; \}[\s\S]*?public int height \{ get; set; \}[\s\S]*?public string jpeg \{ get; set; \}[\s\S]*?public int bytes \{ get; set; \}[\s\S]*?public string error \{ get; set; \}/)
  assert.match(src, /static void ReadNumberedItemArrays\(object itemsArg, out int\[\] xs, out int\[\] ys, out int\[\] ws, out int\[\] hs, out int\[\] ids\)/)
  assert.match(src, /static SnapJpegResult SnapPendingJpegCore\(int maxEdge, int quality, int\[\] xs, int\[\] ys, int\[\] ws, int\[\] hs, int\[\] ids\)/)
  assert.match(src, /public static SnapJpegResult SnapPendingJpegOut\(int maxEdge, int quality, object itemsArg\)/)
  assert.match(src, /public static SnapJpegResult SnapJpegMarkedOut\(int cx, int cy, int cw, int ch, int maxEdge, int quality, object itemsArg\)/)
  assert.match(src, /public static string SnapPendingJpeg\(int maxEdge, int quality, int\[\] xs, int\[\] ys, int\[\] ws, int\[\] hs, int\[\] ids\) \{\s*SnapJpegResult r = SnapPendingJpegCore\(maxEdge, quality, xs, ys, ws, hs, ids\);\s*if \(r\.error != null\) return "ERR:" \+ r\.error;\s*return r\.width \+ "," \+ r\.height \+ "," \+ r\.jpeg;/)
  assert.match(src, /if \(@\(\$extraHwnds\)\.Count -eq 0\) \{\s*\$items = @\(\[OSK\]::ScanNumberedItemsSingle\(\[long\]\$fgSnap\.hwnd, 30, \[int\]\$cap\.x, \[int\]\$cap\.y, \[int\]\$cap\.w, \[int\]\$cap\.h, 100, \$false\)\)\s*\} else \{\s*\$items = @\(Get-NumberedItems 30 \$cap \(\[long\]\$fgSnap\.hwnd\) \$extraHwnds\)\s*\}/)
  assert.match(src, /\$rendered = \[OSK\]::SnapPendingJpegOut\(\$maxEdge, \$quality, \$items\)\s*if \(\$null -ne \$rendered\.error\) \{\s*\$fb = \[OSK\]::SnapJpegMarkedOut\(\[int\]\$cap\.x, \[int\]\$cap\.y, \[int\]\$cap\.w, \[int\]\$cap\.h, \$maxEdge, \$quality, \$items\)\s*\$jpeg = \[string\]\$fb\.jpeg; \$bytes = \[int\]\$fb\.bytes\s*\} else \{\s*\$nw = \[int\]\$rendered\.width; \$nh = \[int\]\$rendered\.height\s*\$jpeg = \[string\]\$rendered\.jpeg; \$bytes = \[int\]\$rendered\.bytes/)
  assert.match(src, /lx\.Add\(Convert\.ToInt32\(StableProp\(obj, "x"\), CultureInfo\.CurrentCulture\)\)/)
  assert.match(src, /int rawLen = \(int\)ms\.Length;\s*string b64 = Convert\.ToBase64String\(ms\.GetBuffer\(\), 0, rawLen\);\s*return new SnapJpegResult \{ width = nw, height = nh, jpeg = b64, bytes = rawLen \};/)
  assert.doesNotMatch(src, /bytes = b64\.Length/)
  assert.match(src, /\[void\]\[OSK\]::SnapPendingJpeg\(900, 68,/)
  assert.doesNotMatch(src, /\$rp = \$rendered\.Split\(',', 3\)/)
  assert.doesNotMatch(src, /New-Object 'int\[\]' \$nItems/)
})

test('SnapJpegMarkedOut renders fallback JPEG and rejects malformed numbered items', { skip: process.platform === 'win32' && !process.env.CI ? false : 'requires local Windows desktop' }, () => {
  const hostPath = fileURLToPath(new URL('../scripts/win-host.ps1', import.meta.url)).replace(/'/g, "''")
  const cachePath = fileURLToPath(new URL('../scripts/powershell-type-cache.ps1', import.meta.url)).replace(/'/g, "''")
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$raw = [IO.File]::ReadAllText('${hostPath}')`,
    "$cut = $raw.IndexOf('foreach ($hostModule')",
    "if ($cut -lt 0) { throw 'host prefix marker missing' }",
    `$prefix = $raw.Substring(0, $cut).Replace('Join-Path $PSScriptRoot ''powershell-type-cache.ps1''', '''${cachePath}''')`,
    'Invoke-Expression $prefix',
    '$it = New-Object NumberedOutItem',
    '$it.x = 20; $it.y = 15; $it.w = 80; $it.h = 30; $it.id = 1',
    '[OSK]::SnapStart(0, 0, 320, 200, 320)',
    '$r = [OSK]::SnapPendingJpegOut(320, 68, @($it))',
    'if ($null -ne $r.error) { throw "pending jpeg failed: $($r.error)" }',
    '$b = [Convert]::FromBase64String($r.jpeg)',
    "if ($b.Length -lt 1000 -or $b[0] -ne 255 -or $b[1] -ne 216) { throw 'pending jpeg invalid' }",
    'if ($r.bytes -ne $b.Length) { throw "pending bytes mismatch: $($r.bytes) vs $($b.Length)" }',
    '$fb = [OSK]::SnapJpegMarkedOut(0, 0, 320, 200, 320, 68, @($it))',
    '$bb = [Convert]::FromBase64String($fb.jpeg)',
    "if ($bb.Length -lt 1000 -or $bb[0] -ne 255 -or $bb[1] -ne 216) { throw 'fallback jpeg invalid' }",
    'if ($fb.bytes -ne $bb.Length) { throw "fallback bytes mismatch: $($fb.bytes) vs $($bb.Length)" }',
    "$bad = [pscustomobject]@{ x = 'abc'; y = 0; w = 1; h = 1; id = 1 }",
    '$threw = $false',
    'try { [void][OSK]::SnapPendingJpegOut(320, 68, @($bad)) } catch { $threw = $true }',
    "if (-not $threw) { throw 'malformed item must throw' }",
    "'OK'",
  ].join('\n')
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  })
  assert.equal(res.status, 0, (res.stderr || res.stdout || '').slice(-1200))
  assert.match(res.stdout || '', /OK/)
})

test('win-host DXGI capture keeps GDI fallback, skips pointer-only frames and reads output descriptors safely', () => {
  const src = hostSource().replace(/\r\n/g, '\n')
  assert.match(src, /static class DxgiGrabber/)
  assert.match(src, /public static bool TryCaptureScaled\(Rectangle r, int nw, int nh, byte\[\] dst, int dstride\)/)
  assert.match(src, /bool ok = mapped\.pData != IntPtr\.Zero;/)
  assert.match(src, /IntPtr sbase = IntPtr\.Add\(mapped\.pData, \(int\)\(\(long\)r\.Y \* pitch \+ \(long\)r\.X \* 4\)\);/)
  assert.match(src, /BoxScaleBgra24\(sbase, pitch, r\.Width, r\.Height, dst, dstride, nw, nh\);/)
  assert.match(src, /static class VtCache<T> where T : class\s*\{[\s\S]{0,220}d = \(T\)\(object\)Marshal\.GetDelegateForFunctionPointer\(fp, typeof\(T\)\);/)
  assert.match(src, /return VtCache<T>\.Get\(Marshal\.ReadIntPtr\(vt, slot \* IntPtr\.Size\)\);/)
  assert.match(src, /try \{ if \(DxgiGrabber\.TryRefresh\(this, r, allowCachedFrame, out reused\)\) return; \} catch \{ reused = false; \}/)
  assert.match(src, /DxgiGrabber\.ForgetCopied\(this\);/)
  assert.match(src, /if \(got\) \{ dxHasFrame = true; dxStagingSeq\+\+; return true; \}/)
  assert.match(src, /if \(allowCachedFrame && ReferenceEquals\(dxCopiedDst, dst\) && dxCopiedSeq == dxStagingSeq &&/)
  assert.match(src, /dxCopiedX == r\.X && dxCopiedY == r\.Y && dxCopiedW == r\.Width && dxCopiedH == r\.Height\) \{ reused = true; return true; \}/)
  assert.match(src, /public static void ForgetCopied\(DibFrame dst\)/)
  assert.match(src, /dxCopiedDst = dst; dxCopiedSeq = dxStagingSeq;/)
  assert.match(src, /bool directWrap = !pre && nw == sw && nh == sh;[\s\S]{0,180}if \(directWrap\) DxgiGrabber\.ForgetCopied\(pBmp\);/)
  assert.match(src, /static System\.IO\.MemoryStream jpegStreamBuf = null;/)
  assert.match(src, /jpegStreamBuf\.SetLength\(0\);\s*jpegStreamBuf\.Position = 0;\s*if \(jpegStreamBuf\.Capacity < cap\) jpegStreamBuf\.Capacity = cap;/)
  assert.doesNotMatch(src, /using \(var ms = JpegStream/)
  assert.match(src, /if \(dst == null \|\| dst\.Width < 64 \|\| dst\.Height < 64\) return false;/)
  assert.match(src, /if \(r\.X < 0 \|\| r\.Y < 0 \|\| r\.Width < 1 \|\| r\.Height < 1 \|\| r\.X > pw - r\.Width \|\| r\.Y > ph - r\.Height\) return false;/)
  assert.match(src, /long lastPresent = Marshal\.ReadInt64\(dxInfo, 0\);/)
  assert.match(src, /if \(lastPresent != 0\) \{/)
  assert.match(src, /if \(Fn<ReleaseFrameFn>\(dxDup, 14\)\(dxDup\) != 0\) reset = true;/)
  assert.match(src, /Marshal\.ReadInt32\(outDesc, 64\), dt = Marshal\.ReadInt32\(outDesc, 68\)/)
  assert.match(src, /int att = Marshal\.ReadInt32\(outDesc, 80\);/)
  assert.match(src, /if \(dxDup != IntPtr\.Zero && \(pw != dxW \|\| ph != dxH\)\) ResetLocked\(\);/)
  assert.match(src, /if \(!InitLocked\(new Rectangle\(0, 0, pw, ph\)\)\) \{ dxNextTry = now \+ 50L \* 1000L \* 1000L; return false; \}/)
  assert.match(src, /CopyStagingTo\(dst, mapped, r\.X, r\.Y\)/)
  assert.match(src, /IntPtr\.Add\(mapped\.pData, \(offY \+ y\) \* pitch \+ offX \* 4\), src, 0, w\)/)
  assert.match(src, /int groups = w >> 2, rem = w - \(groups << 2\), end = groups << 2;/)
  assert.match(src, /outw\[di\+\+\] = \(int\)\(\(s0 & 0x00FFFFFFu\) \| \(\(s1 & 0xFFu\) << 24\)\);/)
  assert.match(src, /outw\[di\+\+\] = \(int\)\(\(\(s1 >> 8\) & 0xFFFFu\) \| \(\(s2 & 0xFFFFu\) << 16\)\);/)
  assert.match(src, /outw\[di\+\+\] = \(int\)\(\(\(s2 >> 16\) & 0xFFu\) \| \(\(s3 & 0xFFFFFFu\) << 8\)\);/)
  assert.match(src, /if \(rem > 0\) \{[\s\S]{0,220}Marshal\.Copy\(tail, 0, IntPtr\.Add\(dstRow, fullWords \* 4\), ti\);/)
  // Fallback DIB copy stays intact behind the accelerated path.
  assert.match(src, /if \(!BitBlt\(mdc, 0, 0, Width, Height, sdc, r\.X, r\.Y, 0x40CC0020\)\)/)
  assert.match(src, /#if UNSAFE\s+static unsafe void CopyStagingTo\(DibFrame dst, D3D11_MAPPED_SUBRESOURCE mapped, int offX, int offY\)/)
  assert.match(src, /if \(\(long\)w \* h >= 262144 && h >= 64\) \{/)
  assert.match(src, /Parallel\.For\(0, chunks, c => \{[\s\S]{0,160}CopyStagingRows\(pData, pitch, dst, offX, offY, y0, y1\);/)
  assert.match(src, /static unsafe void CopyStagingRows\(IntPtr pData, int pitch, DibFrame dst, int offX, int offY, int y0, int y1\)/)
  assert.match(src, /byte\* sb = \(byte\*\)pData\.ToPointer\(\);/)
  assert.match(src, /uint\* o = \(uint\*\)\(dp \+ \(x >> 2\) \* 12\);/)
  assert.match(src, /o\[0\] = \(s0 & 0x00FFFFFFu\) \| \(\(s1 & 0xFFu\) << 24\);/)
  assert.match(src, /if \(rem > 0\) \{[\s\S]{0,180}\*tp\+\+ = \(byte\)s; \*tp\+\+ = \(byte\)\(s >> 8\); \*tp\+\+ = \(byte\)\(s >> 16\);/)
  assert.match(src, /#else\s+static void CopyStagingTo\(DibFrame dst, D3D11_MAPPED_SUBRESOURCE mapped, int offX, int offY\)/)
  assert.match(src, /Add-CachedType -Source \$cs -Name 'osk' -ReferencedAssemblies System\.Core, System\.Drawing, System\.Windows\.Forms, Accessibility, UIAutomationClient, UIAutomationTypes, System\.Management\.Automation, WindowsBase -Unsafe/)
  const cacheSrc = readFileSync(new URL('../scripts/powershell-type-cache.ps1', import.meta.url), 'utf8')
  assert.match(cacheSrc, /\[switch\]\$Unsafe/)
  assert.match(cacheSrc, /CompilerOptions = '\/unsafe \/define:UNSAFE'/)
  assert.match(cacheSrc, /CompileAssemblyFromSource\(\$cp, \$Source\)/)
  assert.match(cacheSrc, /if \(-not \$built\) \{[\s\S]{0,300}Add-Type -TypeDefinition \$Source/)
})

test('setup uses the shared manifest and removes its scratch directory safely', () => {
  const src = readFileSync(new URL('../setup.js', import.meta.url), 'utf8')
  const verify = readFileSync(new URL('../runtime/setup-verify.js', import.meta.url), 'utf8')
  assert.match(src, /from '\.\/runtime\/manifest\.js'/)
  assert.doesNotMatch(src + verify, /rmdirSync\(join\(scratch, 'frames'\)\)/)
  assert.match(verify, /rmSync\(scratch, \{ recursive: true, force: true/)
  const manifest = readFileSync(new URL('../runtime/manifest.js', import.meta.url), 'utf8')
  assert.match(manifest, /'runtime\/manifest\.js'/)
  assert.match(manifest, /'scripts\/powershell-type-cache\.ps1'/)
  assert.doesNotMatch(manifest, /INSTALL_DIRS = \[[^\]]*'test'/)
})

test('clipped controls use their true center instead of the clipped-box midpoint', () => {
  const view = { x: 0, y: 0, width: 1000, height: 1000 }
  const [item] = mapControls([{ name: 'Wide', role: 'button', x: -200, y: 100, w: 600, h: 200 }], { hwnd: '1' }, view)
  assert.equal(item.x, 100, 'center of (-200..400) is x=100, not the clipped 0..400 midpoint 200')
  assert.equal(item.y, 200)
  assert.equal(item.w, 400)
  assert.equal(item.h, 200)
})

test('afterMark lost-mark path marks unverified without a dead before-frame fallback', async () => {
  const driver = {
    async diffMark() { return null },
    async foreground() { return { hwnd: '1', title: 'App', process: 'App' } },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => 1000 })
  const before = {
    mark: { left: 0, top: 0, width: 2000, height: 1000 },
    frame: null,
    app: { hwnd: '1', title: 'App' },
    focus: null,
  }
  const out = await guard.afterMark({ action: 'click', x: 50, y: 50, effect: 'none' }, before, { actedAt: 1000 })
  assert.equal(out.status, 'skipped')
  assert.equal(out.changed, false)
  assert.equal(guard.unverified, true)
})

test('browser CDP typing does not convert a following Send click into OS Enter', async () => {
  let typed = 0
  const clicks = []
  const presses = []
  const dir = mkdtempSync(join(tmpdir(), 'opensky-browser-send-'))
  try {
    const driver = {
      foreground: async () => ({ hwnd: '7', title: 'Chrome', exe: 'chrome.exe' }),
      click: async (args) => { clicks.push(args) },
      press: async (key) => { presses.push(key) },
      type: async () => {},
    }
    const guard = {
      review: 'never', observation: null, focusBefore: null, ocr: null, lastFrame: null, slow: false,
      ownInput: async () => {}, stays: async () => {},
      toStep: (x, y) => ({ x, y }), toPx: (x, y) => ({ x, y }),
      sanitizeFocus: (x) => x, noteLastInput: () => {},
    }
    const browser = {
      enabled: true,
      attachForForeground: async () => ({ ok: true }),
      typeActive: async (text) => { typed += text.length; return true },
      activeFocus: async () => ({ label: 'Search', role: 'textbox' }),
    }
    const engine = new Engine({ driver, guard, browser, dataDir: dir })
    const item = { name: 'Send', role: 'button', x: 500, y: 500, source: 'cdp' }
    const out = await engine.runSteps([
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'click', text: 'Send', effect: 'none', x: 500, y: 500, item },
    ], { skipReview: true, verify: false })
    assert.equal(typed, 5)
    assert.equal(presses.length, 0, 'browser typing must not be followed by an OS Enter')
    assert.equal(clicks.length, 1, 'the Send click must still run in the browser lane')
    assert.doesNotMatch(out.notes.join('\n'), /Used Enter instead/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('live output schema declares the stats object returned by LiveRunner', () => {
  const src = readFileSync(new URL('../runtime/plugin-contracts-live-output.js', import.meta.url), 'utf8')
  const start = src.indexOf('const liveOutput =')
  const end = src.indexOf('render(_args, value)', start)
  assert.ok(start > 0 && end > start)
  const schema = src.slice(start, end)
  assert.match(schema, /stats:\s*\{[\s\S]*?frames:\s*\{ type: 'number' \}[\s\S]*?reused:\s*\{ type: 'number' \}[\s\S]*?requestImages:\s*\{ type: 'number' \}[\s\S]*?tokens:\s*\{ type: 'number' \}[\s\S]*?usageRounds:\s*\{ type: 'number' \}/)
})

test('win-host SnapWait caches timeout and state mark finish is guaranteed via finally', () => {
  const src = hostSource()
  assert.match(src, /static bool pTimedOut = false;/)
  assert.match(src, /if \(pTimedOut\) return false;/)
  assert.match(src, /if \(left <= 0\) \{ pTimedOut = true; break; \}/)
  assert.match(src, /pFinished = false;\s*pTimedOut = false;/)
  assert.match(src, /pFinished = true;\s*pTimedOut = false;/)
  assert.match(src, /if \(\$markStarted -and -not \$markDone\) \{[\s\S]{0,160}MarkFinish\(\)/)
})

test('pruneFrames orders same-millisecond frame sequence numbers numerically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-prune-order-'))
  try {
    const frames = join(dir, 'frames')
    mkdirSync(frames, { recursive: true })
    writeFileSync(join(frames, 'frame-900-9.png'), '')
    for (let i = 0; i < 45; i++) writeFileSync(join(frames, `frame-1000-${i}.png`), '')
    const driver = new WindowsDriver({ dataDir: dir })
    driver.pruneFrames()
    assert.equal(existsSync(join(frames, 'frame-1000-44.png')), true)
    assert.equal(existsSync(join(frames, 'frame-900-9.png')), false, 'older timestamp must be pruned first')
    assert.equal(existsSync(join(frames, 'frame-1000-0.png')), false)
    assert.equal(existsSync(join(frames, 'frame-1000-4.png')), false)
    assert.equal(existsSync(join(frames, 'frame-1000-5.png')), true, 'newest 40 frames (seq 5..44) must be kept')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('isSensitiveFocusField shares policy label rules for recorded focus metadata', () => {
  assert.equal(isSensitiveFocusField({ role: 'edit', name: 'Password input' }), true)
  assert.equal(isSensitiveFocusField({ role: 'input', type: 'password', name: 'PIN' }), true)
  assert.equal(isSensitiveFocusField({ role: 'edit', name: 'Search', automationId: 'searchBox' }), false)
  assert.equal(isSensitiveFocusField(null), false)
})

test('ui askPanel watchdog exists and selftests use a bounded runner', () => {
  const approvalSrc = readFileSync(new URL('../runtime/ui-approval.js', import.meta.url), 'utf8')
  const processSrc = readFileSync(new URL('../runtime/ui-powershell.js', import.meta.url), 'utf8')
  assert.match(approvalSrc, /watchdog = setTimeout\(\(\) => \{[\s\S]{0,160}done\('timeout'\)/)
  assert.match(approvalSrc, /clearTimeout\(watchdog\)/)
  assert.match(processSrc, /function runSelftest\([\s\S]{0,400}setTimeout\(/)
})

test('workflow focus sensitivity reuses policy helper and dead matchValue is gone', () => {
  const workflows = [
    readFileSync(new URL('../workflows.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/workflow-recorder.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/workflow-record-focus.js', import.meta.url), 'utf8'),
  ].join('\n')
  const policy = [
    readFileSync(new URL('../policy.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/policy-config.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/policy-sensitive.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/policy-identity.js', import.meta.url), 'utf8'),
    readFileSync(new URL('../runtime/policy-evaluate.js', import.meta.url), 'utf8'),
  ].join('\n')
  assert.match(workflows, /isSensitiveFocusField/)
  assert.doesNotMatch(policy, /function matchValue/)
})

test('URL open policy follows the detected default browser and fails closed when unknown', () => {
  const app = (defaultBrowser) => ({
    exe: 'doubao.exe', title: '豆包',
    ...(defaultBrowser ? { defaultBrowser } : {}),
  })
  const url = 'https://example.com/'
  assert.equal(evaluatePolicy({ allowedApps: ['chrome'] }, app('chrome.exe'), { action: 'open', text: url }).allowed, true)
  assert.equal(evaluatePolicy({ allowedApps: ['chrome'] }, app('firefox.exe'), { action: 'open', text: url }).allowed, false)
  assert.equal(evaluatePolicy({ allowedApps: ['chrome'] }, app(), { action: 'open', text: url }).allowed, false)
  assert.equal(evaluatePolicy({ denyApps: ['firefox'] }, app('chrome.exe'), { action: 'open', text: url }).allowed, true)
  assert.equal(evaluatePolicy({ denyApps: ['firefox'] }, app('firefox.exe'), { action: 'open', text: url }).allowed, false)
  assert.equal(evaluatePolicy({ denyApps: ['firefox'] }, app(), { action: 'open', text: url }).allowed, false)
  assert.equal(evaluatePolicy({ allowedApps: ['browser'] }, app('firefox.exe'), { action: 'open', text: url }).allowed, true)
  const guard = new Guard({
    driver: {}, bounds: BOUNDS, review: 'never', settle: 0,
    security: { allowedApps: ['chrome'] },
  })
  guard.policyFor(app('chrome.exe'), { action: 'open', text: url })
  assert.equal(guard.policyFor({ exe: 'doubao.exe' }, { action: 'open', text: url }).allowed, true)
  const unknown = new Guard({ driver: {}, bounds: BOUNDS, review: 'never', settle: 0, security: { allowedApps: ['chrome'] } })
  assert.throws(() => unknown.policyFor({ exe: 'doubao.exe' }, { action: 'open', text: url }), /allowedApps/)
  const src = hostSource()
  assert.match(src, /function Get-DefaultBrowserExe/)
  assert.match(src, /return \[OSK\]::GetForegroundInfo\(\[string\]\$br\)/)
  assert.match(src, /defaultBrowser = defaultBrowser \?\? ""/)
})

test('engine press allows safe navigation keys in sensitive fields and blocks text/submit keys', async () => {
  const pressed = []
  const driver = { press: async (text) => { pressed.push(text) } }
  const guard = {
    focusBefore: { hwnd: '7', field: { name: 'Password', role: 'edit', sensitive: true, isPassword: true } },
    sanitizeFocus: (f) => f,
    assertSensitiveInput() {},
    ownInput: async () => {},
  }
  const engine = new Engine({ driver, guard })
  await engine.perform({ action: 'press', text: 'tab', effect: 'none' }, () => {})
  assert.deepEqual(pressed, ['tab'])
  await assert.rejects(
    () => engine.perform({ action: 'press', text: 'enter', effect: 'none' }, () => {}),
    /SensitiveFieldRefused/,
  )
  assert.deepEqual(pressed, ['tab'])
})

test('pruneFrames keeps PNG/JPEG pairs together and drops stale jpeg cache entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-prune-pairs-'))
  try {
    const frames = join(dir, 'frames')
    mkdirSync(frames, { recursive: true })
    const driver = new WindowsDriver({ dataDir: dir })
    for (let i = 1; i <= 42; i++) {
      writeFileSync(join(frames, `frame-1000-${i}.png`), 'p')
      writeFileSync(join(frames, `frame-1000-${i}.jpg`), 'j')
    }
    const oldestPng = join(frames, 'frame-1000-1.png')
    const validPng = join(frames, 'frame-1000-42.png')
    const missingPng = join(frames, 'frame-1000-41.png')
    driver.jpegCache.set(oldestPng, join(frames, 'frame-1000-1.jpg'))
    driver.jpegCache.set(validPng, join(frames, 'frame-1000-42.jpg'))
    driver.jpegCache.set(missingPng, join(frames, 'frame-missing.jpg'))
    driver.pruneFrames()
    const files = readdirSync(frames)
    assert.equal(files.filter((f) => f.endsWith('.png')).length, 40)
    assert.equal(files.filter((f) => f.endsWith('.jpg')).length, 40)
    assert.equal(files.length, 80)
    assert.equal(files.includes('frame-1000-1.png'), false)
    assert.equal(files.includes('frame-1000-1.jpg'), false)
    assert.equal(files.includes('frame-1000-42.png'), true)
    assert.equal(files.includes('frame-1000-42.jpg'), true)
    assert.equal(driver.jpegCache.has(oldestPng), false)
    assert.equal(driver.jpegCache.has(missingPng), false)
    assert.equal(driver.jpegCache.get(validPng), join(frames, 'frame-1000-42.jpg'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('aborting a model read closes the stream iterator instead of leaving it pending', async () => {
  let returned = 0
  const stream = {
    [Symbol.asyncIterator]() {
      return {
        next() { return new Promise(() => {}) },
        return() { returned++; return Promise.resolve({ done: true }) },
      }
    },
  }
  const session = new LiveSession({
    maxSeconds: 10,
    externalStop: new AbortController().signal,
    cancelPending() {},
    detectInput: async () => false,
  })
  try {
    const pending = session.readModel((signal) => readReply(stream, { signal })).catch((e) => e)
    setTimeout(() => session.stop('cancelled'), 20)
    const err = await pending
    assert.match(String(err?.message || err), /cancelled/i)
    assert.equal(returned, 1, 'abort must call iterator.return() once')
  } finally { session.close() }
})

test('hedgedStream abort closes stalled streams even when adapters ignore the signal', async () => {
  const closed = []
  const client = (name) => ({
    stream() {
      return {
        [Symbol.asyncIterator]() {
          return {
            next() { return new Promise(() => {}) },
            return() { closed.push(name); return Promise.resolve({ done: true }) },
          }
        },
      }
    },
  })
  const ac = new AbortController()
  const consume = (async () => {
    for await (const _ of hedgedStream({
      options: { signal: ac.signal },
      primary: { client: client('primary'), provider: 'p', model: 'p' },
      alternates: [{ client: client('alt'), provider: 'a', model: 'a' }],
      hedgeMs: 5,
    })) {}
  })()
  await new Promise((r) => setTimeout(r, 30))
  ac.abort(new Error('stop'))
  await assert.rejects(
    Promise.race([consume, new Promise((_, reject) => setTimeout(() => reject(Error('timeout')), 500))]),
    /stop/,
  )
  assert.ok(closed.includes('primary'))
  assert.ok(closed.includes('alt'))
})

test('SSE parser rejects oversized lines instead of buffering without bound', async () => {
  const res = {
    setEncoding() {},
    async *[Symbol.asyncIterator]() {
      yield 'data: ' + 'x'.repeat(1024 * 1024 + 16) + '\n'
    },
  }
  await assert.rejects(async () => {
    for await (const _ of sseData(res)) {}
  }, /SSE response line is too large/)
})

test('tinyWebSocket caps handshake headers and fragmented message bytes', () => {
  const src = readFileSync(new URL('../runtime/cdp-websocket-tiny.js', import.meta.url), 'utf8')
  assert.match(src, /MAX_WS_HEADER = 64 \* 1024/)
  assert.match(src, /MAX_WS_MESSAGE = 64 \* 1024 \* 1024/)
  assert.match(src, /upgrade header too large/)
  assert.match(src, /fragBytes/)
  assert.match(src, /base \+ len > MAX_WS_MESSAGE/)
})

test('chunked OS typing stops when focus moves to a sensitive field in the same window', async () => {
  const typed = []
  let probes = 0
  const driver = {
    async foreground() { return { hwnd: '7', title: 'Login' } },
    async focus() {
      probes++
      // Probe 1 is the recovered focus check before withBorrow, probe 2 is the
      // new pre-first-chunk recheck, probe 3 runs in guard.stays() after chunk 1.
      if (probes <= 2) {
        return { hwnd: '7', field: { name: 'Username', role: 'edit', rect: [10, 10, 200, 24] } }
      }
      return { hwnd: '7', field: { name: 'Password', role: 'edit', isPassword: true, sensitive: true, rect: [10, 50, 200, 24] } }
    },
    async type(chunk) { typed.push(chunk) },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const dir = mkdtempSync(join(tmpdir(), 'opensky-stays-sensitive-'))
  try {
    const engine = new Engine({ driver, guard, dataDir: dir })
    await assert.rejects(
      () => engine.perform({ action: 'type', text: 'a'.repeat(80) }, () => {}, {}),
      (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
    )
    assert.equal(typed.join(''), 'a'.repeat(40), 'the second chunk must not be sent after focus enters a password field')
    assert.equal(guard.focusBefore?.field?.name, 'Username', 'the refused probe must not replace the reviewed field')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('first OS type chunk and press are refused when focus turns sensitive before input starts', async () => {
  // Type: probe before withBorrow sees Username, the pre-first-chunk recheck sees Password.
  const typed = []
  let typeProbes = 0
  const typeDriver = {
    async foreground() { return { hwnd: '7', title: 'Login' } },
    async focus() {
      typeProbes++
      if (typeProbes === 1) return { hwnd: '7', field: { name: 'Username', role: 'edit', rect: [10, 10, 200, 24] } }
      return { hwnd: '7', field: { name: 'Password', role: 'edit', isPassword: true, sensitive: true, rect: [10, 50, 200, 24] } }
    },
    async type(chunk) { typed.push(chunk) },
  }
  const dir = mkdtempSync(join(tmpdir(), 'opensky-prechunk-type-'))
  try {
    const guard = new Guard({ driver: typeDriver, bounds: BOUNDS, review: 'never', settle: 0 })
    const engine = new Engine({ driver: typeDriver, guard, dataDir: dir })
    await assert.rejects(
      () => engine.perform({ action: 'type', text: 'a'.repeat(80) }, () => {}, {}),
      (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
    )
    assert.deepEqual(typed, [], 'the first chunk must not be typed after focus moved to a password field')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // Press: same stale-focus window; no key may be pressed.
  const pressed = []
  let pressProbes = 0
  const pressDriver = {
    async foreground() { return { hwnd: '7', title: 'Login' } },
    async focus() {
      pressProbes++
      if (pressProbes === 1) return { hwnd: '7', field: { name: 'Username', role: 'edit', rect: [10, 10, 200, 24] } }
      return { hwnd: '7', field: { name: 'Password', role: 'edit', isPassword: true, sensitive: true, rect: [10, 50, 200, 24] } }
    },
    async press() { pressed.push('leak') },
  }
  const dir2 = mkdtempSync(join(tmpdir(), 'opensky-prechunk-press-'))
  try {
    const guard = new Guard({ driver: pressDriver, bounds: BOUNDS, review: 'never', settle: 0 })
    const engine = new Engine({ driver: pressDriver, guard, dataDir: dir2 })
    await assert.rejects(
      () => engine.perform({ action: 'press', text: 'enter' }, () => {}, {}),
      (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
    )
    assert.deepEqual(pressed, [], 'no key may be pressed after focus moved to a password field')
  } finally {
    rmSync(dir2, { recursive: true, force: true })
  }
})

test('guard.stays rejects a same-window focus change or an unverifiable focus probe', async () => {
  const driver = {
    async foreground() { return { hwnd: '7' } },
    async focus() { return { hwnd: '7', field: { name: 'Search', role: 'edit', rect: [200, 10, 100, 24] } } },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.focusBefore = { hwnd: '7', field: { name: 'Editor', role: 'edit', rect: [10, 10, 100, 24] } }
  await assert.rejects(() => guard.stays(), /focused field changed while typing/)
  driver.focus = async () => null
  await assert.rejects(
    () => guard.stays(),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED' && /while typing/.test(e.message),
  )
})

test('win-host default browser lookup uses a short TTL and quickly retries unknown results', () => {
  const src = hostSource()
  assert.match(src, /\$script:defaultBrowserReadAt = \[DateTime\]::MinValue/)
  assert.match(src, /\$script:defaultBrowserTtlMs = 5000/)
  assert.match(src, /\$script:defaultBrowserRetryMs = 1000/)
  assert.match(src, /\$elapsed -ge 0 -and \$elapsed -lt \$ttl/)
  assert.match(src, /foreach \(\$scheme in @\('http', 'https'\)\)/)
  assert.doesNotMatch(src, /if \(\$null -ne \$script:defaultBrowserExe\) \{ return \$script:defaultBrowserExe \}/)
})

test('win-host does not queue a new capture worker while the old capture is still busy', () => {
  const src = hostSource()
  assert.match(src, /static bool pWorkerBusy = false;/)
  assert.match(src, /if \(pWorkerBusy\) \{[\s\S]{0,220}pErr = "previous screen capture is still running";[\s\S]{0,160}return;/)
  assert.match(src, /finally \{\s*lock \(pSync\) \{\s*pWorkerBusy = false;/)
  assert.match(src, /bool queued = System\.Threading\.ThreadPool\.QueueUserWorkItem/)
  assert.match(src, /if \(!queued\) \{[\s\S]{0,420}pWorkerBusy = false;[\s\S]{0,220}pErr = "screen capture worker queue unavailable";[\s\S]{0,180}Monitor\.PulseAll\(pSync\);/)
})

test('abortableRelay exits promptly and calls return() even when the source generator ignores abort', async () => {
  let returnCalls = 0
  const stuck = (async function* () {
    await new Promise(() => {})
  })()
  const originalReturn = stuck.return.bind(stuck)
  stuck.return = (...args) => { returnCalls++; return originalReturn(...args) }
  const ac = new AbortController()
  const consume = (async () => {
    for await (const _ of abortableRelay(stuck, ac.signal)) {}
  })().catch((e) => e)
  await new Promise((r) => setTimeout(r, 15))
  ac.abort(new Error('stop-relay'))
  const err = await Promise.race([
    consume,
    new Promise((_, reject) => setTimeout(() => reject(Error('timeout')), 500)),
  ])
  assert.match(String(err?.message || err), /stop-relay/)
  assert.equal(returnCalls, 1)
})

test('hedgedStream aborts the candidate signal even if the candidate generator ignores it', async () => {
  const signals = []
  const client = {
    stream(options) {
      signals.push(options.signal)
      return (async function* () { await new Promise(() => {}) })()
    },
  }
  const ac = new AbortController()
  const consume = (async () => {
    for await (const _ of hedgedStream({
      options: { messages: [], signal: ac.signal },
      primary: { client, provider: 'p', model: 'm' },
      hedgeMs: 0,
    })) {}
  })().catch((e) => e)
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(signals.length, 1)
  ac.abort(new Error('stop-hedge'))
  const err = await Promise.race([
    consume,
    new Promise((_, reject) => setTimeout(() => reject(Error('timeout')), 500)),
  ])
  assert.match(String(err?.message || err), /stop-hedge/)
  assert.equal(signals[0].aborted, true)
})

test('BrowserCDP.typeActive checks and inserts inside one page evaluate without Input.insertText', async () => {
  const attrs = {}
  const el = {
    tagName: 'INPUT', type: 'text', id: 'search', isConnected: true, isContentEditable: false,
    value: 'ab', disabled: false, readOnly: false, selectionStart: 2, selectionEnd: 2, labels: [],
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    getRootNode() { return null },
    focus() { doc.activeElement = el },
    select() {},
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
    dispatchEvent() { return true },
  }
  const doc = {
    activeElement: el, body: {}, documentElement: {}, title: 'Test',
    getElementById() { return null },
    querySelector() { return null }, querySelectorAll() { return [] },
    execCommand(cmd, _ui, text) {
      if (cmd !== 'insertText') return false
      const start = el.selectionStart
      const end = el.selectionEnd
      el.value = el.value.slice(0, start) + text + el.value.slice(end)
      el.selectionStart = el.selectionEnd = start + text.length
      return true
    },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.test/' })
  const browser = Object.create(BrowserCDP.prototype)
  const expressions = []
  const cdpCalls = []
  browser.rawEvaluate = async (expr) => { expressions.push(expr); return run(expr) }
  browser.cdp = async (...args) => { cdpCalls.push(args); return {} }
  assert.equal(await browser.typeActive('cd'), true)
  assert.equal(el.value, 'abcd')
  assert.equal(expressions.length, 1, 'check and edit must be one Runtime.evaluate')
  assert.equal(cdpCalls.length, 0, 'no separate Input.insertText command may be needed')
  assert.match(expressions[0], /document\.execCommand\('insertText'/)
  // Page-side fallback for documents where execCommand refuses the edit.
  doc.execCommand = undefined
  el.value = 'ab'
  el.selectionStart = el.selectionEnd = 2
  assert.equal(await browser.typeActive('cd'), true)
  assert.equal(el.value, 'abcd')
  assert.equal(cdpCalls.length, 0)
})

test('BrowserCDP.typeActive preserves the caret and selection instead of jumping to the end', async () => {
  const attrs = { id: 'editor', 'aria-label': 'Editor' }
  const el = {
    tagName: 'INPUT', type: 'text', id: 'editor', isConnected: true, isContentEditable: false,
    value: 'abcd', disabled: false, readOnly: false, selectionStart: 2, selectionEnd: 2, labels: [],
    getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
    getRootNode() { return null },
    focus() { doc.activeElement = el },
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
    dispatchEvent() { return true },
  }
  const doc = {
    activeElement: el, body: {}, documentElement: {}, title: 'Test',
    getElementById() { return null }, querySelector() { return null }, querySelectorAll() { return [] },
    execCommand(cmd, _ui, text) {
      if (cmd !== 'insertText') return false
      el.value = el.value.slice(0, el.selectionStart) + text + el.value.slice(el.selectionEnd)
      el.selectionStart = el.selectionEnd = el.selectionStart + text.length
      return true
    },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.test/' })
  const browser = Object.create(BrowserCDP.prototype)
  browser.rawEvaluate = async (expr) => run(expr)
  browser.cdp = async () => { throw Error('typeActive must not use CDP input commands') }

  assert.equal(await browser.typeActive('X'), true)
  assert.equal(el.value, 'abXcd', 'typing at a mid-text caret must insert there, not append at the end')
  assert.equal(el.selectionStart, 3)

  el.value = 'abcd'
  el.selectionStart = 1
  el.selectionEnd = 3
  assert.equal(await browser.typeActive('Z'), true)
  assert.equal(el.value, 'aZd', 'an existing selection must be replaced like OS typing does')
  assert.equal(el.selectionStart, 2)
})

test('BrowserCDP.typeActive refuses manual fallback for number inputs and honors maxlength for text inputs', async () => {
  const make = ({ type = 'text', value = '', selectionStart = undefined, selectionEnd = undefined, maxLength = -1 } = {}) => {
    const attrs = { id: 'field', 'aria-label': 'Field' }
    const el = {
      tagName: 'INPUT', type, id: 'field', isConnected: true, isContentEditable: false,
      value, disabled: false, readOnly: false, maxLength, selectionStart, selectionEnd, labels: [],
      getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
      getRootNode() { return null },
      focus() { doc.activeElement = el },
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
      dispatchEvent() { return true },
    }
    const doc = {
      activeElement: el, body: {}, documentElement: {}, title: 'Test',
      getElementById() { return null }, querySelector() { return null }, querySelectorAll() { return [] },
    }
    return { el, doc }
  }
  const run = (doc, expr) => new Function(
    'document', 'getComputedStyle', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'scrollX', 'scrollY', 'location',
    `return ${expr}`,
  )(doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }), 1000, 800, 1, 0, 0, { href: 'https://example.test/' })
  const browser = Object.create(BrowserCDP.prototype)
  browser.cdp = async () => { throw Error('no CDP input commands expected') }

  const num = make({ type: 'number', value: '42' })
  browser.rawEvaluate = async (expr) => run(num.doc, expr)
  await assert.rejects(() => browser.typeActive('abc'), /could not be edited/)
  assert.equal(num.el.value, '42', 'an invalid/manual fallback must not clear a number field')
  await assert.rejects(() => browser.typeActive('7'), /could not be edited/)
  assert.equal(num.el.value, '42', 'number inputs without selection APIs must not be overwritten by the manual fallback')

  const text = make({ type: 'text', value: 'ab', selectionStart: 2, selectionEnd: 2, maxLength: 3 })
  browser.rawEvaluate = async (expr) => run(text.doc, expr)
  assert.equal(await browser.typeActive('XYZ'), true)
  assert.equal(text.el.value, 'abX', 'the fallback must clip inserted text to maxlength')
  assert.equal(text.el.selectionStart, 3)
})

test('BrowserCDP.typeRef checks focus and refuses before clearing when focus is redirected to a password', async () => {
  const mkAttrs = (obj) => (n) => (Object.hasOwn(obj, n) ? obj[n] : null)
  const pwAttrs = { type: 'password', id: 'password', 'aria-label': 'Password' }
  const pw = {
    tagName: 'INPUT', type: 'password', id: 'password', isConnected: true, isContentEditable: false,
    value: '', disabled: false, readOnly: false, selectionStart: 0, selectionEnd: 0, labels: [],
    getAttribute: mkAttrs(pwAttrs), getRootNode() { return null }, focus() { doc.activeElement = pw },
    setSelectionRange() {}, dispatchEvent() { return true },
  }
  let inputs = 0
  const attrs = { id: 'name', 'aria-label': 'Name', role: '' }
  const el = {
    tagName: 'INPUT', type: 'text', id: 'name', isConnected: true, isContentEditable: false,
    value: 'old', disabled: false, readOnly: false, selectionStart: 0, selectionEnd: 0, labels: [],
    getAttribute: mkAttrs(attrs), getRootNode() { return null },
    scrollIntoView() {},
    // Focus handler redirects focus to a password box before the old code
    // could have sent a separate Input.insertText.
    focus() { doc.activeElement = pw },
    select() { throw Error('must not select/clear before the final focus check') },
    setSelectionRange() {},
    dispatchEvent() { inputs++; return true },
  }
  const doc = {
    activeElement: {}, body: {}, documentElement: {}, title: 'Test',
    querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
    querySelectorAll() { return [] }, getElementById() { return null },
  }
  const run = (expr) => new Function(
    'document', 'getComputedStyle', 'getSelection', 'HTMLInputElement', 'HTMLTextAreaElement',
    'InputEvent', 'Event',
    `return ${expr}`,
  )(
    doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    () => ({ removeAllRanges() {}, addRange() {} }), undefined, undefined,
    class { constructor(type, opts) { this.type = type; this.opts = opts } },
    class { constructor(type, opts) { this.type = type; this.opts = opts } },
  )
  const browser = Object.create(BrowserCDP.prototype)
  browser.resolveRef = () => ({})
  browser.rawEvaluate = async (expr) => run(expr)
  browser.cdp = async () => { throw Error('typeRef must not issue separate CDP input commands') }
  await assert.rejects(
    () => browser.typeRef('r1', 'secret'),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED',
  )
  assert.equal(el.value, 'old', 'redirected focus must not clear the original field')
  assert.equal(inputs, 0, 'redirected focus must not fire input events')
  assert.equal(pw.value, '', 'nothing may be inserted into the password field')
})

test('BrowserCDP.typeRef validates non-text inputs before mutation and replaces text atomically', async () => {
  const mkDoc = (el, type) => ({
    activeElement: el, body: {}, documentElement: {}, title: 'Test',
    querySelector(sel) { return String(sel).includes('data-dsh-ref') ? el : null },
    querySelectorAll() { return [] }, getElementById() { return null },
    createElement() {
      const probe = { type: '', value: '' }
      return {
        get type() { return probe.type }, set type(v) { probe.type = String(v) },
        get value() { return probe.value },
        set value(v) {
          const s = String(v)
          probe.value = probe.type === 'number' ? (/^-?(?:\d+\.?\d*|\.\d+)$/.test(s) ? s : '') : s
        },
      }
    },
  })
  const run = (doc, expr) => new Function(
    'document', 'getComputedStyle', 'getSelection', 'HTMLInputElement', 'HTMLTextAreaElement',
    'InputEvent', 'Event',
    `return ${expr}`,
  )(
    doc, () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    () => ({ removeAllRanges() {}, addRange() {} }), undefined, undefined,
    class { constructor(type, opts) { this.type = type; this.opts = opts } },
    class { constructor(type, opts) { this.type = type; this.opts = opts } },
  )
  const makeEl = (type, value) => {
    const attrs = { id: 'field', 'aria-label': 'Field', role: '' }
    const el = {
      tagName: 'INPUT', type, id: 'field', isConnected: true, isContentEditable: false,
      value, disabled: false, readOnly: false, selectionStart: 0, selectionEnd: 0, labels: [],
      getAttribute(n) { return Object.hasOwn(attrs, n) ? attrs[n] : null },
      getRootNode() { return null }, scrollIntoView() {},
      focus() { doc.activeElement = el }, select() {}, setSelectionRange() {},
      dispatchEvent() { return true },
    }
    const doc = mkDoc(el, type)
    return { el, doc }
  }
  const browser = Object.create(BrowserCDP.prototype)
  browser.resolveRef = () => ({})
  browser.cdp = async () => { throw Error('typeRef must not issue separate CDP input commands') }

  const num = makeEl('number', '42')
  browser.rawEvaluate = async (expr) => run(num.doc, expr)
  await assert.rejects(() => browser.typeRef('r1', 'not-a-number'), /could not be edited/)
  assert.equal(num.el.value, '42', 'invalid number text must be refused before mutating the field')
  assert.equal(await browser.typeRef('r1', '7'), true)
  assert.equal(num.el.value, '7', 'a valid number value is written through the native setter')
  assert.equal(await browser.typeRef('r1', ''), true)
  assert.equal(num.el.value, '', 'empty text clears the number field')

  const txt = makeEl('text', 'old')
  browser.rawEvaluate = async (expr) => run(txt.doc, expr)
  assert.equal(await browser.typeRef('r1', 'hello'), true)
  assert.equal(txt.el.value, 'hello')
  assert.equal(await browser.typeRef('r1', ''), true)
  assert.equal(txt.el.value, '')
})

test('BrowserCDP.pressShortcut blocks a keydown when focus moves to a password before dispatch', async () => {
  const mkAttrs = (obj) => (n) => (Object.hasOwn(obj, n) ? obj[n] : null)
  const mkInput = (type, id) => ({
    tagName: 'INPUT', type, id, isConnected: true, isContentEditable: false, value: '', className: '',
    labels: [], getAttribute: mkAttrs({ id, 'aria-label': id }), getRootNode() { return null },
  })
  const safe = mkInput('text', 'search')
  const pw = mkInput('password', 'password')
  const listeners = []
  const window = {
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture }) },
    removeEventListener(type, fn, capture) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture)
      if (i >= 0) listeners.splice(i, 1)
    },
  }
  const doc = {
    activeElement: safe, body: {}, documentElement: {}, title: 'Test',
    getElementById() { return null }, querySelector() { return null }, querySelectorAll() { return [] },
  }
  const browser = Object.create(BrowserCDP.prototype)
  browser.rawEvaluate = async (expr) => new Function(
    'window', 'document', 'setTimeout', 'clearTimeout',
    `return ${expr}`,
  )(window, doc, setTimeout, clearTimeout)
  let keydownPrevented = false
  browser.cdp = async (method, params) => {
    if (method === 'Input.dispatchKeyEvent' && params?.type === 'keyDown') {
      // Simulate a page timer moving focus into the password box right before
      // the trusted keydown reaches the page.
      doc.activeElement = pw
      const ev = {
        preventDefault() { keydownPrevented = true },
        stopImmediatePropagation() {},
      }
      for (const l of listeners.slice()) if (l.type === 'keydown') l.fn(ev)
    }
    return {}
  }
  await assert.rejects(
    () => browser.pressShortcut('a'),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED' && /password field is protected/.test(e.message),
  )
  assert.equal(keydownPrevented, true, 'the keydown must be prevented when active focus is sensitive at dispatch time')
  assert.equal(listeners.length, 0, 'the temporary keydown guard must be removed after the key')
  assert.equal(pw.value, '', 'nothing is inserted into the password field')
})

test('hedgedStream removes the candidate abort listener when client.stream throws synchronously', async () => {
  const ac = new AbortController()
  let added = 0
  let removed = 0
  const add = ac.signal.addEventListener.bind(ac.signal)
  const remove = ac.signal.removeEventListener.bind(ac.signal)
  ac.signal.addEventListener = (...args) => { added++; return add(...args) }
  ac.signal.removeEventListener = (...args) => { removed++; return remove(...args) }
  const client = { stream() { throw Error('sync stream failure') } }
  await assert.rejects(async () => {
    for await (const _ of hedgedStream({
      options: { signal: ac.signal, messages: [] },
      primary: { client, provider: 'p', model: 'm' },
      hedgeMs: 0,
    })) {}
  }, /sync stream failure/)
  assert.ok(added >= 2, 'source abort listener and candidate abort listener were registered')
  assert.equal(removed, added, 'every abort listener registered during the failed open must be removed')
})

test('hedgedStream skips an alternate whose stream throws synchronously and keeps the next alternate', async () => {
  const ac = new AbortController()
  const primary = {
    provider: 'p', model: 'm',
    client: {
      stream({ signal }) {
        return (async function* () {
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        })()
      },
    },
  }
  const bad = { provider: 'bad', model: 'bad', client: { stream() { throw Error('bad alternate sync') } } }
  const good = {
    provider: 'g', model: 'g',
    client: { stream() { return (async function* () { yield { type: 'text-delta', text: 'ok' } })() } },
  }
  const hedges = []
  const errors = []
  const events = []
  for await (const ev of hedgedStream({
    options: { signal: ac.signal, messages: [] },
    primary, hedgeMs: 20, alternates: [bad, good],
    onHedgeError: (e) => errors.push(e),
    onHedge: (e) => hedges.push(e),
  })) events.push(ev)
  assert.deepEqual(events, [{ type: 'text-delta', text: 'ok' }])
  assert.equal(hedges.length, 1)
  assert.equal(hedges[0].hedge, 'g/g')
  assert.equal(errors.length, 1)
  assert.match(errors[0].error, /bad alternate sync/)
})

test('hedgedStream keeps waiting on primary when every alternate fails to open synchronously', async () => {
  const primary = {
    provider: 'p', model: 'm',
    client: {
      stream() {
        return (async function* () {
          await new Promise((resolve) => setTimeout(resolve, 50))
          yield { type: 'text-delta', text: 'primary' }
        })()
      },
    },
  }
  const bad = () => ({ provider: 'bad', model: 'bad', client: { stream() { throw Error('bad sync') } } })
  const errors = []
  const events = []
  for await (const ev of hedgedStream({
    options: { messages: [] },
    primary, hedgeMs: 10, alternates: [bad(), bad()],
    onHedgeError: (e) => errors.push(e),
  })) events.push(ev)
  assert.deepEqual(events, [{ type: 'text-delta', text: 'primary' }])
  assert.equal(errors.length, 2)
  assert.ok(errors.every((e) => /bad sync/.test(e.error)))
})

test('approval panel re-verifies window identity, focus field and observation TTL before input', async () => {
  const field = (name = 'Editor', x = 10) => ({
    name, role: 'edit', automationId: `field-${name}`, rect: [x, 10, 200, 24],
  })
  const make = ({ mutate = () => {}, now, withObservation = false } = {}) => {
    const state = {
      fg: {
        hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp',
        exe: 'Chat.exe', exePath: 'C:\\Apps\\Chat.exe', rect: [0, 0, 2000, 1000], dpi: 96,
      },
      field: field(),
    }
    const driver = {
      async foreground() { return { ...state.fg, rect: [...state.fg.rect] } },
      async focus() { return { hwnd: state.fg.hwnd, field: { ...state.field, rect: [...state.field.rect] } } },
      async activate() { return true },
      async activity() { return { cursor: { x: 10, y: 10 }, idle: 0 } },
    }
    const guard = new Guard({
      driver, bounds: BOUNDS, review: 'all', settle: 0, now,
      approve: async () => { mutate(state); return 'allowed' },
    })
    if (withObservation) {
      const at = guard.now()
      guard.observation = {
        id: 'obs_1', at, expiresAt: at + guard.obsTtl, window: '9', pid: 4,
        title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96,
        items: [], app: { ...state.fg },
      }
    }
    return { guard, state }
  }
  const step = { action: 'type', text: 'hello', effect: 'none' }

  // Same HWND is not enough: handle reuse can swap pid/class/title/bounds/DPI.
  for (const mutate of [
    (s) => { s.fg = { ...s.fg, pid: 5 } },
    (s) => { s.fg = { ...s.fg, process: 'OtherClass' } },
    (s) => { s.fg = { ...s.fg, title: 'Other Window' } },
    (s) => { s.fg = { ...s.fg, rect: [50, 0, 2000, 1000] } },
  ]) {
    const { guard } = make({ mutate })
    await assert.rejects(
      () => guard.before(step, { verify: false }),
      /active window changed while the approval panel was open/,
    )
  }

  const focusChanged = make({ mutate: (s) => { s.field = field('Search', 300) } })
  await assert.rejects(
    () => focusChanged.guard.before(step, { verify: false }),
    /focused field changed while the approval panel was open/,
  )

  let t = 10000
  const expired = make({
    now: () => t,
    withObservation: true,
    mutate: () => { t += 60000 },
  })
  await assert.rejects(
    () => expired.guard.before(step, { verify: false }),
    (e) => e?.code === 'STALE_OBSERVATION' && /observation expired/.test(String(e?.message || '')),
  )
})

test('approval post-check allows a title changed by an earlier step in the same batch', async () => {
  const field = { name: 'Editor', role: 'edit', automationId: 'field-editor', rect: [10, 10, 200, 24] }
  let title = 'Chat'
  const driver = {
    async foreground() {
      return {
        hwnd: '9', pid: 4, title, process: 'ChatApp',
        exe: 'Chat.exe', exePath: 'C:\\Apps\\Chat.exe', rect: [0, 0, 2000, 1000], dpi: 96,
      }
    },
    async focus() { return { hwnd: '9', field: { ...field, rect: [...field.rect] } } },
    async activate() { return true },
    async activity() { return { cursor: { x: 10, y: 10 }, idle: 0 } },
  }
  const guard = new Guard({
    driver, bounds: BOUNDS, review: 'all', settle: 0,
    approve: async () => 'allowed',
  })
  const at = guard.now()
  guard.observation = {
    id: 'obs_title', at, expiresAt: at + guard.obsTtl, window: '9', pid: 4,
    title: 'Chat', process: 'ChatApp', rect: [0, 0, 2000, 1000], dpi: 96,
    items: [], app: { hwnd: '9', pid: 4, title: 'Chat', process: 'ChatApp' },
  }
  // Simulate an earlier type step in the same batch changing the title before
  // this approval-required step runs.
  title = 'Chat *'
  const step = { action: 'type', text: 'hi', effect: 'none' }
  await assert.rejects(
    () => guard.before(step, { verify: false }),
    (e) => e?.code === 'STALE_OBSERVATION' && /window title changed/.test(String(e?.message || '')),
  )
  const out = await guard.before(step, { verify: false, allowTitleChange: true })
  assert.equal(out.app.title, 'Chat *')
})

test('recheckBeforeInput fails closed on missing window handles and borrowed window switches', async () => {
  const editor = { name: 'Editor', role: 'edit', rect: [10, 10, 100, 20] }
  let currentHwnd = '7'
  let foregroundHwnd = '7'
  const driver = {
    async foreground() {
      return foregroundHwnd == null ? { title: 'Chat' } : { hwnd: foregroundHwnd, title: 'Chat' }
    },
    async focus() { return { hwnd: currentHwnd, field: { ...editor, rect: [...editor.rect] } } },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const step = { action: 'type', text: 'hello' }
  const refused = (e) => e?.code === 'SENSITIVE_FIELD_REFUSED'

  guard.focusBefore = null
  await assert.rejects(() => guard.recheckBeforeInput(step, { borrowed: true, targetHwnd: '7' }), refused)

  guard.focusBefore = { field: editor }
  await assert.rejects(() => guard.recheckBeforeInput(step, { borrowed: true, targetHwnd: '7' }), refused)

  guard.focusBefore = { hwnd: '7', field: editor }
  currentHwnd = null
  await assert.rejects(() => guard.recheckBeforeInput(step, { borrowed: true, targetHwnd: '7' }), refused)

  currentHwnd = '8'
  guard.focusBefore = { hwnd: '7', field: editor }
  await assert.rejects(
    () => guard.recheckBeforeInput(step, { borrowed: true, targetHwnd: null }),
    /The target changed/,
  )
  await assert.rejects(
    () => guard.recheckBeforeInput(step, { borrowed: true, targetHwnd: '9' }),
    /The target changed/,
  )
  await assert.rejects(
    () => guard.recheckBeforeInput(step, { borrowed: false, targetHwnd: '8' }),
    /The target changed/,
  )
  const out = await guard.recheckBeforeInput(step, { borrowed: true, targetHwnd: '8' })
  assert.equal(out.hwnd, '8')

  // stays() uses the same fail-closed window identity rules between chunks.
  guard.focusBefore = { hwnd: '8', field: editor }
  currentHwnd = '8'
  foregroundHwnd = '8'
  await guard.stays()
  foregroundHwnd = null
  await assert.rejects(() => guard.stays(), refused)
  foregroundHwnd = '8'
  currentHwnd = null
  await assert.rejects(() => guard.stays(), refused)
  currentHwnd = '8'
  guard.focusBefore = { field: editor }
  await assert.rejects(() => guard.stays(), refused)
})

test('borrow-mode OS typing refuses a window switch when no target window was bound', async () => {
  const typed = []
  let probes = 0
  const editor = { name: 'Editor', role: 'edit', rect: [10, 10, 100, 20] }
  const driver = {
    async foreground() { return { hwnd: probes <= 1 ? '7' : '8', title: 'Chat' } },
    async focus() {
      probes++
      return { hwnd: probes === 1 ? '7' : '8', field: { ...editor, rect: [...editor.rect] } }
    },
    async borrowBegin() { return { ok: true } },
    async borrowEnd() {},
    async type(chunk) { typed.push(chunk) },
    async activity() { return { cursor: { x: 1, y: 1 }, idle: 1 } },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const dir = mkdtempSync(join(tmpdir(), 'opensky-borrow-null-target-'))
  try {
    const engine = new Engine({ driver, guard, dataDir: dir, mode: 'borrow', overlay: () => true })
    await assert.rejects(
      () => engine.perform({ action: 'type', text: 'hello' }, () => {}, {}),
      /The target changed/,
    )
    assert.deepEqual(typed, [], 'nothing may be typed after the borrowed foreground switched windows')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('policy evaluation tolerates prototype-named patterns and open targets', () => {
  const app = { exe: 'C:\\Apps\\Chat.exe', title: 'Chat', process: 'ChatApp' }
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const readonlyPolicy = evaluatePolicy({ appPolicies: { [name]: 'readonly' } }, app, { action: 'type', text: 'x' })
    assert.equal(readonlyPolicy.allowed, true, `${name} must not match an unrelated app`)
    const denied = evaluatePolicy({ denyApps: [name] }, app, { action: 'type', text: 'x' })
    assert.equal(denied.allowed, true, `${name} must not deny an unrelated app`)
    const restricted = evaluatePolicy({ allowedApps: [name] }, app, { action: 'type', text: 'x' })
    assert.equal(restricted.allowed, false, `${name} allowlist must not grant other apps`)
    const opened = evaluatePolicy({}, app, { action: 'open', text: name })
    assert.equal(opened.allowed, true, `${name} open target must not throw`)
  }
  const protoReadonly = evaluatePolicy(
    { appPolicies: { ['__proto__']: 'readonly' } },
    { exe: '__proto__.exe', title: 'Proto', process: 'ProtoApp' },
    { action: 'type', text: 'x' },
  )
  assert.equal(protoReadonly.allowed, false)
  assert.equal(protoReadonly.code, 'APP_READONLY')
})

test('pressShortcut refuses to dispatch when the page key guard cannot be installed or verified', async () => {
  // A page that blocks addEventListener makes shortcutGuardExpression fall into
  // its catch branch, which has no guardId. No key may be dispatched.
  const doc = {
    activeElement: null, body: {}, documentElement: {}, title: 'Test',
    getElementById() { return null }, querySelector() { return null }, querySelectorAll() { return [] },
  }
  const blockedWindow = {
    addEventListener() { throw Error('listener registration blocked') },
    removeEventListener() {},
  }
  const installBrowser = Object.create(BrowserCDP.prototype)
  installBrowser.rawEvaluate = async (expr) => new Function(
    'window', 'document', 'setTimeout', 'clearTimeout',
    `return ${expr}`,
  )(blockedWindow, doc, setTimeout, clearTimeout)
  let installDispatches = 0
  installBrowser.cdp = async () => { installDispatches++; return {} }
  await assert.rejects(
    () => installBrowser.pressShortcut('a'),
    (e) => e?.code === 'SENSITIVE_FIELD_REFUSED' && /could not install the page key guard/.test(e.message),
  )
  assert.equal(installDispatches, 0, 'no key event may be sent without an installed page guard')

  // After dispatch, a missing/non-object guard status cannot prove the key was
  // safe; the failure must be marked ambiguous so the OS lane is not used.
  const statusBrowser = Object.create(BrowserCDP.prototype)
  let statusDispatches = 0
  let evals = 0
  statusBrowser.rawEvaluate = async (expr) => {
    evals++
    if (expr.includes('window.addEventListener')) {
      const m = /const id = "([^"]+)"/.exec(expr)
      return { sensitive: false, guardId: m ? m[1] : null }
    }
    return null
  }
  statusBrowser.cdp = async () => { statusDispatches++; return {} }
  await assert.rejects(
    () => statusBrowser.pressShortcut('a'),
    (e) => e?.ambiguousInput === true && /Could not verify the page key guard/.test(e.message),
  )
  assert.equal(evals, 2)
  assert.equal(statusDispatches, 2, 'keyDown and keyUp were already dispatched before status failed')
})

test('borrow-mode OS typing records the final rechecked focus in lastInput', async () => {
  const typed = []
  const borrows = []
  const oldField = { name: 'Old field', role: 'edit', rect: [10, 10, 100, 20] }
  const newField = { name: 'New field', role: 'edit', rect: [1000, 500, 200, 40] }
  let probes = 0
  const driver = {
    async foreground() { return { hwnd: '7', title: 'Chat' } },
    async focus() {
      probes++
      const field = probes === 1 ? oldField : newField
      return { hwnd: probes === 1 ? '1' : '7', field: { ...field, rect: [...field.rect] } }
    },
    async borrowBegin(target) { borrows.push(['begin', target]); return { ok: true } },
    async borrowEnd() { borrows.push(['end']) },
    async type(chunk) { typed.push(chunk) },
    async activity() { return { cursor: { x: 1, y: 1 }, idle: 1 } },
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const dir = mkdtempSync(join(tmpdir(), 'opensky-borrow-note-'))
  try {
    const engine = new Engine({ driver, guard, dataDir: dir, mode: 'borrow', overlay: () => true })
    await engine.perform({ action: 'type', text: 'hello' }, () => {}, { targetHwnd: '7' })
    assert.equal(typed.join(''), 'hello')
    assert.deepEqual(borrows, [['begin', '7'], ['end']])
    assert.equal(guard.focusBefore?.hwnd, '7')
    assert.equal(guard.focusBefore?.field?.name, 'New field')
    assert.equal(guard.lastInput?.name, 'New field')
    assert.equal(guard.lastInput?.window, '7')
    // New field center (1100,520) on the 2000x1000 grid -> (550,520).
    assert.deepEqual([guard.lastInput?.x, guard.lastInput?.y], [550, 520])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('OS typing does not fall back to the pre-borrow field when final focus has no field', async () => {
  const recorded = []
  const guard = {
    focusBefore: null,
    observation: null,
    sanitizeFocus: (focus) => focus,
    assertSensitiveInput() {},
    async recheckBeforeInput() { guard.focusBefore = { hwnd: '7', field: null } },
    async ownInput() {},
    async stays() {},
    toStep(x, y) { return { x, y } },
    noteLastInput(entry) { recorded.push(entry) },
  }
  const driver = {
    async focus() {
      return { hwnd: '7', field: { name: 'Old field', role: 'edit', rect: [10, 10, 100, 20] } }
    },
    async foreground() { return { hwnd: '7', title: 'Chat' } },
    async type() {},
    async borrowBegin() { return { ok: true } },
    async borrowEnd() {},
  }
  const dir = mkdtempSync(join(tmpdir(), 'opensky-borrow-null-field-'))
  try {
    const engine = new Engine({ driver, guard, dataDir: dir, mode: 'borrow', overlay: () => true })
    await engine.perform({ action: 'type', text: 'hi' }, () => {}, { targetHwnd: '7' })
    assert.equal(recorded.length, 1)
    assert.equal(recorded[0].name, 'focused input')
    assert.equal(recorded[0].window, '7')
    assert.equal(recorded[0].x, undefined, 'old field coordinates must not be reused')
    assert.equal(recorded[0].y, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('win-host RPC loop splices large base64 jpeg fields after JSON serialization', () => {
  const src = hostSource()
  const loop = src.slice(src.lastIndexOf('while ($true) {'))
  assert.match(loop, /if \(\$null -ne \$res -and \$res\.PSObject\.Properties\['jpeg'\]\) \{/)
  assert.match(loop, /if \(\$jv -is \[string\] -and \$jv\.Length -gt 2048\) \{\s*\$jpeg = \$jv\s*\$res\.jpeg = '__OSK_JPEG__'/)
  assert.match(loop, /finally \{\s*if \(\$null -ne \$jpeg\) \{ \$res\.jpeg = \$jpeg \}/)
  assert.match(loop, /if \(\$null -ne \$jpeg\) \{ \$serialized = \$serialized\.Replace\('__OSK_JPEG__', \$jpeg\) \}/)
  assert.match(loop, /\[Console\]::Out\.WriteLine\(\$serialized\)/)
  assert.doesNotMatch(loop, /\[Console\]::Out\.WriteLine\(\(\[pscustomobject\]@\{ id = \$id; ok = \$true; result = \$res \} \| ConvertTo-Json/)
})
