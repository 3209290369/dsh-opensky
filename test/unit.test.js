import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  local as parseLocal, normalizeShortcut, validate, LocalCommands, appName, withoutCommandPrefix,
} from '../commands.js'
import { cost, named, needsHand } from '../cost.js'
import { virtualKeys } from '../driver.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { registerPlugin, stepLabel } from '../index.js'
import { askPanel } from '../ui.js'
import { workflow, isWorkflow, compile } from '../workflows.js'
import { WorkflowRecorder, saveWorkflowDraft } from '../workflows.js'
import {
  evaluatePolicy, normalizeSecurityConfig, isSensitiveControl, safeControlName,
  isSafePasswordKey, matchesApp, appDisplayName, SENSITIVE_FIELD_MESSAGE,
} from '../policy.js'

const BOUNDS = { x: 0, y: 0, width: 1000, height: 1000 }
const inputField = (window = '1') => ({
  name: '输入框', role: 'edit', automationId: 'inputField',
  x: 120, y: 160, w: 220, h: 32, focused: true, target: { window },
})
const INPUT_SELECTOR = { name: '输入框', role: 'edit' }

function mockDriver({ changed = true, now } = {}) {
  const calls = []
  let frameN = 0
  const fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  const items = [
    { name: 'Delete project', role: 'button', x: 100, y: 200, w: 120, h: 40 },
    { name: 'Save', role: 'button', x: 400, y: 200, w: 80, h: 30 },
  ]
  const driver = {
    calls,
    slow: false,
    fg,
    items,
    changed,
    async foreground() { return fg },
    async focus() { return { hwnd: '100', rect: [0, 0, 1000, 1000], field: null } },
    async uia() { return items },
    async captureFrame() {
      frameN++
      return { png: `f${frameN}.png`, left: 0, top: 0, width: 1000, height: 1000, at: now ? now() : performance.now() }
    },
    async jpegFor(p) { return p.replace(/\.png$/, '.jpg') },
    async compare() {
      return driver.changed
        ? { changed: 500, total: 1000, ratio: 0.5, mismatch: false }
        : { changed: 0, total: 1000, ratio: 0, mismatch: false }
    },
    async move(x, y) { calls.push(['move', x, y]) },
    async click(o) { calls.push(['click', o]) },
    async scroll(dy) { calls.push(['scroll', dy]) },
    async press(c, opts) { calls.push(['press', c, opts]) },
    async drag(from, to) { calls.push(['drag', from, to]) },
    async activity() { return { cursor: { ...driver.cursorPos }, idle: driver.idleMs } },
    async activate(h) { calls.push(['activate', h]); return true },
    async crop(png, rect, out) { calls.push(['crop', rect, out]); return { size: '1x1' } },
    async record(o) { calls.push(['record', o]); return { info: '4 frames 100x100' } },
    cursorPos: { x: 10, y: 10 },
    idleMs: 0,
    async type(t) { calls.push(['type', t]) },
    async openProgram(n) { calls.push(['open', n]) },
    async clipboardImage() { calls.push(['clipboard']) },
  }
  return driver
}

function makeEngine({ driver, review = 'matters', approve, dir, now, signal, overlay, observationTtl } = {}) {
  const approvals = []
  const overlays = []
  const guard = new Guard({
    driver,
    bounds: BOUNDS,
    review,
    settle: 0,
    now,
    ...(observationTtl !== undefined ? { observationTtl } : {}),
    approve: async (proposal) => {
      approvals.push(proposal)
      return approve ? approve(proposal) : 'allowed'
    },
  })
  guard.dataDir = dir
  const engine = new Engine({
    driver, guard, dataDir: dir, signal,
    overlay: overlay || ((marks, ms) => { overlays.push({ marks, ms }); return true }),
  })
  return { engine, guard, approvals, overlays }
}

function commandPlugin(t, { decide = () => 'allowed-once' } = {}) {
  const driver = mockDriver()
  const session = {}
  const approvals = []
  const tools = new Map()
  const env = {
    DSH_OPENSKY_DATA: mkdtempSync(join(tmpdir(), 'opensky-command-')),
    DSH_OPENSKY_PREWARM: '0', DSH_OPENSKY_CDP: '0', DSH_OPENSKY_MODE: 'local',
    DSH_OPENSKY_APPROVAL: 'dsh', DSH_OPENSKY_REVIEW: 'matters', DSH_OPENSKY_SETTLE: '0',
  }
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
    process.env[key] = value
  }
  class Driver {
    constructor() { Object.assign(this, driver) }
    async start() {}
    async bounds() { return BOUNDS }
    stop() {}
  }
  registerPlugin({
    tools: { register(def) { tools.set(def.name, def) } },
    systemPrompt: { section() {} },
    effect(fn) { t.after(fn()) },
    get(key) {
      if (key === 'approval') return { async request(p) { approvals.push(p.callId); return decide(p) } }
    },
  }, { Driver, overlay: () => true })
  let id = 0
  const run = (command, owner = session) => tools.get('opensky_command').execute({ command }, {
    name: 'opensky_command', callId: String(++id), agent: { session: owner }, signal: new AbortController().signal,
  })
  const runWithoutAgent = (command) => tools.get('opensky_command').execute({ command }, {
    name: 'opensky_command', callId: `noagent-${++id}`, signal: new AbortController().signal,
  })
  return { run, runWithoutAgent, driver, approvals }
}

test('command plugin: numbers survive separate calls with fresh approval and window checks', async t => {
  const { run, driver, approvals } = commandPlugin(t)
  assert.match((await run('show numbers')).result, /2\. Save/)
  assert.equal((await run('click 2')).result, 'Clicked 2')
  assert.deepEqual(approvals, ['2'])
  await assert.rejects(run('click 2'), /expired/)
  await run('显示编号')
  driver.fg.hwnd = '999'
  await assert.rejects(run('点击 2'), /screen changed/i)
  await run('show numbers')
  await assert.rejects(run('click 1', {}), /expired/)
  assert.equal(driver.calls.filter(([action]) => action === 'click').length, 1)
})

test('command plugin: queued follow-ups respect session and preserve literal input', async t => {
  const { run, driver } = commandPlugin(t)
  const results = await Promise.all([run('scroll up'), run('再滚动一点'), run('a little more')])
  assert.ok(results.every(result => result.matched))
  assert.equal((await run('a little more', {})).matched, false)
  assert.deepEqual(driver.calls.filter(([action]) => action === 'scroll').map(c => c[1]), [-600, -200, -200])
  await run('type ABC  \r\n')
  assert.deepEqual(driver.calls.find(([action]) => action === 'type'), ['type', 'ABC  \r\n'])
  assert.equal((await run('再滚动一点')).matched, false)
})

test('command plugin: a denied numbered click keeps the numbers map for a retry', async t => {
  let allow = false
  const { run, driver, approvals } = commandPlugin(t, { decide: () => (allow ? 'allowed-once' : 'rejected') })
  await run('show numbers')
  await assert.rejects(run('click 2'), /Action cancelled/)
  assert.equal(driver.calls.some(([action]) => action === 'click'), false)
  allow = true
  assert.equal((await run('click 2')).result, 'Clicked 2')
  assert.deepEqual(approvals, ['2', '3'])
  assert.equal(driver.calls.filter(([action]) => action === 'click').length, 1)
})

test('command plugin: an unknown number keeps the numbers map for the next click', async t => {
  const { run } = commandPlugin(t)
  await run('show numbers')
  await assert.rejects(run('click 9'), /No control has that number/)
  assert.equal((await run('click 2')).result, 'Clicked 2')
})

test('command plugin: a click that failed after reaching the driver drops the numbers map', async t => {
  const { run, driver } = commandPlugin(t)
  const click = driver.click
  let failAfterClick = true
  driver.click = async (o) => {
    await click(o)
    if (failAfterClick) { failAfterClick = false; throw Error('input failed after dispatch') }
  }
  await run('show numbers')
  await assert.rejects(run('click 2'), /input failed after dispatch/)
  assert.equal(driver.calls.filter(([action]) => action === 'click').length, 1)
  await assert.rejects(run('click 2'), /expired/)
  assert.equal(driver.calls.filter(([action]) => action === 'click').length, 1)
})

test('command plugin: each session keeps its own pending numbers and follow-up', async t => {
  const { run, approvals } = commandPlugin(t)
  const other = {}
  await run('show numbers')
  assert.equal((await run('scroll up', other)).matched, true)
  await run('show numbers', other)
  assert.equal((await run('click 2')).result, 'Clicked 2')
  assert.equal((await run('click 2', other)).result, 'Clicked 2')
  assert.deepEqual(approvals, ['4', '5'])
})

test('command plugin: calls without an agent identity do not retain pending state', async t => {
  const { runWithoutAgent } = commandPlugin(t)
  assert.match((await runWithoutAgent('show numbers')).result, /2\. Save/)
  await assert.rejects(runWithoutAgent('click 2'), /expired/)
})

test('open approval label truncates long paths', () => {
  const long = 'C:\\Users\\demo\\' + 'a'.repeat(120) + '.txt'
  assert.equal(stepLabel({ action: 'open', text: long, effect: 'none' }), `打开「${long.slice(0, 40)}」`)
  assert.equal(stepLabel({ action: 'open', text: 'notepad', effect: 'none' }), '打开 「notepad」')
})

// ---- commands ----
test('local commands parse like Opensky', () => {
  assert.deepEqual(parseLocal('scroll down'), { action: 'scroll', dy: 600 })
  assert.deepEqual(parseLocal('scroll up a little more'), { action: 'scroll', dy: -200 })
  assert.deepEqual(parseLocal('scroll down 300'), { action: 'scroll', dy: 300 })
  assert.deepEqual(parseLocal('open chrome'), { action: 'open', text: 'chrome' })
  assert.deepEqual(parseLocal('open my downloads folder'), { action: 'open', text: 'downloads' })
  assert.deepEqual(parseLocal('type Hello world'), { action: 'type', text: 'Hello world' })
  assert.deepEqual(parseLocal('press Ctrl + A'), { action: 'press', text: 'ctrl+a' })
  assert.deepEqual(parseLocal('press primary+.'), { action: 'press', text: 'primary+.' })
  assert.deepEqual(parseLocal('click'), { action: 'click' })
  assert.deepEqual(parseLocal('record 3'), { action: 'record', seconds: 3 })
  assert.deepEqual(parseLocal('打开Chrome'), { action: 'open', text: 'chrome' })
  assert.deepEqual(parseLocal('按下左键'), { action: 'press', text: 'left' })
  assert.equal(parseLocal('make me a sandwich'), undefined)
  assert.equal(appName('Google Chrome'), 'chrome')
  assert.equal(withoutCommandPrefix('please open calculator'), 'open calculator')
})

test('shortcut normalisation', () => {
  assert.equal(normalizeShortcut('Ctrl + Shift + T'), 'ctrl+shift+t')
  assert.equal(normalizeShortcut('Command + Option + Esc'), 'primary+alt+escape')
  assert.equal(normalizeShortcut('WIN + r'), 'meta+r')
  assert.equal(normalizeShortcut('Alt + F4'), 'alt+f4')
  assert.equal(normalizeShortcut('win + e'), 'meta+e')
  assert.equal(normalizeShortcut('Ctrl + Ins'), 'ctrl+insert')
  assert.equal(normalizeShortcut('PrtScn'), 'printscreen')
  // Keys advertised in the resident app shortcut cards must normalize to valid chords.
  assert.equal(normalizeShortcut('Ctrl + Plus'), 'ctrl+=')
  assert.equal(normalizeShortcut('Ctrl + Shift + >'), 'ctrl+shift+.')
  assert.equal(normalizeShortcut('Ctrl + Shift + <'), 'ctrl+shift+,')
  // Plain symbols need Shift on a US keyboard; Ctrl+> must not drop Shift.
  assert.equal(normalizeShortcut('>'), 'shift+.')
  assert.equal(normalizeShortcut('<'), 'shift+,')
  assert.equal(normalizeShortcut('Ctrl + >'), 'ctrl+shift+.')
  assert.equal(normalizeShortcut('Ctrl++'), 'ctrl+=')
  assert.equal(normalizeShortcut('Shift + Shift++'), 'shift+=')
  assert.equal(normalizeShortcut('greater than'), 'shift+.')
  assert.equal(normalizeShortcut('less than'), 'shift+,')
  assert.equal(normalizeShortcut('Ctrl + `'), 'ctrl+`')
  assert.equal(normalizeShortcut('Ctrl + /'), 'ctrl+/')
  assert.equal(normalizeShortcut('Ctrl + Minus'), 'ctrl+-')
  assert.doesNotThrow(() => validate([{ action: 'press', text: 'Ctrl + Plus', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'press', text: 'Ctrl + Shift + >', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'press', text: 'Ctrl + Shift + <', effect: 'none' }]))
  assert.deepEqual(virtualKeys('ctrl+shift+.'), [0x11, 0x10, 0xbe])
  assert.deepEqual(virtualKeys('ctrl+shift+,'), [0x11, 0x10, 0xbc])
  // F1–F24, navigation and editing keys are valid chords
  for (const chord of ['f1', 'f5', 'f12', 'f24', 'alt+f4', 'ctrl+shift+escape', 'ctrl+s', 'enter', 'escape', 'insert', 'printscreen', 'capslock', 'ctrl+alt+delete', 'meta+r', 'shift+tab'])
    assert.doesNotThrow(() => validate([{ action: 'press', text: chord, effect: 'none' }]), chord)
  assert.deepEqual(virtualKeys('alt+f4'), [0x12, 0x73])
  assert.deepEqual(virtualKeys('f5'), [0x74])
  // invalid chords carry the offending value in the error
  assert.throws(() => validate([{ action: 'press', text: 'hyper+k', effect: 'none' }]), /Unsupported shortcut: "hyper\+k"/)
  assert.throws(() => validate([{ action: 'press', text: 'ctrl+', effect: 'none' }]), /Unsupported shortcut: "ctrl\+"/)
})

test('validate mirrors Opensky batch rules', () => {
  assert.throws(() => validate([]), /1–8/)
  assert.throws(() => validate(Array(9).fill({ action: 'click', effect: 'none', x: 1, y: 1 })), /1–8/)
  assert.throws(() => validate([{ action: 'click', effect: 'none', x: 1001, y: 0 }]), /position/)
  assert.throws(() => validate([{ action: 'box', effect: 'none', x: 900, y: 0, w: 200, h: 10 }]), /region/)
  assert.throws(() => validate([{ action: 'open', effect: 'none', text: 'unknownapp' }]), /Unsupported app/)
  assert.throws(() => validate([{ action: 'press', effect: 'none', text: 'ctrl+bogus' }]), /shortcut/)
  assert.throws(() => validate([{ action: 'click', effect: 'maybe' }]), /effect/)
  assert.throws(() => validate([{ action: 'click', effect: 'none', text: 'x'.repeat(5001) }]), /text/)
  assert.throws(() => validate([{ action: 'drag', effect: 'none', w: 100, h: 100 }]), /drag/)
  assert.doesNotThrow(() => validate([{ action: 'drag', effect: 'none', x: 100, y: 100, w: 300, h: 300 }]))
  const ok = validate([{ action: 'open', effect: 'none', text: 'Google Chrome' }, { action: 'press', effect: 'none', text: 'Ctrl + T' }])
  assert.equal(ok[0].text, 'chrome')
  assert.equal(ok[1].text, 'ctrl+t')
})

// ---- cost ----
test('cost classifies sensitive controls and keeps safe ones quiet', () => {
  assert.equal(named('Delete project'), 'delete')
  assert.equal(named('Pay now'), 'pay')
  assert.equal(named('发送'), 'send')
  assert.equal(named('Bookmarks'), null)
  assert.equal(named('Orders'), null)
  assert.equal(cost({ action: 'click', effect: 'none' }, { item: { name: 'Delete project' } }), 'delete')
  assert.equal(cost({ action: 'click', effect: 'none' }, { item: { name: 'Order history delete' } }), 'delete', 'harmless prefix must not hide an expensive action word')
  assert.equal(cost({ action: 'click', effect: 'none' }, { item: { name: 'Orders' } }), null)
  assert.equal(cost({ action: 'click', effect: 'none' }, { item: { name: 'Move up' } }), null)
  assert.equal(cost({ action: 'click', effect: 'none' }, { item: { name: 'Save' } }), null)
  assert.equal(cost({ action: 'click', effect: 'pay' }, { item: { name: 'Save' } }), 'pay')
  assert.equal(cost({ action: 'click', effect: 'none' }, {}), 'unknown')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'enter' }, { app: { id: 'windowsterminal.exe' } }), 'run')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'enter' }, { app: { id: 'wechat.exe' } }), 'send')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'ctrl+shift+delete' }, { app: { id: 'chrome.exe' } }), 'delete')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'ctrl+a' }, { app: { id: 'notepad.exe' } }), null)
  assert.equal(cost({ action: 'press', effect: 'none', text: 'enter' }, { app: { id: 'notepad.exe' } }), null)
  assert.equal(cost({ action: 'press', text: 'enter' }, { app: { id: 'notepad.exe' } }), 'unknown')
  assert.equal(cost({ action: 'type', effect: 'none', text: 'hello world' }, { app: { id: 'notepad.exe' } }), null)
  assert.equal(cost({ action: 'type', effect: 'none', text: 'del x\n' }, { app: { id: 'pwsh.exe' } }), 'run')
  assert.equal(cost({ action: 'record', effect: 'none', seconds: 3 }, {}), 'record')
  assert.equal(needsHand({ action: 'click' }, 'run', {}), true)
  assert.equal(needsHand({ action: 'click' }, 'send', { name: 'Send' }), false)
})

test('virtual key chords', () => {
  assert.deepEqual(virtualKeys('primary+a'), [0x11, 0x41])
  assert.deepEqual(virtualKeys('ctrl+shift+tab'), [0x11, 0x10, 0x09])
  assert.deepEqual(virtualKeys('pagedown'), [0x22])
  assert.throws(() => virtualKeys('ctrl+notakey'), /Unsupported shortcut/)
})

// ---- engine + guard ----
test('safe click runs without approval and reports the screen change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir })
  const out = await engine.runSteps([{ action: 'click', effect: 'none', x: 400, y: 200 }])
  assert.equal(approvals.length, 0, 'Save click must not ask')
  assert.deepEqual(driver.calls.at(-1), ['click', { x: 440, y: 215, button: 'left', count: 1 }], 'cached UIA list from guard.before snaps to the control centre')
  assert.equal(out.result, 'Clicked')
  assert.match(out.notes[0], /The screen changed/)
})

test('delete-named control asks first; rejection cancels before any input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir, approve: () => 'denied' })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', effect: 'none', x: 100, y: 200 }]),
    /Action cancelled/,
  )
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].kind, 'delete')
  assert.equal(approvals[0].item.name, 'Delete project')
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 0)
})

test('approval unavailable skips the action', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir, approve: () => 'unavailable' })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', effect: 'pay', x: 400, y: 200 }]),
    /Approval unavailable/,
  )
  assert.equal(driver.calls.length, 0)
})

test('approval refocus failure cancels the action instead of clicking a different window', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const reviewedFg = driver.fg
  driver.activate = async (h) => { driver.calls.push(['activate', h]); return false }
  let liveFg = reviewedFg
  driver.foreground = async () => liveFg
  const { engine } = makeEngine({
    driver,
    dir,
    approve: async () => {
      // The approval panel closed onto another window and focus restoration failed.
      liveFg = { ...reviewedFg, hwnd: '999', title: 'Other Window' }
      return 'allowed'
    },
  })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', effect: 'delete', x: 400, y: 200 }]),
    /active window changed while the approval panel was open/,
  )
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 0, 'no click may reach the unreviewed window')
})

test('declared effect=delete asks even on a safe-looking control', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir })
  await engine.runSteps([{ action: 'click', effect: 'delete', x: 400, y: 200 }])
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].kind, 'delete')
})

test('review=never bypasses only the approval step', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir, review: 'never' })
  await engine.runSteps([{ action: 'click', effect: 'delete', x: 100, y: 200 }])
  assert.equal(approvals.length, 0)
})

test('no visible change mid-batch does not abort the rest of the batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine } = makeEngine({ driver, dir })
  const out = await engine.runSteps([
    { action: 'click', effect: 'none', x: 400, y: 200 },
    { action: 'type', effect: 'none', text: 'abc' },
  ])
  const clicks = driver.calls.filter((c) => c[0] === 'click')
  assert.equal(clicks.length, 1)
  assert.equal(driver.calls.filter((c) => c[0] === 'type').length, 1)
  assert.ok(out.notes.some((n) => /No visible change yet/.test(n)))
  assert.ok(!out.notes.some((n) => /skipped/.test(n)))
})

test('wait honours step.seconds instead of a fixed 400 ms', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir })
  const t0 = performance.now()
  const out = await engine.runSteps([{ action: 'wait', seconds: 0.35, effect: 'none' }])
  const took = performance.now() - t0
  assert.ok(took >= 300, `waited at least 300 ms (got ${Math.round(took)})`)
  assert.match(out.result, /Waited 0\.35s/)
})

test('live fast path (verify:false) runs a batch with no per-step frames or notes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  let frames = 0
  const origCapture = driver.captureFrame
  driver.captureFrame = async () => { frames++; return origCapture() }
  const out = await engine.runSteps([
    { action: 'click', effect: 'none', x: 100, y: 100 },
    { action: 'type', effect: 'none', text: 'hi' },
    { action: 'press', effect: 'none', text: 'enter' },
  ], { verify: false })
  assert.equal(out.notes.length, 0)
  assert.equal(frames, 0, 'no before/after frames when verification is off')
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 1)
  assert.equal(driver.calls.filter((c) => c[0] === 'type').length, 1)
  assert.equal(driver.calls.filter((c) => c[0] === 'press').length, 1)
  assert.match(out.result, /Clicked; Typed 2 characters; Pressed enter/)
})

test('repeating a no-effect action switches strategy, third consecutive failure pauses', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine } = makeEngine({ driver, dir })
  const step = { action: 'click', effect: 'none', x: 400, y: 200 }
  const first = await engine.runSteps([step])
  assert.ok(first.notes.some((n) => /No visible change/.test(n)))
  const second = await engine.runSteps([step])
  assert.ok(second.notes.some((n) => /same action had no visible effect 2 times|SwitchStrategy/.test(n)))
  const third = await engine.runSteps([step])
  assert.ok(third.notes.some((n) => /Paused · No visible progress after 3 consecutive actions/.test(n)))
})

test('local fast path scroll skips review and verification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine, approvals } = makeEngine({ driver, dir })
  const out = await engine.runCommand('scroll down')
  assert.equal(out.matched, true)
  assert.equal(out.result, 'Scrolled down 600')
  assert.deepEqual(driver.calls, [['scroll', 600]])
  assert.equal(approvals.length, 0)
  assert.equal(out.notes.length, 0)
})

test('local follow-up "a little more" within 15s reuses direction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: false, now: () => clock })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'matters', settle: 0, now: () => clock })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const first = await engine.runCommand('scroll down')
  assert.equal(first.result, 'Scrolled down 600')
  clock = 5000
  const more = await engine.runCommand('a little more')
  assert.equal(more.matched, true)
  assert.equal(more.result, 'Scrolled down 200')
  clock = 30000
  const late = await engine.runCommand('a little more')
  assert.equal(late.matched, false)
})

test('unknown text falls through to matched:false', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const { engine } = makeEngine({ driver, dir })
  const out = await engine.runCommand('summarise this page')
  assert.equal(out.matched, false)
  assert.equal(driver.calls.length, 0)
})

test('show numbers and click N require approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir })
  const shown = await engine.runCommand('show numbers')
  assert.equal(shown.matched, true)
  assert.match(shown.result, /1\. Delete project \(button, 160,220\)/)
  assert.match(shown.result, /2\. Save/)
  const clicked = await engine.runCommand('click 2')
  assert.equal(approvals.length, 1, 'numbered click is always reviewed')
  assert.equal(clicked.result, 'Clicked 2')
  assert.deepEqual(driver.calls.at(-1), ['click', { x: 440, y: 215, button: 'left', count: 1 }])
})

