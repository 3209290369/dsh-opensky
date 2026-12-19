import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  local as parseLocal, normalizeShortcut, validate, LocalCommands, appName, withoutCommandPrefix,
} from '../commands.js'
import { cost, named, needsHand } from '../cost.js'
import { virtualKeys } from '../driver.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { workflow, isWorkflow } from '../workflows.js'

const BOUNDS = { x: 0, y: 0, width: 1000, height: 1000 }

function mockDriver({ changed = true, now } = {}) {
  const calls = []
  let frameN = 0
  const fg = { hwnd: '100', title: 'Test Window', process: 'test.exe', pid: 1, rect: [0, 0, 1000, 1000] }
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

function makeEngine({ driver, review = 'matters', approve, dir, now, signal, overlay } = {}) {
  const approvals = []
  const overlays = []
  const guard = new Guard({
    driver,
    bounds: BOUNDS,
    review,
    settle: 0,
    now,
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
  assert.equal(cost({ action: 'click', effect: 'none' }, { item: { name: 'Save' } }), null)
  assert.equal(cost({ action: 'click', effect: 'pay' }, { item: { name: 'Save' } }), 'pay')
  assert.equal(cost({ action: 'click', effect: 'none' }, {}), 'unknown')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'enter' }, { app: { id: 'windowsterminal.exe' } }), 'run')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'enter' }, { app: { id: 'wechat.exe' } }), 'send')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'ctrl+shift+delete' }, { app: { id: 'chrome.exe' } }), 'delete')
  assert.equal(cost({ action: 'press', effect: 'none', text: 'ctrl+a' }, { app: { id: 'notepad.exe' } }), null)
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

test('repeating a no-effect action pauses with the Opensky message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-'))
  const driver = mockDriver({ changed: false })
  const { engine } = makeEngine({ driver, dir })
  const step = { action: 'click', effect: 'none', x: 400, y: 200 }
  const first = await engine.runSteps([step])
  assert.ok(first.notes.some((n) => /No visible change/.test(n)))
  const second = await engine.runSteps([step])
  assert.ok(second.notes.some((n) => /Paused · That action had no visible effect\./.test(n)))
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
  assert.equal(cp.result, 'Screenshot copied')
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
  // A command without x,y (local "scroll down") keeps using the current pointer.
  await engine.runSteps([{ action: 'scroll', dy: 600, effect: 'none' }], { skipReview: true, verify: false })
  assert.equal(scrolls[1].at, undefined)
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
