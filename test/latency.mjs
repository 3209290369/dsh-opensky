// Latency benchmark for the fast step path: in-memory mark/diffMark vs the old
// PNG capture+compare path, plus live snapshot and the guard.after quick loop.
// Read-only (no clicks/keys). Run: node test/latency.mjs
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WindowsDriver } from '../driver.js'
import { Guard } from '../guard.js'

const dataDir = mkdtempSync(join(tmpdir(), 'opensky-latency-'))
const d = new WindowsDriver({ dataDir, slow: true })
let t = performance.now()
await d.start()
console.log(`helper cold start: ${Math.round(performance.now() - t)} ms`)

const stats = (arr) => {
  const s = [...arr].sort((a, b) => a - b)
  return `min ${Math.round(s[0])} / median ${Math.round(s[(s.length / 2) | 0])} / max ${Math.round(s[s.length - 1])} ms`
}
async function bench(name, n, fn) {
  const times = []
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    await fn()
    times.push(performance.now() - t0)
  }
  console.log(`${name}: ${stats(times)}`)
}

await bench('snap 1024 JPEG            ', 6, () => d.snap({ maxEdge: 1024, quality: 68 }))
await bench('markScreen (in-memory)    ', 6, () => d.markScreen())
await bench('diffMark (capture+diff)   ', 6, () => d.diffMark())
const frame = await d.captureFrame()
await bench('OLD captureFrame PNG      ', 4, () => d.captureFrame())
const frame2 = await d.captureFrame()
await bench('OLD compare PNG vs PNG    ', 4, () => d.compare(frame.png, frame2.png))

// Old per-step verify cost: settle 420 + capture + compare
t = performance.now()
await new Promise((r) => setTimeout(r, 420))
await d.captureFrame()
await d.compare(frame.png, frame2.png)
console.log(`OLD verify tail (settle420+capture+compare): ${Math.round(performance.now() - t)} ms`)

// New per-step verify loop through guard.after with a mark (screen is static here → worst case waits full settle 420)
const bounds = { x: 0, y: 0, width: 3840, height: 2160 }
const g = new Guard({ driver: d, bounds: await d.bounds(), approve: async () => 'unavailable', settle: 420 })
const mark = await d.markScreen()
t = performance.now()
const out = await g.after({ action: 'press', text: 'f24', effect: 'none', x: 500, y: 500 }, { mark, app: { hwnd: '1' }, focus: null }, { actedAt: performance.now() })
console.log(`NEW verify static screen (no change → full settle): ${Math.round(performance.now() - t)} ms (${out.status})`)

// Changed-screen case: flip the mark buffer to all zeros so the first diff reports "changed"
const fakeDriver = {
  ...d,
  markScreen: d.markScreen.bind(d),
  foreground: d.foreground.bind(d),
  diffMark: async () => ({ mismatch: false, changed: 500, total: 1000, ratio: 0.5 }),
}
const g2 = new Guard({ driver: fakeDriver, bounds: g.bounds, approve: async () => 'unavailable', settle: 420 })
t = performance.now()
const out2 = await g2.after({ action: 'click', x: 500, y: 500, effect: 'none' }, { mark, app: { hwnd: '1' }, frame: null }, { actedAt: performance.now() })
console.log(`NEW verify changed screen (early exit): ${Math.round(performance.now() - t)} ms (${out2.status})`)
void bounds
// Real guard.before for a coordinate click (review=never, no input injected): map(UIA) + mark
{
  const gb = new Guard({ driver: d, bounds: g.bounds, approve: async () => 'unavailable', review: 'never', settle: 420 })
  const times = []
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now()
    const r = await gb.before({ action: 'click', x: 500, y: 500, effect: 'none' })
    times.push(performance.now() - t0)
    if (!r.mark) throw Error('expected mark')
  }
  console.log(`NEW guard.before (UIA map + mark): ${stats(times)}`)
}
d.stop()