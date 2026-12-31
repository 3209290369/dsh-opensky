// Tests for the live snapshot pipeline: window crop, frame reuse, stable ids.
import test from 'node:test'
import assert from 'node:assert/strict'
import { LiveRunner } from '../live.js'
import { Guard } from '../guard.js'

const ROUTE = { provider: 'deepseek', model: 'deepseek-v4', reasoningEffort: 'high' }

function fakeAttachments() {
  let n = 0
  const blocks = []
  return {
    blocks,
    async saveImages(list) {
      return list.map((b) => {
        const ref = { attachmentId: `att-${++n}`, mediaType: b.mediaType, bytes: b.data?.length }
        blocks.push(b)
        return ref
      })
    },
  }
}

test('unchanged live snapshot reuses the previous attachment and mints a fresh observation', async () => {
  const calls = []
  const attached = []
  const boundsSeen = []
  const llm = {
    stream(options) {
      calls.push(options)
      const n = calls.length
      return (async function* () {
        if (n === 1) {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'desktop', argumentsDelta: '{"steps":[{"action":"click","x":500,"y":500,"effect":"none"}]}' }
          yield { type: 'finish', reason: { kind: 'completed' } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: '完成' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '完成' } }
        yield { type: 'finish', reason: { kind: 'completed' } }
      })()
    },
  }
  const items = [{ id: 4, name: '发送', role: 'button', focused: false, x: 250, y: 320, w: 100, h: 40, invoke: true, iid: '1' }]
  const fg = { hwnd: '100', title: 'Mock Window', process: 'mock.exe', pid: 1, rect: [120, 80, 800, 600], dpi: 96 }
  const capture = { x: 120, y: 80, w: 800, h: 600, mode: 'window' }
  const guard = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    observation: null,
    seq: 0,
    adoptSnapshot(raw, foreground) {
      boundsSeen.push({ ...this.bounds })
      this.seq++
      const id = `obs_${this.seq}`
      this.observation = { id, items: raw, app: foreground, window: foreground?.hwnd, title: foreground?.title, snapshot: null }
      return this.observation
    },
    attachSnapshot(id, meta) { if (this.observation?.id === id) this.observation.snapshot = meta },
    resolveId(id) { return this.observation.items.find((it) => it.id === id) },
  }
  const engine = {
    guard,
    exclusive: (fn) => fn(),
    async runSteps() { return { result: 'Clicked', notes: [], marks: [] } },
  }
  let snapN = 0
  const snapCalls = []
  const driver = {
    async snap(opts = {}) {
      snapCalls.push(opts)
      if (opts.numbers) {
        snapN++
        if (snapN === 2) {
          return { unchanged: true, jpeg: null, bytes: 0, items, foreground: fg, capture, visualHash: 'v1', pixelHash: 'p1', itemsSig: 's1' }
        }
      }
      return {
        jpeg: Buffer.from('shot-jpeg'), items, foreground: fg, capture,
        visualHash: 'v1', pixelHash: 'p1', itemsSig: 's1', scaledWidth: 800, scaledHeight: 600,
      }
    },
    async activity() { return { idle: 999999 } },
  }
  const attachments = fakeAttachments()
  const runner = new LiveRunner({ llm, route: ROUTE, attachments, engine, driver })
  const out = await runner.run('点发送', {})
  assert.equal(out.reason, 'done')
  assert.equal(attachments.blocks.length, 1, 'unchanged frame must not be uploaded twice')
  assert.equal(out.lastImage.attachmentId, 'att-1', 'tool result reuses the previous attachment ref')
  const numCalls = snapCalls.filter((o) => o.numbers === true)
  assert.equal(numCalls.length, 2)
  assert.equal(numCalls[0].crop, 'auto')
  assert.equal(numCalls[1].crop, 'auto')
  assert.equal(numCalls[1].reuse.visualHash, 'v1')
  assert.equal(numCalls[1].reuse.pixelHash, 'p1')
  assert.equal(numCalls[1].reuse.maxEdge, 900, 'reuse must carry the JPEG edge limit so the host does not reuse mismatched bytes')
  assert.equal(numCalls[1].reuse.quality, 68, 'reuse must carry the JPEG quality so encoded-size decisions stay valid')
  assert.deepEqual(numCalls[1].prevItems.map((it) => it.id), [4])
  assert.deepEqual(boundsSeen[0], { x: 120, y: 80, width: 800, height: 600 })
  assert.equal(attached.length, 0)
  // The live run restores the full-screen grid when it ends.
  assert.deepEqual(guard.bounds, { x: 0, y: 0, width: 1000, height: 1000 })
})