test('click N fails closed when the active window changed after show numbers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir })
  await engine.runCommand('show numbers')
  driver.foreground = async () => ({ hwnd: '999', pid: 99, process: 'Notepad', exe: 'notepad.exe', title: 'OTHER WINDOW', rect: [0, 0, 2000, 1000], dpi: 96 })
  const clicksBefore = driver.calls.filter((c) => c[0] === 'click').length
  await assert.rejects(() => engine.runCommand('click 2'), /screen changed/i)
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, clicksBefore, 'no click is sent to the new foreground window')
})

test('number map expires after 20 seconds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'matters', settle: 0, now: () => clock })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await engine.runCommand('show numbers')
  clock = 25000
  await assert.rejects(() => engine.runCommand('click 1'), /expired/)
})

test('numbered click keeps the 20 s numbers TTL instead of a shorter observation TTL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  // The approval panel takes 4 s of the same budget; observation TTL is set to
  // 8 s so the 20 s numbered-control promise still has to outlive it.
  const { engine, guard } = makeEngine({ driver, dir, now: () => clock, observationTtl: 8000, approve: async () => { clock += 4000; return 'allowed' } })
  await engine.runCommand('show numbers')
  clock = 9000
  // Other observation-bound actions still expire at the configured 8 s TTL.
  await assert.rejects(guard.verifyObservation(guard.observation), /expired/)
  // 9 s after "show numbers" (already > 8 s), then 13 s after the panel: both
  // still inside the 20 s numbered-control promise.
  const clicked = await engine.runCommand('click 2')
  assert.equal(clock, 13000)
  assert.equal(clicked.result, 'Clicked 2')
  assert.deepEqual(driver.calls.at(-1), ['click', { x: 440, y: 215, button: 'left', count: 1 }])
})

test('screenshot-id click keeps the 45 s default observation TTL after approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  // Model clicks a "Numbered controls" id: engine.js stamps step.number for
  // the approval label, but the item carries no show-numbers badge number.
  const { engine, approvals } = makeEngine({
    driver, dir, review: 'all', now: () => clock,
    approve: async () => { clock += 45500; return 'allowed' },
  })
  await engine.guard.map({ fresh: true })
  await assert.rejects(
    engine.runSteps([{ action: 'click', id: 1, effect: 'none' }], { verify: false }),
    /observation expired \(45500 ms > 45000 ms TTL\)/,
  )
  assert.equal(clock, 45500)
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].step.number, 1)
  assert.equal(driver.calls.some(([action]) => action === 'click'), false)
})

test('observation TTL defaults to 45 s and clamps explicit values and env overrides', () => {
  const mk = (extra = {}) => new Guard({ driver: mockDriver(), bounds: BOUNDS, review: 'never', settle: 0, ...extra })
  const saved = process.env.DSH_OPENSKY_OBS_TTL_MS
  delete process.env.DSH_OPENSKY_OBS_TTL_MS
  try {
    assert.equal(mk().obsTtl, 45000, 'a 30-40 s slow model round must not outlive the default observation')
    assert.equal(mk({ observationTtl: 12000 }).obsTtl, 12000)
    assert.equal(mk({ observationTtl: 499 }).obsTtl, 45000, 'below 500 ms falls back to the default')
    assert.equal(mk({ observationTtl: 60001 }).obsTtl, 45000, 'above 60 s falls back to the default')
    process.env.DSH_OPENSKY_OBS_TTL_MS = '15000'
    assert.equal(mk().obsTtl, 15000, 'env override applies when no explicit value is set')
    assert.equal(mk({ observationTtl: 9000 }).obsTtl, 9000, 'explicit value wins over the env var')
  } finally {
    if (saved === undefined) delete process.env.DSH_OPENSKY_OBS_TTL_MS
    else process.env.DSH_OPENSKY_OBS_TTL_MS = saved
  }
})

test('absolute-path open approval survives a slow approval panel', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  const { engine, guard, approvals } = makeEngine({
    driver, dir, review: 'never', now: () => clock,
    approve: async () => { clock += 9000; return 'allowed' },
  })
  await guard.map({ fresh: true })
  const step = validate([{ action: 'open', text: 'C:\\Docs\\Example.pdf', effect: 'none' }])[0]
  const out = await engine.runSteps([step], { verify: false })
  assert.equal(clock, 9000)
  assert.equal(approvals.length, 1)
  assert.match(out.result, /^Opened .*Example\.pdf$/)
  assert.deepEqual(driver.calls.find(([action]) => action === 'open'), ['open', 'C:\\Docs\\Example.pdf'])
})

test('workflows save, list, run with input, delete', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir })
  const saved = await engine.runCommand('save workflow note ["type {{name}}"]')
  assert.equal(saved.result, 'Saved note · name')
  const list = await engine.runCommand('list workflows')
  assert.equal(list.result, 'note')
  const ran = await engine.runCommand('run workflow note with Alice')
  assert.equal(ran.result, 'Workflow complete')
  assert.deepEqual(driver.calls.at(-1), ['type', 'Alice'])
  const deleted = await engine.runCommand('delete workflow note')
  assert.equal(deleted.result, 'Deleted note')
  const after = await engine.runCommand('list workflows')
  assert.equal(after.result, 'No saved workflows')
})

test('workflow steps click controls by UIA name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir })
  await engine.runCommand('save workflow saveit ["click Save"]')
  const ran = await engine.runCommand('run workflow saveit')
  assert.equal(ran.result, 'Workflow complete')
  assert.equal(approvals.length, 0, 'Save is not sensitive')
  const click = driver.calls.filter((c) => c[0] === 'click').at(-1)
  assert.equal(click[1].x, 440)
  assert.equal(click[1].y, 215)
  // clicking a delete-named control by name always asks
  await engine.runCommand('save workflow delit ["click Delete project"]')
  const denied = makeEngine({ driver, dir, approve: () => 'denied' })
  const g2 = denied.engine
  await assert.rejects(() => g2.runCommand('run workflow delit'), /Action cancelled/)
  assert.equal(denied.approvals.length, 1)
})

test('workflow text detection', () => {
  assert.equal(isWorkflow('save workflow x ["scroll down"]'), true)
  assert.equal(isWorkflow('run workflow x'), true)
  assert.equal(isWorkflow('list workflows'), true)
  assert.equal(isWorkflow('scroll down'), false)
})

test('wait and label marks do not touch input or ask', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine, approvals } = makeEngine({ driver, dir })
  const out = await engine.runSteps([
    { action: 'label', effect: 'none', x: 10, y: 20, text: 'Look here' },
    { action: 'wait', effect: 'none' },
  ])
  assert.equal(driver.calls.length, 0)
  assert.equal(approvals.length, 0)
  assert.equal(out.marks.length, 1)
  assert.equal(out.marks[0].text, 'Look here')
  assert.equal(out.result, 'label: Look here; Waited')
})

// ---- Opensky parity round 2: overlays, panel hooks, drag/press/record/takeover ----
test('marks spawn the 7s overlay with pixel coordinates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine, overlays } = makeEngine({ driver, dir })
  await engine.runSteps([
    { action: 'label', effect: 'none', x: 500, y: 400, text: 'Look here' },
    { action: 'box', effect: 'none', x: 100, y: 100, w: 200, h: 100 },
  ])
  assert.equal(overlays.length, 2)
  assert.equal(overlays[0].ms, 7000)
  assert.deepEqual(overlays[0].marks[0], { action: 'label', x: 500, y: 400, text: 'Look here' })
  assert.equal(overlays[1].marks.length, 2)
  assert.deepEqual(overlays[1].marks[1], { action: 'box', x: 100, y: 100, w: 200, h: 100 })
})

test('show numbers draws numbered badges overlay for 20 seconds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, overlays } = makeEngine({ driver, dir })
  await engine.runCommand('show numbers')
  assert.equal(overlays.length, 1)
  assert.equal(overlays[0].ms, 20000)
  const m = overlays[0].marks[0]
  assert.equal(m.action, 'numbers')
  assert.deepEqual(m.points[0], { x: 160, y: 220, n: 1 })
  assert.deepEqual(m.points[1], { x: 440, y: 215, n: 2 })
})

test('drag validation, cost and execution', async () => {
  assert.throws(() => validate([{ action: 'drag', effect: 'none', x: 10, y: 20 }]), /drag target/)
  assert.throws(() => validate([{ action: 'drag', effect: 'none', x: 10, y: 20, w: 2000, h: 30 }]), /drag target/)
  validate([{ action: 'drag', effect: 'none', x: 10, y: 20, w: 800, h: 900 }])
  assert.equal(cost({ action: 'drag', effect: 'none' }, {}), 'unknown')
  assert.equal(cost({ action: 'drag', effect: 'none' }, { item: { name: 'Delete file' } }), 'delete')
  assert.equal(cost({ action: 'drag', effect: 'none' }, { item: { name: 'Scrollbar' } }), null)

  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, approvals } = makeEngine({ driver, dir })
  // Starts on the "Save" control → not sensitive.
  const out = await engine.runSteps([{ action: 'drag', effect: 'none', x: 440, y: 215, w: 700, h: 600 }])
  assert.equal(out.result, 'Dragged')
  assert.equal(approvals.length, 0)
  const call = driver.calls.find((c) => c[0] === 'drag')
  assert.deepEqual(call, ['drag', { x: 440, y: 215 }, { x: 700, y: 600 }])
  assert.match(out.notes[0], /The screen changed/)
  // Starting on empty desktop → unknown → asks.
  const second = makeEngine({ driver, dir })
  await second.engine.runSteps([{ action: 'drag', effect: 'none', x: 50, y: 50, w: 200, h: 200 }])
  assert.equal(second.approvals.length, 1)
  assert.equal(second.approvals[0].kind, 'unknown')
})

test('press repeat/hold validated and forwarded', async () => {
  assert.throws(() => validate([{ action: 'press', effect: 'none', text: 'down', repeat: 0 }]), /repeat/)
  assert.throws(() => validate([{ action: 'press', effect: 'none', text: 'down', repeat: 21 }]), /repeat/)
  assert.throws(() => validate([{ action: 'press', effect: 'none', text: 'down', hold: 3000 }]), /hold/)
  assert.throws(() => validate([{ action: 'click', effect: 'none', x: 1, y: 1, repeat: 2 }]), /repeat/)
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir })
  const out = await engine.runSteps([{ action: 'press', effect: 'none', text: 'down', repeat: 3, hold: 120 }])
  assert.match(out.result, /Pressed down ×3/)
  assert.deepEqual(driver.calls.find((c) => c[0] === 'press'), ['press', 'down', { repeat: 3, hold: 120 }])
})

test('record saves an Opensky GIF; copy_region keeps a crop file and clipboard', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: true })
  const { engine, guard } = makeEngine({ driver, dir })
  const rec = await engine.runSteps([{ action: 'record', effect: 'none', seconds: 2 }])
  assert.match(rec.result, /^Saved Opensky-\d+\.gif \(4 frames 100x100\)$/)
  const r = driver.calls.find((c) => c[0] === 'record')
  assert.equal(r[1].seconds, 2)
  assert.match(r[1].out, /Opensky-\d+\.gif$/)

  const cp = await engine.runSteps([{ action: 'copy_region', effect: 'none', x: 100, y: 100, w: 200, h: 200 }])
  assert.equal(cp.result, 'Screenshot copied to clipboard (image only; to check document text use ocr or zoom, not copy_region)')
  assert.ok(driver.calls.find((c) => c[0] === 'clipboard'))
  const cropCall = driver.calls.find((c) => c[0] === 'crop')
  assert.deepEqual(cropCall[1], { x: 100, y: 100, w: 200, h: 200 })
  assert.ok(guard.lastCrop.endsWith('.png'))
})

test('user input after our last action pauses with You took control', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => clock })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const step = { action: 'click', effect: 'none', x: 440, y: 215 }
  await engine.runSteps([step]) // own input recorded at clock 0
  clock = 1000
  driver.idleMs = 200 // the person clicked at clock 800, after our input at 0
  await assert.rejects(() => engine.runSteps([step]), /Paused · You took control/)
  driver.idleMs = 1000 // idle for the whole 1000ms since our input → nobody touched anything
  const ok = await engine.runSteps([step])
  assert.equal(ok.result, 'Clicked')
})

test('Notepad open refreshes the own-input baseline after its internal Ctrl+N press', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => clock })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await engine.runSteps([{ action: 'click', effect: 'none', x: 440, y: 215 }]) // our last input at clock 0
  const base = { hwnd: '400', pid: 40, title: '旧标签 - Notepad', process: 'Notepad', exe: 'C:\\Windows\\System32\\Notepad.exe' }
  let fgNow = { ...base }
  clock = 1000
  driver.idleMs = 1000
  driver.openVerified = async () => ({ ...fgNow })
  driver.foreground = async () => ({ ...fgNow })
  driver.uia = async () => [{ role: 'document', name: '无标题' }, { role: 'text', name: '0 个字符' }]
  driver.invoke = async () => true
  driver.press = async (key) => {
    if (key !== 'ctrl+n') return true
    clock = 1500 // Notepad has restored old tabs, so the helper presses Ctrl+N itself
    driver.idleMs = 0
    fgNow = { ...base, title: '无标题 - Notepad' }
    return true
  }
  const opened = await engine.runSteps([{ action: 'open', text: 'notepad', effect: 'none' }])
  assert.match(opened.result, /Opened Notepad with a fresh blank tab/)
  assert.equal(guard.lastOwnAt, 1500, 'the open step records the helper key press as our own input')
  clock = 2500 // model latency before the next call; the only input was our Ctrl+N at 1500
  driver.idleMs = 1000
  await assert.doesNotReject(() => guard.checkTakeover(), 'our own Ctrl+N must not pause the next call as a takeover')
})

test('pointer moved far from where we left it counts as takeover', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  let clock = 0
  const driver = mockDriver({ changed: true, now: () => clock })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => clock })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const step = { action: 'click', effect: 'none', x: 440, y: 215 }
  await engine.runSteps([step])
  clock = 500
  driver.idleMs = 500 // no new input events, but the pointer is elsewhere
  driver.cursorPos = { x: 400, y: 400 }
  await assert.rejects(() => engine.runSteps([step]), /You took control/)
})
test('fast verification path uses in-memory mark/diffMark instead of PNG frames', async () => {
  const driver = mockDriver()
  let captures = 0
  const origCapture = driver.captureFrame
  driver.captureFrame = async (...a) => { captures++; return origCapture(...a) }
  driver.markScreen = async () => ({ left: 0, top: 0, width: 1000, height: 1000 })
  let diffs = 0
  const results = [{ mismatch: false, changed: 0, total: 1000 }, { mismatch: false, changed: 500, total: 1000 }]
  driver.diffMark = async () => results[Math.min(diffs++, results.length - 1)]
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 500 })
  const before = await guard.before({ action: 'click', x: 100, y: 200, effect: 'none' })
  assert.equal(captures, 0, 'no PNG capture on the fast path')
  assert.ok(before.mark, 'mark was taken before the action')
  assert.equal(before.frame, null)
  const out = await guard.after({ action: 'click', x: 100, y: 200, effect: 'none' }, before, { actedAt: performance.now() })
  assert.equal(out.status, 'changed')
  assert.equal(diffs, 2, 'polls again when the first diff shows no change')
  assert.equal(captures, 0)
})

test('guard.before returns focus metadata and after() compares the focused field region', async () => {
  const driver = mockDriver()
  driver.focus = async () => ({
    hwnd: '100', rect: [0, 0, 1000, 1000],
    field: { id: 'q', name: 'Search', role: 'edit', rect: [100, 200, 300, 40] },
  })
  const seenRects = []
  driver.compare = async (a, b, rect) => {
    seenRects.push(rect)
    return { changed: 0, total: 1000, ratio: 0, mismatch: false }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const step = { action: 'type', text: 'hello', effect: 'none' }
  const light = await guard.before(step, { light: true })
  assert.equal(light.focus?.field?.rect?.[0], 100, 'light preflight exposes focus to the caller')
  const before = await guard.before(step)
  assert.deepEqual(before.focus.field.rect, [100, 200, 300, 40])
  await guard.after(step, before, { actedAt: performance.now() })
  assert.deepEqual(seenRects[0], { x: 90, y: 190, w: 320, h: 60 },
    'pixel verification must target the focused field, not the whole screen')
})

test('batch reflection redacts sensitive control and focus names', () => {
  const driver = mockDriver()
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const controls = guard.controlsFromRaw([
    { name: 'hunter2-secret', role: 'edit', automationId: 'passwordBox', x: 0, y: 0, w: 200, h: 30 },
  ])
  assert.equal(controls.length, 1)
  assert.doesNotMatch(controls[0].name, /hunter2/)
  assert.match(controls[0].name, /input blocked/)
  const focus = guard.focusOf({ field: { name: 'hunter2-secret', role: 'password', id: 'f1' } })
  assert.doesNotMatch(focus.name, /hunter2/)
  assert.equal(focus.id, 'f1')
})

test('fast verification path reports nochange once the settle window ends', async () => {
  const driver = mockDriver()
  driver.captureFrame = async () => { throw Error('PNG capture must not be used') }
  driver.markScreen = async () => ({ left: 0, top: 0, width: 1000, height: 1000 })
  let diffs = 0
  driver.diffMark = async () => { diffs++; return { mismatch: false, changed: 0, total: 1000 } }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 120 })
  const before = { mark: { left: 0, top: 0, width: 1000, height: 1000 }, app: { hwnd: '100' }, frame: null }
  const out = await guard.after({ action: 'click', x: 100, y: 200, effect: 'none' }, before, { actedAt: performance.now() })
  assert.equal(out.status, 'nochange')
  assert.match(out.message, /No visible change/)
  assert.ok(diffs >= 1)
})

test('lone modifier keys and win shortcuts are accepted', () => {
  for (const chord of ['meta', 'win', 'windows', 'win+r', 'meta+r', 'ctrl+l', 'primary+a', 'f1', 'down']) {
    assert.doesNotThrow(() => validate([{ action: 'press', text: chord, effect: 'none' }]), chord)
  }
  assert.deepEqual(virtualKeys('meta'), [0x5b])
  assert.deepEqual(virtualKeys('win+r'), [0x5b, 0x52])
  assert.throws(() => validate([{ action: 'press', text: 'meta+', effect: 'none' }]), /Unsupported shortcut/)
})

test('open requires confirmation before dispatching absolute paths, including shell associations', async () => {
  for (const [text, review, skipReview] of [
    ['C:\\Apps\\Example.exe', 'matters', false],
    ['D:/Apps/Example.com', 'hand', false],
    ['\\\\server\\share\\Example.lnk', 'never', true],
    ['C:\\Docs\\Example.pdf', 'never', false],
  ]) {
    const driver = mockDriver()
    const { engine, approvals } = makeEngine({ driver, review, approve: () => 'denied' })
    const steps = validate([{ action: 'open', text, effect: 'none' }])
    await assert.rejects(engine.runSteps(steps, { verify: false, skipReview }), /Action cancelled/)
    assert.deepEqual(approvals.map(p => [p.kind, p.step.text]), [['run', text]])
    assert.equal(driver.calls.some(([action]) => action === 'open'), false)
  }
  for (const text of ['notepad', 'https://example.org/app.exe']) {
    const step = { action: 'open', text, effect: 'none' }
    assert.equal(cost(step), null)
    assert.equal(evaluatePolicy({}, mockDriver().fg, step).ask, false)
  }
})

test('open accepts 豆包, URLs and absolute paths; invalid text errors name the step', () => {
  const a = validate([{ action: 'open', text: '豆包', effect: 'none' }])
  assert.equal(a[0].text, 'doubao')
  const b = validate([{ action: 'open', text: 'https://www.doubao.com/chat/', effect: 'none' }])
  assert.equal(b[0].text, 'https://www.doubao.com/chat/')
  const c = validate([{ action: 'open', text: 'D:\\豆包\\Doubao\\Doubao.exe', effect: 'none' }])
  assert.equal(c[0].text, 'D:\\豆包\\Doubao\\Doubao.exe')
  assert.throws(() => validate([{ action: 'open', text: 'nope-app', effect: 'none' }]), /Unsupported app: "nope-app"/)
  assert.throws(() => validate([{ action: 'click', x: 1, y: 2, effect: 'none' }, { action: 'type', effect: 'none' }]), /Invalid text at step 2 \(type\)/)
  const num = validate([{ action: 'type', text: 123, effect: 'none' }])
  assert.equal(num[0].text, '123')
  assert.doesNotThrow(() => validate([{ action: 'ocr', effect: 'none' }]))
})

test('click on a UIA control with InvokePattern uses direct invoke instead of the mouse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = [
    { name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: '7' },
    { name: '发送', role: 'text', x: 130, y: 210, w: 40, h: 16 },
  ]
  driver.uia = async () => driver.items
  const invoked = []
  driver.invoke = async (iid) => { invoked.push(iid); driver.calls.push(['invoke', iid]); return true }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'click', text: '发送', effect: 'send' }], { skipReview: true, verify: false })
  assert.deepEqual(invoked, ['7'])
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false, 'no mouse click when invoke succeeds')
  assert.match(out.result, /Invoked "发送"/)
})

test('scroll passes the target x,y point to the driver so the wheel does not hit the wrong pane', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const scrolls = []
  driver.scroll = async (dy, at) => { scrolls.push({ dy, at }) }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 2000, height: 1000 }, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await engine.runSteps([{ action: 'scroll', x: 650, y: 450, dy: -300, effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(scrolls.length, 1)
  assert.equal(scrolls[0].dy, -300)
  assert.deepEqual(scrolls[0].at, { x: 1300, y: 450 })
  // A command without x,y in local mode must also anchor at the captured
  // surface center: otherwise the OS wheel lands on whatever window is under
  // the user's pointer instead of the current target.
  await engine.runSteps([{ action: 'scroll', dy: 600, effect: 'none' }], { skipReview: true, verify: false })
  assert.deepEqual(scrolls[1].at, { x: 1000, y: 500 })
  // Borrow mode activates the target window but leaves the user's pointer
  // elsewhere; anchor an unqualified scroll at the center of the captured
  // window so the wheel cannot scroll whatever app happens to be under the
  // user's cursor. BorrowEnd restores the original pointer afterwards.
  driver.borrowBegin = async () => ({ ok: true })
  driver.borrowEnd = async () => null
  const borrowEngine = new Engine({ driver, guard, dataDir: dir, mode: 'borrow', overlay: () => false })
  await borrowEngine.runSteps([{ action: 'scroll', dy: 600, effect: 'none' }], { skipReview: true, verify: false })
  assert.deepEqual(scrolls[2].at, { x: 1000, y: 500 })
})

test('raw x,y click uses hitInvokable when a button has an inner text child', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = [
    { name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: '11' },
    { name: '发送', role: 'text', x: 130, y: 210, w: 40, h: 16 },
  ]
  driver.uia = async () => driver.items
  const invoked = []
  driver.invoke = async (iid) => { invoked.push(iid); return true }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await guard.refreshItems()
  const out = await engine.runSteps([{ action: 'click', x: 160, y: 220, effect: 'none' }], { skipReview: true, verify: false })
  assert.deepEqual(invoked, ['11'], 'invoked the button, not the smaller text child')
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false)
  assert.match(out.result, /Invoked "发送"/)
})

test('InvokePattern failure falls back to a normal mouse click at the control centre', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = [{ name: '确定', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: '9' }]
  driver.uia = async () => driver.items
  driver.invoke = async () => false
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'click', text: '确定', effect: 'none' }], { skipReview: true, verify: false })
  const click = driver.calls.find((c) => c[0] === 'click')
  assert.ok(click, 'fell back to driver.click')
  assert.equal(click[1].x, 160)
  assert.equal(click[1].y, 220)
  assert.match(out.result, /Clicked 确定/)
})

test('stale InvokePattern handle falls back to a normal mouse click', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = [{ name: '确定', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'stale9' }]
  driver.uia = async () => driver.items
  driver.invoke = async () => { throw Error('That control handle is stale.') }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'click', text: '确定', effect: 'none' }], { skipReview: true, verify: false })
  const click = driver.calls.find((c) => c[0] === 'click')
  assert.ok(click, 'stale InvokePattern handle fell back to driver.click')
  assert.equal(click[1].x, 160)
  assert.equal(click[1].y, 220)
  assert.match(out.result, /Clicked 确定/)
})

