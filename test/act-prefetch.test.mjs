import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createActTool } from '../runtime/tool-act.js'
import { scanEarlyStep, scanEarlySteps, earlyEligibility, earlyPrefix, canonicalStep } from '../runtime/tool-act-prefetch.js'

const dir = mkdtempSync(join(tmpdir(), 'opensky-act-prefetch-'))
const prevData = process.env.DSH_OPENSKY_DATA
const prevMode = process.env.DSH_OPENSKY_MODE
process.env.DSH_OPENSKY_DATA = dir
process.env.DSH_OPENSKY_MODE = 'local'
after(() => {
  if (prevData === undefined) delete process.env.DSH_OPENSKY_DATA
  else process.env.DSH_OPENSKY_DATA = prevData
  if (prevMode === undefined) delete process.env.DSH_OPENSKY_MODE
  else process.env.DSH_OPENSKY_MODE = prevMode
  rmSync(dir, { recursive: true, force: true })
})

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const waitFor = async (fn, timeout = 300) => {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeout) throw Error('timed out waiting for condition')
    await tick(2)
  }
}

function makeHarness({ delayMs = 0, fail = null, failAt = null, coalesceMs } = {}) {
  const calls = []
  const stream = { handler: null }
  const state = { flows: 0, invalidations: 0, stacks: 0 }
  const attachments = { async saveImages() { return [{ id: 'att' }] } }
  const driver = { cancelled: false }
  const host = {
    desktopSeq: 0,
    async withDesktopLock(fn, signal) {
      if (signal?.aborted) return false
      try { await fn(); return true } finally { this.desktopSeq++ }
    },
    async ensureDriver() { return { driver, bounds: { x: 0, y: 0, width: 1280, height: 800 } } },
    makeApprover: () => async () => 'allowed',
    getShortcutRegistry: () => ({}), getShortcutCache: () => null, getLaunchIndex: () => ({}),
    clearPending() {}, isDisposed: () => false, onDispose(fn) { (this.hooks ||= []).push(fn) },
  }
  const buildStack = () => {
    state.stacks++
    const guard = { observation: null, now: () => 1000 }
    const runner = {
      engine: { guard }, lastSnap: null, currentObsId: null, taskWindows: new Map(),
      async annotatedSnap() {
        state.flows++
        const ref = { id: `shot-${state.flows}` }
        guard.observation = { id: `obs-${state.flows}`, expiresAt: Infinity }
        runner.lastSnap = { ref, fg: { hwnd: '1', title: 'Editor' }, shown: false }
        runner.currentObsId = `obs-${state.flows}`
        return { ref, controls: '', obsId: runner.currentObsId, fg: runner.lastSnap.fg, monitor: { index: 1 }, capture: { mode: 'full' } }
      },
      invalidateSnapForFailure() { state.invalidations++; guard.observation = null; runner.lastSnap = null; runner.currentObsId = null },
      startCall(block, steps, signal, options = {}) {
        const call = { steps: steps.map((s) => ({ ...s })), block, options, lightAtFinish: null, done: false, aborted: false }
        calls.push(call)
        const callNo = calls.length
        return { promise: (async () => {
          if (delayMs) await tick(delayMs)
          if (signal?.aborted) { call.aborted = true; signal.throwIfAborted() }
          if (fail && (failAt == null || failAt === callNo)) throw Error(fail)
          call.lightAtFinish = typeof options.lightWhen === 'function' ? options.lightWhen() : null
          call.done = true
          state.flows++
          const ref = { id: `shot-${state.flows}` }
          guard.observation = { id: `obs-${state.flows}`, expiresAt: Infinity }
          runner.lastSnap = { ref, fg: { hwnd: '1', title: 'Editor' }, shown: false }
          runner.currentObsId = `obs-${state.flows}`
          const attached = block.args?.screenshot !== 'none'
          return {
            res: { result: steps.map((s) => `${s.action} done`).join(' / '), notes: [], marks: [] },
            readOnly: false, ref, attachImage: attached, snapError: null, controls: '', browser: '',
            obsId: runner.currentObsId, keptObsId: null, monitor: { index: 1 }, capture: { mode: 'full' },
            appCard: '', zoomRef: null, zoomMeta: null, fg: runner.lastSnap.fg,
          }
        })() }
      },
      formatMonitorLine() { return 'Monitor 1' }, lastCallPerf: null, snapTrace: [],
    }
    return { guard, engine: { guard }, runner, browserLane: {} }
  }
  const ctx = {
    get(name) { return name === 'attachments' ? attachments : undefined },
    on(event, fn) {
      if (event === 'agent/assistant-stream') stream.handler = fn
      return () => { if (stream.handler === fn) stream.handler = null }
    },
  }
  const act = createActTool(host, ctx, { buildStack, ...(coalesceMs !== undefined ? { prefetchCoalesceMs: coalesceMs } : {}) })
  const agent = { session: {} }
  const frame = (f) => stream.handler?.({ agent, frame: f })
  const chunk = (c) => frame({ type: 'chunk', attemptId: 'a1', revision: 0, index: 0, time: 0, chunk: c })
  const startCall = (id, firstDelta) => {
    frame({ type: 'start', attemptId: 'a1', turn: 1, step: 1 })
    chunk({ type: 'block-start', index: 0, blockType: 'tool-call' })
    chunk({ type: 'tool-call-delta', index: 0, id, name: 'opensky_act', argumentsDelta: firstDelta })
  }
  const delta = (rest) => chunk({ type: 'tool-call-delta', index: 0, argumentsDelta: rest })
  const finish = (reason = { kind: 'completed' }) => {
    chunk({ type: 'finish', reason })
    frame({ type: 'end', attemptId: 'a1', revision: 0, index: 0, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 } })
  }
  const exec = (callId, signal = new AbortController().signal) => ({ name: 'opensky_act', callId, signal, agent })
  const dispose = () => { for (const fn of host.hooks || []) fn() }
  return { act, state, calls, agent, frame, chunk, startCall, delta, finish, exec, dispose }
}

