// Read-only phase benchmark: helper cold start, IPC floor, snapshot host
// timings, UIA/state/window queries and capture-diff primitives.
// Never injects mouse or keyboard input. Run: node test/bench-phases.mjs
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WindowsDriver } from '../driver.js'
import { Guard } from '../guard.js'
import { LiveRunner } from '../live.js'

const round = (n, d = 1) => Number(n.toFixed(d))
const dataDir = mkdtempSync(join(tmpdir(), 'opensky-phases-'))
const d = new WindowsDriver({ dataDir, slow: false })
let t = performance.now()
await d.start()
const coldMs = performance.now() - t
console.log(`host: ${d.hostKind} · cold start ${Math.round(coldMs)} ms`)

function summarize(vals) {
  const s = [...vals].sort((a, b) => a - b)
  const pick = (p) => s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))]
  return { n: s.length, min: s[0], p50: pick(0.5), p90: pick(0.9), max: s[s.length - 1] }
}

const rows = []
async function bench(name, n, fn, sample) {
  const vals = []
  let last
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    last = await fn()
    vals.push(performance.now() - t0)
  }
  const s = summarize(vals)
  rows.push({ name, ...s })
  console.log(`${name.padEnd(28)} n=${String(n).padStart(2)}  min ${String(round(s.min)).padStart(6)}  p50 ${String(round(s.p50)).padStart(6)}  p90 ${String(round(s.p90)).padStart(6)}  max ${String(round(s.max)).padStart(6)} ms`)
  if (sample) sample(last)
  return last
}

const hostParts = {}
function collectTimings(label) {
  return (out) => {
    const h = out?.timings && typeof out.timings === 'object' ? out.timings : null
    if (!h) { hostParts[label] = null; return }
    const parts = {}
    for (const [k, v] of Object.entries(h)) if (typeof v === 'number') parts[k] = v
    hostParts[label] = parts
  }
}

const fg = await d.foreground()
const openWin = fg?.hwnd ? await d.window({ hwnd: fg.hwnd }) : null

await bench('cursor (IPC floor)', 12, () => d.cursor())
await bench('foreground', 10, () => d.foreground())
await bench('activity', 10, () => d.activity())
await bench('window current fg', 10, () => d.window({ hwnd: fg.hwnd }))
await bench('listwindows', 6, () => d.windows({ limit: 40 }))
await bench('state (uia:false)', 8, () => d.state({ uia: false }))
await bench('state (uia:true)', 8, () => d.state({ uia: true, maxItems: 48 }))
await bench('uia (maxItems 48)', 8, () => d.uia({ maxItems: 48 }))
await bench('focus probe', 8, () => d.focus())
await bench('settleSample auto', 10, () => d.settleSample('auto', 'auto'))
await bench('snap plain 1024', 8, () => d.snap({ maxEdge: 1024, quality: 68 }), collectTimings('plain'))
await bench('snap numbered 1024', 8, () => d.snap({ maxEdge: 1024, quality: 68, numbers: true }), collectTimings('numbered'))
await bench('markScreen', 8, () => d.markScreen())
await bench('diffMarkPair', 8, () => d.diffMarkPair())
await bench('ocr 1024', 4, () => d.ocr({ maxEdge: 1024 }))

const bounds = await d.bounds()
const guard = new Guard({ driver: d, bounds, approve: async () => 'unavailable', review: 'never', settle: 0 })
const runner = new LiveRunner({
  route: { model: 'bench', provider: 'local' }, llm: {},
  engine: { guard, exclusive: fn => fn() }, driver: d,
  attachments: { async saveImages(blocks) { return blocks.map((_, i) => `bench-ref-${i}`) } },
})
await bench('guard.before press light', 8, () => guard.before({ action: 'press', text: 'ctrl+a', effect: 'none' }, { light: true, verify: false }))
await bench('guard.before click light', 8, () => guard.before({ action: 'click', x: 500, y: 500, effect: 'none' }, { light: true, verify: false }))
await bench('runner.annotatedSnap p50', 8, () => runner.annotatedSnap())
await bench('runner.waitScreenSettled', 6, () => runner.waitScreenSettled())
console.log(`runner.lastSnapPerf: ${JSON.stringify(runner.lastSnapPerf)}`)

console.log('\nhost timings from the last snap of each kind:')
for (const [label, parts] of Object.entries(hostParts)) {
  console.log(`  ${label}: ${parts ? Object.entries(parts).map(([k, v]) => `${k}=${v}ms`).join(' ') : '(none returned)'}`)
}
console.log(`\nforeground window: ${openWin?.exists ? `${openWin.title || '(untitled)'} (${openWin.hwnd})` : 'unavailable'}`)
console.log('summary p50 ms:')
for (const r of rows) console.log(`  ${r.name}: ${round(r.p50)}`)
d.stop()