test('.NET unsupported InvokePattern error falls back to a normal mouse click', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = [{ name: '确定', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'nopat9' }]
  driver.uia = async () => driver.items
  driver.invoke = async () => { throw Error('Element does not support the requested pattern.') }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'click', text: '确定', effect: 'none' }], { skipReview: true, verify: false })
  const click = driver.calls.find((c) => c[0] === 'click')
  assert.ok(click, 'missing InvokePattern fell back to driver.click')
  assert.equal(click[1].x, 160)
  assert.equal(click[1].y, 220)
  assert.match(out.result, /Clicked 确定/)
})

test('ambiguous InvokePattern timeout does not fall back to a second mouse click', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = [{ name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'timeout9' }]
  driver.uia = async () => driver.items
  driver.invoke = async () => { throw Error('timed out: invoke') }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', text: '发送', effect: 'none' }], { skipReview: true, verify: false }),
    /timed out: invoke/,
  )
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false, 'ambiguous timeout must not click twice')
})

test('UIA control tree is reused across rounds until invalidated or expired', async () => {
  let clock = 0
  const driver = mockDriver({ now: () => clock })
  let uiaCalls = 0
  driver.uia = async () => { uiaCalls++; return driver.items }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => clock })
  const first = await guard.refreshItems()
  assert.equal(uiaCalls, 1)
  clock = 1500
  const second = await guard.refreshItems()
  assert.equal(uiaCalls, 1, 'cached tree reused within TREE_TTL')
  assert.equal(second.itemsAt, first.itemsAt)
  guard.observation = null // what Engine does after click/press/open
  await guard.refreshItems()
  assert.equal(uiaCalls, 2, 'invalidated observation forces a fresh scan')
  clock = 9000
  await guard.refreshItems()
  assert.equal(uiaCalls, 3, 'expired tree is rescanned')
  // Both old and new foreground window ids missing: must not treat
  // String(undefined) === String(undefined) as the same window.
  const realHwnd = driver.fg.hwnd
  driver.fg.hwnd = null
  await guard.refreshItems()
  const beforeMissing = uiaCalls
  clock += 100
  await guard.refreshItems()
  assert.equal(uiaCalls, beforeMissing + 1, 'tree must not be reused without positive window ids')
  driver.fg.hwnd = realHwnd
})

test('cached UIA coordinates are rescanned when the window moves or the captured surface changes', async () => {
  let clock = 0
  const driver = mockDriver({ now: () => clock })
  let uiaCalls = 0
  driver.uia = async () => { uiaCalls++; return driver.items }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => clock })
  const first = await guard.refreshItems()
  assert.equal(uiaCalls, 1)
  assert.equal(first.items[0].x, 160)
  // Same hwnd/title, 1.5s later, but the window was moved/resized and the live
  // capture surface now follows the smaller window.
  driver.fg.rect = [100, 0, 800, 600]
  guard.bounds = { x: 100, y: 0, width: 800, height: 600 }
  guard.setSurface({ x: 100, y: 0, width: 800, height: 600 })
  clock = 1500
  const second = await guard.refreshItems({ newObservation: true })
  assert.equal(uiaCalls, 2, 'geometry change must not reuse stale grid coordinates')
  assert.notEqual(second.id, first.id)
  assert.equal(second.items[0].x, 75)
})

test('guard.reset clears the cached frame so a new task cannot reuse the old screenshot', () => {
  const driver = mockDriver()
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.lastFrame = { png: 'old.png', left: 0, top: 0, width: 1000, height: 1000, at: 0 }
  guard.observation = { id: 'obs_old' }
  guard.reset()
  assert.equal(guard.lastFrame, null)
  assert.equal(guard.observation, null)
})

test('OCR text fallback: OCR lines become clickable by text and by x,y', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = []
  driver.ocr = async () => ({ lines: [{ text: '确定', x: 400, y: 450, w: 80, h: 40 }] })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'click', text: '确定', effect: 'none' }], { skipReview: true, verify: false })
  const click = driver.calls.find((c) => c[0] === 'click')
  assert.ok(click, 'clicked the OCR text location')
  assert.equal(click[1].x, 440)
  assert.equal(click[1].y, 470)
  assert.equal(driver.calls.some((c) => c[0] === 'invoke'), false)
  assert.match(out.result, /Clicked 确定/)
})

test('OCR label fallback refuses to click when the observation window is unknown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.items = []
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  guard.map = async () => {
    guard.observation = { id: 'obs_x', at: performance.now(), items: [] } // no window id
    return guard.observation
  }
  guard.refreshItems = async () => {}
  guard.refreshOcr = async () => {
    guard.ocr = { at: performance.now(), window: '200', title: 'app', lines: [{ name: '确定', role: 'ocr-text', x: 500, y: 500, w: 50, h: 20 }] }
    return guard.ocr
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await assert.rejects(
    engine.runSteps([{ action: 'click', text: '确定', effect: 'none' }], { skipReview: true, verify: false }),
    /No control named/,
  )
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false, 'must not click coordinates from an unproven OCR window')
})

test('waitFor validation and click id contract', () => {
  assert.doesNotThrow(() => validate([{ action: 'waitFor', expect: { text: '发送', role: 'button' }, timeoutMs: 3000, effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'waitFor', expect: { change: true }, intervalMs: 150, effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'waitFor', expect: { title: '对话', stable: true }, effect: 'none' }]))
  assert.throws(() => validate([{ action: 'waitFor', effect: 'none' }]), /expect/)
  assert.throws(() => validate([{ action: 'waitFor', expect: {}, effect: 'none' }]), /at least one/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { text: 'x', state: 'bad' }, effect: 'none' }]), /state/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { title: 'x' }, timeoutMs: 50000, effect: 'none' }]), /timeoutMs/)
  assert.doesNotThrow(() => validate([{ action: 'click', id: 3, effect: 'none' }]))
  assert.throws(() => validate([{ action: 'click', id: 0, effect: 'none' }]), /control id/)
  assert.throws(() => validate([{ action: 'press', id: 2, text: 'enter', effect: 'none' }]), /only valid for click/)
})

test('waitFor polls UIA and returns as soon as a control appears', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  let scans = 0
  driver.uia = async () => {
    scans++
    return scans >= 2
      ? [{ name: '完成', role: 'button', x: 100, y: 100, w: 80, h: 30 }]
      : [{ name: '处理中', role: 'text', x: 100, y: 100, w: 80, h: 30 }]
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const t0 = performance.now()
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '完成', role: 'button' }, timeoutMs: 2000, intervalMs: 60, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  const took = performance.now() - t0
  assert.match(out.result, /waitFor satisfied/)
  assert.ok(took < 1000, `returned as soon as the control appeared (${Math.round(took)} ms)`)
  assert.equal(out.notes.length, 0)
  assert.equal(driver.calls.some((c) => ['click', 'press', 'type'].includes(c[0])), false)
})

test('waitFor accepts an OCR hit for a role-filtered expectation when ocr:true', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  driver.ocr = async () => ({ lines: [{ text: '完成', x: 100, y: 100, w: 80, h: 30 }] })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '完成', role: 'button', ocr: true }, timeoutMs: 800, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor satisfied/)
  assert.equal(out.notes.length, 0)
})

test('waitFor timeout skips the remaining actions in the batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const t0 = performance.now()
  const out = await engine.runSteps([
    { action: 'waitFor', expect: { text: '永远不会出现' }, timeoutMs: 120, intervalMs: 50, effect: 'none' },
    { action: 'press', text: 'enter', effect: 'send' },
  ], { skipReview: true, verify: false })
  assert.ok(performance.now() - t0 >= 100)
  assert.match(out.result, /waitFor timed out/)
  assert.equal(out.interrupted, 'wait-timeout')
  assert.ok(out.notes.some((n) => /remaining actions were skipped/.test(n)))
  assert.equal(driver.calls.some((c) => c[0] === 'press'), false)
})

test('waitFor change uses mark/diffMark and returns when the screen changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  let diffs = 0
  driver.markScreen = async () => ({ left: 0, top: 0, width: 1000, height: 1000 })
  driver.diffMark = async () => {
    diffs++
    return diffs >= 2 ? { changed: 80, total: 1000, ratio: 0.08, mismatch: false } : { changed: 0, total: 1000, ratio: 0, mismatch: false }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([
    { action: 'waitFor', expect: { change: true }, x: 100, y: 100, w: 400, h: 300, timeoutMs: 1500, intervalMs: 50, effect: 'none' },
  ], { skipReview: true, verify: false })
  assert.ok(diffs >= 2)
  assert.match(out.result, /waitFor satisfied.*screen changed/)
})

test('waitFor change ignores a partial region missing y instead of passing NaN to diffMark', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const regions = []
  driver.markScreen = async () => ({ left: 0, top: 0, width: 1000, height: 1000 })
  driver.diffMark = async (region) => {
    regions.push(region)
    return { changed: 80, total: 1000, ratio: 0.08, mismatch: false }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([
    { action: 'waitFor', expect: { change: true }, x: 100, w: 400, h: 300, timeoutMs: 800, intervalMs: 50, effect: 'none' },
  ], { skipReview: true, verify: false })
  assert.ok(regions.length >= 1)
  assert.equal(regions[0], undefined, 'partial coordinates must fall back to full-screen diff')
  assert.match(out.result, /waitFor satisfied.*screen changed/)
})

test('numbered snapshot click-by-id invokes the exact item and old ids fail closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const invoked = []
  driver.invoke = async (iid) => { invoked.push(iid); return true }
  const fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const obs = guard.adoptSnapshot([
    { id: 7, name: '发送', role: 'button', focused: false, x: 100, y: 200, w: 120, h: 40, invoke: true, iid: '11' },
  ], fg)
  assert.equal(obs.items[0].id, 7)
  assert.equal(obs.items[0].x, 160)
  assert.equal(obs.items[0].y, 220)
  const out = await engine.runSteps([{ action: 'click', id: 7, effect: 'none' }], { skipReview: true, verify: false })
  assert.deepEqual(invoked, ['11'])
  assert.match(out.result, /Clicked 7 \(invoked "发送"\)/)
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', id: 7, effect: 'none' }], { skipReview: true, verify: false }),
    /Numbered observation is stale/,
  )
})

test('numbered observation click id rejects unknown ids without executing input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  guard.adoptSnapshot([
    { id: 1, name: '保存', role: 'button', x: 100, y: 200, w: 80, h: 30 },
  ], { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', id: 9, effect: 'none' }], { skipReview: true, verify: false }),
    /Unknown control id 9/,
  )
  assert.equal(driver.calls.some((c) => ['click', 'invoke'].includes(c[0])), false)
})

// ---- batch failure detection + reflection loop ----
function reflectDriver({ changed = true } = {}) {
  const driver = mockDriver({ changed })
  driver.markScreen = async () => ({ left: 0, top: 0, width: 1000, height: 1000 })
  driver.diffMark = async (rect) => driver.diff || (
    changed
      ? { changed: 500, total: 1000, ratio: 0.5, mismatch: false, rect: rect || null }
      : { changed: 0, total: 1000, ratio: 0, mismatch: false, rect: rect || null }
  )
  return driver
}

test('batch reflection reports Changed with before/after observation ids', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const out = await engine.runSteps([{ action: 'click', effect: 'none', x: 400, y: 200 }], { verify: false, reflect: true })
  assert.equal(out.reflection.classification, 'Changed')
  assert.match(out.reflection.beforeObsId, /^reflect_\d+_/)
  assert.match(out.reflection.afterObsId, /^reflect_\d+_/)
  assert.notEqual(out.reflection.beforeObsId, out.reflection.afterObsId)
  assert.equal(out.reflection.evidence.pixel.pixelChanged, true)
  assert.equal(out.reflection.evidence.uia.changed, false)
  assert.match(out.notes[0], /^Changed: The screen changed/)
})

test('batch reflection counts no-change actions: observe, switch strategy, pause', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: false })
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const step = { action: 'click', effect: 'none', x: 400, y: 200 }

  const first = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(first.reflection.classification, 'NoVisibleChange')
  assert.equal(first.reflection.action, 'ObserveAgain')
  assert.equal(first.reflection.sameActionCount, 1)
  assert.match(first.notes.join('\n'), /NoVisibleChange: No visible change/)

  const second = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(second.reflection.classification, 'NoVisibleChange')
  assert.equal(second.reflection.action, 'SwitchStrategy')
  assert.equal(second.reflection.sameActionCount, 2)
  assert.match(second.notes.join('\n'), /same action had no visible effect 2 times/)
  assert.match(second.notes.join('\n'), /do not repeat it/)
  assert.ok(!second.notes.some((n) => /^Paused/.test(n)), 'second miss asks for a strategy switch, not a pause')

  const third = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(third.reflection.classification, 'NoVisibleChange')
  assert.equal(third.reflection.action, 'PauseForHuman')
  assert.equal(third.reflection.pause, true)
  assert.equal(third.reflection.noChangeStreak, 3)
  assert.match(third.notes.join('\n'), /Paused · No visible progress after 3 consecutive actions/)
})

test('batch reflection resets the failure streak after a visible change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: false })
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const step = { action: 'click', effect: 'none', x: 400, y: 200 }
  await engine.runSteps([step], { verify: false, reflect: true })
  await engine.runSteps([step], { verify: false, reflect: true })
  driver.diff = { changed: 500, total: 1000, ratio: 0.5, mismatch: false }
  const progressed = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(progressed.reflection.classification, 'Changed')
  driver.diff = null
  const again = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(again.reflection.sameActionCount, 1, 'same-action counter resets after progress')
  assert.equal(again.reflection.noChangeStreak, 1, 'global failure streak resets after progress')
})

test('batch reflection reset starts a fresh task instead of reusing old same-action counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: false })
  const { engine, guard } = makeEngine({ driver, dir, review: 'never' })
  const step = { action: 'click', effect: 'none', x: 400, y: 200 }
  const firstRun = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(firstRun.reflection.sameActionCount, 1)
  guard.resetReflection()
  const secondRun = await engine.runSteps([step], { verify: false, reflect: true })
  assert.equal(secondRun.reflection.sameActionCount, 1, 'old run attempts must not make a new run switch strategy on its first miss')
  assert.equal(secondRun.reflection.action, 'ObserveAgain')
})

test('batch reflection classifies WindowChanged when the active window changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: false })
  let fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] }
  driver.foreground = async () => fg
  driver.click = async (o) => {
    driver.calls.push(['click', o])
    fg = { hwnd: '200', title: 'New Window', process: 'other.exe', pid: 2, rect: [0, 0, 1000, 1000] }
  }
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const out = await engine.runSteps([{ action: 'click', effect: 'none', x: 400, y: 200 }], { verify: false, reflect: true })
  assert.equal(out.reflection.classification, 'WindowChanged')
  assert.equal(out.reflection.action, 'InspectNewWindow')
  assert.equal(out.reflection.evidence.foreground.changed, true)
  assert.equal(out.reflection.evidence.foreground.afterTitle, 'New Window')
  assert.match(out.notes[0], /^WindowChanged:/)
})

test('batch reflection classifies BlockedByDialog when a dialog appears', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: false })
  let items = [
    { name: 'Save', role: 'button', x: 400, y: 200, w: 80, h: 30 },
  ]
  driver.items = items
  driver.uia = async () => items
  driver.click = async (o) => {
    driver.calls.push(['click', o])
    items = [
      ...items,
      { name: '另存为', role: 'window', x: 200, y: 200, w: 500, h: 300 },
      { name: '保存', role: 'button', x: 300, y: 400, w: 80, h: 30 },
      { name: '取消', role: 'button', x: 400, y: 400, w: 80, h: 30 },
    ]
  }
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const out = await engine.runSteps([{ action: 'click', effect: 'none', x: 400, y: 200 }], { verify: false, reflect: true })
  assert.equal(out.reflection.classification, 'BlockedByDialog')
  assert.equal(out.reflection.action, 'InspectDialog')
  assert.equal(out.reflection.evidence.dialog.appeared, true)
  assert.match(out.notes[0], /^BlockedByDialog:/)
  assert.match(out.notes[0], /Prefer clicking the matching button by exact text/)
  assert.match(out.notes[0], /use the grid coordinates only as a fallback/)
})

test('BlockedByDialog exposes save prompt text and actionable button grid coordinates', () => {
  const before = {
    controls: [{ role: 'tabitem', name: '238×47+156. 已修改。' }],
    fg: { hwnd: '14485526', title: '*238×47+156 - Notepad', process: 'Notepad' },
  }
  const after = {
    controls: [
      { role: 'tabitem', name: '238×47+156. 已修改。' },
      { role: 'window', name: '弹出窗口', x: 110, y: 98, w: 916, h: 1244 },
      { role: 'window', name: '记事本', x: 110, y: 98, w: 916, h: 1244 },
      { role: 'text', name: '记事本', x: 195, y: 563, w: 123, h: 54 },
      { role: 'text', name: '是否要将更改保存到 238×47+156.txt?', x: 195, y: 641, w: 746, h: 75 },
      { role: 'button', name: '保存', x: 109, y: 441, w: 83, h: 33 },
      { role: 'button', name: '不保存', x: 190, y: 441, w: 83, h: 33 },
      { role: 'button', name: '取消', x: 260, y: 441, w: 83, h: 33 },
    ],
    fg: { hwnd: '14485526', title: '*238×47+156 - Notepad', process: 'Notepad' },
  }
  const dialog = Guard.prototype.dialogOf.call({}, before, after)
  assert.equal(dialog.appeared, true)
  assert.equal(dialog.prompt, '是否要将更改保存到 238×47+156.txt?')
  assert.deepEqual(dialog.buttons, [
    { name: '保存', x: 109, y: 441 },
    { name: '不保存', x: 190, y: 441 },
    { name: '取消', x: 260, y: 441 },
  ])
  assert.match(dialog.hint, /Prompt: "是否要将更改保存到 238×47\+156\.txt\?"/)
  assert.match(dialog.hint, /不保存 \(190,441\)/)
  assert.match(dialog.hint, /Prefer clicking the matching button by exact text/)
  assert.match(dialog.hint, /blue numbered id in the fresh screenshot/)
  assert.match(dialog.hint, /use the grid coordinates only as a fallback/)

  // A pre-existing toolbar Save button must not mask the dialog's newly added buttons.
  const withToolbar = { ...before, controls: [...before.controls, { role: 'button', name: '保存', x: 900, y: 20 }] }
  const withToolbarAfter = { controls: [...after.controls, { role: 'button', name: '保存', x: 900, y: 20 }], fg: after.fg }
  const alt = Guard.prototype.dialogOf.call({}, withToolbar, withToolbarAfter)
  assert.equal(alt.appeared, true)
  assert.deepEqual(alt.buttons.map((b) => b.name), ['保存', '不保存', '取消'])
})

test('blind combo click into unseen UI is stopped at execution layer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const out = await engine.runSteps([
    { action: 'click', effect: 'none', x: 400, y: 200 },
    { action: 'click', effect: 'none', x: 100, y: 100 },
  ], { verify: false, reflect: true })
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 1, 'second blind coordinate click is not executed')
  assert.equal(out.reflection.batchStopped, true)
  assert.equal(out.reflection.classification, 'Changed')
  assert.ok(out.notes.some((n) => /Stopped the batch before the next coordinate action/.test(n)))
  assert.ok(out.notes.some((n) => /Remaining 1 action\(s\) were skipped/.test(n)))
})

test('click field then type and enter is still allowed in one reflected batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = reflectDriver({ changed: true })
  const { engine } = makeEngine({ driver, dir, review: 'never' })
  const out = await engine.runSteps([
    { action: 'click', effect: 'none', x: 400, y: 200 },
    { action: 'type', effect: 'none', text: 'hi' },
    { action: 'press', effect: 'none', text: 'enter' },
  ], { verify: false, reflect: true })
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 1)
  assert.equal(driver.calls.filter((c) => c[0] === 'type').length, 1)
  assert.equal(driver.calls.filter((c) => c[0] === 'press').length, 1)
  assert.equal(out.reflection.classification, 'Changed')
})

test('setValue validation and numbered snapshot contract', () => {
  assert.doesNotThrow(() => validate([{ action: 'setValue', id: 2, text: 'hello', effect: 'none' }]))
  assert.doesNotThrow(() => validate([{ action: 'setValue', id: 2, text: '', effect: 'none' }]))
  assert.throws(() => validate([{ action: 'setValue', text: 'hello', effect: 'none' }]), /setValue needs the numbered "id"/)
  assert.throws(() => validate([{ action: 'setValue', id: 2, effect: 'none' }]), /setValue needs a "text" string/)
  assert.throws(() => validate([{ action: 'press', id: 2, text: 'enter', effect: 'none' }]), /only valid for click/)
})

test('borrow mode wraps physical clicks with borrowBegin/borrowEnd using the target window', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const timeline = []
  driver.borrowBegin = async (target) => { timeline.push(['begin', target]); return { ok: true, foreground: '100' } }
  driver.borrowEnd = async () => { timeline.push(['end']); return { flags: 2, restoredCursor: true } }
  driver.click = async (o) => { timeline.push(['click', o]); driver.calls.push(['click', o]) }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, mode: 'borrow' })
  guard.adoptSnapshot([
    { id: 1, name: '输入框', role: 'edit', x: 100, y: 200, w: 200, h: 40 },
  ], { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] })
  const out = await engine.runSteps([{ action: 'click', id: 1, effect: 'none' }], { skipReview: true, verify: false })
  assert.deepEqual(timeline.map((x) => x[0]), ['begin', 'click', 'end'])
  assert.equal(timeline[0][1], '100')
  assert.equal(timeline[1][1].x, 200)
  assert.equal(timeline[1][1].y, 220)
  assert.match(out.result, /Clicked 1/)
})

test('borrow mode refuses to click when the target window cannot be activated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.borrowBegin = async () => ({ ok: false, foreground: '999' })
  driver.borrowEnd = async () => { throw Error('borrowEnd must not be called when begin failed') }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, mode: 'borrow' })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', x: 100, y: 100, effect: 'none' }], { skipReview: true, verify: false }),
    /could not activate the target window/,
  )
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false, 'no input injected into a covering window')
})

