// Live-mode helper benchmark: cold start, in-memory snapshot latency and JPEG validity.
// Run: node test/live-bench.mjs
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WindowsDriver } from '../driver.js'

const dataDir = mkdtempSync(join(tmpdir(), 'opensky-live-'))
const d = new WindowsDriver({ dataDir, slow: false })
let t = performance.now()
await d.start()
console.log(`helper cold start: ${Math.round(performance.now() - t)} ms`)
const times = []
let last
for (let i = 0; i < 7; i++) {
  t = performance.now()
  last = await d.snap({ maxEdge: 1024, quality: 68 })
  times.push(performance.now() - t)
}
times.sort((a, b) => a - b)
const isJpeg = last.jpeg[0] === 0xff && last.jpeg[1] === 0xd8 && last.jpeg[last.jpeg.length - 2] === 0xff && last.jpeg[last.jpeg.length - 1] === 0xd9
console.log(`snap 1024px JPEG: min ${Math.round(times[0])} ms, median ${Math.round(times[3])} ms, max ${Math.round(times[6])} ms`)
console.log(`payload: ${last.bytes} bytes (${(last.bytes / 1024).toFixed(1)} KB), valid JPEG: ${isJpeg}`)
t = performance.now()
const act = await d.activity()
console.log(`activity: ${Math.round(performance.now() - t)} ms (idle ${act.idle} ms)`)
d.stop()
if (!isJpeg) process.exit(1)