const firstCut = (full) => full.indexOf(']')

test('scanEarlyStep parses complete first steps across arbitrary chunks and ignores trailing top-level fields', () => {
  const full = JSON.stringify({ steps: [{ action: 'type', text: 'a"b中', effect: 'none' }, { action: 'press', text: 'tab', effect: 'none' }], monitor: 'primary' })
  const cut = full.indexOf('}') + 1
  assert.equal(scanEarlyStep(full.slice(0, cut - 1)), null, 'incomplete step object must not expose a step')
  const parsed = scanEarlyStep(full.slice(0, cut))
  assert.deepEqual(parsed.step, { action: 'type', text: 'a"b中', effect: 'none' })
  assert.equal(parsed.monitor, undefined, 'monitor after steps is unknown early')
  const first = JSON.stringify({ monitor: '2', observation_id: 'obs-9', steps: [{ action: 'click', x: 10, y: 20, effect: 'none' }] })
  const p2 = scanEarlyStep(first.slice(0, firstCut(first)))
  assert.deepEqual(p2, { step: { action: 'click', x: 10, y: 20, effect: 'none' }, monitor: '2', observation_id: 'obs-9' })
  assert.equal(earlyEligibility(p2.step, p2).ok, true, 'coordinate click with known monitor is eligible')
  assert.equal(earlyEligibility(p2.step, {}).ok, false, 'coordinate click without known monitor is not eligible')
  const lateMonitor = '{"steps":[{"action":"click","x":10,"y":20,"effect":"none"}],"monitor":"2"'
  assert.equal(scanEarlyStep(lateMonitor.slice(0, -1)), null, 'coordinate click waits for the monitor value to complete')
  const p3 = scanEarlyStep(lateMonitor)
  assert.deepEqual(p3, { step: { action: 'click', x: 10, y: 20, effect: 'none' }, monitor: '2', observation_id: undefined })
  assert.equal(earlyEligibility(p3.step, p3).ok, true, 'monitor after steps still unlocks the coordinate click')
  assert.equal(earlyEligibility({ action: 'press', text: 'alt+f4', effect: 'none' }).ok, false)
  assert.equal(earlyEligibility({ action: 'press', text: 'tab', effect: 'pay' }).ok, false)
  assert.equal(earlyEligibility({ action: 'type', text: 'a\nb', effect: 'none' }).ok, false)
  assert.equal(earlyEligibility({ action: 'click', id: 3, effect: 'none' }).ok, true)
  assert.equal(canonicalStep({ b: 1, a: 2 }), canonicalStep({ a: 2, b: 1 }))
})

