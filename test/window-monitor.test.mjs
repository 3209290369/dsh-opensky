// P0 item 12: multi-monitor capture surface + per-window target binding.
import test from 'node:test'
import assert from 'node:assert/strict'
import { validate, normalizeWindowTarget, local } from '../commands.js'
import { evaluatePolicy } from '../policy.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner, desktopParameters, liveInstructions } from '../live.js'
import { planRound } from '../live-round.js'
import { LIVE_WAIT_DEFAULT_MS, LIVE_WAIT_MAX_MS } from '../runtime/live-contract.js'
import { REQUIRED_PATHS } from '../runtime/manifest.js'
import { engineWindowHandlers } from '../runtime/engine-perform-window.js'
import { liveOutput } from '../runtime/plugin-contracts-live-output.js'
import { actGuide } from '../runtime/plugin-contracts-act-instructions.js'
import {
  resetTaskWindows, rememberOpenedTaskWindow, bindOpenedTaskWindow, prepareTaskCall, gateTaskFrame,
} from '../runtime/live-task-window.js'
import {
  registerWindow, syncWindowRef, windowSnapPrev, rememberWindowSnap, cachedWindowControls, dropWindowSnap,
} from '../runtime/window-objects.js'
import { uiaControlsFor } from '../runtime/uia-diff.js'
import { liveFrameControlMethods } from '../runtime/live-frames-controls.js'

test('window target normalizes from object, numeric hwnd and title, and is rejected on open', () => {
  assert.deepEqual(normalizeWindowTarget(12345), { hwnd: '12345' })
  assert.deepEqual(normalizeWindowTarget('12345'), { hwnd: '12345' })
  assert.deepEqual(normalizeWindowTarget('豆包'), { title: '豆包' })
  assert.deepEqual(normalizeWindowTarget({ hwnd: '88', pid: 4321, title: '记事本' }), { hwnd: '88', pid: 4321, title: '记事本' })
  assert.throws(() => normalizeWindowTarget(0), /Invalid window/)
  assert.throws(() => normalizeWindowTarget({}), /Invalid window/)
  assert.deepEqual(normalizeWindowTarget({ hwnd: '12', extra: 1 }), { hwnd: '12' })
  const ok = validate([{ action: 'click', x: 10, y: 20, effect: 'none', window: { hwnd: 55 } }])
  assert.deepEqual(ok[0].window, { hwnd: '55' })
  assert.throws(
    () => validate([{ action: 'open', text: 'doubao', effect: 'none', window: { hwnd: '55' } }]),
    /Invalid window/,
  )
})

test('verifyWindowTarget fails closed when the bound window vanished, hid, or lost foreground', async () => {
  let info = { exists: true, visible: true, foreground: true, hwnd: '100', title: '豆包' }
  const driver = { async window() { return info }, async foreground() { return { hwnd: '100', title: '豆包' } } }
  const guard = { bounds: { x: 0, y: 0, width: 1000, height: 1000 }, now: () => 1000 }
  const engine = new Engine({ driver, guard, dataDir: process.cwd(), overlay: () => false })
  const opts = { check: () => {} }
  assert.equal((await engine.verifyWindowTarget({ window: { hwnd: '100' } }, opts)).hwnd, '100')

  info = { exists: false, reason: 'not-found' }
  await assert.rejects(() => engine.verifyWindowTarget({ window: { hwnd: '100' } }, opts), (e) => e.code === 'WINDOW_TARGET_STALE' && /^WindowTargetLost:/.test(e.message))

  info = { exists: true, visible: false, foreground: false, hwnd: '100', title: '豆包' }
  await assert.rejects(() => engine.verifyWindowTarget({ window: { hwnd: '100' } }, opts), /^Error: WindowTargetLost:/)

  // Missing foreground flag must fail closed, not be treated as foreground.
  info = { exists: true, visible: true, hwnd: '100', title: '豆包' }
  await assert.rejects(() => engine.verifyWindowTarget({ window: { hwnd: '100' } }, opts), /^Error: WindowTargetChanged:/)

  info = { exists: true, visible: true, foreground: false, hwnd: '100', title: '豆包' }
  await assert.rejects(() => engine.verifyWindowTarget({ window: { hwnd: '100' } }, opts), /WindowTargetChanged:/)

  // Foreground changed between verification and the action itself.
  driver.foreground = async () => ({ hwnd: '200', title: '另一个窗口' })
  await assert.rejects(
    () => engine.assertWindowForeground({ hwnd: '100', title: '豆包' }, opts),
    (e) => e.code === 'WINDOW_TARGET_STALE' && /lost foreground/.test(e.message),
  )
})

test('Guard maps the 0-1000 grid to the active capture surface, including negative monitor coordinates', () => {
  const fg = { hwnd: '7', title: '副屏窗口', rect: [-1280, 100, 900, 700], dpi: 96, pid: 1, process: 'app.exe' }
  const g = new Guard({ driver: { foreground: async () => fg }, bounds: { x: 0, y: 0, width: 2880, height: 1920 }, now: () => 1000 })
  g.setSurface({ left: -1280, top: 0, width: 1280, height: 1024 }, { monitor: { index: 2 } })
  assert.deepEqual(g.view(), { x: -1280, y: 0, width: 1280, height: 1024 })
  assert.deepEqual(g.toPx(0, 0), { x: -1280, y: 0 })
  assert.deepEqual(g.toPx(500, 500), { x: -640, y: 512 })
  assert.deepEqual(g.toPx(1000, 1000), { x: 0, y: 1024 })
  const back = g.toStep(-640, 512)
  assert.equal(back.x, 500)
  assert.equal(back.y, 500)
  assert.equal(back.clamped, false)
  assert.equal(g.toStep(-2000, 0).clamped, true)
  assert.equal(g.surfaceMeta.monitor.index, 2)

  g.setSurface({ x: 1920, y: -200, width: 1000, height: 500 })
  assert.deepEqual(g.toPx(500, 500), { x: 2420, y: 50 })

  g.clearSurface()
  assert.deepEqual(g.view(), { x: 0, y: 0, width: 2880, height: 1920 })
  assert.deepEqual(g.toPx(0, 0), { x: 0, y: 0 })
})

test('live snapshot passes monitor preference, updates the guard surface, and reports the captured monitor', async () => {
  const fg = { hwnd: '9', title: '豆包', rect: [100, 50, 800, 600], dpi: 96, pid: 1, process: 'Doubao.exe' }
  const capture = { x: 100, y: 50, w: 800, h: 600, mode: 'full' }
  const monitor = { index: 2, name: '\\\\.\\DISPLAY2', primary: false, mode: 'monitor', left: 1920, top: 0, width: 1920, height: 1080 }
  const snapCalls = []
  const driver = {
    async snap(opts = {}) {
      snapCalls.push(opts)
      return {
        jpeg: Buffer.from('shot'), items: [], foreground: fg, capture, monitor,
        monitors: [{ index: 1, primary: true }, { index: 2, primary: false }],
        visualHash: 'v', itemsSig: 's', scaledWidth: 800, scaledHeight: 600,
      }
    },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 2880, height: 1920 }, now: () => 1000 })
  const attachments = {
    async saveImages(list) {
      return list.map((b, i) => ({ attachmentId: `att-${i}`, mediaType: b.mediaType, bytes: b.data.length }))
    },
  }
  let n = 0
  const llm = {
    stream() {
      n++
      return (async function* () {
        if (n === 1) {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: '完成' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '完成' } }
          yield { type: 'finish', reason: { kind: 'completed' } }
        }
      })()
    },
  }
  const engine = { guard, exclusive: (fn) => fn(), async runSteps() { return { result: 'ok', notes: [], marks: [] } } }
  const runner = new LiveRunner({ llm, route: { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }, attachments, engine, driver })
  const snap = await runner.annotatedSnap()
  assert.equal(snapCalls[0].monitor, 'auto')
  assert.equal(snap.monitor.index, 2)
  assert.equal(snap.monitor.count, 2)
  assert.deepEqual(guard.view(), { x: 100, y: 50, width: 800, height: 600 })
  assert.equal(guard.surfaceMeta.monitor.index, 2)
  const line = runner.formatMonitorLine(snap.monitor, snap.capture)
  assert.match(line, /monitor 2\/2/)
  assert.match(line, /captured region 800x600 at \(100,50\)/)
  assert.match(line, /0–1000 grid applies ONLY to this captured region/)
  const croppedLine = runner.formatMonitorLine(snap.monitor, { ...snap.capture, mode: 'window' })
  assert.match(croppedLine, /captured region 800x600 at \(100,50\) \(cropped to the foreground window\)/)

  const out = await runner.run('看看当前画面', {})
  assert.equal(out.reason, 'done')
  assert.deepEqual(guard.view(), { x: 0, y: 0, width: 2880, height: 1920 }, 'surface is cleared when the run ends')
})

