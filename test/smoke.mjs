// Real-desktop smoke test for the PowerShell helper: no clicks, no typing,
// no window changes. Only reads state and captures screenshots.
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { statSync, rmSync } from 'node:fs'
import { WindowsDriver } from '../driver.js'

const dataDir = join(tmpdir(), 'dsh-opensky-smoke')
const driver = new WindowsDriver({ dataDir })
const t0 = performance.now()
try {
  await driver.start()
  console.log('helper started in', Math.round(performance.now() - t0), 'ms')
  const info = await driver.info({ fresh: true })
  console.log('info', JSON.stringify(info))
  const frame = await driver.captureFrame()
  console.log('frame', frame.width + 'x' + frame.height, 'png bytes', statSync(frame.png).size)
  const jpeg = await driver.jpegFor(frame.png)
  console.log('jpeg bytes', statSync(jpeg).size, 'path', jpeg)
  const same = await driver.compare(frame.png, frame.png, null)
  console.log('self-compare', JSON.stringify(same))
  const frame2 = await driver.captureFrame()
  const full = await driver.compare(frame.png, frame2.png, null)
  console.log('two-frame diff (may be >0 if screen is animating)', JSON.stringify(full))
  const rect = { x: Math.round(frame.width / 4), y: Math.round(frame.height / 4), w: 200, h: 200 }
  console.log('patch diff', JSON.stringify(await driver.compare(frame.png, frame2.png, rect)))
  const cur = await driver.cursor()
  await driver.move(cur.x, cur.y)
  console.log('cursor round-trip', JSON.stringify(cur), JSON.stringify(await driver.cursor()))
  const items = await driver.uia({ maxItems: 8 })
  console.log('uia items', items.length, JSON.stringify(items.slice(0, 5)))
  const focus = await driver.focus()
  console.log('focus', JSON.stringify(focus).slice(0, 400))
  // Dry-run the input RPC paths (parsed and validated in PowerShell, nothing injected).
  await driver.call('move', { x: cur.x, y: cur.y, dry: true })
  await driver.call('click', { x: cur.x, y: cur.y, right: false, count: 2, dry: true })
  await driver.call('scroll', { dy: 600, dry: true })
  await driver.call('press', { vks: [0x11, 0x41], dry: true })
  await driver.call('press', { vks: [0x28], repeat: 3, hold: 80, dry: true })
  await driver.call('drag', { x1: cur.x, y1: cur.y, x2: cur.x + 20, y2: cur.y + 20, dry: true })
  await driver.call('type', { text: 'héllo 中文\n', dry: true })
  console.log('dry input RPC paths OK')
  const act = await driver.activity()
  console.log('activity', JSON.stringify(act))
  if (!Number.isFinite(act.idle) || !act.cursor) throw Error('bad activity payload')
  // Real crop of the captured frame (no desktop interaction).
  const cropOut = join(dataDir, 'crop.png')
  await driver.crop(frame.png, rect, cropOut)
  console.log('crop png bytes', statSync(cropOut).size)
  // Real 1-second GIF recording (reads the screen only).
  const recOut = join(dataDir, 'rec.gif')
  const rec = await driver.record({ seconds: 1, out: recOut })
  console.log('record result', JSON.stringify(rec), 'gif bytes', statSync(recOut).size)
  console.log('SMOKE OK')
} catch (error) {
  console.error('SMOKE FAILED:', error.message)
  process.exitCode = 1
} finally {
  driver.stop()
  try { rmSync(dataDir, { recursive: true, force: true }) } catch {}
}