test('a safe single step runs during the stream and the real tool call reuses it without duplication', async () => {
  const h = makeHarness({ delayMs: 5 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }] }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(30)
  assert.equal(h.calls.length, 1, 'the first step should start before the stream finishes')
  assert.equal(h.calls[0].done, true, 'the early step finished while the model was still streaming')
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 1, 'the real call must not execute the early step again')
  assert.equal(h.calls[0].lightAtFinish, false, 'a lone step keeps the full settled numbered snapshot')
  assert.equal(out.ok, true)
  assert.equal(out.image, 'attached')
  assert.match(out.result, /press done/)
  assert.doesNotMatch(out.result, /First step already completed early/)
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-2')
  h.dispose()
})

test('continuous safe keyboard prefix runs during stream and reuses every step in one final receipt', async () => {
  const h = makeHarness({ delayMs: 5 })
  const args = {
    steps: [
      { action: 'press', text: 'ctrl+a', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'press', text: 'backspace', effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  const end2 = full.indexOf('}', end1 + 2) + 1
  h.startCall('c1', full.slice(0, end1))
  await tick(18)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  h.delta(full.slice(end1, end2))
  await waitFor(() => h.calls.length === 2)
  assert.deepEqual(h.calls[1].steps.map((s) => s.action), ['type'])
  await waitFor(() => h.calls[1]?.done === true)
  h.delta(full.slice(end2))
  await waitFor(() => h.calls.length === 3)
  assert.deepEqual(h.calls[2].steps.map((s) => s.action), ['press'])
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 3, 'no queued or repeated execution after the stream')
  assert.equal(out.ok, true)
  assert.match(out.result, /First 3 steps already completed early during streaming:/)
  assert.match(out.result, /- press done\n- type done/)
  assert.match(out.result, /press done/)
  assert.equal(out.image, 'attached')
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-4')
  h.dispose()
})

test('safe steps queued while the first early step is in flight run together in one follow-up batch', async () => {
  const h = makeHarness({ delayMs: 25 })
  const args = {
    steps: [
      { action: 'press', text: 'ctrl+a', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'press', text: 'backspace', effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  h.startCall('c1', full.slice(0, end1))
  await tick(5)
  assert.equal(h.calls.length, 1, 'first safe step starts immediately')
  h.delta(full.slice(end1))
  await tick(10)
  assert.equal(h.calls.length, 1, 'queued steps wait for the in-flight early step')
  await waitFor(() => h.calls.length === 2)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  assert.deepEqual(h.calls[1].steps.map((s) => [s.action, s.text]), [['type', 'hello'], ['press', 'backspace']])
  await waitFor(() => h.calls[1]?.done === true)
  assert.equal(h.calls[0].lightAtFinish, true, 'first batch is intermediate while more safe steps are queued')
  assert.equal(h.calls[1].lightAtFinish, false, 'last early batch keeps full settle and numbered snapshot')
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2, 'no per-step replay after the stream')
  assert.equal(out.ok, true)
  assert.match(out.result, /First 3 steps already completed early during streaming:/)
  assert.match(out.result, /- press done/)
  assert.match(out.result, /type done \/ press done/)
  assert.equal(out.image, 'attached')
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('steps arriving during the follow-up coalesce window join the pending batch', async () => {
  const h = makeHarness({ delayMs: 12, coalesceMs: 150 })
  const args = {
    steps: [
      { action: 'press', text: 'ctrl+a', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'press', text: 'backspace', effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  const end2 = full.indexOf('}', end1 + 2) + 1
  h.startCall('c1', full.slice(0, end1))
  await tick(4)
  assert.equal(h.calls.length, 1)
  h.delta(full.slice(end1, end2))
  await waitFor(() => h.calls[0]?.done === true)
  await tick(2)
  assert.equal(h.calls.length, 1, 'follow-up batch waits for the coalesce window')
  h.delta(full.slice(end2))
  await tick(2)
  assert.equal(h.calls.length, 1, 'newly arrived step joins the pending follow-up batch')
  await waitFor(() => h.calls.length === 2, 600)
  assert.deepEqual(h.calls[1].steps.map((s) => [s.action, s.text]), [['type', 'hello'], ['press', 'backspace']])
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2)
  assert.equal(out.ok, true)
  assert.match(out.result, /First 3 steps already completed early during streaming:/)
  assert.match(out.result, /- press done/)
  assert.match(out.result, /type done \/ press done/)
  assert.equal(out.image, 'attached')
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('execute during the follow-up coalesce window folds queued steps into the remaining real batch', async () => {
  const h = makeHarness({ delayMs: 10, coalesceMs: 150 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hello', effect: 'none' }] }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  h.startCall('c1', full.slice(0, end1))
  await waitFor(() => h.calls[0]?.done === true)
  await tick(2)
  h.delta(full.slice(end1))
  await tick(2)
  assert.equal(h.calls.length, 1, 'queued follow-up step is still waiting for the coalesce window')
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  h.finish()
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  assert.deepEqual(h.calls[1].steps.map((s) => s.action), ['type'])
  assert.equal(h.calls[1].block.args.screenshot, 'always')
  assert.equal(out.ok, true)
  await tick(180)
  assert.equal(h.calls.length, 2, 'the cancelled coalesce timer must not launch a duplicate early batch')
  h.dispose()
})

test('committed stream end skips the remaining coalesce window for queued steps', async () => {
  const h = makeHarness({ delayMs: 10, coalesceMs: 300 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hello', effect: 'none' }] }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  h.startCall('c1', full.slice(0, end1))
  await waitFor(() => h.calls[0]?.done === true)
  await tick(2)
  h.delta(full.slice(end1))
  await tick(2)
  assert.equal(h.calls.length, 1, 'queued step is waiting for the coalesce window')
  h.finish()
  await waitFor(() => h.calls.length === 2, 150)
  assert.deepEqual(h.calls[1].steps.map((s) => s.action), ['type'])
  assert.equal(h.calls[1].block.args.screenshot, 'auto', 'queued step runs as an early batch instead of waiting for the real call')
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2)
  assert.equal(out.ok, true)
  assert.match(out.result, /First 2 steps already completed early during streaming:/)
  assert.match(out.result, /- press done/)
  assert.match(out.result, /type done/)
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('committed stream end while an early batch is in flight skips coalesce for queued steps', async () => {
  const h = makeHarness({ delayMs: 12, coalesceMs: 300 })
  const args = {
    steps: [
      { action: 'press', text: 'ctrl+a', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'press', text: 'backspace', effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  h.startCall('c1', full.slice(0, end1))
  await tick(4)
  h.delta(full.slice(end1))
  h.finish()
  await waitFor(() => h.calls.length === 2, 150)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  assert.deepEqual(h.calls[1].steps.map((s) => [s.action, s.text]), [['type', 'hello'], ['press', 'backspace']])
  assert.equal(h.calls[1].block.args.screenshot, 'auto')
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2)
  assert.equal(out.ok, true)
  assert.match(out.result, /First 3 steps already completed early during streaming:/)
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('a queued second step is folded into the remaining batch when the stream ends before it starts', async () => {
  const h = makeHarness({ delayMs: 40 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hello', effect: 'none' }] }
  const full = JSON.stringify(args)
  const cut = full.indexOf('}') + 1
  h.startCall('c1', full.slice(0, cut))
  await tick(5)
  assert.equal(h.calls.length, 1, 'first early step is in flight')
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  assert.deepEqual(h.calls[1].steps.map((s) => s.action), ['type'], 'unstarted queued step joins the remaining batch')
  assert.equal(h.calls[1].block.args.screenshot, 'always')
  assert.equal(out.ok, true)
  assert.match(out.result, /First step already completed early: press done/)
  assert.match(out.result, /type done/)
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('keyboard prefix stops at an unsafe submission key or pointer; click prefetches only alone', () => {
  const keyboard = [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'x', effect: 'none' }]
  assert.equal(earlyPrefix(keyboard).length, 2)
  assert.equal(earlyPrefix([...keyboard, { action: 'press', text: 'enter', effect: 'none' }]).length, 2)
  assert.equal(earlyPrefix([...keyboard, { action: 'click', id: 2, effect: 'none' }]).length, 2)
  assert.equal(earlyPrefix([{ action: 'click', id: 2, effect: 'none' }, { action: 'type', text: 'x', effect: 'none' }]).length, 1)
  assert.equal(earlyPrefix([{ action: 'press', text: 'tab', effect: 'pay' }]).length, 0)
  const full = '{"steps":[{"action":"press","text":"tab","effect":"none"},{"action":"type","text":"hello","effect":"none"}'
  const partial = scanEarlySteps(full)
  assert.equal(partial.steps.length, 2)
  assert.equal(partial.arrayClosed, false)
})

test('a later early step failure keeps earlier results, skips the queue, and reports the failed step', async () => {
  const h = makeHarness({ delayMs: 2, fail: 'SensitiveWindowBlocked: blocked on second call', failAt: 2 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hi', effect: 'none' }, { action: 'type', text: 'x', effect: 'none' }] }
  const full = JSON.stringify(args)
  const end1 = full.indexOf('}') + 1
  const end2 = full.indexOf('}', end1 + 2) + 1
  h.startCall('c1', full.slice(0, end1))
  await tick(20)
  assert.equal(h.calls.length, 1)
  h.delta(full.slice(end1, end2))
  await waitFor(() => h.calls.length === 2)
  h.delta(full.slice(end2))
  h.finish()
  const out = await h.act.execute(args, h.exec('c1'))
  assert.equal(h.calls.length, 2, 'the third queued step must not start after the failure')
  assert.equal(out.ok, false)
  assert.match(out.result, /The early step 2 \(type\) did not complete: SensitiveWindowBlocked/)
  assert.match(out.result, /Earlier 1 early step\(s\) already executed/)
  assert.match(out.result, /remaining steps were skipped to avoid duplicate input/)
  h.dispose()
})

test('changing a later prefix argument skips remaining work instead of repeating earlier steps', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hello', effect: 'none' }] }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  await tick(30)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press', 'type'])
  h.delta(full.slice(firstCut(full)))
  h.finish()
  const out = await h.act.execute({ steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'bye', effect: 'none' }] }, h.exec('c1'))
  assert.equal(out.ok, false)
  assert.equal(h.calls.length, 1)
  assert.match(out.result, /arguments changed after 2 early steps executed/)
  h.dispose()
})

test('multi-step stream failures warn about every started step and force the next call to refresh', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hi', effect: 'none' }] }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  await tick(30)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press', 'type'])
  h.delta(full.slice(firstCut(full)))
  h.chunk({ type: 'finish', reason: { kind: 'error', failure: { message: 'connection dropped' } } })
  h.frame({ type: 'end', attemptId: 'a1', revision: 0, index: 1, outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 2 } })
  const next = await h.act.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, h.exec('c2'))
  assert.match(next.result, /interrupted while its first 2 steps were running \(press, type\); they may already have executed/)
  assert.equal(h.state.invalidations, 1)
  h.dispose()
})

test('prefetch hit and miss diagnostics are numeric and contain no argument text', async () => {
  const log = join(dir, 'live.log')
  const before = existsSync(log) ? readFileSync(log, 'utf8').length : 0
  const h = makeHarness({ delayMs: 2 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'secret-value', effect: 'none' }] }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  await tick(25)
  h.delta(full.slice(firstCut(full)))
  h.finish()
  const hit = await h.act.execute(args, h.exec('c1'))
  assert.equal(hit.ok, true)
  const miss = await h.act.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, h.exec('c2'))
  assert.equal(miss.ok, true)
  const appended = existsSync(log) ? readFileSync(log, 'utf8').slice(before).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
  const rows = appended.filter((row) => row.type === 'act-prefetch')
  const hitRow = rows.find((row) => row.reused === true)
  const missRow = rows.find((row) => row.reused === false && row.steps === 0)
  assert.ok(hitRow, 'a reused early batch should log an act-prefetch hit')
  assert.equal(hitRow.steps, 2)
  assert.equal(hitRow.batches, 1)
  assert.equal(typeof hitRow.elapsedMs, 'number')
  assert.equal(typeof hitRow.ms, 'number')
  assert.ok(missRow, 'a normal call should log a prefetch miss')
  assert.equal(missRow.batches, 0)
  assert.equal(appended.some((row) => JSON.stringify(row).includes('secret-value')), false)
  h.dispose()
})

test('remaining submission step runs after the stream and merges into one final receipt with a fresh screenshot', async () => {
  const h = makeHarness({ delayMs: 5 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'press', text: 'enter', effect: 'none' }] }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(30)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press'])
  assert.equal(h.calls[0].steps[0].text, 'tab')
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.calls[1].steps.map((s) => s.action), ['press'])
  assert.equal(h.calls[1].steps[0].text, 'enter', 'the submission key stays in the post-stream batch')
  assert.equal(h.calls[1].block.args.screenshot, 'always', 'continuation must attach its final frame even when the final mode is auto')
  assert.equal(out.ok, true)
  assert.match(out.result, /First step already completed early: press done/)
  assert.match(out.result, /press done/)
  assert.equal(out.image, 'attached')
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('a multi-step keyboard prefix merges with a later remaining batch and keeps one fresh screenshot', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = {
    steps: [
      { action: 'press', text: 'tab', effect: 'none' },
      { action: 'type', text: 'hello', effect: 'none' },
      { action: 'press', text: 'enter', effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(30)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press', 'type'])
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.calls[1].steps.map((s) => [s.action, s.text]), [['press', 'enter']])
  assert.equal(h.calls[1].block.args.screenshot, 'always')
  assert.equal(out.ok, true)
  assert.match(out.result, /First 2 steps already completed early during streaming:/)
  assert.match(out.result, /press done \/ type done/)
  assert.match(out.result, /press done/)
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-3')
  h.dispose()
})

test('screenshot:none drops the final early screenshot and projection after a multi-step prefix', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = {
    steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'hello', effect: 'none' }],
    screenshot: 'none',
  }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  await tick(30)
  h.delta(full.slice(firstCut(full)))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(out.ok, true)
  assert.equal(out.image, 'not-attached: omitted')
  assert.match(out.result, /Full screenshot omitted for this call/)
  assert.equal(h.act.projectContent(exec, out), undefined)
  h.dispose()
})

test('a pointer action after the early mutation stops with StaleObservation instead of clicking unseen coordinates', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = {
    steps: [
      { action: 'press', text: 'tab', effect: 'none' },
      { action: 'click', id: 2, effect: 'none' },
      { action: 'type', text: 'x', effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(20)
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 1, 'neither the pointer click nor the trailing type should run')
  assert.equal(out.ok, false)
  assert.match(out.result, /StaleObservation/)
  assert.match(out.result, /Stopped before step 2; 2 action\(s\) were skipped/)
  assert.equal(out.image, 'attached', 'the fresh post-step frame is still returned')
  assert.equal(h.act.projectContent(exec, out)[1].attachment.id, 'shot-2')
  h.dispose()
})

test('non-pointer remaining steps run before a later pointer step hits the stale boundary', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = {
    steps: [
      { action: 'press', text: 'tab', effect: 'none' },
      { action: 'type', text: 'hi', effect: 'none' },
      { action: 'click', id: 2, effect: 'none' },
    ],
  }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(20)
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['press', 'type'])
  assert.equal(out.ok, false)
  assert.match(out.result, /type done/)
  assert.match(out.result, /Stopped before step 3; 1 action\(s\) were skipped/)
  h.dispose()
})

test('ineligible or incomplete first steps do not run early and the full batch stays untouched', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = { steps: [{ action: 'click', x: 10, y: 20, effect: 'none' }, { action: 'press', text: 'tab', effect: 'none' }] }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(20)
  assert.equal(h.calls.length, 0, 'coordinate click without monitor must not run early')
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.calls[0].steps.map((s) => s.action), ['click', 'press'])
  assert.equal(out.ok, true)
  assert.doesNotMatch(out.result, /First step already completed early/)
  h.dispose()
})

test('coordinate clicks run early when monitor appeared before steps', async () => {
  const h = makeHarness({ delayMs: 5 })
  const args = { monitor: 'primary', steps: [{ action: 'click', x: 10, y: 20, effect: 'none' }] }
  const full = JSON.stringify(args)
  const cut = firstCut(full)
  h.startCall('c1', full.slice(0, cut))
  await tick(30)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].steps[0].action, 'click')
  assert.equal(h.calls[0].lightAtFinish, null, 'pointer prefetch never requests the keyboard light path')
  assert.equal(h.calls[0].block.args.monitor, 'primary')
  h.delta(full.slice(cut))
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 1)
  assert.equal(out.ok, true)
  h.dispose()
})

test('coordinate clicks also run early when monitor appears after steps', async () => {
  const h = makeHarness({ delayMs: 5 })
  const args = { steps: [{ action: 'click', x: 10, y: 20, effect: 'none' }], monitor: 'primary' }
  const full = JSON.stringify(args)
  const head = full.slice(0, full.indexOf('"monitor":"primary"'))
  h.startCall('c1', head)
  h.delta('"monitor":"primary') // unterminated monitor string: still not eligible
  await tick(20)
  assert.equal(h.calls.length, 0)
  h.delta('"')
  await tick(30)
  assert.equal(h.calls.length, 1, 'monitor after steps should unlock the early coordinate click')
  assert.equal(h.calls[0].block.args.monitor, 'primary')
  h.delta('}')
  h.finish()
  const exec = h.exec('c1')
  const out = await h.act.execute(args, exec)
  assert.equal(h.calls.length, 1)
  assert.equal(out.ok, true)
  h.dispose()
})

test('only the first tool call in one assistant message prefetches; a second call runs normally in order', async () => {
  const h = makeHarness({ delayMs: 2 })
  const one = { steps: [{ action: 'press', text: 'tab', effect: 'none' }] }
  const raw = JSON.stringify(one)
  h.frame({ type: 'start', attemptId: 'a1', turn: 1, step: 1 })
  h.chunk({ type: 'block-start', index: 0, blockType: 'tool-call' })
  h.chunk({ type: 'tool-call-delta', index: 0, id: 'c1', name: 'opensky_act', argumentsDelta: raw })
  await tick(20)
  assert.equal(h.calls.length, 1)
  h.chunk({ type: 'block-start', index: 1, blockType: 'tool-call' })
  h.chunk({ type: 'tool-call-delta', index: 1, id: 'c2', name: 'opensky_act', argumentsDelta: raw })
  await tick(20)
  assert.equal(h.calls.length, 1, 'the second opensky_act must not jump ahead of the first')
  h.chunk({ type: 'finish', reason: { kind: 'tool-calls' } })
  h.frame({ type: 'end', attemptId: 'a1', revision: 0, index: 2, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 } })
  const a = await h.act.execute(one, h.exec('c1'))
  const b = await h.act.execute(one, h.exec('c2'))
  assert.equal(h.calls.length, 2)
  assert.equal(a.ok, true)
  assert.match(a.result, /press done/)
  assert.doesNotMatch(a.result, /First step already completed early/)
  assert.equal(b.ok, true)
  assert.doesNotMatch(b.result, /First step already completed early/)
  h.dispose()
})

test('a stream failure after early execution leaves a warning and forces the next act call to refresh its snapshot', async () => {
  const h = makeHarness({ delayMs: 2 })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }] }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  await tick(20)
  assert.equal(h.calls.length, 1)
  h.delta(full.slice(firstCut(full)))
  h.chunk({ type: 'finish', reason: { kind: 'error', failure: { message: 'connection dropped' } } })
  h.frame({ type: 'end', attemptId: 'a1', revision: 0, index: 1, outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 2 } })
  const next = await h.act.execute({ steps: [{ action: 'get_state', effect: 'none' }] }, h.exec('c2'))
  assert.match(next.result, /interrupted while its first step was running \(press\); it may already have executed/)
  assert.match(next.result, /get_state done/)
  assert.equal(h.state.invalidations, 1, 'the orphaned early mutation must invalidate the cached observation')
  assert.equal(h.calls.length, 2)
  h.dispose()
})