test('desktop schema and live instructions document monitor + window binding', () => {
  assert.ok(desktopParameters.properties.monitor, 'top-level monitor parameter')
  assert.ok(desktopParameters.properties.steps.items.properties.window, 'step window parameter')
  assert.match(desktopParameters.properties.monitor.description, /auto/)
  assert.match(liveInstructions, /Multiple monitors \/ window binding/)
  assert.match(liveInstructions, /WindowTargetLost/)
  assert.match(liveInstructions, /TaskWindowChanged/)
  assert.match(liveInstructions, /Every press requires text/)
  assert.match(liveInstructions, /NEXT desktop call MUST contain BOTH type/)
  assert.match(liveInstructions, /ctrl\+shift\+escape/)
  assert.match(liveInstructions, /copy_region copies only an image/)
  assert.match(liveInstructions, /press ctrl\+a, press backspace/)
  assert.match(liveInstructions, /restored old text/)
  assert.match(liveInstructions, /press with repeat \(1–20\)/)
  assert.match(liveInstructions, /instead of one action per round/)
  assert.match(liveInstructions, /ONE desktop call containing ALL predictable steps/)
  assert.match(liveInstructions, /Every extra model round costs about a second/)
  assert.match(liveInstructions, /never batch a click into an unseen menu\/dialog\/page/)
  assert.match(desktopParameters.properties.steps.items.properties.expect.description, /REQUIRED for waitFor/)
  assert.match(desktopParameters.properties.steps.items.properties.text.description, /press takes ONE shortcut/)
  assert.match(actGuide, /未出现保存确认框/, 'act guide tells the model not to chase a missing save prompt')
  assert.match(actGuide, /多个应用窗口都算任务窗口/, 'act guide documents multi-app task windows')
  assert.match(actGuide, /完成任务的最后一步后不要再调 PowerShell/)
  assert.equal(desktopParameters.properties.steps.items.properties.action.enum.includes('repeat'), true)
  assert.ok(desktopParameters.properties.steps.items.properties.times)
  assert.ok(desktopParameters.properties.steps.items.properties.values)
  assert.equal(desktopParameters.properties.steps.items.properties.steps.maxItems, 6)
  assert.match(liveInstructions, /local repeat group/)
  assert.match(liveInstructions, /UIA unchanged/)
  assert.match(liveInstructions, /UIA delta \(\+ added, ~ changed, - removed\)/)
  assert.ok(REQUIRED_PATHS.includes('runtime/uia-diff.js'))
  assert.ok(desktopParameters.properties.screenshot, 'top-level on-demand screenshot parameter')
  assert.equal(desktopParameters.properties.screenshot.enum.join(','), 'auto,none,always')
  assert.match(desktopParameters.properties.screenshot.description, /next model request/)
  assert.match(desktopParameters.properties.screenshot.description, /automatically skip the duplicate image/)
  assert.match(desktopParameters.properties.screenshot.description, /up to 3 consecutive unchanged frames/)
  assert.match(liveInstructions, /at most 3 consecutive unchanged frames/)
  assert.match(liveInstructions, /screenshot:"none"/)
  assert.match(liveInstructions, /screenshot:"always"/)
  assert.match(liveInstructions, /automatic keyframe omitted/)
  assert.ok(REQUIRED_PATHS.includes('runtime/live-shot-policy.js'))
  const calcPress = validate([{ action: 'press', text: '+' }, { action: 'press', text: '/8' }, { action: 'press', text: 'enter' }])
  assert.deepEqual(calcPress.map(s => [s.action, s.text]), [['type', '+'], ['type', '/8'], ['press', 'enter']])
  const blocked = planRound([{
    id: 'blocked', index: 0, name: 'desktop',
    args: JSON.stringify({ steps: [{ action: 'press', text: 'ctrl+shift+esc', effect: 'none' }] }),
  }], 1, () => {})
  assert.match(blocked.error, /Blocked system shortcut "ctrl\+shift\+escape"/)
  assert.equal(blocked.calls[0].steps, undefined, 'blocked system shortcut must not expose executable steps')
  const allowed = planRound([{
    id: 'ok', index: 0, name: 'desktop',
    args: JSON.stringify({ steps: [{ action: 'press', text: 'alt+f4', effect: 'none' }] }),
  }], 1, () => {})
  assert.equal(allowed.error, undefined)
  assert.equal(allowed.calls[0].steps[0].text, 'alt+f4')
})

test('live task windows bind opened windows, block foreign foreground and allow read-only after all close', async () => {
  assert.ok(REQUIRED_PATHS.includes('runtime/live-task-window.js'), 'new task-window module must be installed')
  let fg = { hwnd: '100', title: '计算器' }
  const alive = new Set(['100'])
  const driver = {
    async foreground() { return fg },
    async window({ hwnd }) { return { exists: alive.has(String(hwnd)) } },
  }
  const runner = { driver, engine: { lastOpenedWindow: { hwnd: '100', title: '计算器' } } }
  resetTaskWindows(runner)
  assert.equal((await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])).ok, true, 'no task windows yet: unrestricted')
  bindOpenedTaskWindow(runner, [{ action: 'open', text: 'calculator' }])
  assert.equal(runner.taskWindows.has('100'), true)
  assert.equal(runner.engine.lastOpenedWindow, null)
  assert.deepEqual((await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])).taskWindow, { hwnd: '100' })

  fg = { hwnd: '200', title: '照片' }
  let gate = await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /TaskWindowChanged/)
  assert.match(gate.message, /"照片"/)
  assert.match(gate.message, /"计算器"/)
  gate = await gateTaskFrame(runner, fg)
  assert.equal(gate.ok, false)
  assert.match(gate.message, /refused to capture/)
  assert.equal((await gateTaskFrame(runner, { hwnd: '100', title: '计算器' })).ok, true)

  alive.clear()
  gate = await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /TaskWindowsClosed/)
  assert.equal((await prepareTaskCall(runner, [{ action: 'get_state', effect: 'none' }])).ok, true)
  const frame = await gateTaskFrame(runner, fg)
  assert.equal(frame.ok, true)
  assert.equal(frame.closed, true)
})