test('borrow mode keeps UIA InvokePattern and ValuePattern in the background (no borrow, no cursor)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  let borrows = 0
  const invoked = []
  const sets = []
  driver.borrowBegin = async () => { borrows++; return { ok: true } }
  driver.borrowEnd = async () => ({ flags: 0 })
  driver.invoke = async (iid, opts) => { invoked.push([iid, opts]); return true }
  driver.setValue = async (iid, text, opts) => { sets.push({ iid, text, opts }); return true }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, mode: 'borrow' })
  const fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }

  guard.adoptSnapshot([
    { id: 1, name: '发送', role: 'button', x: 100, y: 200, w: 100, h: 40, invoke: true, iid: 'b1' },
    { id: 2, name: '输入框', role: 'edit', x: 100, y: 300, w: 300, h: 40, settable: true, iid: 'e2' },
    { id: 3, name: '密码', role: 'edit', x: 100, y: 400, w: 300, h: 40, settable: false, sensitive: true, iid: 'p3' },
  ], fg)
  const out1 = await engine.runSteps([{ action: 'click', id: 1, effect: 'send' }], { skipReview: true, verify: false })
  assert.equal(invoked.length, 1)
  assert.equal(invoked[0][0], 'b1')
  assert.equal(invoked[0][1].borrow, true)
  assert.equal(invoked[0][1].targetHwnd, '100')
  assert.match(out1.result, /Clicked 1 \(invoked "发送"\)/)

  guard.adoptSnapshot([
    { id: 2, name: '输入框', role: 'edit', x: 100, y: 300, w: 300, h: 40, settable: true, iid: 'e2' },
    { id: 3, name: '密码', role: 'edit', x: 100, y: 400, w: 300, h: 40, settable: false, sensitive: true, iid: 'p3' },
  ], fg)
  const out2 = await engine.runSteps([{ action: 'setValue', id: 2, text: '你好', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(sets.length, 1)
  assert.deepEqual(sets[0], { iid: 'e2', text: '你好', opts: { borrow: true, targetHwnd: '100' } })
  assert.match(out2.result, /Set value of "输入框" \(background ValuePattern\)/)

  guard.adoptSnapshot([
    { id: 3, name: '密码', role: 'edit', x: 100, y: 400, w: 300, h: 40, settable: false, sensitive: true, iid: 'p3' },
  ], fg)
  await assert.rejects(
    () => engine.runSteps([{ action: 'setValue', id: 3, text: 'secret', effect: 'none' }], { skipReview: true, verify: false }),
    /Refusing to set the password/,
  )
  assert.equal(sets.length, 1, 'sensitive field is never set')
  guard.resolveId = () => ({ id: 9, name: '请输入密码', role: 'custom', settable: true, sensitive: false, iid: 'c9', target: { window: '100' } })
  await assert.rejects(
    () => engine.runSteps([{ action: 'setValue', id: 9, text: 'secret', effect: 'none' }], { skipReview: true, verify: false }),
    /Refusing to set the password/,
  )
  assert.equal(sets.length, 1, 'descriptive sensitive label is refused even without the host sensitive flag')
  assert.equal(borrows, 0, 'background UIA actions never borrow foreground or cursor')
})

test('auto typeMode fills an empty focused UIA field through background ValuePattern', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const sets = []
  driver.setValue = async (iid, text, opts) => { sets.push({ iid, text, opts }); return true }
  driver.focus = async () => ({ hwnd: '100', rect: [0, 0, 1000, 1000], field: { name: '搜索框', role: 'edit', automationId: 'searchBox', editable: true } })
  const { engine, guard } = makeEngine({ driver, dir, review: 'never' })
  engine.typeMode = 'auto'
  guard.adoptSnapshot([
    { id: 1, name: '搜索框', role: 'edit', x: 100, y: 200, w: 300, h: 40, settable: true, valueEmpty: true, focused: true, automationId: 'searchBox', iid: 'e1' },
  ], { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] })
  const out = await engine.runSteps([{ action: 'type', text: 'hello', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(sets.length, 1)
  assert.deepEqual(sets[0], { iid: 'e1', text: 'hello', opts: { borrow: false, targetHwnd: '100' } })
  assert.equal(driver.calls.filter((c) => c[0] === 'type').length, 0, 'keyboard typing is skipped when ValuePattern succeeds')
  assert.match(out.result, /Typed 5 characters \(background ValuePattern into "搜索框"\)/)
  assert.equal(guard.observation, null, 'stale valueEmpty observation is cleared after background fill')
})

test('auto typeMode falls back to keyboard for non-empty fields, mismatches and failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  let setResult = true
  const sets = []
  driver.setValue = async (iid, text, opts) => { sets.push({ iid, text, opts }); return setResult }
  driver.focus = async () => ({ hwnd: '100', rect: [0, 0, 1000, 1000], field: { name: '搜索框', role: 'edit', automationId: 'searchBox', editable: true } })
  const { engine, guard } = makeEngine({ driver, dir, review: 'never' })
  engine.typeMode = 'auto'
  const fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] }
  const typed = () => driver.calls.filter((c) => c[0] === 'type').map((c) => c[1]).join('')

  guard.adoptSnapshot([
    { id: 1, name: '搜索框', role: 'edit', x: 100, y: 200, w: 300, h: 40, settable: true, valueEmpty: true, focused: true, automationId: 'otherBox', iid: 'e1' },
  ], fg)
  await engine.runSteps([{ action: 'type', text: 'ab', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(sets.length, 0, 'automationId mismatch does not use background fill')
  assert.equal(typed(), 'ab')

  guard.adoptSnapshot([
    { id: 1, name: '搜索框', role: 'edit', x: 100, y: 200, w: 300, h: 40, settable: true, focused: true, automationId: 'searchBox', iid: 'e1' },
  ], fg)
  await engine.runSteps([{ action: 'type', text: 'cd', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(sets.length, 0, 'non-empty (no valueEmpty flag) field keeps keyboard append semantics')
  assert.equal(typed(), 'abcd')

  guard.adoptSnapshot([
    { id: 1, name: '搜索框', role: 'edit', x: 100, y: 200, w: 300, h: 40, settable: true, valueEmpty: true, focused: true, automationId: 'searchBox', iid: 'e1' },
  ], fg)
  setResult = false
  await engine.runSteps([{ action: 'type', text: 'ef', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(sets.length, 1, 'ValuePattern was attempted once')
  assert.equal(typed(), 'abcdef', 'failed background fill falls back to keyboard typing')

  setResult = true
  engine.typeMode = 'keyboard'
  await engine.runSteps([{ action: 'type', text: 'gh', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(sets.length, 1, 'keyboard typeMode never calls setValue')
  assert.equal(typed(), 'abcdefgh')
})

test('setValue without ValuePattern support throws a clear click+type fallback message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.setValue = async () => false
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  guard.adoptSnapshot([
    { id: 5, name: '搜索框', role: 'edit', x: 100, y: 300, w: 300, h: 40, settable: true, iid: 'e5' },
  ], { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] })
  await assert.rejects(
    () => engine.runSteps([{ action: 'setValue', id: 5, text: 'abc', effect: 'none' }], { skipReview: true, verify: false }),
    /Background setValue did not work.*Click it and use type instead/,
  )
})

test('typing refuses a focused password/sensitive field', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.focus = async () => ({ hwnd: '100', rect: [0, 0, 1000, 1000], field: { id: 'f1', name: 'Password', sensitive: true, rect: [10, 10, 200, 30] } })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await assert.rejects(
    () => engine.runSteps([{ action: 'type', text: 'secret', effect: 'none' }], { skipReview: true, verify: false }),
    /SensitiveFieldRefused|cannot be typed into automatically/,
  )
  assert.equal(driver.calls.some((c) => c[0] === 'type'), false)
})

test('observation binds window identity, title, bounds, DPI, snapshot meta and TTL', async () => {
  let clock = 10000
  const driver = mockDriver()
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 7, rect: [0, 0, 1600, 900], dpi: 144 }
  let curFg = { ...fg }
  driver.foreground = async () => curFg
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1600, height: 900 }, review: 'never', settle: 0, now: () => clock, observationTtl: 3000 })
  const obs = guard.adoptSnapshot([
    { id: 3, name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'send3' },
  ], curFg, { at: clock })
  assert.match(obs.id, /^obs_1_10000$/)
  assert.equal(obs.items[0].token, 'e1_1')
  assert.equal(obs.items[0].obsId, obs.id)
  assert.equal(obs.dpi, 144)
  assert.deepEqual(obs.rect, [0, 0, 1600, 900])
  guard.attachSnapshot(obs.id, { width: 1600, height: 900, scaledWidth: 1024, scaledHeight: 576, dpi: 144, bytes: 12345 })
  assert.deepEqual(obs.snapshot, { width: 1600, height: 900, scaledWidth: 1024, scaledHeight: 576, dpi: 144, bytes: 12345 })
  await assert.doesNotReject(() => guard.verifyObservation(obs, { id: obs.id }))

  curFg = { ...fg, title: '另一个窗口' }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /title changed/.test(e.message))
  curFg = { ...fg, rect: [0, 0, 1200, 900] }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /bounds changed/.test(e.message))
  curFg = { ...fg, dpi: 96 }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /DPI changed/.test(e.message))
  curFg = { ...fg, hwnd: '200' }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /foreground window changed/.test(e.message))

  curFg = { ...fg }
  const obs2 = await guard.refreshItems({ newObservation: true })
  assert.notEqual(obs2.id, obs.id, 'each round gets a fresh observation id')
  assert.match(obs2.items[0].token, /^e2_1$/)
  await assert.rejects(() => guard.verifyObservation(obs, { id: obs.id }), (e) => e.code === 'STALE_OBSERVATION' && /replaced/.test(e.message))
  assert.throws(() => guard.resolveToken('e1_1', obs2), (e) => e.code === 'STALE_OBSERVATION')
  assert.equal(guard.resolveToken('e2_1', obs2).name, '发送')

  clock += 3001
  await assert.rejects(() => guard.verifyObservation(obs2), (e) => e.code === 'STALE_OBSERVATION' && /expired/.test(e.message))
})

test('observation verification fails closed when live foreground has no bounds', async () => {
  const driver = mockDriver()
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 7, rect: [0, 0, 1600, 900], dpi: 96 }
  let curFg = { ...fg }
  driver.foreground = async () => curFg
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1600, height: 900 }, review: 'never', settle: 0 })
  const obs = guard.adoptSnapshot([
    { id: 3, name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'send3' },
  ], curFg)
  await assert.doesNotReject(() => guard.verifyObservation(obs))
  curFg = { ...fg, rect: undefined }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /bounds could not be verified/.test(e.message))
  curFg = { ...fg, rect: null }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /bounds could not be verified/.test(e.message))
  curFg = { ...fg }
  await assert.doesNotReject(() => guard.verifyObservation(obs))
})

test('observation verification fails closed when live identity fields are missing', async () => {
  const driver = mockDriver()
  const fg = { hwnd: '100', title: '豆包', process: 'Doubao.exe', pid: 7, rect: [0, 0, 1600, 900], dpi: 144 }
  let curFg = { ...fg }
  driver.foreground = async () => curFg
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 1600, height: 900 }, review: 'never', settle: 0 })
  const obs = guard.adoptSnapshot([
    { id: 3, name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'send3' },
  ], curFg)
  await assert.doesNotReject(() => guard.verifyObservation(obs))
  curFg = { ...fg, pid: undefined }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /process identity could not be verified/.test(e.message))
  curFg = { ...fg, process: '' }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /window class could not be verified/.test(e.message))
  curFg = { ...fg, dpi: null }
  await assert.rejects(() => guard.verifyObservation(obs), (e) => e.code === 'STALE_OBSERVATION' && /DPI could not be verified/.test(e.message))
  curFg = { ...fg }
  await assert.doesNotReject(() => guard.verifyObservation(obs))
})

test('strict observation batch: token works once, replay and stale tokens/ids/expired obs fail closed', async () => {
  let clock = 20000
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96 }
  let curFg = { ...fg }
  driver.foreground = async () => curFg
  driver.invoke = async (iid) => { driver.calls.push(['invoke', iid]); return true }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => clock, observationTtl: 3000 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const raw = [{ id: 4, name: '发送', role: 'button', x: 100, y: 200, w: 120, h: 40, invoke: true, iid: 'send4' }]
  const obs1 = guard.adoptSnapshot(raw, curFg, { at: clock })

  const ok = await engine.runSteps([{ action: 'click', token: 'e1_1', effect: 'send' }], { skipReview: true, verify: false, observationId: obs1.id, requireObservation: true })
  assert.equal(driver.calls.filter((c) => c[0] === 'invoke').length, 1)
  assert.match(ok.result, /Invoked "发送"/)

  const replay = await engine.runSteps([{ action: 'click', x: 500, y: 500, effect: 'none' }], { skipReview: true, verify: false, observationId: obs1.id, requireObservation: true })
  assert.equal(replay.stale, true)
  assert.match(replay.notes.join('\n'), /StaleObservation/)
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 0)

  const obs2 = guard.adoptSnapshot(raw, curFg, { at: clock })
  const oldToken = await engine.runSteps([{ action: 'click', token: 'e1_1', effect: 'none' }], { skipReview: true, verify: false, observationId: obs2.id, requireObservation: true })
  assert.equal(oldToken.stale || oldToken.aborted === 'stale' || /Nothing executed/.test(oldToken.result), true)
  assert.match(oldToken.notes.join('\n'), /expired element token/)
  const invokesBefore = driver.calls.filter((c) => c[0] === 'invoke').length
  assert.equal(invokesBefore, 1)

  // Same batch: once an action has mutated the UI, a second pointer action using
  // old screenshot coordinates is refused (click -> type -> press is still allowed).
  const obs3 = guard.adoptSnapshot([{ id: 1, name: '输入框', role: 'edit', x: 100, y: 200, w: 300, h: 40 }], curFg, { at: clock })
  const doublePointer = await engine.runSteps([
    { action: 'click', id: 1, effect: 'none' },
    { action: 'click', x: 500, y: 500, effect: 'none' },
  ], { skipReview: true, verify: false, observationId: obs3.id, requireObservation: true })
  assert.equal(driver.calls.filter((c) => c[0] === 'click').length, 1, 'second pointer action is skipped')
  assert.match(doublePointer.notes.join('\n'), /already changed earlier in this batch/)

  const obs4 = guard.adoptSnapshot(raw, curFg, { at: clock })
  clock += 3001
  const expired = await engine.runSteps([{ action: 'click', token: 'e4_1', effect: 'none' }], { skipReview: true, verify: false, observationId: obs4.id, requireObservation: true })
  assert.equal(expired.stale, true)
  assert.match(expired.notes.join('\n'), /expired/)
  assert.equal(driver.calls.filter((c) => c[0] === 'invoke').length, 1, 'no action after TTL expiry')
})

test('token and observation_id schema validation', () => {
  assert.doesNotThrow(() => validate([{ action: 'click', token: 'e1_2', effect: 'none' }]))
  assert.throws(() => validate([{ action: 'click', token: '', effect: 'none' }]), /Invalid element token/)
  assert.throws(() => validate([{ action: 'press', token: 'e1_1', text: 'enter', effect: 'none' }]), /only valid for click/)
  assert.throws(() => validate([{ action: 'click', token: 'x'.repeat(81), effect: 'none' }]), /Invalid element token/)
})

test('security config normalizes top-level and nested security keys', () => {
  const cfg = normalizeSecurityConfig({
    allowedApps: 'Doubao.exe, chrome.exe\nnotepad.exe',
    denyApps: ['cmd.exe', ''],
    appPolicies: { 'explorer.exe': 'READONLY', 'notepad.exe': 'bogus', '': 'ask', 'chrome.exe': 'ask' },
    security: { denyApps: ['powershell.exe'], appPolicies: { 'msedge.exe': 'auto' } },
  })
  assert.deepEqual(cfg.allowedApps, ['Doubao.exe', 'chrome.exe', 'notepad.exe'])
  assert.deepEqual(cfg.denyApps, ['powershell.exe'])
  assert.deepEqual(cfg.appPolicies, { 'explorer.exe': 'readonly', 'chrome.exe': 'ask', 'msedge.exe': 'auto' })
  assert.deepEqual(normalizeSecurityConfig(null), { allowedApps: [], denyApps: [], appPolicies: {} })
})

test('hard blocks: secure desktop, UAC/logon processes and DeepSeek Harness itself', () => {
  for (const app of [
    { exe: 'Doubao.exe', desktopName: 'Winlogon', title: '豆包' },
    { exe: 'consent.exe', title: 'User Account Control' },
    { exe: 'LogonUI.exe' },
    { exe: 'Doubao.exe', secureDesktop: true },
  ]) {
    const r = evaluatePolicy({}, app, { action: 'click', x: 10, y: 10 })
    assert.equal(r.allowed, false)
    assert.equal(r.code, 'SENSITIVE_WINDOW_BLOCKED')
    assert.match(r.message, /^SensitiveWindowBlocked:/)
    const t = evaluatePolicy({}, app, { action: 'type', text: 'x' })
    assert.equal(t.allowed, false)
    assert.equal(t.code, 'SENSITIVE_WINDOW_BLOCKED')
  }
  const host = { exe: 'DeepSeek Harness.exe', exePath: 'D:\\DSH\\DeepSeek Harness.exe', title: 'DeepSeek Harness' }
  assert.equal(evaluatePolicy({}, host, { action: 'click', id: 1 }).code, 'SENSITIVE_WINDOW_BLOCKED')
  assert.equal(evaluatePolicy({}, host, { action: 'click', id: 1 }).recoverable, true, 'only the host-window block may be retried with open')
  assert.equal(evaluatePolicy({}, { exe: 'consent.exe', title: 'User Account Control' }, { action: 'click' }).recoverable, undefined, 'secure desktop blocks stay fatal')
  assert.equal(evaluatePolicy({}, host, { action: 'type', text: 'allow' }).code, 'SENSITIVE_WINDOW_BLOCKED')
  assert.equal(evaluatePolicy({}, host, { action: 'press', text: 'enter' }).code, 'SENSITIVE_WINDOW_BLOCKED')
  // Read-only observation and switching away with open stay possible.
  assert.equal(evaluatePolicy({}, host, { action: 'wait', seconds: 1 }).allowed, true)
  assert.equal(evaluatePolicy({}, host, { action: 'open', text: '豆包' }).allowed, true)
  // A normal app whose window title merely mentions the host is not blocked.
  assert.equal(evaluatePolicy({}, { exe: 'notepad.exe', title: 'DeepSeek Harness - 记事本' }, { action: 'click' }).allowed, true)
  // Legacy foreground data without any executable identity still fails safe by title.
  assert.equal(evaluatePolicy({}, { title: 'DeepSeek Harness - 会话' }, { action: 'click' }).code, 'SENSITIVE_WINDOW_BLOCKED')
})

test('a host-window block during a live batch returns a replan note without killing the run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-host-block-'))
  const driver = mockDriver()
  const hostFg = {
    hwnd: '100', title: 'DeepSeek Harness', exe: 'DeepSeek Harness.exe',
    process: 'Chrome_WidgetWin_1', pid: 1, rect: [0, 0, 1000, 1000], dpi: 96,
  }
  driver.fg = hostFg
  driver.foreground = async () => hostFg
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  guard.observation = {
    id: 'obs-host-block', at: performance.now(), window: '100', pid: 1,
    process: 'Chrome_WidgetWin_1', title: 'DeepSeek Harness', rect: [0, 0, 1000, 1000], dpi: 96,
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'click', x: 500, y: 500, effect: 'none' }], {
    requireObservation: true, observationId: 'obs-host-block', verify: false,
  })
  assert.equal(out.result, 'Nothing executed')
  assert.equal(out.interrupted, 'blocked')
  assert.match(out.notes.join('\n'), /SensitiveWindowBlocked/)
  assert.match(out.notes.join('\n'), /Use open alone to switch to the target application/)
  assert.equal(driver.calls.some(c => c[0] === 'click'), false, 'no click reaches the host window')
})

test('optional app policies: allowedApps, denyApps and readonly/ask/auto modes', () => {
  const doubao = { exe: 'Doubao.exe', exePath: 'D:\\豆包\\Doubao\\app\\Doubao.exe', process: 'Chrome_WidgetWin_1', title: '豆包' }
  const chrome = { exe: 'chrome.exe', process: 'Chrome_WidgetWin_1', title: 'Chrome' }
  assert.equal(matchesApp('Doubao.exe', doubao), true)
  assert.equal(matchesApp('doubao', doubao), true)
  assert.equal(matchesApp('Chrome_WidgetWin_1', doubao), false, 'window class is app-chosen and not a trusted app identity')
  assert.equal(matchesApp('*.exe', chrome), true)
  assert.equal(appDisplayName(doubao), 'Doubao.exe')

  const allowOnly = { allowedApps: ['Doubao.exe'] }
  assert.equal(evaluatePolicy(allowOnly, doubao, { action: 'click', id: 1 }).allowed, true)
  const outside = evaluatePolicy(allowOnly, chrome, { action: 'click', id: 1 })
  assert.equal(outside.allowed, false)
  assert.equal(outside.code, 'APP_POLICY_BLOCKED')
  // open targets also respect allowedApps, including known aliases; non-allowed opens are refused.
  assert.equal(evaluatePolicy(allowOnly, doubao, { action: 'open', text: '豆包' }).allowed, true)
  assert.equal(evaluatePolicy(allowOnly, doubao, { action: 'open', text: 'notepad' }).code, 'APP_POLICY_BLOCKED')

  const denied = { denyApps: ['cmd.exe', 'powershell*'] }
  assert.equal(evaluatePolicy(denied, { exe: 'cmd.exe' }, { action: 'click' }).code, 'APP_POLICY_BLOCKED')
  assert.equal(evaluatePolicy(denied, { exe: 'powershell.exe' }, { action: 'type', text: 'x' }).code, 'APP_POLICY_BLOCKED')
  assert.equal(evaluatePolicy(denied, doubao, { action: 'open', text: 'cmd' }).code, 'APP_POLICY_BLOCKED')
  assert.equal(evaluatePolicy(denied, doubao, { action: 'click' }).allowed, true)

  const modes = { appPolicies: { 'Doubao.exe': 'readonly', 'notepad.exe': 'ask' } }
  assert.equal(evaluatePolicy(modes, doubao, { action: 'click' }).code, 'APP_READONLY')
  assert.equal(evaluatePolicy(modes, doubao, { action: 'type', text: 'x' }).code, 'APP_READONLY')
  assert.equal(evaluatePolicy(modes, doubao, { action: 'open', text: 'notepad' }).allowed, true)
  const observed = evaluatePolicy(modes, doubao, { action: 'ocr' })
  assert.equal(observed.allowed, true)
  assert.equal(observed.ask, false)
  const asked = evaluatePolicy(modes, { exe: 'notepad.exe', title: '记事本' }, { action: 'type', text: 'hello' })
  assert.equal(asked.allowed, true)
  assert.equal(asked.ask, true)
  assert.equal(asked.mode, 'ask')
  assert.equal(evaluatePolicy({}, { exe: 'notepad.exe' }, { action: 'type', text: 'hello' }).ask, false)
})

test('app policies match executable identity, not title or path substrings', () => {
  const spoofedTitle = { exe: 'evil.exe', exePath: 'C:\\tmp\\evil.exe', process: 'EvilWindow', title: 'My Chrome helper' }
  assert.equal(matchesApp('chrome', spoofedTitle), false)
  assert.equal(matchesApp('My Chrome helper', spoofedTitle), false, 'a full title is not an app identity either')
  assert.equal(evaluatePolicy({ allowedApps: ['chrome'] }, spoofedTitle, { action: 'click' }).code, 'APP_POLICY_BLOCKED')
  assert.equal(evaluatePolicy({ appPolicies: { 'Chrome': 'readonly' } }, spoofedTitle, { action: 'click' }).allowed, true)

  const evilTarget = { exe: 'explorer.exe', title: 'Explorer' }
  assert.equal(
    evaluatePolicy({ allowedApps: ['notepad'] }, evilTarget, { action: 'open', text: 'C:\\tmp\\notepad-evil.exe' }).code,
    'APP_POLICY_BLOCKED',
  )
  assert.equal(
    evaluatePolicy({ allowedApps: ['notepad'] }, evilTarget, { action: 'open', text: 'notepad' }).allowed,
    true,
  )

  const fakeDoubao = { exe: 'evil.exe', title: '豆包' }
  const realDoubao = { exe: 'Doubao.exe', title: '豆包' }
  assert.equal(evaluatePolicy({ allowedApps: ['豆包'] }, fakeDoubao, { action: 'click' }).code, 'APP_POLICY_BLOCKED')
  assert.equal(evaluatePolicy({ allowedApps: ['豆包'] }, realDoubao, { action: 'click' }).allowed, true)
  assert.equal(evaluatePolicy({ allowedApps: ['Doubao'] }, realDoubao, { action: 'click' }).allowed, true)
  assert.equal(evaluatePolicy({ allowedApps: ['*.exe'] }, { exe: 'anything.exe', title: 'x' }, { action: 'click' }).allowed, true)

  const spoofedClass = { exe: 'evil.exe', exePath: 'C:\\tmp\\evil.exe', process: 'notepad', title: '记事本' }
  assert.equal(matchesApp('notepad', spoofedClass), false, 'a spoofed window class must not satisfy an allowlist')
  assert.equal(matchesApp('Chrome_WidgetWin_1', spoofedClass), false)
  assert.equal(evaluatePolicy({ allowedApps: ['notepad'] }, spoofedClass, { action: 'click', x: 1, y: 1 }).code, 'APP_POLICY_BLOCKED')
  assert.equal(evaluatePolicy({ denyApps: ['notepad'] }, spoofedClass, { action: 'click', x: 1, y: 1 }).allowed, true)
})