test('cancelling the real call while the early step is in flight aborts it and reports the ambiguity', async () => {
  const h = makeHarness({ delayMs: 80 })
  const args = { steps: [{ action: 'type', text: 'abc', effect: 'none' }] }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  h.delta(full.slice(firstCut(full)))
  h.finish()
  const ac = new AbortController()
  const pending = h.act.execute(args, h.exec('c1', ac.signal))
  await tick(10)
  ac.abort()
  const out = await pending
  assert.match(out.result, /Cancelled by user\. The early first step may already have executed/)
  await tick(90)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].aborted, true)
  h.dispose()
})

test('changed final arguments or invalid later steps never re-run the early step', async () => {
  {
    const h = makeHarness({ delayMs: 2 })
    const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }] }
    const full = JSON.stringify(args)
    h.startCall('c1', full.slice(0, firstCut(full)))
    await tick(20)
    h.delta(full.slice(firstCut(full)))
    h.finish()
    const out = await h.act.execute({ steps: [{ action: 'press', text: 'escape', effect: 'none' }] }, h.exec('c1'))
    assert.equal(out.ok, false)
    assert.match(out.result, /arguments changed after the early first step executed/)
    assert.equal(h.calls.length, 1)
    h.dispose()
  }
  {
    const h = makeHarness({ delayMs: 2 })
    const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }] }
    const full = JSON.stringify(args)
    h.startCall('c1', full.slice(0, firstCut(full)))
    await tick(20)
    h.delta(full.slice(firstCut(full)))
    h.finish()
    await assert.rejects(
      () => h.act.execute({ steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'nope', effect: 'none' }] }, h.exec('c1')),
      /already executed; verify the screen before retrying/,
    )
    assert.equal(h.calls.length, 1)
    h.dispose()
  }
})

