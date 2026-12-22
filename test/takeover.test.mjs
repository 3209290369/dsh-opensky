// Tests for the independent take-over / HUD helper (takeover.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  TakeoverHelper, applyProgress, takeoverSelftest, DEFAULT_MESSAGE_WAIT_MS,
} from '../takeover.js'

function fakeChild() {
  const child = new EventEmitter()
  child.killed = false
  child.kill = () => { child.killed = true; return true }
  child.unref = () => {}
  return child
}

function makeHelper(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-hud-'))
  const calls = []
  const child = fakeChild()
  const spawnImpl = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return child }
  const helper = new TakeoverHelper({
    dataDir: dir,
    platform: 'win32',
    spawnImpl,
    pollMs: 15,
    scriptPath: 'C:\\fake\\takeover.ps1',
    ...options,
  })
  return { dir, calls, child, helper }
}

test('applyProgress turns thinking / call-start / round events into HUD state', () => {
  const ui = { thought: '', action: '', round: 0 }
  let patch = applyProgress(ui, { type: 'thinking', round: 1, reasoning: '先打开豆包，再输入消息。', text: '' })
  assert.equal(patch.phase, 'thinking')
  assert.equal(patch.round, 1)
  assert.doesNotMatch(JSON.stringify(patch), /先打开豆包/)
  patch = applyProgress(ui, { type: 'call-start', round: 1, steps: ['click', 'type'] })
  assert.equal(patch.phase, 'acting')
  assert.equal(patch.action, '点击 → 输入')
  assert.equal(patch.thought, ui.thought, 'thought is preserved while acting')
  patch = applyProgress(ui, { type: 'round', round: 1, say: '', calls: [{ result: 'Clicked 发送' }] })
  assert.equal(patch.phase, 'thinking')
  assert.match(patch.action, /操作结果/)
  patch = applyProgress(ui, { type: 'round', round: 2, say: '已经发送完成', calls: [] })
  assert.equal(patch.phase, 'done')
  assert.equal(patch.thought, '已经发送完成')
  patch = applyProgress(ui, { type: 'unknown' })
  assert.equal(patch, null)
  assert.equal(DEFAULT_MESSAGE_WAIT_MS >= 1000, true)
})

test('HUD helper writes state, receives an independent stop, and returns a takeover message', async () => {
  const { dir, calls, child, helper } = makeHelper()
  let stopped = null
  const off = helper.onStop((info) => { stopped = info })
  const started = await helper.start()
  assert.equal(started, true)
  assert.equal(calls.length, 1)
  assert.match(calls[0].args.join(' '), /takeover\.ps1/)
  assert.equal(calls[0].opts.windowsHide, true)
  const payload = Buffer.from(calls[0].args.at(-1), 'base64').toString('utf8')
  assert.match(payload, /takeover-[a-z0-9-]+-state\.json/)

  helper.begin('帮我在豆包发一条消息')
  helper.update({ phase: 'acting', round: 2, thought: '正在输入', action: '点击 → 输入' }, true)
  const paths = helper.paths
  let saved = JSON.parse(readFileSync(paths.state, 'utf8'))
  assert.equal(saved.active, true)
  assert.equal(saved.goal, '帮我在豆包发一条消息')
  assert.equal(saved.phase, 'acting')
  assert.equal(saved.round, 2)
  assert.equal(saved.action, '点击 → 输入')
  assert.ok(saved.startedAt > 0)

  // Simulate the separate PowerShell process writing the stop file on Esc.
  writeFileSync(paths.stop, JSON.stringify({
    reason: 'Paused · You took control (Esc)', source: 'esc', takeover: true, at: Date.now(),
  }), 'utf8')
  await delay(70)
  assert.ok(stopped, 'onStop fires from the file poll without any win-host call')
  assert.equal(stopped.source, 'esc')
  assert.equal(stopped.takeover, true)
  assert.equal(helper.wasTakeoverStop(), true)

  // Takeover panel "发送消息" writes a resolution document.
  writeFileSync(paths.resolution, JSON.stringify({
    action: 'message', text: '发送给小王，不要发给别人', source: 'button', at: Date.now(),
  }), 'utf8')
  const res = await helper.waitForResolution(300, null)
  assert.equal(res.action, 'message')
  assert.equal(res.text, '发送给小王，不要发给别人')

  helper.finishAndStop({ phase: 'paused', message: '已收到你的消息', holdMs: 0 })
  assert.equal(child.killed, true)
  assert.equal(existsSync(paths.state), false)
  assert.equal(existsSync(paths.stop), false)
  off()
})

test('waitForResolution times out cleanly and resume resolution is read', async () => {
  const { dir, helper } = makeHelper()
  await helper.start()
  const t0 = Date.now()
  const none = await helper.waitForResolution(60, null)
  assert.equal(none, null)
  assert.ok(Date.now() - t0 < 500)
  writeFileSync(helper.paths.resolution, JSON.stringify({
    action: 'resume', text: '', source: 'hotkey', at: Date.now(),
  }), 'utf8')
  const res = await helper.waitForResolution(100, null)
  assert.equal(res.action, 'resume')
  assert.equal(res.source, 'hotkey')
  helper.stop()
})