test('password field detection, redaction and safe navigation keys', () => {
  assert.equal(isSensitiveControl({ isPassword: true }), true)
  assert.equal(isSensitiveControl({ role: 'edit', name: '密码' }), true)
  assert.equal(isSensitiveControl({ role: 'edit', name: 'Password' }), true)
  assert.equal(isSensitiveControl({ role: 'edit', automationId: 'passwordInput' }), true)
  assert.equal(isSensitiveControl({ role: 'edit', name: '搜索' }), false)
  assert.equal(isSensitiveControl({ role: 'document', name: 'password.txt' }), false, 'a document named password.txt is not a password field')
  assert.equal(isSensitiveControl({ role: 'edit', name: '请输入密码' }), true)
  assert.equal(isSensitiveControl({ role: 'combobox', name: '密码' }), true)
  assert.equal(isSensitiveControl({ role: 'textbox', name: '请输入密码' }), true, 'browser/CDP textbox labels must be recognised without relying on a sensitive flag')
  assert.equal(isSensitiveControl({ role: 'textbox', name: '搜索' }), false)
  assert.equal(isSensitiveControl({ role: 'edit', name: '短信验证码' }), true, 'OTP fields are sensitive in the OS lane too')
  assert.equal(isSensitiveControl({ role: 'textbox', name: 'Card number' }), true, 'card number fields are sensitive in the OS lane too')
  assert.equal(isSensitiveControl({ role: 'edit', name: '信用卡号' }), true, 'Chinese card-number fields are sensitive')
  assert.equal(isSensitiveControl({ role: 'edit', automationId: 'otpInput' }), true, 'OTP automation ids are sensitive')
  assert.equal(safeControlName({ role: 'edit', name: '密码' }), '密码 [password field - input blocked]')
  assert.equal(safeControlName({ role: 'edit', name: 'hunter2-real-value', isPassword: true }), 'Password field [password field - input blocked]')
  assert.equal(safeControlName({ role: 'edit', name: '搜索' }), '搜索')
  assert.equal(isSafePasswordKey('Tab'), true)
  assert.equal(isSafePasswordKey('shift+tab'), true)
  assert.equal(isSafePasswordKey('Escape'), true)
  assert.equal(isSafePasswordKey('enter'), false)
  assert.equal(isSafePasswordKey('ctrl+v'), false)
  assert.match(SENSITIVE_FIELD_MESSAGE, /^SensitiveFieldRefused:/)
})

test('guard enforces policy, masks sensitive UIA names and refuses typing/setValue in password fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const hostFg = { hwnd: '100', title: 'DeepSeek Harness', exe: 'DeepSeek Harness.exe', process: 'Chrome_WidgetWin_1', pid: 1, rect: [0, 0, 1000, 1000] }
  driver.fg = hostFg
  driver.foreground = async () => hostFg
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', x: 500, y: 500, effect: 'none' }], { skipReview: true, verify: false }),
    (e) => e.code === 'SENSITIVE_WINDOW_BLOCKED',
  )
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false, 'no click reaches the DSH window')

  // Normal app with sensitive UIA items: names are redacted before entering the observation.
  const appFg = { hwnd: '200', title: '登录', exe: 'app.exe', process: 'AppWindow', pid: 2, rect: [0, 0, 1000, 1000] }
  driver.fg = appFg
  driver.foreground = async () => appFg
  driver.uia = async () => [
    { name: 'secret-typed-value', role: 'edit', x: 100, y: 200, w: 300, h: 40, sensitive: true, isPassword: true, iid: 'p1' },
    { name: '密码', role: 'edit', x: 100, y: 260, w: 300, h: 40, isPassword: true, iid: 'p2' },
    { name: '搜索', role: 'edit', x: 100, y: 320, w: 300, h: 40, iid: 'e3' },
  ]
  const obs = await guard.refreshItems({ newObservation: true })
  assert.equal(obs.items[0].name, 'Password field [password field - input blocked]')
  assert.equal(obs.items[0].isPassword, true)
  assert.equal(obs.items[1].name, '密码 [password field - input blocked]')
  assert.equal(obs.items[2].name, '搜索')
  assert.equal(JSON.stringify(obs.items).includes('secret-typed-value'), false)

  // Focusing a password field: safe navigation keys pass focus check; typing and submit keys are refused.
  driver.focus = async () => ({ hwnd: '200', rect: [0, 0, 1000, 1000], field: { id: 'f1', name: 'raw-secret', sensitive: true, isPassword: true, rect: [100, 200, 300, 40] } })
  await assert.rejects(
    () => engine.runSteps([{ action: 'type', text: 'hunter2', effect: 'none' }], { skipReview: true, verify: false }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED' && /^SensitiveFieldRefused:/.test(e.message),
  )
  await assert.rejects(
    () => engine.runSteps([{ action: 'press', text: 'enter', effect: 'none' }], { skipReview: true, verify: false }),
    (e) => e.code === 'SENSITIVE_FIELD_REFUSED',
  )
  assert.equal(driver.calls.some((c) => c[0] === 'type' || c[0] === 'press'), false)

  // ask-mode policy routes a mutating action through approval; readonly blocks it outright.
  driver.focus = async () => ({ hwnd: '200', rect: [0, 0, 1000, 1000], field: null })
  const approvals = []
  const guarded = new Guard({
    driver, bounds: BOUNDS, review: 'never', settle: 0,
    approve: async (req) => { approvals.push(req); return 'denied' },
    security: { appPolicies: { 'app.exe': 'readonly' } },
  })
  guarded.dataDir = dir
  const eng2 = new Engine({ driver, guard: guarded, dataDir: dir, overlay: () => false })
  await assert.rejects(
    () => eng2.runSteps([{ action: 'click', x: 500, y: 500, effect: 'none' }], { skipReview: true, verify: false }),
    (e) => e.code === 'APP_READONLY',
  )
  assert.equal(approvals.length, 0)
  const asked = new Guard({
    driver, bounds: BOUNDS, review: 'never', settle: 0,
    approve: async (req) => { approvals.push(req); return 'denied' },
    security: { appPolicies: { 'app.exe': 'ask' } },
  })
  asked.dataDir = dir
  const eng3 = new Engine({ driver, guard: asked, dataDir: dir, overlay: () => false })
  await assert.rejects(
    () => eng3.runSteps([{ action: 'type', text: 'hello', effect: 'none' }], { skipReview: true, verify: false }),
    /cancelled|denied/i,
  )
  assert.equal(approvals.length, 1)
  assert.equal(approvals[0].policy, 'ask')
})

// ---- zoom (read-only enlarged crop) ----
test('zoom validates region/center shortcuts and rejects out-of-bounds regions', () => {
  const centered = validate([{ action: 'zoom', x: 500, y: 400, effect: 'none' }])
  assert.deepEqual(
    { x: centered[0].x, y: centered[0].y, w: centered[0].w, h: centered[0].h },
    { x: 290, y: 240, w: 420, h: 320 },
  )
  const region = validate([{ action: 'zoom', x: 100, y: 120, w: 300, h: 200, effect: 'none' }])
  assert.deepEqual({ x: region[0].x, y: region[0].y, w: region[0].w, h: region[0].h }, { x: 100, y: 120, w: 300, h: 200 })
  const edge = validate([{ action: 'zoom', x: 950, y: 5, effect: 'none' }])
  assert.equal(edge[0].x, 580)
  assert.equal(edge[0].y, 0)
  assert.throws(() => validate([{ action: 'zoom', effect: 'none' }]), /Invalid zoom/)
  assert.throws(() => validate([{ action: 'zoom', x: 900, y: 900, w: 200, h: 100, effect: 'none' }]), /Invalid zoom region/)
  assert.throws(() => validate([{ action: 'zoom', x: 100, y: 100, w: 0, h: 100, effect: 'none' }]), /Invalid zoom region/)
})

test('zoom captures the requested grid region, exposes the JPEG to the live result, and resets per batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-zoom-'))
  const driver = mockDriver()
  const zoomCalls = []
  driver.zoom = async ({ rect, maxEdge, quality }) => {
    zoomCalls.push({ rect, maxEdge, quality })
    return { jpeg: Buffer.from('fake-zoom-jpeg'), bytes: 15, width: rect.w, height: rect.h }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })

  const out = await engine.runSteps([{ action: 'zoom', x: 100, y: 200, w: 300, h: 250, effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /^Zoomed region x=100 y=200 w=300 h=250/)
  assert.deepEqual(zoomCalls[0].rect, { x: 100, y: 200, w: 300, h: 250 })
  assert.equal(zoomCalls[0].maxEdge, 1024)
  assert.equal(out.zoom.width, 300)
  assert.equal(out.zoom.height, 250)
  assert.equal(out.zoom.jpeg.toString(), 'fake-zoom-jpeg')
  assert.deepEqual(out.zoom.grid, { x: 100, y: 200, w: 300, h: 250 })

  const next = await engine.runSteps([{ action: 'move', x: 300, y: 300, effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(next.zoom, undefined, 'zoom state does not leak into the next batch')
})

test('zoom failure is reported without aborting the rest of the batch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-zoom-fail-'))
  const driver = mockDriver()
  driver.zoom = async () => { throw Error('zoom helper exploded') }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'zoom', x: 100, y: 100, w: 200, h: 200, effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /Zoom failed: zoom helper exploded/)
  assert.equal(out.zoom, undefined)
})

test('zoomTo validates text/id and magnifies a padded region around the resolved control', async () => {
  assert.deepEqual(validate([{ action: 'zoomTo', text: '发送', effect: 'none' }])[0].text, '发送')
  assert.equal(validate([{ action: 'zoomTo', id: 3, effect: 'none' }])[0].id, 3)
  assert.deepEqual(validate([{ action: 'get_state', effect: 'none' }])[0].action, 'get_state')
  assert.throws(() => validate([{ action: 'zoomTo', effect: 'none' }]), /Invalid zoomTo/)
  const dir = mkdtempSync(join(tmpdir(), 'opensky-zoomto-'))
  const driver = mockDriver()
  const calls = []
  driver.zoom = async ({ rect, maxEdge }) => {
    calls.push({ rect, maxEdge })
    return { jpeg: Buffer.from('zoomto-jpeg'), bytes: 12, width: 900, height: 400 }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  guard.observation = {
    id: 'obs_zoomto', window: '100', title: 'Test Window', expiresAt: guard.now() + 60000,
    items: [{ id: 2, name: '发送', role: 'button', x: 860, y: 900, w: 40, h: 30, invoke: true }],
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([{ action: 'zoomTo', id: 2, effect: 'none' }], { skipReview: true, verify: false })
  assert.match(out.result, /^Zoomed control "发送" region/)
  assert.equal(out.zoom.label, '发送')
  const r = calls[0].rect
  assert.ok(r.x + r.w / 2 >= 840 && r.x + r.w / 2 <= 880, 'region centred on the control')
  assert.ok(r.w >= 180 && r.w <= 800 && r.h >= 120 && r.h <= 600)
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1000 && r.y + r.h <= 1000)
  const miss = await engine.runSteps([{ action: 'zoomTo', text: '不存在的控件', effect: 'none' }], { skipReview: true, verify: false })
  assert.match(miss.result, /^Zoom failed: no control matching/)
})

test('get_state returns a compact window/focus/controls summary and keeps the bound observation', async () => {
  const driver = mockDriver()
  driver.foreground = async () => ({ hwnd: '100', title: '豆包', exe: 'Doubao.exe', process: 'Chrome_WidgetWin_1', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 })
  driver.focus = async () => ({ field: { name: '输入框', role: 'edit', rect: [100, 900, 400, 60], sensitive: false } })
  driver.uia = async () => [{ name: '发送', role: 'button', x: 900, y: 900, w: 40, h: 30, invoke: true, iid: 'i1' }]
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const bound = { id: 'obs_keep', window: '100', title: '豆包', items: [] }
  guard.observation = bound
  const info = await guard.stateInfo()
  assert.match(info.text, /Window: "豆包" \| Doubao\.exe \| class=Chrome_WidgetWin_1 \| pid 42 \| hwnd 100/)
  assert.match(info.text, /Observation: unchanged \(obs_keep\)/)
  assert.match(info.text, /Focus: edit "输入框" \(300,930\)/)
  assert.match(info.text, /Actionable controls \(1\/1 shown;.*发送 \[button\/invokable\] \(920,915\)/)
  assert.doesNotMatch(info.text, /^\s*#\d+/m, 'no full UIA tree dump')
  assert.equal(guard.observation.id, 'obs_keep')
  assert.equal(guard.observation, bound, 'get_state must not replace the bound observation')
  // Unnamed focused edit controls must still be reported (not "no focus").
  driver.focus = async () => ({ field: { name: '', role: 'edit', rect: [100, 900, 400, 60], sensitive: false } })
  const unnamed = await guard.stateInfo()
  assert.match(unnamed.text, /Focus: edit "\(unnamed\)" \(300,930\)/)
  // Sensitive fields stay masked and explicitly marked as input-blocked.
  driver.focus = async () => ({ field: { name: '', role: 'edit', rect: [100, 900, 400, 60], sensitive: true } })
  const secret = await guard.stateInfo()
  assert.match(secret.text, /Focus: \[SENSITIVE\] edit "Password field \[password field - input blocked\]" \(300,930\) — input blocked/)
})

test('get_state focus provenance: CDP active element, document-container guard, last input fallback and sparse UIA hint', async () => {
  const driver = mockDriver()
  driver.foreground = async () => ({ hwnd: '100', title: '豆包', exe: 'Doubao.exe', process: 'Chrome_WidgetWin_1', pid: 42, rect: [0, 0, 1000, 1000], dpi: 96 })
  driver.focus = async () => ({ field: { name: '豆包', role: 'document', rect: [0, 74, 1000, 900], sensitive: false, className: 'Chrome_RenderWidgetHostHWND', editable: false, containerOnly: true } })
  driver.uia = async () => [{ name: '豆包', role: 'button', x: 100, y: 100, w: 20, h: 20 }]
  let t = 100000
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => t })

  const bare = await guard.stateInfo()
  assert.match(bare.text, /Focus: none detected \(UIA only returned the document container "豆包"/)
  assert.match(bare.text, /Note: UIA sparse \(Chromium\/Electron\)/)
  assert.doesNotMatch(bare.text, /Focus: document "豆包"/)

  const viaCdp = await guard.stateInfo({ cdpFocus: { tag: 'div', role: '', editable: true, sensitive: false, label: '输入消息', className: 'tiptap ProseMirror ProseMirror-focused', contentEditable: true, focusedByClass: true } })
  assert.match(viaCdp.text, /Focus: contenteditable "输入消息" \[class=tiptap ProseMirror ProseMirror-focused\] \(focused class\) \(editable\) \[source=cdp, confidence=high\]/)
  assert.doesNotMatch(viaCdp.text, /Note: UIA sparse/)

  const viaPw = await guard.stateInfo({ cdpFocus: { tag: 'input', type: 'password', editable: true, sensitive: true, label: 'secret-label', className: '', contentEditable: false } })
  assert.match(viaPw.text, /Focus: \[SENSITIVE\] input "Password field \[password field - input blocked\]" \(editable\) \[source=cdp, confidence=high\] — input blocked/)
  assert.doesNotMatch(viaPw.text, /secret-label/)

  guard.noteLastInput({ kind: 'type', name: '输入框', role: 'edit', x: 500, y: 930, window: '100' })
  const recent = await guard.stateInfo({ cdpFocus: null })
  assert.match(recent.text, /Last input target: edit "输入框" \(500,930\) — from recent type 0\.0s ago \(not live focus; derived from last action\) \[source=last-action, confidence=low\]/)

  driver.focus = async () => ({ field: { name: '', role: 'edit', rect: [100, 900, 400, 60], sensitive: true } })
  const secret2 = await guard.stateInfo()
  assert.doesNotMatch(secret2.text, /Last input target/)

  driver.focus = async () => ({ field: { name: '豆包', role: 'document', rect: [0, 74, 1000, 900], sensitive: false, className: 'Chrome_RenderWidgetHostHWND', editable: false, containerOnly: true } })
  t += 10001
  const expired = await guard.stateInfo()
  assert.doesNotMatch(expired.text, /Last input target/)

  guard.noteLastInput({ kind: 'type', name: '输入框', role: 'edit', x: 500, y: 930, window: 'OLD' })
  const otherWindow = await guard.stateInfo()
  assert.doesNotMatch(otherWindow.text, /Last input target/)

  guard.noteLastInput({ kind: 'type', name: '输入框', role: 'edit', x: 500, y: 930, window: '100' })
  guard.reset()
  assert.equal(guard.lastInput, null)
  guard.noteLastInput({ kind: 'type', name: '输入框', role: 'edit', x: null, y: null, window: '100' })
  assert.equal(guard.lastInput.x, null, 'null coordinates must not become (0,0)')
  assert.equal(guard.lastInput.y, null)
})

test('WorkflowRecorder captures selectors, coords and expectations; skips sensitive/read-only steps', () => {
  const beforeObs = {
    window: '100', title: '豆包', items: [
      { id: 1, token: 'e1_1', name: '发送', role: 'button', automationId: 'btnSend', x: 900, y: 800, w: 50, h: 30 },
      { id: 2, token: 'e1_2', name: '输入框', role: 'edit', automationId: 'chatInput', x: 50, y: 900, w: 800, h: 60 },
    ],
  }
  const afterObs = {
    window: '101', title: '新对话 - 豆包', items: [
      { id: 1, name: '发送', role: 'button', automationId: 'btnSend', x: 900, y: 800, w: 50, h: 30 },
      { id: 2, name: 'hello', role: 'text', x: 100, y: 300, w: 80, h: 20 },
    ],
  }
  const rec = new WorkflowRecorder({ goal: 'send hello' })
  rec.addCall({
    beforeObs, afterObs, trace: [
      { action: 'click', step: { action: 'click', x: 500, y: 500, effect: 'none', token: 'e1_1' }, item: { name: '发送', role: 'button', automationId: 'btnSend', x: 500, y: 500, w: 50, h: 30, invoke: true, source: 'uia' }, result: 'Invoked 发送', mutated: true },
      { action: 'type', step: { action: 'type', text: 'hello', effect: 'none' }, item: null, result: 'Typed', mutated: true },
      { action: 'click', step: { action: 'click', x: 10, y: 10, effect: 'none' }, item: { name: '密码', role: 'edit', isPassword: true } },
      { action: 'label', step: { action: 'label', text: 'note' }, item: null },
      { action: 'zoom', step: { action: 'zoom' }, item: null },
      { action: 'press', step: { action: 'press', text: 'enter', effect: 'send' }, item: null, result: 'Pressed', mutated: true },
    ],
  })
  const draft = rec.build()
  assert.equal(draft.version, 2)
  assert.equal(draft.draft, true)
  assert.equal(draft.steps.length, 3)
  const click = draft.steps[0]
  assert.deepEqual(click.selector, { name: '发送', role: 'button', automationId: 'btnSend' })
  assert.deepEqual(click.coords, { x: 500, y: 500 })
  assert.equal(click.windowTitle, '豆包')
  // Call-level before/after snapshots only describe the state after the LAST
  // step, so earlier steps of a multi-step batch only verify the UI settles.
  assert.deepEqual(click.expect, { stable: true })
  const type = draft.steps[1]
  assert.equal(type.action, 'type')
  assert.equal(type.text, 'hello')
  assert.deepEqual(type.expect, { stable: true })
  const press = draft.steps[2]
  assert.equal(press.action, 'press')
  assert.equal(press.text, 'enter')
  assert.equal(press.effect, 'send')
  assert.deepEqual(press.expect, { title: '新对话 - 豆包' })

  const rec2 = new WorkflowRecorder({ goal: 'settle check' })
  rec2.addCall({ beforeObs: afterObs, afterObs, trace: [{ action: 'scroll', step: { action: 'scroll', dy: -600, x: 500, y: 400, effect: 'none' }, item: null }] })
  const scroll = rec2.build().steps[0]
  assert.equal(scroll.dy, -600)
  assert.deepEqual(scroll.coords, { x: 500, y: 400 })
  assert.deepEqual(scroll.expect, { stable: true })
})

test('recorded workflow drafts: save, rename, add variables, replay with OCR/visual fallbacks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-rec-'))
  const rec = new WorkflowRecorder({ goal: '发送消息' })
  const obs = {
    window: '100', title: '豆包', items: [
      { id: 1, name: '发送', role: 'button', automationId: 'btnSend', x: 800, y: 900, w: 50, h: 30, token: 'e1_1' },
      { id: 2, name: '输入框', role: 'edit', automationId: 'chatInput', x: 200, y: 900, w: 400, h: 40, token: 'e1_2' },
    ],
  }
  const afterObs = {
    ...obs,
    items: [...obs.items, { id: 3, name: 'hello', role: 'text', x: 100, y: 300, w: 40, h: 16 }],
  }
  rec.addCall({
    beforeObs: obs, afterObs, trace: [
      { action: 'click', step: { action: 'click', x: 820, y: 910, effect: 'none', token: 'e1_1' }, item: { name: '发送', role: 'button', automationId: 'btnSend', x: 800, y: 900, w: 50, h: 30, invoke: true, source: 'uia' } },
      { action: 'type', step: { action: 'type', text: 'hello', effect: 'none' }, item: { name: '输入框', role: 'edit' } },
    ],
  })
  const saved = saveWorkflowDraft(dir, rec.build())
  assert.match(saved.name, /^draft-/)
  assert.equal(saved.draft, true)
  assert.equal(saved.steps.length, 2)
  const file = join(dir, 'workflows.json')
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.ok(stored[saved.name])
  assert.deepEqual(stored[saved.name].steps[0].selector, { name: '发送', role: 'button', automationId: 'btnSend' })

  assert.match(await workflow('list workflows', { directory: dir }), new RegExp(`^${saved.name} \\(draft\\)$`))
  assert.equal(await workflow(`name workflow ${saved.name} send-demo`, { directory: dir }), `Named ${saved.name} as send-demo`)
  assert.match(await workflow('list workflows', { directory: dir }), /^send-demo$/)
  assert.match(await workflow('set workflow send-demo input 2 query', { directory: dir }), /\{\{query\}\}/)
  const reloaded = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(reloaded['send-demo'].draft, false)
  assert.deepEqual(reloaded['send-demo'].fields, ['query'])
  assert.equal(reloaded['send-demo'].steps[1].field, 'query')

  // UIA hit path: selector resolves to the control centre; the recorded type step takes the input variable.
  const calls = []
  const guard = {
    observation: null, ocr: null,
    async map() {
      guard.observation = { window: '100', title: '豆包', items: [inputField('100'), { name: '发送', role: 'button', automationId: 'btnSend', x: 800, y: 900, w: 50, h: 30, invoke: true, target: { window: '100' } }] }
      return guard.observation
    },
    async refreshOcr() { return null },
  }
  const optsSeen = []
  const runStep = async (step, opts) => {
    calls.push(step)
    if (opts) optsSeen.push({ action: step.action, verify: opts.verify })
    if (step.action === 'waitFor') return { result: 'waitFor satisfied after 1ms' }
    return { result: 'Done' }
  }
  const ran = await workflow('run workflow send-demo with Bob', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(ran, 'Workflow complete')
  assert.ok(optsSeen.some((o) => o.action === 'click' && o.verify === false), 'rich replay skips engine per-step pixel verification')
  assert.equal(calls.some((c) => c.action === 'waitFor' && c.expect?.text === 'hello'), false, 'variable-bound text expectations degrade to stable')
  const click = calls.find((c) => c.action === 'click')
  assert.equal(click.x, 800)
  assert.equal(click.y, 900)
  assert.equal(click.item.name, '发送')
  assert.deepEqual(calls.filter((c) => c.action === 'type').map((c) => c.text), ['Bob'])

  // UIA miss + pre-wait timeout: OCR locates the control, click falls back to OCR coordinates,
  // and expectation timeouts degrade to visual verification with deviations logged.
  const calls2 = []
  const guard2 = {
    observation: null, ocr: null,
    async map() { guard2.observation = { window: '100', title: '豆包', items: [inputField('100')] }; return guard2.observation },
    async refreshOcr() {
      guard2.ocr = { window: '100', lines: [{ name: '发送', role: 'ocr-text', x: 150, y: 250, w: 60, h: 20, target: { window: '100' } }] }
      return guard2.ocr
    },
  }
  const runStep2 = async (step) => {
    calls2.push(step)
    if (step.action === 'waitFor') return { result: 'waitFor timed out after 10ms', notes: ['waitFor timed out — remaining actions were skipped.'] }
    return { result: 'Done' }
  }
  const ran2 = await workflow('run workflow send-demo with Alice', { directory: dir, guard: guard2, runStep: runStep2, check: () => {} })
  assert.match(ran2, /fallback\(s\)/)
  assert.match(ran2, /OcrFallback/)
  const click2 = calls2.find((c) => c.action === 'click')
  assert.equal(click2.x, 150)
  assert.equal(click2.y, 250)
  assert.match(click2.text, /发送/)
  assert.deepEqual(calls2.filter((c) => c.action === 'type').map((c) => c.text), ['Alice'])
  assert.ok(existsSync(join(dir, 'workflow-deviations.log')))
  const dev = readFileSync(join(dir, 'workflow-deviations.log'), 'utf8')
  assert.match(dev, /"kind":"OcrFallback"/)
  assert.match(dev, /"kind":"ExpectMissedVisualFallback"/)

  assert.match(await workflow('unset workflow send-demo input 2', { directory: dir }), /no longer uses an input/)
  const calls3 = []
  const runStep3 = async (step) => { calls3.push(step); return step.action === 'waitFor' ? { result: 'waitFor satisfied' } : { result: 'Done' } }
  const ran3 = await workflow('run workflow send-demo', { directory: dir, guard, runStep: runStep3, check: () => {} })
  assert.equal(ran3, 'Workflow complete')
  assert.deepEqual(calls3.filter((c) => c.action === 'type').map((c) => c.text), ['hello'])
  assert.ok(calls3.some((c) => c.action === 'waitFor' && c.expect?.text === 'hello'), 'without variables the recorded text expectation stays active')

  // Both UIA and OCR miss: click must use the recorded coordinates without a
  // label (passing a name would make the engine re-resolve and throw).
  const calls4 = []
  const guard4 = {
    observation: null, ocr: null,
    async map() { guard4.observation = { window: '100', title: '豆包', items: [inputField('100')] }; return guard4.observation },
    async refreshOcr() { guard4.ocr = { window: '100', lines: [] }; return guard4.ocr },
  }
  const runStep4 = async (step) => {
    calls4.push(step)
    if (step.action === 'waitFor') return { result: 'waitFor satisfied' }
    return { result: 'Done' }
  }
  const ran4 = await workflow('run workflow send-demo', { directory: dir, guard: guard4, runStep: runStep4, check: () => {} })
  assert.match(ran4, /VisualCoordinateFallback/)
  const click4 = calls4.find((c) => c.action === 'click')
  assert.equal(click4.x, 820)
  assert.equal(click4.y, 910)
  assert.equal(click4.text, undefined)
})