test('an early execution failure skips the remaining steps instead of retrying them blindly', async () => {
  const h = makeHarness({ fail: 'SensitiveWindowBlocked: foreground is the harness host' })
  const args = { steps: [{ action: 'press', text: 'tab', effect: 'none' }, { action: 'type', text: 'x', effect: 'none' }] }
  const full = JSON.stringify(args)
  h.startCall('c1', full.slice(0, firstCut(full)))
  await tick(20)
  h.delta(full.slice(firstCut(full)))
  h.finish()
  const out = await h.act.execute(args, h.exec('c1'))
  assert.equal(out.ok, false)
  assert.match(out.result, /did not complete: SensitiveWindowBlocked/)
  assert.match(out.result, /Remaining steps were skipped to avoid duplicate input/)
  assert.equal(h.calls.length, 1)
  h.dispose()
})

test('block-end re-serialized arguments keep an in-flight early step alive', async () => {
  const h = makeHarness({ delayMs: 25 })
  // DSH 0.4 streams the model's original spacing, then hands block-end the
  // parsed arguments re-serialized without it.
  const raw = '{"steps": [{"action": "press", "text": "tab", "effect": "none"}]}'
  const args = JSON.parse(raw)
  const canonical = JSON.stringify(args)
  assert.notEqual(raw, canonical, 'fixture needs a formatting difference between deltas and block-end')
  const cut = firstCut(raw)
  h.startCall('c1', raw.slice(0, cut))
  await tick(4)
  assert.equal(h.calls.length, 1, 'the early step starts before block-end')
  h.delta(raw.slice(cut))
  h.chunk({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'opensky_act', arguments: canonical } })
  h.finish()
  const out = await h.act.execute(args, h.exec('c1'))
  assert.equal(h.calls[0].aborted, false, 'formatting alone must not abort the running step')
  assert.equal(h.calls.length, 1, 'the step is reused, not re-run')
  assert.equal(out.ok, true)
  assert.match(out.result, /^press done/)
  assert.doesNotMatch(out.result, /arguments changed|Cancelled/)
  h.dispose()
})