test('task dialogs from the task process stay allowed while foreign and non-dialog windows are refused', async () => {
  const notepad = { hwnd: '1641640', pid: 22788, title: '记事本', process: 'Notepad' }
  const dialog = { hwnd: '1772598', pid: 22788, title: '另存为', process: '#32770' }
  let fg = notepad
  const runner = {
    driver: { async foreground() { return fg }, async window() { return { exists: true } } },
    engine: { lastOpenedWindow: { ...notepad } },
  }
  resetTaskWindows(runner)
  bindOpenedTaskWindow(runner, [{ action: 'open', text: 'notepad' }])
  const press = [{ action: 'press', text: 'ctrl+a', effect: 'none' }]
  assert.deepEqual((await prepareTaskCall(runner, press)).taskWindow, { hwnd: '1641640' })
  fg = dialog
  let gate = await prepareTaskCall(runner, press)
  assert.equal(gate.ok, true, 'standard Save As dialog belongs to the opened task')
  assert.deepEqual(gate.taskWindow, { hwnd: '1772598' })
  assert.equal((await gateTaskFrame(runner, dialog)).ok, true)
  fg = { hwnd: '1772599', pid: 22788, title: '用户文档 - Notepad', process: 'Notepad' }
  gate = await prepareTaskCall(runner, press)
  assert.equal(gate.ok, false, 'another Notepad window in the same process is not automatically in scope')
  assert.match(gate.message, /TaskWindowChanged/)
  fg = { hwnd: '1888888', pid: 99999, title: '另存为', process: '#32770' }
  gate = await prepareTaskCall(runner, press)
  assert.equal(gate.ok, false, 'a dialog owned by another process is refused')
  assert.match(gate.message, /TaskWindowChanged/)
  assert.equal((await gateTaskFrame(runner, fg)).ok, false)
})

test('task windows opened one after another stay controllable in the same task', async () => {
  const calc = { hwnd: '100', pid: 10, title: '计算器' }
  const notepad = { hwnd: '300', pid: 30, title: '无标题 - Notepad' }
  const alive = new Set(['100', '300'])
  let fg = { hwnd: '900', pid: 90, title: 'DeepSeek Harness' }
  const runner = {
    driver: {
      async foreground() { return fg },
      async window({ hwnd }) { const id = String(hwnd); return alive.has(id) ? { exists: true, hwnd: id } : { exists: false } },
    },
    engine: { guard: {}, lastOpenedWindow: { ...calc } },
  }
  resetTaskWindows(runner)
  bindOpenedTaskWindow(runner, [{ action: 'open', text: 'calculator' }])
  // A second open starts from the host window and keeps the calculator window.
  assert.equal((await prepareTaskCall(runner, [{ action: 'open', text: 'notepad' }])).ok, true)
  runner.engine.lastOpenedWindow = { ...notepad }
  bindOpenedTaskWindow(runner, [{ action: 'open', text: 'notepad' }])
  assert.deepEqual([...runner.taskWindows.keys()].sort(), ['100', '300'])

  fg = { ...notepad }
  let gate = await prepareTaskCall(runner, [{ action: 'window_control', op: 'close', hwnd: '100' }])
  assert.equal(gate.ok, true, 'notepad foreground may close the calculator window opened by the same task')
  fg = { hwnd: '900', pid: 90, title: 'DeepSeek Harness' }
  gate = await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /TaskWindowChanged/)
  assert.match(gate.message, /hwnd 100/)
  assert.match(gate.message, /hwnd 300/)

  // Once every task window is gone the set closes; a later open revives it.
  alive.clear()
  gate = await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /TaskWindowsClosed/)
  const again = { hwnd: '400', pid: 40, title: '无标题 - Notepad' }
  alive.add('400')
  runner.engine.lastOpenedWindow = { ...again }
  bindOpenedTaskWindow(runner, [{ action: 'open', text: 'notepad' }])
  assert.equal(runner.taskWindowsClosed, false)
  assert.equal(runner.taskWindows.has('400'), true)
  fg = { ...again }
  assert.deepEqual((await prepareTaskCall(runner, [{ action: 'press', text: 'ctrl+a', effect: 'none' }])).taskWindow, { hwnd: '400' })
})

test('foreground probe failures are retryable stale observations, not foreign-window pauses', async () => {
  const calc = { hwnd: '1181758', pid: 36820, title: '计算器', process: 'ApplicationFrameHost' }
  const press = [{ action: 'press', text: 'escape', effect: 'none' }]
  let probes = 0
  let mode = 'throw'
  const driver = {
    async foreground() {
      probes++
      if (mode === 'throw') throw Error('desktop helper exited')
      if (mode === 'empty') return {}
      if (mode === 'null') return null
      if (mode === 'flaky') return probes === 2 ? { ...calc } : Promise.reject(Error('helper busy'))
      if (mode === 'foreign') return { hwnd: '200', pid: 20, title: '照片' }
      return { ...calc }
    },
    async window() { return { exists: true, ...calc } },
  }
  const runner = { driver, engine: { guard: {}, lastOpenedWindow: { ...calc } } }
  resetTaskWindows(runner)
  bindOpenedTaskWindow(runner, [{ action: 'open', text: 'calculator' }])
  rememberWindowSnap(runner.engine.guard, '1181758', { snap: { ref: 'ref-calc' }, controls: 'cached', itemsSig: 'sig', obsId: 'obs' })
  for (const m of ['throw', 'empty', 'null']) {
    mode = m; probes = 0
    const gate = await prepareTaskCall(runner, press)
    assert.equal(gate.ok, false, `${m}: call must not run`)
    assert.equal(gate.transient, true)
    assert.match(gate.message, /^StaleObservation: the foreground window could not be verified/)
    assert.doesNotMatch(gate.message, /TaskWindowChanged/, `${m}: an unknown foreground is not a window change`)
    assert.equal(probes, 3, `${m}: probe retries before giving up`)
    assert.equal(runner.taskWindows.has('1181758'), true, `${m}: task windows are kept`)
    assert.equal(runner.taskWindowsClosed, false)
    assert.equal(runner.engine.guard.windowSnaps.size, 1, `${m}: cached window snapshots are kept`)
    const frameGate = await gateTaskFrame(runner, null)
    assert.equal(frameGate.ok, false)
    assert.match(frameGate.message, /^Paused · ForegroundUnverified: refused to capture because the foreground window could not be verified/)
    assert.doesNotMatch(frameGate.message, /TaskWindowChanged/)
    assert.doesNotMatch(frameGate.message, /is not a window opened by this task/)
  }
  mode = 'flaky'; probes = 0
  const gate = await prepareTaskCall(runner, press)
  assert.equal(gate.ok, true, 'a probe that succeeds on retry lets the call proceed')
  assert.deepEqual(gate.taskWindow, { hwnd: '1181758' })
  assert.equal(probes, 2)
  mode = 'foreign'
  const paused = await prepareTaskCall(runner, press)
  assert.equal(paused.ok, false)
  assert.match(paused.message, /TaskWindowChanged: foreground hwnd 200 "照片"/)
  assert.doesNotMatch(paused.message, /StaleObservation/)
})

