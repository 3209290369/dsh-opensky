// P0 item 12: multi-monitor capture surface + per-window target binding.
import test from 'node:test'
import assert from 'node:assert/strict'
import { validate, normalizeWindowTarget } from '../commands.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner, desktopParameters, liveInstructions } from '../live.js'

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