test('block-end arguments with a real semantic change or broken JSON still abort the early step', async () => {
  {
    const h = makeHarness({ delayMs: 25 })
    const raw = '{"steps": [{"action": "press", "text": "tab", "effect": "none"}]}'
    const args = JSON.parse(raw)
    h.startCall('c1', raw.slice(0, firstCut(raw)))
    await tick(4)
    assert.equal(h.calls.length, 1)
    h.delta(raw.slice(firstCut(raw)))
    h.chunk({
      type: 'block-end', index: 0,
      block: { type: 'tool-call', id: 'c1', name: 'opensky_act', arguments: JSON.stringify({ steps: [{ action: 'press', text: 'escape', effect: 'none' }] }) },
    })
    h.finish()
    const out = await h.act.execute(args, h.exec('c1'))
    assert.equal(out.ok, false)
    assert.match(out.result, /did not complete: opensky_act arguments changed in block-end/)
    assert.equal(h.calls.length, 1)
    h.dispose()
  }
  {
    const h = makeHarness({ delayMs: 25 })
    const raw = '{"steps": [{"action": "press", "text": "tab", "effect": "none"}]}'
    const args = JSON.parse(raw)
    h.startCall('c1', raw.slice(0, firstCut(raw)))
    await tick(4)
    assert.equal(h.calls.length, 1)
    h.delta(raw.slice(firstCut(raw)))
    h.chunk({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'opensky_act', arguments: '{not json' } })
    h.finish()
    const out = await h.act.execute(args, h.exec('c1'))
    assert.equal(out.ok, false, 'unparseable block-end arguments must fail closed')
    assert.match(out.result, /did not complete: opensky_act arguments changed in block-end/)
    h.dispose()
  }
})