test('recorded workflows longer than one batch (more than 8 steps) save and replay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-rec-long-'))
  const rec = new WorkflowRecorder({ goal: 'long flow' })
  rec.addCall({
    beforeObs: { window: '1', title: '记事本', items: [] },
    afterObs: { window: '1', title: '记事本', items: [] },
    trace: Array.from({ length: 12 }, (_, i) => ({
      action: 'press', step: { action: 'press', text: i % 2 ? 'tab' : 'down', effect: 'none' }, item: null, result: 'Pressed',
    })),
  })
  const saved = saveWorkflowDraft(dir, rec.build())
  assert.equal(saved.steps.length, 12)
  const calls = []
  const guard = { observation: null, ocr: null, async map() { return { window: '1', title: '记事本', items: [] } } }
  const runStep = async (step) => {
    calls.push(step)
    return step.action === 'waitFor' ? { result: 'waitFor satisfied' } : { result: 'Done' }
  }
  const res = await workflow(`run workflow ${saved.name}`, { directory: dir, guard, runStep, check: () => {} })
  assert.equal(res, 'Workflow complete')
  assert.equal(calls.filter((c) => c.action === 'press').length, 12)
})

test('rich replay follows recorded window changes and rejects unexpected ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-rec-window-'))
  const stored = {
    'cross-window': {
      version: 2, name: 'cross-window', draft: false, goal: '', windowTitle: '主窗口',
      steps: [
        { action: 'click', effect: 'none', windowTitle: '主窗口', selector: { name: '打开', role: 'button' }, expect: { stable: true } },
        { action: 'click', effect: 'none', windowTitle: '设置', selector: { name: '确定', role: 'button' }, expect: { stable: true } },
      ],
    },
  }
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify(stored))
  const itemOpen = { name: '打开', role: 'button', x: 100, y: 200, w: 40, h: 20, invoke: true, iid: '8', target: { window: '100' } }
  const itemOk = { name: '确定', role: 'button', x: 500, y: 600, w: 40, h: 20, invoke: true, iid: '9', target: { window: '200' } }
  const makeGuard = (dialogTitle) => {
    let n = 0
    const g = {
      observation: null, ocr: null,
      async map() {
        n += 1
        g.observation = n === 1
          ? { window: '100', title: '主窗口', items: [itemOpen, itemOk] }
          : { window: dialogTitle === '设置' ? '200' : '300', title: dialogTitle, items: [itemOpen, itemOk] }
        return g.observation
      },
    }
    return g
  }
  const runStep = async (step) => (step.action === 'waitFor' ? { result: 'waitFor satisfied' } : { result: 'Done' })
  const ok = await workflow('run workflow cross-window', { directory: dir, guard: makeGuard('设置'), runStep, check: () => {} })
  assert.equal(ok, 'Workflow complete')
  await assert.rejects(
    () => workflow('run workflow cross-window', { directory: dir, guard: makeGuard('记事本'), runStep, check: () => {} }),
    /active window changed/,
  )
})

test('rich workflow replay runs end-to-end through Engine.runCommand (waitFor, guard, click, type, press)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-rec-engine-'))
  const stored = {
    'real-flow': {
      version: 2, name: 'real-flow', draft: false, goal: '', windowTitle: 'Test Window',
      steps: [
        { action: 'click', effect: 'none', windowTitle: 'Test Window', selector: { name: 'Save', role: 'button' }, coords: { x: 440, y: 215 }, expect: { stable: true } },
        { action: 'type', effect: 'none', windowTitle: 'Test Window', text: 'abc', selector: { name: 'Input', role: 'edit' }, expect: { stable: true } },
        { action: 'press', effect: 'none', windowTitle: 'Test Window', text: 'enter', expect: { stable: true } },
      ],
    },
  }
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify(stored))
  const driver = mockDriver()
  driver.items.push({ name: 'Input', role: 'edit', x: 120, y: 160, w: 220, h: 32, focused: true, target: { window: '100' } })
  driver.snap = async () => ({ jpeg: Buffer.from('stable-frame') })
  // Replay runs multiple steps with real waits; keep the mock activity idle so
  // a slow test host cannot be mistaken for a user takeover mid-workflow.
  driver.idleMs = 600000
  const { engine } = makeEngine({ driver, review: 'never', dir })
  const out = await engine.runCommand('run workflow real-flow')
  assert.equal(out.matched, true)
  assert.equal(out.result, 'Workflow complete')
  const click = driver.calls.find((c) => c[0] === 'click')
  assert.ok(click, 'click was dispatched')
  assert.ok(click[1].x > 0 && click[1].y > 0)
  assert.ok(driver.calls.some((c) => c[0] === 'type' && c[1] === 'abc'), 'typed through engine')
  assert.ok(driver.calls.some((c) => c[0] === 'press' && c[1] === 'enter'), 'pressed through engine')
})

test('coordinate-only recorded clicks replay at recorded coords without fallback noise', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-rec-coord-'))
  const rec = new WorkflowRecorder({ goal: 'pixel click' })
  rec.addCall({
    beforeObs: { window: '100', title: '画布', items: [] },
    afterObs: { window: '100', title: '画布', items: [] },
    trace: [{ action: 'click', step: { action: 'click', x: 321, y: 654, effect: 'none' }, item: null, result: 'Clicked' }],
  })
  const saved = saveWorkflowDraft(dir, rec.build())
  assert.equal(saved.steps[0].selector, undefined)
  assert.deepEqual(saved.steps[0].coords, { x: 321, y: 654 })
  const calls = []
  const guard = {
    observation: null, ocr: null,
    async map() { return { window: '100', title: '画布', items: [] } },
    async refreshOcr() { guard.ocr = { window: '100', lines: [] }; return guard.ocr },
  }
  const runStep = async (step) => {
    calls.push(step)
    return step.action === 'waitFor' ? { result: 'waitFor satisfied' } : { result: 'Done' }
  }
  const res = await workflow(`run workflow ${saved.name}`, { directory: dir, guard, runStep, check: () => {} })
  assert.equal(res, 'Workflow complete')
  const click = calls.find((c) => c.action === 'click')
  assert.equal(click.x, 321)
  assert.equal(click.y, 654)
  assert.equal(existsSync(join(dir, 'workflow-deviations.log')), false)
})

test('rich replay refuses recorded-coordinate fallback after foreground window changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-rec-coords-'))
  const stored = {
    'coords-window': {
      version: 2, name: 'coords-window', draft: false, goal: '', windowTitle: '豆包',
      steps: [
        { action: 'click', effect: 'none', windowTitle: '豆包', selector: { name: '发送', role: 'button' }, expect: { stable: true } },
        { action: 'click', effect: 'none', windowTitle: '豆包', selector: { name: '不存在' }, coords: { x: 300, y: 400 }, expect: { stable: true } },
      ],
    },
  }
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify(stored))
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() {
      n += 1
      guard.observation = n <= 2
        ? { window: '100', title: '豆包', items: [{ name: '发送', role: 'button', x: 100, y: 200, w: 40, h: 20, invoke: true, target: { window: '100' } }] }
        : { window: '300', title: '记事本', items: [] }
      return guard.observation
    },
    async refreshOcr() { guard.ocr = { lines: [] }; return guard.ocr },
  }
  const calls = []
  const runStep = async (step) => {
    calls.push(step)
    return step.action === 'waitFor' ? { result: 'waitFor satisfied' } : { result: 'Done' }
  }
  await assert.rejects(
    () => workflow('run workflow coords-window', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'click' && c.x === 300 && c.y === 400), false, 'must not click recorded coords in another window')
})

test('workflow compile normalizes uppercase placeholder field names', () => {
  const compiled = compile(['type {{Query}}'])
  assert.equal(compiled.steps[0].field, 'query')
  assert.deepEqual(compiled.fields, ['query'])
})

test('recorder uses per-step trace windowTitle when a batch crosses windows', () => {
  const recorder = new WorkflowRecorder({ goal: 'open file' })
  recorder.addCall({
    beforeObs: { title: '主窗口', items: [{ id: 1, name: '打开', role: 'button', x: 10, y: 10, w: 40, h: 20, target: { window: '100' } }] },
    afterObs: { title: '主窗口', items: [] },
    trace: [
      { action: 'click', step: { action: 'click', text: '打开' }, item: { name: '打开', role: 'button', x: 10, y: 10, w: 40, h: 20, target: { window: '100' } }, windowTitle: '主窗口' },
      { action: 'type', step: { action: 'type', text: 'C:\\tmp\\a.txt' }, item: null, windowTitle: '打开文件' },
      { action: 'press', step: { action: 'press', text: 'enter' }, item: null, windowTitle: '打开文件' },
    ],
  })
  const draft = recorder.build()
  assert.equal(draft.steps[0].windowTitle, '主窗口')
  assert.equal(draft.steps[1].windowTitle, '打开文件')
  assert.equal(draft.steps[2].windowTitle, '打开文件')
})

test('engine trace records the foreground window title before each step', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-trace-title-'))
  const driver = mockDriver()
  const { engine } = makeEngine({ driver, review: 'never', approve: () => 'allowed', dir })
  const out = await engine.runSteps([{ action: 'click', x: 400, y: 200, effect: 'none', text: 'Save' }], { check: () => {} })
  assert.equal(out.trace[0].windowTitle, 'Test Window')
  assert.equal(out.trace[0].windowId, '100')
})

test('first coordinate click or type verifies the recorded window title before acting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-first-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'coord-first', goal: 'x', windowTitle: '记事本',
    steps: [{ action: 'click', coords: { x: 300, y: 400 }, windowTitle: '记事本', effect: 'none' }],
  })
  saveWorkflowDraft(dir, {
    version: 2, name: 'type-first', goal: 'y', windowTitle: '记事本',
    steps: [{ action: 'type', text: 'hello', windowTitle: '记事本', effect: 'none' }],
  })
  let obs = { window: '100', title: '豆包', items: [] }
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = obs; return guard.observation },
    async refreshOcr() { guard.ocr = { lines: [] }; return guard.ocr },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: 'Done' } }
  await assert.rejects(
    () => workflow('run workflow coord-first', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  await assert.rejects(
    () => workflow('run workflow type-first', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.length, 0, 'must not click or type before the window matches')
  obs = { window: '200', title: '记事本', items: [] }
  const out = await workflow('run workflow coord-first', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(calls.some((c) => c.action === 'click' && c.x === 300 && c.y === 400), true)
})

test('recorder does not flag truncation for trailing non-recordable trace entries', () => {
  const rec = new WorkflowRecorder({ goal: 'exact limit' })
  const trace = Array.from({ length: 120 }, () => ({ action: 'press', step: { action: 'press', text: 'enter', effect: 'none' } }))
  trace.push({ action: 'label', step: { action: 'label', text: 'ok' } })
  rec.addCall({ trace })
  const draft = rec.build()
  assert.equal(draft.steps.length, 120)
  assert.equal(draft.truncated, undefined)
})

test('recorder keeps the last step stable when a call is truncated mid-batch', () => {
  const rec = new WorkflowRecorder({ goal: 'truncate mid batch' })
  const first = Array.from({ length: 119 }, (_, i) => ({
    action: 'press', step: { action: 'press', text: `k${i}`, effect: 'none' },
  }))
  rec.addCall({ trace: first })
  rec.addCall({
    beforeObs: { title: '旧页面', items: [] },
    afterObs: { title: '新页面', items: [{ name: '完成提示', role: 'text', x: 10, y: 10, w: 20, h: 20 }] },
    trace: [
      { action: 'click', step: { action: 'click', x: 100, y: 100, effect: 'none' }, windowTitle: '旧页面' },
      { action: 'press', step: { action: 'press', text: 'enter', effect: 'none' }, windowTitle: '旧页面' },
    ],
  })
  const draft = rec.build()
  assert.equal(draft.steps.length, 120)
  assert.equal(draft.truncated, true)
  assert.deepEqual(draft.steps[119].expect, { stable: true }, 'truncated call must not wait for results of dropped actions')
})

test('variable binding degrades later title expectations that contain the original input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-bind-title-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    search: {
      version: 2, name: 'search', draft: false, goal: '', windowTitle: '浏览器',
      steps: [
        { action: 'type', effect: 'none', windowTitle: '浏览器', text: 'cats', field: 'query', selector: INPUT_SELECTOR, expect: { stable: true } },
        { action: 'press', effect: 'none', windowTitle: '浏览器', text: 'enter', expect: { title: 'cats - 搜索' } },
        { action: 'type', effect: 'none', windowTitle: '浏览器', text: 'done', selector: INPUT_SELECTOR, expect: { stable: true } },
      ],
      fields: ['query'],
    },
  }))
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '100', title: '浏览器', items: [inputField('100')] }; return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const waits = []
  const runStep = async (step) => {
    if (step.action === 'waitFor') waits.push(step.expect)
    return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' }
  }
  const out = await workflow('run workflow search with dogs', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(waits.some((e) => e && e.title === 'cats - 搜索'), false, 'old variable-derived title expectation must be degraded')
  assert.ok(waits.some((e) => e && e.stable === true), 'degraded step checks stable UI instead')
})

test('first step accepts the same recorded window id when only the title changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-hwnd-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'doc-window', goal: 'x', windowTitle: '无标题 - 记事本',
    steps: [{ action: 'click', coords: { x: 120, y: 240 }, windowTitle: '无标题 - 记事本', windowId: '200', effect: 'none' }],
  })
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '200', title: 'notes.txt - 记事本', items: [] }; return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: 'Done' } }
  const out = await workflow('run workflow doc-window', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(calls.some((c) => c.action === 'click' && c.x === 120 && c.y === 240), true, 'same hwnd accepted despite title change')
})

test('later steps accept a recorded windowId when its title changed mid-workflow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cross-hwnd-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    'cross-hwnd': {
      version: 2, name: 'cross-hwnd', draft: false, goal: '', windowTitle: '主窗口',
      steps: [
        { action: 'click', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '打开', role: 'button' }, expect: { stable: true } },
        { action: 'click', effect: 'none', windowTitle: '旧页面标题', windowId: '200', selector: { name: '确定', role: 'button' }, expect: { stable: true } },
      ],
    },
  }))
  const itemOpen = { name: '打开', role: 'button', x: 100, y: 200, w: 40, h: 20, invoke: true, target: { window: '100' } }
  const itemOk = { name: '确定', role: 'button', x: 500, y: 600, w: 40, h: 20, invoke: true, target: { window: '200' } }
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() {
      n += 1
      guard.observation = n === 1
        ? { window: '100', title: '主窗口', items: [itemOpen, itemOk] }
        : { window: '200', title: '新页面标题', items: [itemOpen, itemOk] }
      return guard.observation
    },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  const out = await workflow('run workflow cross-hwnd', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(calls.some((c) => c.action === 'click' && c.text === '确定'), true, 'second window accepted by windowId despite title change')
})

test('classic workflow open step resets the expected window for later clicks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-classic-open-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({ 'open-flow': ['click 打开', 'open notepad', 'click 确定'] }))
  const obsList = [
    { window: '100', title: '旧窗口', items: [{ name: '打开', role: 'button', x: 10, y: 10, w: 20, h: 20, target: { window: '100' } }] },
    { window: '200', title: '记事本', items: [{ name: '确定', role: 'button', x: 10, y: 10, w: 20, h: 20, target: { window: '200' } }] },
  ]
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = obsList[Math.min(n++, obsList.length - 1)]; return guard.observation },
    findLabel(text) { return guard.observation.items.find((it) => it.name === text) || null },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: 'Done' } }
  const out = await workflow('run workflow open-flow', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.ok(calls.some((c) => c.action === 'open' && c.text === 'notepad'))
  assert.ok(calls.some((c) => c.action === 'click' && c.text === '确定'))
})

test('multi-step call attributes derived expectations only to the last step', () => {
  const rec = new WorkflowRecorder({ goal: 'type then enter' })
  rec.addCall({
    beforeObs: { title: '旧页面', items: [] },
    afterObs: { title: '新页面', items: [{ name: 'cats', role: 'text', x: 10, y: 10, w: 20, h: 20 }] },
    trace: [
      { action: 'type', step: { action: 'type', text: 'cats', effect: 'none' }, item: null, windowTitle: '旧页面' },
      { action: 'press', step: { action: 'press', text: 'enter', effect: 'none' }, item: null, windowTitle: '旧页面' },
    ],
  })
  const draft = rec.build()
  assert.equal(draft.steps.length, 2)
  assert.deepEqual(draft.steps[0].expect, { stable: true }, 'first step must not wait for UI produced by the last step')
  assert.deepEqual(draft.steps[1].expect, { title: '新页面' })
})

test('successful waitFor whose state text mentions timed out is not treated as a missed expectation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-wait-msg-'))
  writeFileSync(join(dir, 'workflows.json'), JSON.stringify({
    'msg-flow': {
      version: 2, name: 'msg-flow', draft: false, goal: '', windowTitle: '聊天',
      steps: [
        {
          action: 'press', effect: 'none', windowTitle: '聊天', text: 'enter',
          expect: { text: 'timed out error', ocr: true },
        },
      ],
    },
  }))
  const guard = {
    observation: null, ocr: null,
    async map() { return { window: '100', title: '聊天', items: [] } },
    async refreshOcr() { return { lines: [] } },
  }
  const runStep = async (step) => {
    if (step.action === 'waitFor') return { result: 'waitFor satisfied after 120ms (text "timed out")' }
    return { result: 'Done' }
  }
  const out = await workflow('run workflow msg-flow', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
})

test('truncated 96-char recorded title matches a longer live window title by prefix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-long-title-'))
  const recordedTitle = 'A very long browser page title '.repeat(6).replace(/\s+/g, ' ').trim().slice(0, 96)
  assert.equal(recordedTitle.length, 96)
  saveWorkflowDraft(dir, {
    version: 2, name: 'long-title', goal: 'x', windowTitle: recordedTitle,
    steps: [{ action: 'click', coords: { x: 50, y: 60 }, windowTitle: recordedTitle, effect: 'none' }],
  })
  let liveTitle = `${recordedTitle} - the rest of a very long title`
  let calls = []
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '500', title: liveTitle, items: [] }; return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const runStep = async (step) => { calls.push(step); return { result: 'Done' } }
  const out = await workflow('run workflow long-title', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(calls.some((c) => c.action === 'click'), true)
  liveTitle = 'Some unrelated window'
  calls = []
  await assert.rejects(
    () => workflow('run workflow long-title', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
})

test('recorder does not flag truncation for skipped sensitive or invalid entries after 120 steps', () => {
  const rec = new WorkflowRecorder({ goal: 'exact limit skipped tail' })
  const trace = Array.from({ length: 120 }, () => ({ action: 'press', step: { action: 'press', text: 'enter', effect: 'none' } }))
  trace.push({ action: 'click', step: { action: 'click', x: 10, y: 10, effect: 'none' }, item: { name: '密码', isPassword: true } })
  trace.push({ action: 'click', step: { action: 'click', effect: 'none' }, item: null })
  rec.addCall({ trace })
  const draft = rec.build()
  assert.equal(draft.steps.length, 120)
  assert.equal(draft.truncated, undefined)
})

test('first step rejects a different recorded windowId when no title was recorded', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-hwnd-mismatch-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'hwnd-only', goal: 'x', windowTitle: '',
    steps: [{ action: 'click', coords: { x: 120, y: 240 }, windowId: '200', effect: 'none' }],
  })
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '999', title: '', items: [] }; return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: 'Done' } }
  await assert.rejects(
    () => workflow('run workflow hwnd-only', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'click'), false, 'must not click blindly in a different window')
})

test('single-variable workflow accepts documented named "with field=value" form and keeps raw values literal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-single-named-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'single-input', goal: 'x',
    steps: [{ action: 'type', text: 'cats', field: 'query', effect: 'none', selector: INPUT_SELECTOR, expect: { stable: true } }],
  })
  const types = []
  const runStep = async (step) => { if (step.action === 'type') types.push(step.text); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  const guard = { observation: { window: '1', title: 'app', items: [inputField('1')] }, ocr: null, async map() { return guard.observation }, async refreshOcr() { return { lines: [] } } }
  await workflow('run workflow single-input with query=dogs', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(types.pop(), 'dogs')
  await workflow('run workflow single-input with a=b', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(types.pop(), 'a=b')
})

test('replay fails closed when the foreground window identity cannot be verified', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-window-missing-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'window-missing', goal: 'x', windowTitle: '主窗口',
    steps: [
      { action: 'click', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '打开', role: 'button' }, expect: { stable: true } },
      { action: 'click', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '确定', role: 'button' }, expect: { stable: true } },
    ],
  })
  const itemOpen = { name: '打开', role: 'button', x: 100, y: 200, w: 40, h: 20, invoke: true, target: { window: '100' } }
  const itemOk = { name: '确定', role: 'button', x: 300, y: 400, w: 40, h: 20, invoke: true, target: { window: '100' } }
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() {
      n += 1
      guard.observation = n === 1
        ? { window: '100', title: '主窗口', items: [itemOpen, itemOk] }
        : { window: null, title: '主窗口', items: [itemOpen, itemOk] }
      return guard.observation
    },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow window-missing', { directory: dir, guard, runStep, check: () => {} }),
    /could not be verified/,
  )
  assert.equal(calls.some((c) => c.action === 'click' && c.text === '确定'), false, 'must not click the second control when the window cannot be verified')
})

test('waitFor title expectation tolerates collapsed whitespace in real window titles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.foreground = async () => ({ hwnd: '100', title: '我的  文档\t -  记事本', process: 'notepad.exe', pid: 1, rect: [0, 0, 1000, 1000] })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const t0 = performance.now()
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { title: '我的 文档 - 记事本' }, timeoutMs: 800, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor satisfied.*title matched/)
  assert.equal(out.notes.length, 0)
  assert.ok(performance.now() - t0 < 500, 'matched on the first poll instead of timing out')
})

test('rich replay fuzzy selector prefers a control containing the full recorded name over a smaller partial match', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-fuzzy-order-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'fuzzy-order', goal: 'x', windowTitle: '聊天',
    steps: [{ action: 'click', effect: 'none', windowTitle: '聊天', windowId: '100', selector: { name: '发送消息', role: 'button' }, expect: { stable: true } }],
  })
  const shortBtn = { name: '发送', role: 'button', x: 10, y: 10, w: 20, h: 20, invoke: true, target: { window: '100' } }
  const longBtn = { name: '发送消息到群', role: 'button', x: 700, y: 800, w: 60, h: 30, invoke: true, target: { window: '100' } }
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '100', title: '聊天', items: [shortBtn, longBtn] }; return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const clicks = []
  const runStep = async (step) => { if (step.action === 'click') clicks.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  const out = await workflow('run workflow fuzzy-order', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].x, 700, 'must click the control whose label contains the full recorded name')
})