test('window objects keep identity, invalidate stale snapshots and reject reused handles', () => {
  const calc = { hwnd: '100', pid: 10, title: '计算器', exe: 'CalculatorApp.exe', process: 'Calculator', rect: [0, 0, 800, 600], iconic: false, foreground: true, visible: true }
  const guard = {}
  registerWindow(guard, calc)
  assert.equal(guard.windowObjects.get('100').pid, 10)
  const snap = { ref: 'ref-a', fg: { ...calc }, capture: { x: 0, y: 0, w: 800, h: 600 }, visualHash: 'v', pixelHash: 'p', itemsSig: 'sig-a' }
  rememberWindowSnap(guard, '100', { snap, controls: '[1] 数字 7', itemsSig: 'sig-a', hadOcr: false, obsId: 'obs-a' })
  assert.equal(windowSnapPrev(guard, { ...calc }, null), snap)
  assert.equal(cachedWindowControls(guard, '100', 'sig-a', false), '[1] 数字 7')
  assert.equal(cachedWindowControls(guard, '100', 'sig-b', false), '')
  const moved = syncWindowRef(guard, { ...calc, title: '计算器 - 新标题', rect: [80, 90, 800, 600] })
  assert.equal(moved.ok, true)
  assert.equal(moved.changed, true)
  assert.equal(guard.windowSnaps.has('100'), false)
  assert.equal(windowSnapPrev(guard, { ...calc, title: '计算器 - 新标题', rect: [80, 90, 800, 600] }, null), null)
  rememberWindowSnap(guard, '100', { snap, controls: 'cached', itemsSig: 'sig-a', obsId: 'obs-a' })
  const stale = syncWindowRef(guard, { ...calc, pid: 99, title: '别的程序' })
  assert.equal(stale.stale, true)
  assert.equal(stale.oldPid, 10)
  assert.equal(stale.newPid, 99)
  assert.equal(guard.windowObjects.has('100'), false)
  assert.equal(guard.windowSnaps.has('100'), false)
})