test('cropped capture keeps 0-1000 grid coordinates mapped to the window rect', () => {
  const fg = { hwnd: '7', title: 'Small Window', rect: [254, 240, 1492, 1026], dpi: 96, pid: 1, process: 'app.exe' }
  const g = new Guard({ driver: { foreground: async () => fg }, bounds: { x: 0, y: 0, width: 2880, height: 1920 }, now: () => 1000 })
  g.bounds = { x: 254, y: 240, width: 1492, height: 1026 }
  const raw = [{ id: 5, name: 'OK', role: 'button', x: 254 + 100, y: 240 + 200, w: 100, h: 40, invoke: true, iid: '9' }]
  const obs = g.adoptSnapshot(raw, fg, { at: 1000 })
  const item = g.resolveId(5, obs)
  assert.ok(Math.abs(item.x - Math.round(((100 + 50) / 1492) * 1000)) <= 1)
  assert.ok(Math.abs(item.y - Math.round(((200 + 20) / 1026) * 1000)) <= 1)
  const p = g.toPx(item.x, item.y)
  assert.ok(Math.abs(p.x - 404) <= 3, `screen x should land near 404, got ${p.x}`)
  assert.ok(Math.abs(p.y - 460) <= 3, `screen y should land near 460, got ${p.y}`)
  // Full-screen mapping is unchanged for 0/1000 corners.
  const tl = g.toPx(0, 0)
  const br = g.toPx(1000, 1000)
  assert.deepEqual(tl, { x: 254, y: 240 })
  assert.deepEqual(br, { x: 1746, y: 1266 })
})

test('guard.before skips the before-mark when the caller will not verify (verify:false)', async () => {
  let marks = 0
  const fg = { hwnd: '9', title: 'Ed', process: 'notepad.exe', pid: 2, rect: [0, 0, 800, 600] }
  const driver = {
    async foreground() { return fg },
    async markScreen() { marks++; return { left: 0, top: 0, width: 800, height: 600 } },
  }
  const g = new Guard({ driver, bounds: { x: 0, y: 0, width: 800, height: 600 }, approve: async () => 'allowed', now: () => 1000 })
  // Default keeps the classic verified path: the mark is still captured.
  const verified = await g.before({ action: 'press', text: 'a', effect: 'none' })
  assert.ok(verified.mark)
  assert.equal(marks, 1)
  // Live batches pass verify:false and reflect once per batch instead.
  const live = await g.before({ action: 'press', text: 'b', effect: 'none' }, { light: true, verify: false })
  assert.equal(live.mark, null)
  assert.equal(live.frame, null)
  assert.equal(marks, 1, 'no discarded mark capture for unverified steps')
})

test('diffBatchState diffs whole view and target region in one diffMarkPair call', async () => {
  let wholeCalls = 0
  let pairCalls = 0
  const driver = {
    async diffMark() { wholeCalls++; return { mismatch: false, changed: 5, total: 1000 } },
    async diffMarkPair(rect) {
      pairCalls++
      assert.deepEqual(rect, { x: 10, y: 20, w: 100, h: 80 })
      return { mismatch: false, changed: 5, total: 1000, target: { mismatch: false, changed: 0, total: 8000 } }
    },
  }
  const g = new Guard({ driver, bounds: { x: 0, y: 0, width: 1000, height: 1000 } })
  const out = await g.diffBatchState({ mark: { left: 0, top: 0, width: 1000, height: 1000 } }, { x: 10, y: 20, w: 100, h: 80 })
  assert.equal(pairCalls, 1)
  assert.equal(wholeCalls, 0, 'pair replaces the two separate diffMark RPCs')
  assert.equal(out.pixelChanged, true)
  assert.equal(out.targetChanged, false)
  // Fallback when the pair RPC fails on an older helper: classic two-call path.
  const oldDriver = {
    async diffMark(rect) {
      if (rect) return { mismatch: false, changed: 0, total: 8000 }
      wholeCalls++
      return { mismatch: false, changed: 5, total: 1000 }
    },
  }
  const g2 = new Guard({ driver: oldDriver, bounds: { x: 0, y: 0, width: 1000, height: 1000 } })
  const out2 = await g2.diffBatchState({ mark: {} }, { x: 10, y: 20, w: 100, h: 80 })
  assert.equal(wholeCalls, 1)
  assert.equal(out2.pixelChanged, true)
  assert.equal(out2.targetChanged, false)
  let pairWholeCalls = 0
  const wholePairDriver = {
    async diffMark() { throw Error('whole-only pair should not fall back to diffMark') },
    async diffMarkPair(rect) {
      pairWholeCalls += 1
      assert.equal(rect, null)
      return { mismatch: false, changed: 3, total: 100, target: { mismatch: false, changed: 0, total: 0 } }
    },
  }
  const out3 = await new Guard({ driver: wholePairDriver, bounds: { x: 0, y: 0, width: 1000, height: 1000 } })
    .diffBatchState({ mark: {} }, null)
  assert.equal(pairWholeCalls, 1, 'whole-only batches use the before-mark pair RPC too')
  assert.equal(out3.pixelChanged, true)
  assert.equal(out3.targetChanged, null)
})