test('rich replay fuzzy selector does not degrade a 4-char label to a shorter 2-char control', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-fuzzy-short-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'fuzzy-short', goal: 'x', windowTitle: '聊天',
    steps: [{ action: 'click', effect: 'none', windowTitle: '聊天', windowId: '100', selector: { name: '发送消息', role: 'button' }, expect: { stable: true } }],
  })
  const shortBtn = { name: '发送', role: 'button', x: 10, y: 10, w: 20, h: 20, invoke: true, target: { window: '100' } }
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '100', title: '聊天', items: [shortBtn] }; return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const clicks = []
  const runStep = async (step) => { if (step.action === 'click') clicks.push(step); return { result: 'Done' } }
  await assert.rejects(() => workflow('run workflow fuzzy-short', { directory: dir, guard, runStep, check: () => {} }), /not found|failed/i)
  assert.equal(clicks.length, 0, 'must not click an unrelated shorter control')
})

test('rich replay fails closed instead of clicking cached items when the fresh UIA scan fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-map-fail-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'map-fail', goal: 'x', windowTitle: '聊天',
    steps: [{ action: 'click', effect: 'none', windowTitle: '聊天', windowId: '100', selector: { name: '发送', role: 'button' }, expect: { stable: true } }],
  })
  const staleBtn = { name: '发送', role: 'button', x: 10, y: 10, w: 20, h: 20, invoke: true, target: { window: '100' } }
  const guard = {
    observation: { window: '100', title: '聊天', items: [staleBtn] }, ocr: null,
    async map() { throw Error('UIA host unavailable') },
    async refreshOcr() { guard.ocr = { window: '100', title: '聊天', lines: [] }; return guard.ocr },
  }
  const clicks = []
  const runStep = async (step) => { if (step.action === 'click') clicks.push(step); return { result: 'Done' } }
  await assert.rejects(() => workflow('run workflow map-fail', { directory: dir, guard, runStep, check: () => {} }), /not found|failed/i)
  assert.equal(clicks.length, 0, 'must not click cached controls after a failed fresh scan')
})

test('rich replay OCR fallback verifies the recorded title against a fresh window, not stale UIA title', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-ocr-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'ocr-window', goal: 'x', windowTitle: '聊天',
    steps: [{ action: 'click', effect: 'none', windowTitle: '聊天', selector: { name: '发送', role: 'ocr-text' }, expect: { stable: true } }],
  })
  const ocrLine = { name: '发送', role: 'ocr-text', source: 'ocr', x: 500, y: 600, w: 40, h: 20, target: { window: '200' } }
  const guard = {
    observation: { window: '100', title: '旧窗口', items: [] }, ocr: null,
    async map() { return { window: '200', title: '聊天', items: [] } },
    async refreshOcr() { guard.ocr = { window: '200', lines: [ocrLine] }; return guard.ocr },
  }
  const clicks = []
  const runStep = async (step) => { if (step.action === 'click') clicks.push(step); return { result: 'Done' } }
  const out = await workflow('run workflow ocr-window', { directory: dir, guard, runStep, check: () => {} })
  assert.match(out, /^Workflow complete/)
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].x, 500)
})

test('setValue rechecks the expected window after the fresh control lookup before writing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-setvalue-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'setvalue-window', goal: 'x', windowTitle: '主窗口',
    steps: [{ action: 'setValue', text: 'hello', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '输入框', role: 'edit' }, expect: { stable: true } }],
  })
  const field = { name: '输入框', role: 'edit', x: 100, y: 100, w: 200, h: 30, settable: true, iid: 'iid-1', target: { window: '999' } }
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() {
      n += 1
      guard.observation = n === 1
        ? { window: '100', title: '主窗口', items: [] }
        : { window: '999', title: '其他窗口', items: [field] }
      return guard.observation
    },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow setvalue-window', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'setValue' || c.action === 'type'), false, 'must not write into a different window')
})

test('OCR click fallback verifies the OCR window instead of the stale UIA observation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-ocr-window-race-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'ocr-window-race', goal: 'x', windowTitle: '主窗口',
    steps: [
      { action: 'click', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '打开', role: 'button' }, expect: { stable: true } },
      { action: 'click', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '确定', role: 'button' }, expect: { stable: true } },
    ],
  })
  const openBtn = { name: '打开', role: 'button', x: 100, y: 100, w: 40, h: 20, invoke: true, target: { window: '100' } }
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() {
      n += 1
      guard.observation = n === 1
        ? { window: '100', title: '主窗口', items: [openBtn] }
        : { window: '100', title: '主窗口', items: [] }
      return guard.observation
    },
    async refreshOcr() {
      guard.ocr = { window: '200', title: '其他窗口', lines: [{ name: '确定', role: 'ocr-text', source: 'ocr', x: 500, y: 500, w: 40, h: 20, target: { window: '200' } }] }
      return guard.ocr
    },
  }
  const calls = []
  const runStep = async (step) => { if (step.action === 'click') calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow ocr-window-race', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'click' && c.x === 500), false, 'must not click OCR coordinates from a different window')
})

test('workflow OCR fallback does not click stale OCR lines when the forced refresh fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-ocr-stale-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'ocr-stale', goal: 'x', windowTitle: '聊天', windowId: '100',
    steps: [{ action: 'click', effect: 'none', windowTitle: '聊天', windowId: '100', selector: { name: '发送', role: 'ocr-text' }, expect: { stable: true } }],
  })
  const guard = {
    observation: { window: '100', title: '聊天', items: [] },
    ocr: { at: performance.now(), window: '100', title: '聊天', lines: [{ name: '发送', role: 'ocr-text', source: 'ocr', x: 500, y: 500, w: 40, h: 20, target: { window: '100' } }] },
    async map() { return { window: '100', title: '聊天', items: [] } },
    async refreshOcr() { return null },
  }
  const clicks = []
  const runStep = async (step) => { if (step.action === 'click') clicks.push(step); return { result: 'Done' } }
  await assert.rejects(() => workflow('run workflow ocr-stale', { directory: dir, guard, runStep, check: () => {} }), /not found|failed/i)
  assert.equal(clicks.length, 0, 'must not click stale OCR coordinates')
})

test('setValue OCR fallback verifies the OCR window before clicking and typing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-setvalue-ocr-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'setvalue-ocr-window', goal: 'x', windowTitle: '主窗口',
    steps: [{ action: 'setValue', text: 'hello', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '输入框', role: 'edit' }, expect: { stable: true } }],
  })
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: '100', title: '主窗口', items: [] }; return guard.observation },
    async refreshOcr() {
      guard.ocr = { window: '200', title: '其他窗口', lines: [{ name: '输入框', role: 'ocr-text', source: 'ocr', x: 500, y: 500, w: 200, h: 30, target: { window: '200' } }] }
      return guard.ocr
    },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow setvalue-ocr-window', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'click' || c.action === 'type' || c.action === 'setValue'), false, 'must not click or type in a different window')
})

test('recorder does not attribute UI changes from an unrecorded sensitive action to the last kept step', () => {
  const rec = new WorkflowRecorder({ goal: 'sensitive tail' })
  const beforeObs = { window: '1', title: '旧窗口', items: [{ name: '打开', role: 'button', x: 10, y: 10, w: 20, h: 20 }] }
  const afterObs = { window: '1', title: '新窗口', items: [{ name: '打开', role: 'button', x: 10, y: 10, w: 20, h: 20 }, { name: '输入框', role: 'edit', sensitive: true }] }
  rec.addCall({
    beforeObs, afterObs,
    trace: [
      { action: 'click', step: { action: 'click', x: 10, y: 10, effect: 'none' }, item: { name: '打开', role: 'button', x: 10, y: 10, w: 20, h: 20 } },
      { action: 'type', step: { action: 'type', text: 'secret', effect: 'none' }, item: { name: '密码', role: 'edit', isPassword: true } },
    ],
  })
  // The text entry targeted a sensitive field and was not recorded; its
  // before/after snapshots still show a changed title that replay won't cause.
  const draft = rec.build()
  assert.equal(draft.steps.length, 1)
  assert.deepEqual(draft.steps[0].expect, { stable: true })
})

test('first step fails closed when its recorded window observation is unavailable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-window-null-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'window-null', goal: 'x', windowTitle: '主窗口',
    steps: [{ action: 'type', text: 'hello', effect: 'none', windowTitle: '主窗口', windowId: '100', expect: { stable: true } }],
  })
  const guard = { observation: null, ocr: null, async map() { return null }, async refreshOcr() { return { lines: [] } } }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow window-null', { directory: dir, guard, runStep, check: () => {} }),
    /could not be verified/,
  )
  assert.equal(calls.some((c) => c.action === 'type'), false, 'must not type when the recorded window cannot be verified')
})

test('setValue fallback rechecks the window after its click before typing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-setvalue-click-window-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'setvalue-click-window', goal: 'x', windowTitle: '主窗口',
    steps: [{ action: 'setValue', text: 'hello', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '输入框', role: 'edit' }, coords: { x: 100, y: 100 }, expect: { stable: true } }],
  })
  let n = 0
  const guard = {
    observation: null, ocr: null,
    async map() {
      n += 1
      // Calls 1-4 see the recorded window; the call after the click sees a new window.
      guard.observation = n >= 5
        ? { window: '200', title: '其他窗口', items: [] }
        : { window: '100', title: '主窗口', items: [] }
      return guard.observation
    },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await assert.rejects(
    () => workflow('run workflow setvalue-click-window', { directory: dir, guard, runStep, check: () => {} }),
    /active window changed/,
  )
  assert.equal(calls.some((c) => c.action === 'click'), true)
  assert.equal(calls.some((c) => c.action === 'type'), false, 'must not type after the click if the foreground window changed')
})

test('approval panel resolves cancelled immediately when the signal is already aborted', async () => {
  const ac = new AbortController()
  ac.abort()
  const out = await askPanel({ title: 'test' }, ac.signal)
  assert.equal(out, 'cancelled')
})

test('successful waitFor whose screen text literally says waitFor timed out is not a miss', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-wait-literal-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'wait-literal', goal: 'x', windowTitle: '聊天',
    steps: [{ action: 'press', effect: 'none', windowTitle: '聊天', text: 'enter', expect: { text: 'waitFor timed out', ocr: true } }],
  })
  const guard = { observation: null, ocr: null, async map() { return { window: '100', title: '聊天', items: [] } }, async refreshOcr() { return { lines: [] } } }
  let waits = 0
  const runStep = async (step) => {
    if (step.action === 'waitFor') {
      waits += 1
      return { result: 'waitFor satisfied after 120ms (text "waitFor timed out" appear): found "waitFor timed out"', notes: [] }
    }
    return { result: 'Done' }
  }
  const out = await workflow('run workflow wait-literal', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(waits, 1)
  assert.equal(out, 'Workflow complete')
})

test('variable binding degrades exact one-character expectations from the original input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-var-onechar-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'onechar', goal: 'x', windowTitle: '搜索',
    steps: [
      { action: 'type', text: 'a', field: 'query', effect: 'none', windowTitle: '搜索', windowId: '100', selector: INPUT_SELECTOR, expect: { stable: true } },
      { action: 'press', text: 'enter', effect: 'send', windowTitle: '搜索', windowId: '100', expect: { text: 'a', ocr: true } },
    ],
  })
  const guard = { observation: null, ocr: null, async map() { guard.observation = { window: '100', title: '搜索', items: [inputField('100')] }; return guard.observation }, async refreshOcr() { return { lines: [] } } }
  const waits = []
  const runStep = async (step) => {
    if (step.action === 'waitFor') waits.push(step.expect)
    return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' }
  }
  const out = await workflow('run workflow onechar with b', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(out, 'Workflow complete')
  assert.equal(waits.some((e) => e && e.text === 'a'), false, 'stale one-char expectation must be degraded')
  assert.ok(waits.some((e) => e && e.stable === true))
})

test('recorded wait step with null seconds uses the 0.4s default instead of skipping the wait', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-wait-null-'))
  saveWorkflowDraft(dir, { version: 2, name: 'wait-null', goal: 'x', steps: [{ action: 'wait', seconds: null }] })
  const guard = { observation: null, ocr: null, async map() { return { window: '1', title: 'app', items: [] } } }
  const runStep = async (step) => ({ result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' })
  const t0 = performance.now()
  const out = await workflow('run workflow wait-null', { directory: dir, guard, runStep, check: () => {} })
  const took = performance.now() - t0
  assert.equal(out, 'Workflow complete')
  assert.ok(took >= 300, `expected default wait around 400ms, got ${Math.round(took)}ms`)
})

test('recorder prefers exact click target across snapshots over stale shorter beforeObs match', () => {
  const beforeObs = { window: '1', title: 'app', items: [{ id: 1, name: '发送', role: 'button', x: 10, y: 10, w: 40, h: 20 }] }
  const afterObs = { window: '1', title: 'app', items: [{ id: 2, name: '发送消息', role: 'button', x: 20, y: 20, w: 60, h: 20 }] }
  const rec = new WorkflowRecorder({ goal: '发送消息' })
  rec.addCall({
    beforeObs, afterObs,
    trace: [{ action: 'click', step: { action: 'click', text: '发送消息', effect: 'none' }, item: null }],
  })
  const step = rec.build().steps[0]
  assert.deepEqual(step.selector, { name: '发送消息', role: 'button' })
})

test('recorder keeps input values beyond char 60 in title expectations so variable binding degrades them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-title-long-'))
  const beforeObs = { window: '1', title: 'app', items: [] }
  const title = `${'x'.repeat(62)}cats - 搜索`
  const afterObs = { window: '1', title, items: [] }
  const rec = new WorkflowRecorder({ goal: 'search cats' })
  rec.addCall({
    beforeObs, afterObs,
    trace: [{ action: 'type', step: { action: 'type', text: 'cats', effect: 'none' }, item: { name: '输入框', role: 'edit' } }],
  })
  const draft = rec.build()
  assert.equal(draft.steps[0].expect.title, title)
  const saved = saveWorkflowDraft(dir, draft)
  await workflow('name workflow ' + saved.name + ' search-title', { directory: dir })
  await workflow('set workflow search-title input 1 query', { directory: dir })
  const waits = []
  const guard = { observation: null, ocr: null, async map() { guard.observation = { window: '1', title: 'app', items: [inputField('1')] }; return guard.observation } }
  await workflow('run workflow search-title with query=dogs', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => { if (step.action === 'waitFor') waits.push(step.expect); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } },
  })
  assert.equal(waits.some((e) => e && e.title === title), false, 'old title expectation containing the variable must be degraded')
  assert.ok(waits.some((e) => e && e.stable === true))
})

test('waitFor role-mismatched UIA control does not block OCR fallback when ocr:true', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => [{ name: '完成', role: 'text', x: 100, y: 100, w: 80, h: 30 }]
  driver.ocr = async () => ({ lines: [{ text: '完成', x: 100, y: 100, w: 80, h: 30 }] })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '完成', role: 'button', ocr: true }, timeoutMs: 800, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor satisfied/)
})

test('waitFor ocr:true does not reuse stale OCR when the forced refresh fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => [{ name: '其他', role: 'text', x: 100, y: 100, w: 80, h: 30 }]
  driver.ocr = async () => null
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  guard.ocr = {
    at: performance.now(), window: '999', title: 'other window',
    lines: [{ name: '完成', role: 'ocr-text', source: 'ocr', x: 100, y: 100, w: 80, h: 30, target: { window: '999' } }],
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '完成', role: 'button', ocr: true }, timeoutMs: 250, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor timed out/)
})

test('waitFor state=disappear with ocr:true does not succeed on a throttled poll without fresh OCR', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  driver.ocr = async () => ({ lines: [{ text: '处理中', x: 100, y: 100, w: 80, h: 30 }] })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '处理中', ocr: true, state: 'disappear' }, timeoutMs: 320, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor timed out/, 'throttled polls must not treat skipped OCR as text disappearance')
})

test('waitFor OCR fallback sees fresh text after the active window changes to a new dialog', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.foreground = async () => ({ hwnd: '200', title: '新对话框', process: 'app.exe', pid: 1, rect: [0, 0, 1000, 1000] })
  driver.uia = async () => []
  driver.ocr = async () => ({ lines: [{ text: '完成', x: 100, y: 100, w: 80, h: 30 }] })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  // The bound observation still describes the previous window while the new
  // dialog (different hwnd) is now in the foreground.
  guard.observation = { window: '100', title: '旧窗口', items: [], at: performance.now(), expiresAt: performance.now() + 60000 }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '完成', ocr: true }, timeoutMs: 700, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor satisfied/)
  assert.equal(out.notes.length, 0)
})

test('double_click and right_click by label keep their action instead of degrading to single click', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await engine.runSteps([{ action: 'double_click', text: 'Save', effect: 'none' }], { skipReview: true, verify: false })
  await engine.runSteps([{ action: 'right_click', text: 'Save', effect: 'none' }], { skipReview: true, verify: false })
  const clicks = driver.calls.filter((c) => c[0] === 'click').map((c) => c[1])
  assert.equal(clicks.length, 2)
  assert.equal(clicks[0].button, 'left')
  assert.equal(clicks[0].count, 2, 'double_click should send a left double-click')
  assert.equal(clicks[1].button, 'right')
  assert.equal(clicks[1].count, 1, 'right_click should send a right click')
})

test('click by name does not use stale OCR coordinates when the forced refresh fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => [{ name: '其他', role: 'button', x: 100, y: 100, w: 80, h: 30 }]
  driver.ocr = async () => null
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  guard.ocr = {
    at: performance.now(), window: '100', title: 'Test Window',
    lines: [{ name: '旧按钮', role: 'ocr-text', source: 'ocr', x: 500, y: 500, w: 80, h: 30, target: { window: '100' } }],
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  await assert.rejects(
    () => engine.runSteps([{ action: 'click', text: '旧按钮', effect: 'none' }], { skipReview: true, verify: false }),
    /No control named/,
  )
  assert.equal(driver.calls.some((c) => c[0] === 'click'), false, 'must not click stale OCR coordinates')
})

test('recorder keeps final expectation stable when a skipped sensitive action ran and mutated the UI', () => {
  const beforeObs = { window: '1', title: '登录', items: [] }
  const afterObs = { window: '1', title: '已提交登录', items: [] }
  const rec = new WorkflowRecorder({ goal: 'login flow' })
  rec.addCall({
    beforeObs, afterObs,
    trace: [
      { action: 'click', step: { action: 'click', x: 10, y: 10, effect: 'none' }, item: { name: '密码', role: 'edit', isPassword: true }, result: 'Clicked', mutated: true },
      { action: 'press', step: { action: 'press', text: 'enter', effect: 'none' }, item: null, result: 'Pressed', mutated: true },
    ],
  })
  const step = rec.build().steps[0]
  assert.equal(step.action, 'press')
  assert.deepEqual(step.expect, { stable: true }, 'live skipped sensitive change must not leak into the derived title expectation')
})

test('classic replay compares window ids as strings between UIA target and foreground snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-classic-window-type-'))
  await workflow('save workflow classic-type ["click 发送","click 发送"]', { directory: dir })
  const calls = []
  const guard = {
    observation: null,
    async map() { return { window: '100', title: 'app', items: [] } },
    findLabel() { return { name: '发送', x: 10, y: 20, target: { window: 100 } } },
  }
  const out = await workflow('run workflow classic-type', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => { calls.push(step); return 'Invoked' },
  })
  assert.equal(out, 'Workflow complete')
  assert.equal(calls.filter((c) => c.action === 'click').length, 2)
})

test('rich replay pre-wait omits CDP selector role so UIA fallback is not blocked by role-name mismatch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cdp-role-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'cdp-role', draft: false, goal: 'click search',
    steps: [{ action: 'click', effect: 'none', windowTitle: 'app', windowId: '1',
      selector: { name: '搜索', role: 'textbox', source: 'cdp' },
      expect: { stable: true } }],
  })
  const waits = []
  const calls = []
  const guard = {
    observation: { window: '1', title: 'app', items: [{ name: '搜索', role: 'edit', x: 10, y: 20, w: 40, h: 20, target: { window: '1' } }] },
    ocr: null,
    async map() { return { window: '1', title: 'app', items: [{ name: '搜索', role: 'edit', x: 10, y: 20, w: 40, h: 20, target: { window: '1' } }] } },
  }
  await workflow('run workflow cdp-role', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => {
      if (step.action === 'waitFor') waits.push(step.expect)
      else calls.push(step)
      return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' }
    },
  })
  assert.ok(waits.some((e) => e && e.text === '搜索' && e.role === undefined), 'pre-wait should not carry CDP role into UIA waitFor')
  assert.ok(calls.some((c) => c.action === 'click'))
})

test('recorder keeps setValue on a normal control even when the focused field is sensitive', () => {
  const beforeObs = { window: '1', title: '表单', items: [], focus: { field: { name: '密码', role: 'edit', sensitive: true } } }
  const afterObs = { window: '1', title: '表单', items: [{ id: 2, name: '搜索框', role: 'edit', x: 10, y: 20, w: 100, h: 30 }] }
  const rec = new WorkflowRecorder({ goal: 'fill search' })
  rec.addCall({
    beforeObs, afterObs,
    trace: [{ action: 'setValue', step: { action: 'setValue', text: 'hello', effect: 'none' }, item: { name: '搜索框', role: 'edit', settable: true } }],
  })
  const draft = rec.build()
  assert.equal(draft.steps.length, 1)
  assert.equal(draft.steps[0].action, 'setValue')
  assert.equal(draft.steps[0].text, 'hello')
  assert.deepEqual(draft.steps[0].selector, { name: '搜索框', role: 'edit' })
})

test('first step with only windowId fails closed when live observation has no window identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-window-null-id-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'window-id-null', goal: 'x',
    steps: [{ action: 'click', coords: { x: 120, y: 240 }, windowId: '200', effect: 'none', expect: { stable: true } }],
  })
  const calls = []
  const guard = {
    observation: null, ocr: null,
    async map() { guard.observation = { window: null, title: 'app', items: [] }; return guard.observation },
  }
  await assert.rejects(
    () => workflow('run workflow window-id-null', { directory: dir, guard, check: () => {}, runStep: async (step) => { calls.push(step); return { result: 'Done' } } }),
    /could not be verified/,
  )
  assert.equal(calls.length, 0, 'must not click when live window identity is missing')
})

test('waitFor falls back to UIA when browser page DOM lacks the text (e.g. browser chrome controls)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => [{ name: '返回', role: 'button', x: 20, y: 20, w: 40, h: 30 }]
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const browser = { enabled: true, async attachForForeground() { return {} }, async hasText() { return false } }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '返回', role: 'button' }, timeoutMs: 900, intervalMs: 50, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor satisfied/)
})

test('waitFor state=disappear does not report success when DOM is gone but UIA still shows the text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => [{ name: '返回', role: 'button', x: 20, y: 20, w: 40, h: 30 }]
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const browser = { enabled: true, async attachForForeground() { return {} }, async hasText() { return true } }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  const out = await engine.runSteps(
    [{ action: 'waitFor', expect: { text: '返回', role: 'button', state: 'disappear' }, timeoutMs: 450, intervalMs: 60, effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.match(out.result, /waitFor timed out/)
})

test('variable binding degrades a longer expectation containing a single-char original input as a token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-var-onechar-token-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'onechar-token', draft: false, goal: 'x',
    steps: [
      { action: 'type', text: 'a', field: 'query', effect: 'none', selector: INPUT_SELECTOR, expect: { stable: true } },
      { action: 'press', text: 'enter', effect: 'none', expect: { text: '搜索 a', ocr: true } },
    ],
  })
  const waits = []
  const guard = { observation: null, ocr: null, async map() { return { window: '1', title: 'app', items: [inputField('1')] } } }
  await workflow('run workflow onechar-token with query=b', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => { if (step.action === 'waitFor') waits.push(step.expect); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } },
  })
  assert.equal(waits.some((e) => e && e.text === '搜索 a'), false, 'token containing old one-char input must degrade')
  assert.ok(waits.some((e) => e && e.stable === true))
})