test('live task windows restrict window_control to task windows and invalidate cache on foreign foreground', async () => {
  const calc = { hwnd: '100', pid: 10, title: '计算器', exe: 'CalculatorApp.exe', process: 'Calculator', visible: true, iconic: false, rect: [0, 0, 400, 500] }
  const photo = { hwnd: '200', pid: 20, title: '照片', exe: 'PhotosApp.exe', process: 'Photos', visible: true, iconic: false, rect: [0, 0, 800, 600] }
  const wins = new Map([['100', { ...calc }], ['200', { ...photo }]])
  let fg = { ...calc }
  const calls = []
  const guard = {}
  const driver = {
    async foreground() { return { ...fg } },
    async window(spec) {
      const w = wins.get(String(spec.hwnd))
      return w ? { exists: true, ...w, foreground: String(fg.hwnd) === w.hwnd } : { exists: false }
    },
    async windows() { return { windows: [...wins.values()].map((w) => ({ ...w, foreground: String(fg.hwnd) === w.hwnd })), count: wins.size } },
    async windowControl(hwnd, op) {
      calls.push([String(hwnd), op])
      if (op === 'activate' && wins.has(String(hwnd))) fg = { ...wins.get(String(hwnd)) }
      return { ok: true, hwnd: String(hwnd), title: wins.get(String(hwnd))?.title }
    },
  }
  const runner = { driver, engine: { guard, lastOpenedWindow: { ...calc } } }
  resetTaskWindows(runner)
  assert.equal(bindOpenedTaskWindow(runner, [{ action: 'open', text: 'calculator' }]).hwnd, '100')
  assert.equal(guard.windowObjects.get('100').pid, 10)
  fg = { ...photo }
  rememberWindowSnap(guard, '100', { snap: { ref: 'ref-100', fg: { ...calc } }, controls: 'cached', itemsSig: 'sig', obsId: 'obs' })
  let gate = await prepareTaskCall(runner, [{ action: 'window_control', op: 'activate', hwnd: '200' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /window_control target hwnd 200.*not a window opened by this task/)
  assert.equal(guard.windowSnaps.size, 0, 'foreign foreground must invalidate cached window snapshots')
  assert.deepEqual(calls, [])
  gate = await prepareTaskCall(runner, [{ action: 'window_control', op: 'activate', hwnd: '100' }])
  assert.equal(gate.ok, true)
  assert.equal(gate.taskWindow, null)
  assert.match(await engineWindowHandlers.window_control.call({ guard }, { op: 'activate', hwnd: '100' }, () => {}, {}, {}, driver), /Activated window "计算器"/)
  assert.equal((await prepareTaskCall(runner, [{ action: 'click', x: 1, y: 2, effect: 'none' }])).taskWindow.hwnd, '100')
  fg = { ...photo }
  gate = await prepareTaskCall(runner, [{ action: 'window_control', op: 'activate', hwnd: '100' }, { action: 'click', x: 1, y: 2, effect: 'none' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /TaskWindowChanged/)
  wins.set('100', { hwnd: '100', pid: 99, title: '别的程序', exe: 'other.exe', process: 'Other', visible: true, rect: [0, 0, 100, 100] })
  rememberWindowSnap(guard, '100', { snap: { ref: 'ref-old', fg: { ...calc } }, controls: 'cached', itemsSig: 'sig', obsId: 'obs' })
  gate = await prepareTaskCall(runner, [{ action: 'window_control', op: 'activate', hwnd: '100' }])
  assert.equal(gate.ok, false)
  assert.match(gate.message, /handle was reused/)
  assert.equal(runner.taskWindows.has('100'), false)
  assert.equal(guard.windowSnaps.size, 0)
})

test('Engine window_control rejects a reused hwnd before touching the new process', async () => {
  const win = { hwnd: '100', pid: 10, title: '计算器', exe: 'CalculatorApp.exe', process: 'Calculator', rect: [0, 0, 800, 600], iconic: false, foreground: true, visible: true }
  let calls = 0
  const guard = {}
  const driver = {
    async windows() { return { windows: [{ ...win }], count: 1 } },
    async window({ hwnd }) { return String(hwnd) === '100' ? { exists: true, ...win } : { exists: false } },
    async foreground() { return { ...win } },
    async windowControl() { calls++; return { ok: true } },
  }
  const call = (handler, step) => engineWindowHandlers[handler].call({ guard }, step, () => {}, {}, {}, driver)
  await call('list_windows', {})
  assert.equal(guard.windowObjects.get('100').pid, 10)
  rememberWindowSnap(guard, '100', { snap: { ref: 'ref-calc', fg: { ...win } }, controls: 'cached', itemsSig: 'sig', obsId: 'obs' })
  win.pid = 99
  win.title = '别的程序'
  await assert.rejects(
    () => call('window_control', { op: 'minimize', hwnd: '100' }),
    (e) => e.code === 'WINDOW_TARGET_STALE' && /WindowRefStale/.test(e.message),
  )
  assert.equal(calls, 0)
  assert.equal(guard.windowSnaps.size, 0)
  assert.equal(guard.windowObjects.has('100'), false)
  await call('list_windows', {})
  assert.equal(guard.windowObjects.get('100').pid, 99)
})

test('window_control target ask approval is not shown twice under review all', async () => {
  const calc = { hwnd: '100', pid: 10, title: '计算器', process: 'Calculator', exe: 'CalculatorApp.exe', exePath: 'C:\\Apps\\CalculatorApp.exe', rect: [0, 0, 800, 600], dpi: 96 }
  let asks = 0
  const driver = {
    async foreground() { return { ...calc } },
    async focus() { return { hwnd: '100' } },
    async activate() { return true },
    async activity() { return { cursor: { x: 10, y: 10 }, idle: 0 } },
    async window({ hwnd }) { return String(hwnd) === '100' ? { exists: true, visible: true, iconic: false, foreground: true, ...calc } : { exists: false } },
    async windowControl() { return { ok: true, hwnd: '100', title: calc.title } },
  }
  const guard = new Guard({
    driver, bounds: { x: 0, y: 0, width: 1000, height: 900 }, review: 'all', settle: 0,
    appPolicies: { 'CalculatorApp.exe': 'ask' },
    approve: async () => { asks++; return 'allowed' },
  })
  const step = { action: 'window_control', op: 'activate', hwnd: '100', effect: 'none' }
  await guard.before(step, { verify: false })
  assert.equal(asks, 1)
  assert.equal(guard.approvedWindow?.hwnd, '100')
  const out = await engineWindowHandlers.window_control.call({ guard }, step, () => {}, {}, {}, driver)
  assert.match(out, /Activated window "计算器"/)
  assert.equal(asks, 1, 'same foreground target approved by guard.before must not be confirmed again')
  assert.equal(guard.approvedWindow, null)
  guard.approvedWindow = null
  const direct = await engineWindowHandlers.window_control.call({ guard }, step, () => {}, {}, {}, driver)
  assert.match(direct, /Activated window/)
  assert.equal(asks, 2, 'a direct handler call without preflight still asks once')
})

test('Engine taskWindow binds physical steps without persisting a synthetic window into trace', async () => {
  let fg = { hwnd: '100', title: '计算器' }
  let performCtx = null
  const driver = {
    async foreground() { return fg },
    async window(spec) {
      return { exists: true, visible: true, iconic: false, foreground: String(fg.hwnd) === String(spec.hwnd), hwnd: String(spec.hwnd), title: '计算器' }
    },
  }
  const guard = { review: 'never', observation: null, lastFrame: null, lastCrop: null, lastZoom: null }
  const engine = new Engine({ driver, guard, dataDir: process.cwd(), overlay: () => false })
  engine.perform = async (step, check, ctx) => { performCtx = ctx; return 'clicked' }
  const ok = await engine.runSteps([{ action: 'click', x: 10, y: 20, effect: 'none' }], {
    skipReview: true, verify: false, taskWindow: { hwnd: '100' },
  })
  assert.equal(ok.result, 'clicked')
  assert.equal(performCtx.explicitWindow, true)
  assert.equal(performCtx.targetHwnd, '100')
  assert.equal(ok.trace[0].step.window, undefined, 'auto task binding is not written into recorded steps')

  performCtx = null
  fg = { hwnd: '200', title: '照片' }
  const stale = await engine.runSteps([{ action: 'click', x: 10, y: 20, effect: 'none' }], {
    skipReview: true, verify: false, taskWindow: { hwnd: '100' },
  })
  assert.equal(stale.stale, true)
  assert.match(stale.notes.join(' '), /WindowTargetChanged/)
  assert.equal(performCtx, null)
})

test('live validation hints and short waitFor defaults/cap', () => {
  assert.throws(() => validate([{ action: 'press', effect: 'none' }]), /press needs "text".*"enter"/)
  assert.throws(() => validate([{ action: 'waitFor', effect: 'none' }]), /Invalid expect.*"expect" object.*"text"/)
  assert.throws(() => validate([{ action: 'waitFor', expect: { role: 'button' }, effect: 'none' }]), /role alone is invalid/)
  assert.equal(LIVE_WAIT_DEFAULT_MS, 1500)
  assert.equal(LIVE_WAIT_MAX_MS, 2500)
  const planned = planRound([{
    id: 'c1', index: 0, name: 'desktop',
    args: JSON.stringify({ steps: [
      { action: 'waitFor', expect: { text: '完成' }, effect: 'none' },
      { action: 'waitFor', expect: { change: true, timeoutMs: 9000 }, effect: 'none' },
      { action: 'waitFor', expect: { title: '就绪' }, timeoutMs: 800, effect: 'none' },
    ] }),
  }], 1, () => {})
  assert.deepEqual(planned.calls[0].steps.map(s => s.timeoutMs), [1500, 2500, 800])
})

test('hwnd validation rejects zero, leading-zero, unsafe and out-of-range handles', () => {
  assert.throws(() => normalizeWindowTarget({ hwnd: '0' }), /Invalid window/)
  assert.throws(() => normalizeWindowTarget({ hwnd: '012' }), /Invalid window/)
  assert.throws(() => normalizeWindowTarget({ hwnd: '99999999999999999999999' }), /Invalid window/)
  assert.throws(() => normalizeWindowTarget({ hwnd: 99999999999999999999999 }), /Invalid window/)
  assert.throws(() => normalizeWindowTarget({ hwnd: 'abc' }), /Invalid window/)
  assert.deepEqual(normalizeWindowTarget({ hwnd: '9223372036854775807' }), { hwnd: '9223372036854775807' })
  assert.deepEqual(normalizeWindowTarget({ hwnd: 12345 }), { hwnd: '12345' })
  // A numeric-looking string is treated as an hwnd (not a window title), so invalid values fail closed.
  assert.throws(() => normalizeWindowTarget('99999999999999999999999'), /Invalid window/)
})

test('zoom target validation normalizes hwnd/rect and rejects mixed or invalid targets', () => {
  const win = validate([{ action: 'zoom', hwnd: 12345, effect: 'none' }])
  assert.equal(win[0].hwnd, '12345')
  const sub = validate([{ action: 'zoom', hwnd: '12345', x: 100, y: 200, w: 300, h: 400, effect: 'none' }])
  assert.deepEqual([sub[0].hwnd, sub[0].x, sub[0].y, sub[0].w, sub[0].h], ['12345', 100, 200, 300, 400])
  const rect = validate([{ action: 'zoom', rect: { x: '10', y: '20', width: '300', height: '200' }, effect: 'none' }])
  assert.deepEqual(rect[0].rect, { x: 10, y: 20, w: 300, h: 200 })
  for (const bad of [
    { hwnd: '0' }, { hwnd: 'abc' },
    { hwnd: '123', rect: { x: 1, y: 2, w: 3, h: 4 } },
    { rect: { x: 1, y: 2, w: 3, h: 4 }, x: 10, y: 10, w: 20, h: 20 },
    { rect: { x: 1, y: 2, w: 0, h: 4 } },
    { rect: { x: 1, y: 2, w: 3 } },
  ]) assert.throws(() => validate([{ action: 'zoom', effect: 'none', ...bad }]), /Invalid zoom|rect/, JSON.stringify(bad))
  assert.throws(() => validate([{ action: 'zoomTo', id: 1, hwnd: '123', effect: 'none' }]), /only for zoom previews/)
  assert.throws(() => validate([{ action: 'zoomTo', id: 1, rect: { x: 1, y: 2, w: 3, h: 4 }, effect: 'none' }]), /only for zoom previews/)
  const props = desktopParameters.properties.steps.items.properties
  assert.match(props.hwnd.description, /zoom: read-only preview/)
  assert.match(props.rect.description, /zoom: .*screen-pixel region/)
})

test('step window binding is rejected on read-only/observe actions instead of being silently ignored', () => {
  for (const action of ['get_state', 'wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'label']) {
    const step = action === 'waitFor' ? { action, expect: { title: 'x' }, window: { hwnd: '123' } } : { action, window: { hwnd: '123' } }
    if (action === 'label') step.text = 'hi'
    if (action === 'ocr') step.text = 'hi'
    assert.throws(() => validate([{ effect: 'none', ...step }]), /window.*only supported/i, action)
  }
  const ok = validate([{ action: 'click', x: 10, y: 20, effect: 'none', window: { hwnd: '123' } }])
  assert.deepEqual(ok[0].window, { hwnd: '123' })
  for (const action of ['double_click', 'right_click']) {
    const bound = validate([{ action, x: 10, y: 20, effect: 'none', window: { hwnd: '123' } }])
    assert.deepEqual(bound[0].window, { hwnd: '123' }, `${action} must accept the same window binding as click`)
  }
})

test('window actions validate, normalize and parse local Chinese/English commands', () => {
  assert.deepEqual(local('列出窗口'), { action: 'list_windows' })
  assert.deepEqual(local('激活窗口 记事本'), { action: 'window_control', op: 'activate', text: '记事本' })
  assert.deepEqual(local('最大化当前窗口'), { action: 'window_control', op: 'maximize', text: 'current' })
  assert.deepEqual(local('移动窗口 记事本 100 120 800 600'), {
    action: 'window_control', op: 'move', text: '记事本', rect: { x: 100, y: 120, w: 800, h: 600 },
  })
  assert.deepEqual(local('移动窗口 10 20 800 600'), {
    action: 'window_control', op: 'move', text: 'current', rect: { x: 10, y: 20, w: 800, h: 600 },
  })
  assert.deepEqual(local('switch to notepad'), { action: 'window_control', op: 'activate', text: 'notepad' })
  assert.deepEqual(local('move window notepad to 1 2 640 480'), {
    action: 'window_control', op: 'move', text: 'notepad', rect: { x: 1, y: 2, w: 640, h: 480 },
  })
  assert.equal(local('关闭当前标签页'), undefined, 'close tab must not be hijacked as a window command')
  assert.equal(local('close tab'), undefined)

  const list = validate([{ action: 'list_windows', effect: 'none' }])
  assert.equal(list[0].action, 'list_windows')
  const act = validate([{ action: 'window_control', op: ' ACTIVATE ', text: ' 记事本 ', effect: 'none' }])
  assert.deepEqual([act[0].op, act[0].text], ['activate', '记事本'])
  const moved = validate([{
    action: 'window_control', op: 'move', hwnd: 123, rect: { x: '10', y: 20, width: '800', height: 600 }, effect: 'none',
  }])
  assert.equal(moved[0].hwnd, '123')
  assert.deepEqual(moved[0].rect, { x: 10, y: 20, w: 800, h: 600 })
  assert.throws(() => validate([{ action: 'window_control', op: 'bogus', text: 'x', effect: 'none' }]), /Invalid op/)
  assert.throws(() => validate([{ action: 'window_control', op: 'close', effect: 'none' }]), /Invalid target/)
  assert.throws(() => validate([{ action: 'window_control', op: 'move', text: 'x', effect: 'none' }]), /Invalid rect/)
  assert.throws(() => validate([{ action: 'window_control', op: 'close', text: 'x', rect: { x: 1, y: 2, w: 3, h: 4 }, effect: 'none' }]), /only valid.*move/)
  assert.throws(() => validate([{ action: 'window_control', op: 'close', hwnd: '012', text: 'x', effect: 'none' }]), /Invalid hwnd/)
  assert.match(desktopParameters.properties.steps.items.properties.action.enum.join(','), /list_windows,window_control/)
  assert.ok(desktopParameters.properties.steps.items.properties.op)
  assert.ok(desktopParameters.properties.steps.items.properties.hwnd)
  assert.ok(desktopParameters.properties.steps.items.properties.rect)
  assert.match(liveInstructions, /list_windows/)
  assert.match(liveInstructions, /window_control/)
  assert.match(liveInstructions, /save prompt/i)
  assert.equal(evaluatePolicy({}, { exe: 'DeepSeek Harness.exe', title: 'DSH' }, { action: 'window_control' }).allowed, true)
  assert.equal(evaluatePolicy({}, { exe: 'DeepSeek Harness.exe', title: 'DSH' }, { action: 'window_control_target' }).code, 'SENSITIVE_WINDOW_BLOCKED')
  assert.equal(evaluatePolicy({ appPolicies: { 'notepad.exe': 'readonly' } }, { exe: 'notepad.exe', title: '记事本' }, { action: 'window_control_target' }).code, 'APP_READONLY')
  assert.equal(evaluatePolicy({ appPolicies: { 'notepad.exe': 'readonly' } }, { exe: 'notepad.exe', title: '记事本' }, { action: 'list_windows' }).allowed, true)
})

test('Engine window handlers list, rank, control visible windows and enforce target policy', async () => {
  const mkWin = (hwnd, title, exe, extra = {}) => ({
    hwnd, title, pid: Number(hwnd), process: exe.replace(/\.exe$/i, ''), exe,
    rect: [0, 0, 800, 600], iconic: false, foreground: false, visible: true, ...extra,
  })
  const wins = [
    mkWin('100', '无标题 - 记事本', 'notepad.exe', { iconic: true }),
    mkWin('200', '计算器', 'CalculatorApp.exe', { foreground: true }),
    mkWin('300', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ]
  const calls = []
  const driver = {
    async windows({ limit }) { return { windows: wins.slice(0, limit), count: wins.length } },
    async window({ hwnd }) {
      const w = wins.find((x) => x.hwnd === String(hwnd))
      return w ? { exists: true, ...w } : { exists: false, reason: 'not-found' }
    },
    async foreground() { return { hwnd: '200', title: '计算器', exe: 'CalculatorApp.exe', desktopName: 'Default', secureDesktop: false } },
    async windowControl(hwnd, op, rect) {
      calls.push([hwnd, op, rect])
      const w = wins.find((x) => x.hwnd === hwnd)
      if (op === 'close') {
        const i = wins.indexOf(w)
        if (i >= 0) wins.splice(i, 1)
        return { ok: true, hwnd, title: w?.title }
      }
      if (op === 'move') return { ok: true, hwnd, title: w?.title, rect: [...rect] }
      if (op === 'activate') w.foreground = true
      if (op === 'minimize') w.iconic = true
      return { ok: true, hwnd, title: w?.title }
    },
  }
  const guardFor = (policy = {}) => ({
    policyFor(app, step) { return evaluatePolicy(policy, app, step) },
  })
  const call = (handler, step, guard = guardFor()) =>
    engineWindowHandlers[handler].call({ guard }, step, () => {}, {}, {}, driver)

  const listed = await call('list_windows', { text: '记事本' })
  assert.match(listed, /Visible windows matching "记事本" \(1\):/)
  assert.match(listed, /hwnd=100 pid=100 rect=0,0,800,600 \(minimized\)/)
  assert.match(await call('list_windows', { text: '不存在的应用' }), /No visible window matches/)
  assert.match(await call('list_windows', { text: '计算器' }), /\(foreground\)/)

  assert.match(await call('window_control', { op: 'activate', text: '记事本' }), /Activated window "无标题 - 记事本" \(hwnd 100\)/)
  assert.deepEqual(calls.at(-1), ['100', 'activate', null])
  assert.match(await call('window_control', { op: 'move', text: '记事本', rect: { x: 100, y: 120, w: 800, h: 600 } }), /Moved window .* to 100,120,800,600/)
  assert.deepEqual(calls.at(-1), ['100', 'move', [100, 120, 800, 600]])
  assert.match(await call('window_control', { op: 'minimize', text: '记事本' }), /Minimized window/)
  assert.match(await call('window_control', { op: 'maximize', text: '记事本' }), /Maximized window/)
  assert.match(await call('window_control', { op: 'restore', text: '记事本' }), /Restored window/)
  assert.match(await call('window_control', { op: 'activate', text: 'current' }), /Activated window "计算器" \(hwnd 200\)/)
  assert.match(await call('window_control', { op: 'close', text: '记事本' }), /Closed window "无标题 - 记事本" \(hwnd 100\)/)
  await assert.rejects(() => call('window_control', { op: 'close', text: '记事本' }), /no visible window matches/)
  await assert.rejects(
    () => call('window_control', { op: 'close', text: 'DeepSeek Harness' }),
    (e) => e.code === 'SENSITIVE_WINDOW_BLOCKED',
  )
  await assert.rejects(
    () => call('window_control', { op: 'close', text: '计算器' }, guardFor({ appPolicies: { 'CalculatorApp.exe': 'readonly' } })),
    (e) => e.code === 'APP_READONLY',
  )
  const asks = []
  const askPolicy = { appPolicies: { 'CalculatorApp.exe': 'ask' } }
  const askGuard = {
    policyFor(app, step) { return evaluatePolicy(askPolicy, app, step) },
    async approve(req) { asks.push(req); return 'allowed' },
    async ownInput() { asks.push('own-input') },
  }
  const beforeAsk = calls.length
  assert.match(await call('window_control', { op: 'activate', text: '计算器' }, askGuard), /Activated window "计算器" \(hwnd 200\)/)
  assert.deepEqual(asks.map((x) => (x === 'own-input' ? x : x.kind)), ['app-policy', 'own-input'])
  assert.equal(asks[0].app.exe, 'CalculatorApp.exe')
  assert.equal(asks[0].app.title, '计算器')
  assert.equal(asks[0].policy, 'ask')
  assert.equal(asks[0].policyAsk, true)
  assert.equal(asks[0].mutating, true)
  assert.equal(asks[0].step.op, 'activate')
  assert.equal(calls.length, beforeAsk + 1)
  const deniedCalls = calls.length
  await assert.rejects(
    () => call('window_control', { op: 'minimize', text: '计算器' }, {
      policyFor: askGuard.policyFor, async approve() { return 'denied' },
    }),
    /Action cancelled/,
  )
  await assert.rejects(
    () => call('window_control', { op: 'minimize', text: '计算器' }, { policyFor: askGuard.policyFor }),
    /Approval unavailable/,
  )
  assert.equal(calls.length, deniedCalls)
  assert.match(await call('list_windows', {}, guardFor({ appPolicies: { 'CalculatorApp.exe': 'readonly' } })), /Visible windows \(2\)/)
  await assert.rejects(() => call('window_control', { op: 'move', text: '计算器', rect: { x: 0, y: 0, w: 0, h: 10 } }), /move requires "rect"/)
})

test('window_control close polls through a slow teardown instead of reporting still open', async () => {
  let checks = 0
  let closed = false
  const win = { hwnd: '700', pid: 70, title: '计算器', exe: 'CalculatorApp.exe', visible: true }
  const driver = {
    async windows() { return { windows: [closed ? null : win].filter(Boolean), count: closed ? 0 : 1 } },
    async window({ hwnd }) {
      if (String(hwnd) !== '700') return { exists: false }
      checks++
      return closed ? { exists: false, reason: 'not-found' } : { exists: true, ...win }
    },
    async foreground() { return { hwnd: '700', title: '计算器', exe: 'CalculatorApp.exe', desktopName: 'Default', secureDesktop: false } },
    async windowControl(hwnd, op) {
      if (op === 'close') setTimeout(() => { closed = true }, 260)
      return { ok: true, hwnd, title: win.title }
    },
  }
  const guard = { policyFor() { return { allowed: true } }, windowObjects: new Map() }
  const out = await engineWindowHandlers.window_control.call({ guard }, { op: 'close', hwnd: '700' }, () => {}, {}, {}, driver)
  assert.match(out, /Closed window "计算器" \(hwnd 700\)\./)
  assert.ok(checks >= 2, `close was confirmed by a later poll (checks=${checks})`)
})

test('window_control close still reports a window held open by a confirm dialog', async () => {
  let checks = 0
  const win = { hwnd: '701', pid: 70, title: '无标题 - 记事本', exe: 'Notepad.exe', visible: true }
  const driver = {
    async windows() { return { windows: [win], count: 1 } },
    async window({ hwnd }) { checks++; return String(hwnd) === '701' ? { exists: true, ...win } : { exists: false } },
    async foreground() { return { hwnd: '701', title: win.title, exe: 'Notepad.exe', desktopName: 'Default', secureDesktop: false } },
    async windowControl(hwnd, op) { return { ok: true, hwnd, title: win.title } },
  }
  const guard = { policyFor() { return { allowed: true } }, windowObjects: new Map() }
  const started = Date.now()
  const out = await engineWindowHandlers.window_control.call({ guard }, { op: 'close', hwnd: '701' }, () => {}, {}, {}, driver)
  assert.match(out, /Sent close to window "无标题 - 记事本" \(hwnd 701\); it is still open — inspect for a save\/confirm dialog or close it again after handling it\./)
  assert.ok(checks >= 2, 'still-open windows were polled before giving up')
  assert.ok(Date.now() - started >= 700, 'polling stays bounded near the 900 ms deadline')
})

test('live output renders compact step labels and failure reasons without changing legacy lines', () => {
  const out = liveOutput.render({}, {
    say: '', reason: 'done', rounds: 1, elapsedMs: 1200,
    log: [{
      round: 1,
      actions: [
        { steps: ['list_windows', 'window_control'], result: 'Activated window "记事本" (hwnd 100).' },
        { steps: ['click'], result: 'Stopped before finishing', error: 'TaskWindowChanged: foreground moved to "照片"' },
        { steps: ['press'], result: '', error: 'StaleObservation' },
      ],
    }],
  })
  const text = out[0].text
  assert.match(text, /- 第 1 轮：\[list_windows\+window_control\] Activated window/)
  assert.match(text, /\[click\] Stopped before finishing（原因：TaskWindowChanged: foreground moved to "照片"）/)
  assert.match(text, /\[press\] 未执行（原因：StaleObservation）/)
  const legacy = liveOutput.render({}, {
    say: '', reason: 'done', rounds: 1, elapsedMs: 1000,
    log: [{ round: 1, actions: [{ steps: [], result: 'clicked' }] }],
  })
  assert.match(legacy[0].text, /- 第 1 轮：clicked/)
})
test('UIA delta lists only added/changed/removed controls and keeps stable IDs', () => {
  const runner = Object.create(liveFrameControlMethods)
  const fg = { hwnd: '100', pid: 10, process: 'Calculator', title: '计算器', rect: [0, 0, 800, 600], dpi: 96 }
  const guard = { ocr: null, windowSnaps: new Map(), view: () => ({ x: 0, y: 0, width: 800, height: 600 }) }
  let seq = 0
  const call = (items, win = fg) => {
    const out = uiaControlsFor(runner, guard, win, items)
    rememberWindowSnap(guard, win.hwnd, {
      snap: { ref: `ref-${++seq}` }, controls: out, itemsSig: `sig-${seq}`, obsId: `obs-${seq}`,
    })
    return out
  }
  const btn = (id, name, x, y, more = {}) => ({ id, name, role: 'button', x, y, w: 30, h: 30, ...more })
  const a = [
    btn(1, '数字 7', 100, 200, { token: 'e1_1' }),
    btn(2, '加', 160, 200, { token: 'e1_2' }),
    btn(3, '等号', 220, 260, { token: 'e1_3' }),
  ]
  assert.equal(call(a), '#1 数字 7 (100,200) [button] {e1_1}; #2 加 (160,200) [button] {e1_2}; #3 等号 (220,260) [button] {e1_3}')
  const b = [
    btn(1, '数字 7', 100, 200, { token: 'e2_1' }),
    btn(2, '加', 160, 200, { token: 'e2_2' }),
    btn(3, '等号', 220, 260, { token: 'e2_3' }),
    btn(4, '清除 CE', 280, 260, { token: 'e2_4' }),
  ]
  const delta = call(b)
  assert.match(delta, /^UIA delta \(\+ added, ~ changed, - removed\): \+ #4 清除 CE \(280,260\) \[button\] \{e2_4\} \| 3 unchanged/)
  assert.doesNotMatch(delta, /数字 7|#2 加/)
  const unchanged = call(b.map((it) => ({ ...it, token: it.token.replace('e2_', 'e3_') })))
  assert.equal(unchanged, 'UIA unchanged: 4 controls (same IDs as screenshot badges; click by ID or text)')
  const c = [
    btn(1, '数字 7', 100, 200, { token: 'e4_1' }),
    btn(2, '加号', 170, 200, { token: 'e4_2' }),
    btn(4, '清除 CE', 280, 260, { token: 'e4_4' }),
  ]
  const changed = call(c)
  assert.match(changed, /^UIA delta \(\+ added, ~ changed, - removed\): ~ #2 加号 \(170,200\) \[button\] \{e4_2\}/)
  assert.match(changed, /; - #3 等号 \(220,260\) \[button\]/)
  assert.match(changed, /\| 2 unchanged/)
  assert.doesNotMatch(changed, /#1 数字 7|#4 清除 CE/)
  const many = Array.from({ length: 13 }, (_, i) => btn(20 + i, `新按钮${i + 1}`, 100 + i, 300, { token: `e5_${i + 1}` }))
  const fallback = call(many)
  assert.match(fallback, /^#20 新按钮1 /)
  assert.doesNotMatch(fallback, /UIA delta/, 'large changes fall back to the full list')
  assert.match(call([]), /^UIA delta \(- removed\): no named controls remain \(13 removed\)$/)
  assert.equal(call([]), '')
})

test('UIA delta falls back to full list on window/geometry/DPI/OCR/cache changes and keeps focus safe', () => {
  const runner = Object.create(liveFrameControlMethods)
  const fg = { hwnd: '100', pid: 10, process: 'Calculator', title: '计算器', rect: [0, 0, 800, 600], dpi: 96 }
  const guard = { ocr: null, windowSnaps: new Map(), view: () => ({ x: 0, y: 0, width: 800, height: 600 }) }
  let seq = 0
  const call = (items, win = fg) => {
    const out = uiaControlsFor(runner, guard, win, items)
    rememberWindowSnap(guard, win.hwnd, {
      snap: { ref: `ref-${++seq}` }, controls: out, itemsSig: `sig-${seq}`, obsId: `obs-${seq}`, hadOcr: !!guard.ocr,
    })
    return out
  }
  const edit = { id: 1, name: '输入内容', role: 'edit', x: 10, y: 20, w: 100, h: 30, focused: true, settable: true, token: 'e1_1' }
  const pw = { id: 2, name: '输入密码', role: 'edit', x: 10, y: 80, w: 100, h: 30, isPassword: true, sensitive: true, token: 'e1_2' }
  const full = call([edit, pw])
  assert.match(full, /#1 输入内容 ·已聚焦\[输入框\]·可setValue \(10,20\) \[edit\]/)
  assert.match(full, /#2 Password field \[password field - input blocked\]\[密码框·禁止自动输入\]/)
  assert.doesNotMatch(full, /输入密码/)
  assert.match(full, /FOCUS: text input "输入内容"/)
  const unchanged = call([{ ...edit, token: 'e2_1' }, { ...pw, token: 'e2_2' }])
  assert.match(unchanged, /^UIA unchanged: 2 controls/)
  assert.match(unchanged, /FOCUS: text input "输入内容"/)
  assert.doesNotMatch(unchanged, /输入密码/)
  const focusedPw = call([{ ...edit, focused: false, token: 'e3_1' }, { ...pw, focused: true, token: 'e3_2' }])
  assert.match(focusedPw, /^UIA delta /)
  assert.match(focusedPw, /~ #1 输入内容\[输入框\]·可setValue \(10,20\) \[edit\]/)
  assert.match(focusedPw, /~ #2 Password field \[password field - input blocked\] ·已聚焦\[密码框·禁止自动输入\]/)
  assert.match(focusedPw, /FOCUS: "Password field \[password field - input blocked\]" is a password\/sensitive field/)
  assert.doesNotMatch(focusedPw, /输入密码/)

  const sameItems = [{ ...edit, focused: false, token: 'e4_1' }, { ...pw, token: 'e4_2' }]
  const titled = { ...fg, title: '计算器 - 科学' }
  assert.match(call(sameItems, titled), /^#1 输入内容/, 'title change falls back to the full list')
  const moved = { ...titled, rect: [50, 0, 800, 600] }
  assert.match(call(sameItems, moved), /^#1 输入内容/, 'rect change falls back to the full list')
  const scaled = { ...moved, dpi: 120 }
  assert.match(call(sameItems, scaled), /^#1 输入内容/, 'DPI change falls back to the full list')
  const other = { hwnd: '200', pid: 20, process: 'Notepad', title: '记事本', rect: [0, 0, 800, 600], dpi: 96 }
  const otherItems = [{ id: 1, name: '文件', role: 'menuitem', x: 10, y: 20, w: 50, h: 30, token: 'e5_1' }]
  assert.match(call(otherItems, other), /^#1 文件 /, 'window switch falls back to the full list')
  assert.match(call(sameItems, scaled), /^#1 输入内容/, 'switching back also starts with a full list')
  dropWindowSnap(guard, '100')
  assert.match(call(sameItems, scaled), /^#1 输入内容/, 'dropped window cache falls back to the full list')
  guard.ocrHint = () => guard.ocr
  guard.ocr = {
    at: Date.now(), window: '100', title: scaled.title, screenKey: '0,0,800,600',
    lines: [{ name: '屏幕文字', x: 10, y: 10 }],
  }
  const withOcr = call(sameItems, scaled)
  assert.match(withOcr, /^#1 输入内容/)
  assert.match(withOcr, /\|\| OCR text \(click accepts this text or its x,y\): 屏幕文字/)
  guard.ocr = null
  const afterOcr = call(sameItems, scaled)
  assert.match(afterOcr, /^#1 输入内容/, 'the frame after an OCR pass starts with a full list')
  assert.doesNotMatch(afterOcr, /屏幕文字/)
  assert.match(call(sameItems, scaled), /^UIA unchanged: 2 controls/)
})

test('live capture emits the full UIA list once then deltas for the same window', async () => {
  const fg = { hwnd: '100', pid: 10, title: '计算器', process: 'Calculator', exe: 'CalculatorApp.exe', rect: [0, 0, 400, 500], dpi: 96 }
  const btn = (id, name, x, y) => ({ id, name, role: 'button', x, y, w: 30, h: 30 })
  let extra = false
  let frame = 0
  const driver = {
    async foreground() { return { ...fg } },
    async snap() {
      frame++
      const items = [btn(1, '数字 7', 100, 200), btn(2, '加', 160, 200)]
      if (extra) items.push(btn(3, '清除 CE', 280, 260))
      return {
        jpeg: Buffer.from(`frame-${frame}`), foreground: { ...fg }, items,
        capture: { x: 0, y: 0, w: 400, h: 500, mode: 'window' }, monitor: { index: 1 },
        visualHash: `v${frame}`, pixelHash: `p${frame}`, itemsSig: `sig-${frame}`,
      }
    },
  }
  const guard = new Guard({ driver, bounds: { x: 0, y: 0, width: 400, height: 500 }, settle: 0 })
  let refN = 0
  const runner = new LiveRunner({
    route: { model: 'test', provider: 'local' }, llm: {},
    engine: { guard, exclusive: (fn) => fn() }, driver,
    attachments: { async saveImages() { return [`img-ref-${++refN}`] } },
  })
  const first = await runner.annotatedSnap()
  assert.match(first.controls, /^#1 数字 7 \(/)
  extra = true
  const second = await runner.annotatedSnap()
  assert.match(second.controls, /^UIA delta .*\+ #3 清除 CE/)
  assert.doesNotMatch(second.controls, /数字 7/)
  const third = await runner.annotatedSnap()
  assert.match(third.controls, /^UIA unchanged: 3 controls/)
})