test('each helper run has isolated IPC files so a delayed old finish never breaks the next run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-hud-iso-'))
  const children = []
  const spawnImpl = () => {
    const c = fakeChild()
    children.push(c)
    return c
  }
  const now = () => 1700000000000
  const h1 = new TakeoverHelper({ dataDir: dir, platform: 'win32', spawnImpl, pollMs: 15, now })
  const h2 = new TakeoverHelper({ dataDir: dir, platform: 'win32', spawnImpl, pollMs: 15, now: () => now() + 1 })
  await h1.start()
  h1.begin('first')
  assert.notEqual(h1.paths.state, h2.paths.state)
  // Old run enters its short final-state hold, then a new run starts before
  // the old timer fires: the new helper must not be killed or lose its files.
  h1.finishAndStop({ phase: 'done', holdMs: 400 })
  await h2.start()
  h2.begin('second')
  assert.equal(children[0].killed, true, 'previous helper process is replaced immediately')
  await delay(120)
  assert.equal(h2.started, true)
  assert.equal(h2.finished, false)
  assert.equal(existsSync(h2.paths.state), true)
  const saved = JSON.parse(readFileSync(h2.paths.state, 'utf8'))
  assert.equal(saved.goal, 'second')
  assert.equal(existsSync(h1.paths.state), false)
  h2.stop()
})

test('disabled helper never spawns and update is a no-op', async () => {
  const { calls, helper } = makeHelper({ enabled: false })
  assert.equal(await helper.start(), false)
  helper.begin('x')
  helper.update({ phase: 'acting' })
  helper.finishAndStop({ holdMs: 0 })
  assert.equal(calls.length, 0)
  assert.equal(helper.started, false)
})

test('helper marks itself stopped and cleans IPC files when spawn fails or exits early', async () => {
  const first = makeHelper()
  assert.equal(await first.helper.start(), true)
  const firstPaths = first.helper.paths
  assert.equal(existsSync(firstPaths.state), true)
  first.child.emit('error', new Error('spawn ENOENT'))
  assert.equal(first.helper.started, false)
  assert.equal(first.helper.child, null)
  assert.equal(existsSync(firstPaths.state), false)
  first.helper.finishAndStop({ holdMs: 0 })
  assert.equal(first.child.killed, false)

  const second = makeHelper()
  assert.equal(await second.helper.start(), true)
  const secondPaths = second.helper.paths
  second.child.emit('exit', 1)
  assert.equal(second.helper.started, false)
  assert.equal(existsSync(secondPaths.state), false)
})

test('helper cleans IPC files when spawn throws or returns no child', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-hud-'))
  const thrower = new TakeoverHelper({
    dataDir: dir, platform: 'win32', now: () => 1000,
    spawnImpl: () => { throw new Error('spawn exploded') },
  })
  assert.equal(await thrower.start(), false)
  assert.equal(thrower.started, false)
  assert.equal(thrower.child, null)
  assert.equal(existsSync(thrower.paths.state), false)
  assert.equal(existsSync(thrower.paths.pid), false)

  const empty = new TakeoverHelper({
    dataDir: dir, platform: 'win32', now: () => 1000,
    spawnImpl: () => null,
  })
  assert.equal(await empty.start(), false)
  assert.equal(empty.started, false)
  assert.equal(existsSync(empty.paths.state), false)
})

test('takeover.ps1 HUD double-buffers paints and repaints only when visible state changes', () => {
  const src = readFileSync(new URL('../scripts/takeover.ps1', import.meta.url), 'utf8')
  assert.match(src, /function Enable-DoubleBuffered/)
  assert.match(src, /ControlStyles\]::OptimizedDoubleBuffer/)
  assert.match(src, /ControlStyles\]::AllPaintingInWmPaint/)
  assert.match(src, /Enable-DoubleBuffered \$hud/)
  assert.match(src, /function Get-HudSignature/)
  const timer = src.slice(src.indexOf('$timer.Add_Tick'))
  assert.match(timer, /\$sig = Get-HudSignature \$parsed/)
  assert.match(timer, /if \(\$sig -ne \$script:lastPaintSig\) \{[\s\S]*?\$hud\.Invalidate\(\)/)
  assert.equal(
    (timer.match(/\$hud\.Invalidate\(\)/g) || []).length,
    2,
    'timer only invalidates for a hotkey stop or a changed displayed state',
  )
})

test('takeover.ps1 selftest renders HUD and takeover panel PNGs', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-hud-selftest-'))
  const res = await takeoverSelftest(dir)
  assert.equal(res.ok, true, 'PowerShell selftest exits 0 and writes both images')
  assert.ok(existsSync(res.hud))
  assert.ok(existsSync(res.panel))
  assert.ok(statSync(res.hud).size > 3000)
  assert.ok(statSync(res.panel).size > 5000)
})