test('variable binding does not degrade unrelated text that merely contains a single-char original input', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-var-onechar-unrelated-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'onechar-unrelated', draft: false, goal: 'x',
    steps: [
      { action: 'type', text: 'a', field: 'query', effect: 'none', selector: INPUT_SELECTOR, expect: { stable: true } },
      { action: 'press', text: 'enter', effect: 'none', expect: { text: 'data', ocr: true } },
    ],
  })
  const waits = []
  const guard = { observation: null, ocr: null, async map() { return { window: '1', title: 'app', items: [inputField('1')] } } }
  await workflow('run workflow onechar-unrelated with query=b', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => { if (step.action === 'waitFor') waits.push(step.expect); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } },
  })
  assert.ok(waits.some((e) => e && e.text === 'data'), 'unrelated text expectation should stay active')
})

test('recorder drops setValue without a resolved non-sensitive target and does not persist its text', () => {
  const beforeObs = { window: '1', title: 'login', items: [] }
  const afterObs = { window: '1', title: 'login', items: [{ id: 1, name: '密码', role: 'edit', sensitive: true, isPassword: true }] }
  const rec = new WorkflowRecorder({ goal: 'set secret' })
  rec.addCall({
    beforeObs, afterObs,
    trace: [{ action: 'setValue', step: { action: 'setValue', text: 's3cr3t', effect: 'none' }, item: null, mutated: true, result: 'Set value' }],
  })
  const draft = rec.build()
  assert.equal(draft, null, 'unresolved sensitive setValue should leave no draft step')
})

test('rich replay hands a recorded CDP-only click to the engine text click when UIA/OCR miss', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-cdp-replay-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'cdp-only', draft: false, goal: 'click cdp button',
    steps: [{ action: 'click', effect: 'none', windowTitle: 'app', windowId: '1',
      selector: { name: '提交订单', role: 'button', source: 'cdp' },
      expect: { stable: true } }],
  })
  const clicks = []
  const guard = { observation: null, ocr: null, async map() { guard.observation = { window: '1', title: 'app', items: [] }; return guard.observation }, async refreshOcr() { guard.ocr = { lines: [], window: '1', title: 'app' }; return guard.ocr } }
  const out = await workflow('run workflow cdp-only', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => {
      if (step.action === 'click') clicks.push(step)
      return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Browser DOM clicked "提交订单"' }
    },
  })
  assert.equal(out, 'Workflow complete')
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].text, '提交订单')
  assert.equal(clicks[0].x, undefined, 'must let the engine resolve the DOM ref fresh instead of using stale coords')
})

test('browser DOM text lane supports double_click and right_click as well as click', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const browserClicks = []
  const browser = {
    enabled: true,
    async attachForForeground() { return {} },
    current() { return { observationId: 'obs1' } },
    async observe() { return { observationId: 'obs1' } },
    findRefByText(text) { return text === '项目' ? { ref: 'b1_1', name: '项目', role: 'button' } : null },
    resolveRef(ref) { return { item: { ref, name: '项目', role: 'button' } } },
    async clickRef(ref, opts) { browserClicks.push({ ref, ...opts }) },
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  await engine.runSteps([{ action: 'double_click', text: '项目', effect: 'none' }], { skipReview: true, verify: false })
  await engine.runSteps([{ action: 'right_click', text: '项目', effect: 'none' }], { skipReview: true, verify: false })
  assert.deepEqual(browserClicks.map((c) => [c.button, c.count]), [['left', 2], ['right', 1]])
  assert.equal(driver.calls.some((c) => c[0] === 'click' || c[0] === 'double_click' || c[0] === 'right_click'), false, 'must not fall back to OS mouse when CDP text lane matched')
})

test('browser_ref sensitive flag is preserved in execution trace and skipped by recording', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  let clicked = 0
  const browser = {
    enabled: true,
    async attachForForeground() { return {} },
    current() { return { observationId: 'obs1' } },
    async observe() { return { observationId: 'obs1' } },
    resolveRef(ref) { return { item: { ref, name: '[password field]', role: 'edit', sensitive: true } } },
    async clickRef() { clicked += 1 },
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  const out = await engine.runSteps([{ action: 'click', browser_ref: 'b1_1', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(clicked, 1)
  assert.equal(out.trace?.[0]?.item?.sensitive, true)
  const rec = new WorkflowRecorder({ goal: 'focus password' })
  rec.addCall({
    trace: out.trace,
    beforeObs: { title: 'app', window: '1', items: [] },
    afterObs: { title: 'app', window: '1', items: [] },
  })
  assert.equal(rec.steps.length, 0, 'sensitive browser targets must never be recorded')
})

test('browser_text/browserText precedence and browser_ref clearing agree between validation and engine', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const looked = []
  const typed = []
  const browser = {
    enabled: true,
    async attachForForeground() { return {} },
    current() { return { observationId: 'obs1' } },
    resolveRef(ref) { return { item: { ref, name: '搜索框', role: 'textbox' } } },
    findRefByText(text) { looked.push(text); return { ref: 'b1_3', name: '搜索框', role: 'textbox' } },
    async typeRef(ref, text) { typed.push([ref, text]) },
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  await engine.runSteps(
    [{ action: 'type', text: '', browser_text: '搜索框', browserText: '   ', effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.deepEqual(looked, ['搜索框'], 'snake_case browser_text wins consistently in validation and execution')
  assert.deepEqual(typed[0], ['b1_3', ''], 'empty text clears the browser DOM field')
  await engine.runSteps(
    [{ action: 'type', text: '', browser_ref: 'b1_3', effect: 'none' }],
    { skipReview: true, verify: false },
  )
  assert.deepEqual(typed[1], ['b1_3', ''], 'browser_ref also allows clearing via empty type text')
})

test('explicit OCR action clears stale guard.ocr on browser DOM and unavailable early returns', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const oldOcr = {
    at: performance.now(), window: '100', title: 'Test Window', screenKey: '0,0,1000,1000',
    lines: [{ name: '旧文字', role: 'ocr-text', x: 100, y: 100, w: 50, h: 20 }],
  }
  guard.ocr = oldOcr
  const browser = {
    enabled: true,
    async attachForForeground() { return {} },
    current() { return { page: { text: 'Page DOM text' } } },
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  const out = await engine.perform({ action: 'ocr', effect: 'none' })
  assert.match(out, /Browser page text/)
  assert.equal(guard.ocr, null, 'DOM OCR early return must drop previous Windows OCR cache')
  guard.ocr = oldOcr
  engine.browser = { enabled: false }
  const out2 = await engine.perform({ action: 'ocr', effect: 'none' })
  assert.match(out2, /Screen OCR is not available/)
  assert.equal(guard.ocr, null, 'unavailable OCR early return must drop previous cache')
})

test('browser click-by-text preserves sensitive flag in trace and skips recording', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  driver.uia = async () => []
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  let clicked = 0
  const browser = {
    enabled: true,
    async attachForForeground() { return {} },
    current() { return { observationId: 'obs1' } },
    async observe() { return { observationId: 'obs1' } },
    findRefByText(text) {
      return text === '[password field]' ? { ref: 'b1_1', name: '[password field]', role: 'edit', sensitive: true } : null
    },
    async clickRef() { clicked += 1 },
  }
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false, browser })
  const out = await engine.runSteps([{ action: 'click', text: '[password field]', effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(clicked, 1)
  assert.equal(out.trace?.[0]?.item?.sensitive, true)
  const rec = new WorkflowRecorder({ goal: 'focus password' })
  rec.addCall({
    trace: out.trace,
    beforeObs: { title: 'app', window: '1', items: [] },
    afterObs: { title: 'app', window: '1', items: [] },
  })
  assert.equal(rec.steps.length, 0, 'sensitive browser text targets must never be recorded')
})

test('WorkflowRecorder skips sensitive-looking controls even without a sensitive flag', () => {
  const rec = new WorkflowRecorder({ goal: 'sign in' })
  rec.addCall({
    trace: [{
      action: 'click',
      step: { action: 'click', effect: 'none' },
      item: { name: 'Password', role: 'edit', automationId: 'passwordInput', x: 120, y: 240, w: 40, h: 20, target: { window: '1' } },
      result: 'Clicked Password', mutated: true, windowTitle: 'app', windowId: '1',
    }],
    beforeObs: { title: 'app', window: '1', items: [] },
    afterObs: { title: 'app', window: '1', items: [] },
  })
  assert.equal(rec.steps.length, 0, 'sensitive control names/automationIds must never enter a workflow draft')
})

test('recording a setValue keeps non-sensitive target coordinates for replay fallback', () => {
  const rec = new WorkflowRecorder({ goal: 'fill field' })
  rec.addCall({
    beforeObs: { title: 'app', window: '1', items: [] },
    afterObs: { title: 'app', window: '1', items: [] },
    trace: [{
      action: 'setValue',
      step: { action: 'setValue', text: 'hello', effect: 'none' },
      item: { name: '输入框', role: 'edit', x: 120, y: 240, w: 40, h: 20, target: { window: '1' } },
      result: 'Done', mutated: true, windowTitle: 'app', windowId: '1',
    }],
  })
  assert.equal(rec.steps.length, 1)
  assert.equal(rec.steps[0].selector.name, '输入框')
  assert.deepEqual(rec.steps[0].coords, { x: 120, y: 240 })
})

test('regionPx treats numeric string coordinates as numbers instead of string concatenation', () => {
  const guard = new Guard({ driver: mockDriver(), bounds: BOUNDS, review: 'never', settle: 0 })
  const rect = guard.regionPx({ action: 'box', x: '100', y: '200', w: '300', h: '400' })
  assert.deepEqual(rect, { x: 100, y: 200, w: 300, h: 400 })
})

test('variable binding keeps an earlier stale expectation match after checking later unrelated inputs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-var-multi-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'multi-input', draft: false, goal: 'x',
    steps: [
      { action: 'type', text: 'a', field: 'one', effect: 'none', windowTitle: 'app', windowId: '1', selector: INPUT_SELECTOR, expect: { stable: true } },
      { action: 'type', text: 'zz', field: 'two', effect: 'none', windowTitle: 'app', windowId: '1', selector: INPUT_SELECTOR, expect: { stable: true } },
      { action: 'press', text: 'enter', effect: 'none', windowTitle: 'app', windowId: '1', expect: { text: '搜索 a', ocr: true } },
    ],
  })
  const waits = []
  const guard = {
    observation: { window: '1', title: 'app', items: [inputField('1')] }, ocr: null,
    async map() { return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  await workflow('run workflow multi-input {"one":"x","two":"y"}', {
    directory: dir, guard, check: () => {},
    runStep: async (step) => {
      if (step.action === 'waitFor') waits.push(step.expect)
      return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' }
    },
  })
  assert.equal(waits.some((e) => e && e.text === '搜索 a'), false, 'stale expectation must stay degraded despite later unrelated input')
  assert.ok(waits.some((e) => e && e.stable === true))
})

test('recording a setValue with empty text keeps the clear-field step', () => {
  const rec = new WorkflowRecorder({ goal: 'clear field' })
  rec.addCall({
    beforeObs: { title: 'app', window: '1', items: [] },
    afterObs: { title: 'app', window: '1', items: [] },
    trace: [{
      action: 'setValue',
      step: { action: 'setValue', text: '', effect: 'none' },
      item: { name: '输入框', role: 'edit', x: 120, y: 240, w: 40, h: 20, target: { window: '1' } },
      result: 'Set value', mutated: true, windowTitle: 'app', windowId: '1',
    }],
  })
  assert.equal(rec.steps.length, 1)
  assert.equal(rec.steps[0].action, 'setValue')
  assert.equal(rec.steps[0].text, '')
})

test('regionPx rejects a partial drag region instead of returning NaN coordinates', () => {
  const guard = new Guard({ driver: mockDriver(), bounds: BOUNDS, review: 'never', settle: 0 })
  assert.equal(guard.regionPx({ action: 'drag', x: 100, w: 200 }), null)
})

test('regionPx rejects partial click coordinates instead of returning NaN coordinates', () => {
  const guard = new Guard({ driver: mockDriver(), bounds: BOUNDS, review: 'never', settle: 0 })
  assert.equal(guard.regionPx({ action: 'click', x: 100 }), null)
  assert.equal(guard.regionPx({ action: 'click', x: 100, y: 'bad' }), null)
})

test('setValue fallback for an empty value selects all and deletes instead of typing empty text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-setvalue-clear-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'setvalue-clear', goal: 'x', windowTitle: '主窗口',
    steps: [{ action: 'setValue', text: '', effect: 'none', windowTitle: '主窗口', windowId: '100', selector: { name: '输入框', role: 'edit' }, coords: { x: 100, y: 100 }, expect: { stable: true } }],
  })
  const guard = {
    observation: { window: '100', title: '主窗口', items: [] }, ocr: null,
    async map() { return guard.observation },
    async refreshOcr() { return { lines: [] } },
  }
  const calls = []
  const runStep = async (step) => { calls.push(step); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await workflow('run workflow setvalue-clear', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(calls.some((c) => c.action === 'type'), false, 'must not type empty text')
  assert.deepEqual(calls.filter((c) => c.action === 'press').map((c) => c.text), ['ctrl+a', 'delete'])
})

test('single-variable named input keeps commas and equals signs in the literal value', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-single-comma-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'single-comma', goal: 'x',
    steps: [{ action: 'type', text: 'cats', field: 'query', effect: 'none', windowTitle: 'app', windowId: '1', selector: INPUT_SELECTOR, expect: { stable: true } }],
  })
  const types = []
  const guard = { observation: { window: '1', title: 'app', items: [inputField('1')] }, ocr: null, async map() { return guard.observation }, async refreshOcr() { return { lines: [] } } }
  const runStep = async (step) => { if (step.action === 'type') types.push(step.text); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await workflow('run workflow single-comma with query=hello, b=2', { directory: dir, guard, runStep, check: () => {} })
  assert.equal(types.pop(), 'hello, b=2')
})

test('live preflight clears stale focus when the focus probe fails', async () => {
  const driver = mockDriver()
  driver.foreground = async () => ({ hwnd: '100', title: 'app', process: 'app' })
  let failFocus = false
  driver.focus = async () => {
    if (failFocus) throw Error('focus probe failed')
    return { hwnd: '100', rect: [0, 0, 1000, 1000], field: { name: '密码', role: 'edit', sensitive: true, rect: [10, 10, 200, 30] } }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  await guard.before({ action: 'press', text: 'tab', effect: 'none' }, { light: true })
  assert.equal(guard.focusBefore?.field?.sensitive, true)
  failFocus = true
  await guard.before({ action: 'type', text: 'hello', effect: 'none' }, { light: true })
  assert.equal(guard.focusBefore, null, 'light live path must not keep a stale sensitive focus')
  guard.focusBefore = { hwnd: '100', field: { name: '旧密码', sensitive: true } }
  await guard.assertAllowed({ action: 'type', text: 'hello', effect: 'none' })
  assert.equal(guard.focusBefore, null, 'local fast path must not keep a stale focus')
})

test('multi-variable named input keeps unknown name=value text inside a field value', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-multi-named-comma-'))
  saveWorkflowDraft(dir, {
    version: 2, name: 'multi-named-comma', goal: 'x',
    steps: [
      { action: 'type', text: 'cats', field: 'one', effect: 'none', windowTitle: 'app', windowId: '1', selector: INPUT_SELECTOR, expect: { stable: true } },
      { action: 'type', text: 'dogs', field: 'two', effect: 'none', windowTitle: 'app', windowId: '1', selector: INPUT_SELECTOR, expect: { stable: true } },
    ],
  })
  const types = []
  const guard = { observation: { window: '1', title: 'app', items: [inputField('1')] }, ocr: null, async map() { return guard.observation }, async refreshOcr() { return { lines: [] } } }
  const runStep = async (step) => { if (step.action === 'type') types.push(step.text); return { result: step.action === 'waitFor' ? 'waitFor satisfied' : 'Done' } }
  await workflow('run workflow multi-named-comma with one=hello, note=1, two=world', { directory: dir, guard, runStep, check: () => {} })
  assert.deepEqual(types, ['hello, note=1', 'world'])
})

test('an executed but unrecordable action marks the previous recorded step as visually stable only', () => {
  const rec = new WorkflowRecorder({ goal: 'x' })
  rec.addCall({
    beforeObs: { title: 'app', window: '1', items: [{ name: '打开', role: 'button', x: 10, y: 10 }] },
    afterObs: { title: 'app', window: '1', items: [{ name: '打开', role: 'button', x: 10, y: 10 }, { name: '新控件', role: 'text', x: 20, y: 20 }] },
    trace: [
      { action: 'click', step: { action: 'click', text: '打开', x: 10, y: 10, effect: 'none' }, item: { name: '打开', role: 'button', x: 10, y: 10 }, result: 'Clicked', mutated: true, windowTitle: 'app', windowId: '1' },
      { action: 'drag', step: { action: 'drag', x: 1, y: 2, w: 'bad', h: 4, effect: 'none' }, item: null, result: 'Dragged', mutated: true, windowTitle: 'app', windowId: '1' },
    ],
  })
  assert.equal(rec.steps.length, 1)
  assert.deepEqual(rec.steps[0].expect, { stable: true })
})

test('regionPx rejects non-numeric drag coordinates instead of returning NaN', () => {
  const guard = new Guard({ driver: mockDriver(), bounds: BOUNDS, review: 'never', settle: 0 })
  assert.equal(guard.regionPx({ action: 'drag', x: 'bad', y: 10, w: 20, h: 30 }), null)
})

test('OCR cache reuse fails closed when the cached title proof is missing or changed', async () => {
  const driver = {}
  let calls = 0
  driver.foreground = async () => ({ hwnd: '100', title: 'New Title' })
  driver.ocr = async () => { calls++; return { lines: [{ text: 'Fresh', x: 10, y: 10, w: 80, h: 20 }] } }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.ocr = { window: '100', screenKey: '0,0,1000,1000', at: guard.now(), lines: [{ name: 'Old' }] }
  const refreshed = await guard.refreshOcr()
  assert.equal(calls, 1, 'a cache without a title must not be reused after a title change')
  assert.equal(refreshed.title, 'New Title')
  const reused = await guard.refreshOcr()
  assert.equal(reused, refreshed)
  assert.equal(calls, 1, 'matching window + title + screen + TTL may reuse the fresh cache')
  guard.ocr.title = ''
  await guard.refreshOcr()
  assert.equal(calls, 2, 'an empty cached title must not reuse OCR on a titled window')
})

test('observation expiry and timestamp checks fail closed when time fields are missing', async () => {
  const driver = mockDriver()
  driver.foreground = async () => ({ hwnd: '100', title: 'app' })
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0, now: () => 50000 })
  const base = { id: 'obs_bad', window: '100', title: 'app', items: [{ id: 1, name: '发送', token: 'e1_1' }] }
  guard.observation = { ...base, at: 50000 }
  assert.throws(() => guard.resolveToken('e1_1'), (e) => e.code === 'STALE_OBSERVATION' && /no valid expiry/.test(e.message))
  assert.throws(() => guard.resolveId(1), (e) => e.code === 'STALE_OBSERVATION' && /no valid expiry/.test(e.message))
  await assert.rejects(() => guard.verifyObservation({ ...base, expiresAt: 60000 }), (e) => e.code === 'STALE_OBSERVATION' && /timestamp is invalid/.test(e.message))
  await assert.rejects(() => guard.verifyObservation({ ...base, at: 60000, expiresAt: 70000 }), (e) => e.code === 'STALE_OBSERVATION' && /expired/.test(e.message))
})

test('findLabel accepts OCR lines when window handle type differs from the observation', () => {
  const guard = new Guard({ driver: mockDriver(), bounds: BOUNDS, review: 'never', settle: 0 })
  guard.ocr = { window: '100', title: 'app', at: Date.now(), lines: [{ name: '确定', role: 'ocr-text', x: 10, y: 20, w: 40, h: 20 }] }
  const hit = guard.findLabel('确定', { window: 100, title: 'app', items: [] })
  assert.equal(hit?.name, '确定')
})

test('OCR cache reuses and hints entries when window handles differ only by type', async () => {
  const driver = mockDriver()
  let ocrCalls = 0
  driver.foreground = async () => ({ hwnd: 100, title: 'app' })
  driver.ocr = async () => { ocrCalls += 1; return { lines: [] } }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  const cached = { window: '100', title: 'app', screenKey: '0,0,1000,1000', at: Date.now(), lines: [{ name: '确定' }] }
  guard.ocr = cached
  assert.equal(await guard.refreshOcr(), cached, 'fresh cache for the same hwnd should be reused')
  assert.equal(ocrCalls, 0)
  guard.observation = { window: 100, title: 'app', items: [] }
  assert.equal(guard.ocrHint(), cached, 'ocrHint should accept the same hwnd across string/number types')
  guard.observation = null
  assert.equal(guard.ocrHint(), null, 'ocrHint must fail closed when there is no current observation')
  driver.foreground = async () => ({ title: 'app' }) // no hwnd available
  delete cached.window
  guard.ocr = cached
  const refreshed = await guard.refreshOcr()
  assert.equal(ocrCalls, 1, 'OCR cache must not be reused when both window ids are missing')
  assert.notEqual(refreshed, cached)
})

test('ocrHint fails closed when the OCR cache has no matching title proof', () => {
  const guard = new Guard({
    driver: mockDriver(),
    bounds: BOUNDS, review: 'never', settle: 0, now: () => 50000,
  })
  const lines = [{ name: '确定', role: 'ocr-text', x: 10, y: 20, w: 40, h: 20 }]
  guard.observation = { window: '100', title: '登录', items: [] }
  guard.ocr = { window: '100', title: '', at: 49000, lines }
  assert.equal(guard.ocrHint(), null, 'empty cached title must not match a non-empty live title')
  delete guard.ocr.title
  assert.equal(guard.ocrHint(), null, 'missing cached title must not skip title verification')
  guard.ocr.title = '登录'
  assert.equal(guard.ocrHint()?.window, '100')
  guard.observation = { window: '100', title: '', items: [] }
  guard.ocr.title = ''
  assert.equal(guard.ocrHint()?.window, '100', 'an untitled window still matches its own empty-title OCR cache')
})

test('waitFor change ignores a region with non-numeric coordinates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver()
  const regions = []
  driver.markScreen = async () => ({ left: 0, top: 0, width: 1000, height: 1000 })
  driver.diffMark = async (region) => {
    regions.push(region)
    return { changed: 80, total: 1000, ratio: 0.08, mismatch: false }
  }
  const guard = new Guard({ driver, bounds: BOUNDS, review: 'never', settle: 0 })
  guard.dataDir = dir
  const engine = new Engine({ driver, guard, dataDir: dir, overlay: () => false })
  const out = await engine.runSteps([
    { action: 'waitFor', expect: { change: true }, x: 'bad', y: 100, w: 400, h: 300, timeoutMs: 800, intervalMs: 50, effect: 'none' },
  ], { skipReview: true, verify: false })
  assert.ok(regions.length >= 1)
  assert.equal(regions[0], undefined, 'invalid region coordinates must fall back to full-screen diff')
  assert.match(out.result, /waitFor satisfied.*screen changed/)
})

test('local Windows aliases match live targets without accepting paths or multi-step requests', () => {
  for (const [target, commands] of [
    ['notepad', ['打开记事本。', '開啟記事本', 'open Notepad.exe', '打开 notepad.exe']],
    ['calculator', ['打开计算器', '打開計算機', 'open calc', 'open calc.exe']],
    ['resume notepad', ['返回记事本', '切回原来的记事本', 'resume notepad', 'open resume notepad']],
  ]) {
    for (const input of commands) {
      const step = parseLocal(input,'auto','win32')
      assert.deepEqual(step,{action:'open',text:target})
      assert.equal(evaluatePolicy({denyApps:[target === 'calculator' ? 'calc.exe' : 'notepad.exe']},{exe:'editor.exe'},step).allowed,false)
    }
  }
  for (const input of ['打开记事本并保存', 'open calc.exe & foo', 'open unknown.exe', '请不要打开记事本', '返回记事本然后删除']) {
    assert.equal(parseLocal(input,'auto','win32'),undefined)
  }
})
