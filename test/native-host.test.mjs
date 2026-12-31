import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { resolveHostLaunch, WindowsDriver } from '../driver.js'

const nativeBin = fileURLToPath(new URL('../scripts/bin/openskyd.exe', import.meta.url))
const skipNative = process.platform !== 'win32' || !existsSync(nativeBin)

function tempDataDir() {
  return mkdtempSync(join(tmpdir(), 'openskyd-test-'))
}

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const tag = Buffer.from(type)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])))
  return Buffer.concat([len, tag, data, crc])
}

function makeSolidPng(width, height, rgb, patch = null) {
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = patch && patch.x === x && patch.y === y ? patch.rgb : rgb
      const at = y * stride + 1 + x * 3
      raw[at] = color[0]
      raw[at + 1] = color[1]
      raw[at + 2] = color[2]
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function jpegSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue }
    const marker = buf[i + 1]
    if (marker === 0xd9 || marker === 0xda) break
    const len = buf.readUInt16BE(i + 2)
    const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)
    if (isSof) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
    i += 2 + len
  }
  return null
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function runPowerShellSta(script) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve(out)
      else reject(new Error(`powershell exit ${code}: ${(err || out).trim()}`))
    })
  })
}

function gifInfo(buf) {
  assert.equal(buf.subarray(0, 6).toString('ascii'), 'GIF89a', 'GIF header')
  const width = buf.readUInt16LE(6)
  const height = buf.readUInt16LE(8)
  assert.equal(buf[10], 0xf7, 'global palette flag')
  const palette = buf.subarray(13, 13 + 768)
  let pos = 13 + 768
  const netscape = [0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0]
  assert.deepEqual([...buf.subarray(pos, pos + 19)], netscape, 'NETSCAPE loop extension')
  pos += 19
  const frames = []
  while (buf[pos] !== 0x3b) {
    assert.equal(buf[pos], 0x21, 'extension introducer')
    assert.equal(buf[pos + 1], 0xf9, 'graphic control extension')
    assert.equal(buf[pos + 2], 4)
    assert.equal(buf[pos + 3], 0x04, 'disposal flag')
    const delay = buf.readUInt16LE(pos + 4)
    pos += 8
    assert.equal(buf[pos], 0x2c, 'image descriptor')
    const fw = buf.readUInt16LE(pos + 5)
    const fh = buf.readUInt16LE(pos + 7)
    pos += 10
    assert.equal(buf[pos], 8, 'LZW minimum code size')
    pos += 1
    let lzwBytes = 0
    for (;;) {
      const n = buf[pos]
      pos += 1
      if (n === 0) break
      pos += n
      lzwBytes += n
    }
    frames.push({ delay, width: fw, height: fh, lzwBytes })
  }
  assert.equal(pos, buf.length - 1, 'trailer is last byte')
  return { width, height, palette, frames }
}

function clipboardSnapshot(dir) {
  const textPath = join(dir, 'clip-text.txt')
  const imagePath = join(dir, 'clip-image.png')
  const filesPath = join(dir, 'clip-files.txt')
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$text = 0; $image = 0; $files = 0
try {
  if ([Windows.Forms.Clipboard]::ContainsText()) {
    [IO.File]::WriteAllText(${psQuote(textPath)}, [Windows.Forms.Clipboard]::GetText())
    $text = 1
  }
  if ([Windows.Forms.Clipboard]::ContainsImage()) {
    $im = [Windows.Forms.Clipboard]::GetImage()
    if ($im) {
      $im.Save(${psQuote(imagePath)}, [Drawing.Imaging.ImageFormat]::Png)
      $im.Dispose()
      $image = 1
    }
  }
  if ([Windows.Forms.Clipboard]::ContainsFileDropList()) {
    $fl = [Windows.Forms.Clipboard]::GetFileDropList()
    [IO.File]::WriteAllLines(${psQuote(filesPath)}, [string[]]$fl)
    $files = 1
  }
} catch {}
Write-Output "$text;$image;$files"
`
  return runPowerShellSta(script).then((out) => {
    const [text, image, files] = out.trim().split(';').map((v) => v === '1')
    return { textPath, imagePath, filesPath, text, image, files }
  })
}

function clipboardRestore(snap) {
  if (!snap) return Promise.resolve()
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$do = New-Object System.Windows.Forms.DataObject
$restored = $false
if (${snap.image ? '$true' : '$false'}) {
  $img = [Drawing.Image]::FromFile(${psQuote(snap.imagePath)})
  $do.SetImage($img)
  $restored = $true
}
if (${snap.text ? '$true' : '$false'}) {
  $do.SetData([Windows.Forms.DataFormats]::UnicodeText, [IO.File]::ReadAllText(${psQuote(snap.textPath)}))
  $restored = $true
}
if (${snap.files ? '$true' : '$false'}) {
  $fl = New-Object System.Collections.Specialized.StringCollection
  foreach ($line in [IO.File]::ReadAllLines(${psQuote(snap.filesPath)})) { [void]$fl.Add($line) }
  $do.SetFileDropList($fl)
  $restored = $true
}
if ($restored) { [Windows.Forms.Clipboard]::SetDataObject($do, $true) }
else { [Windows.Forms.Clipboard]::Clear() }
`
  return runPowerShellSta(script)
}

function collectLines(child) {
  const lines = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line) lines.push(JSON.parse(line))
    }
  })
  return lines
}

test('resolveHostLaunch defaults to Rust on Windows, honors explicit hosts, and falls back when missing', () => {
  const rust = resolveHostLaunch({
    host: 'rust',
    nativeBin: 'C:\\fake\\openskyd.exe',
    platform: 'win32',
    exists: () => true,
  })
  assert.equal(rust.kind, 'rust')
  assert.equal(rust.command, 'C:\\fake\\openskyd.exe')
  assert.deepEqual(rust.args, [])

  const fallback = resolveHostLaunch({
    host: 'rust',
    nativeBin: 'C:\\fake\\missing.exe',
    platform: 'win32',
    exists: () => false,
  })
  assert.equal(fallback.kind, 'powershell')
  assert.ok(fallback.args.some((arg) => arg.endsWith('win-host.ps1')))

  const forcedPs = resolveHostLaunch({
    host: 'powershell',
    nativeBin: 'C:\\fake\\openskyd.exe',
    platform: 'win32',
    exists: () => true,
  })
  assert.equal(forcedPs.kind, 'powershell')

  const autoRust = resolveHostLaunch({
    host: 'auto',
    nativeBin: 'C:\\fake\\openskyd.exe',
    platform: 'win32',
    exists: () => true,
  })
  assert.equal(autoRust.kind, 'rust')
  const autoMissing = resolveHostLaunch({
    host: 'auto',
    nativeBin: 'C:\\fake\\missing.exe',
    platform: 'win32',
    exists: () => false,
  })
  assert.equal(autoMissing.kind, 'powershell')
  const nonWindows = resolveHostLaunch({
    host: 'auto',
    nativeBin: 'C:\\fake\\openskyd.exe',
    platform: 'linux',
    exists: () => true,
  })
  assert.equal(nonWindows.kind, 'powershell')

  const oldHost = process.env.DSH_OPENSKY_HOST
  delete process.env.DSH_OPENSKY_HOST
  try {
    const defaultLaunch = resolveHostLaunch({
      nativeBin: 'C:\\fake\\openskyd.exe',
      platform: 'win32',
      exists: () => true,
    })
    assert.equal(defaultLaunch.kind, 'rust')
  } finally {
    if (oldHost === undefined) delete process.env.DSH_OPENSKY_HOST
    else process.env.DSH_OPENSKY_HOST = oldHost
  }
})

test('native sidecar handles JSON-lines capabilities, errors, and clean EOF', { skip: skipNative }, async () => {
  const child = spawn(nativeBin, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const lines = collectLines(child)
  child.stdin.write('{not json}\n')
  child.stdin.write(JSON.stringify({ id: 1, action: 'capabilities' }) + '\n')
  child.stdin.write(JSON.stringify({ id: 2, action: 'nope' }) + '\n')
  child.stdin.write(JSON.stringify({ id: 3, action: 'windowat', x: 1 }) + '\n')
  child.stdin.end()
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', resolve)
  })
  assert.equal(code, 0)
  assert.equal(lines.length, 4)
  assert.equal(lines[0].ok, false)
  assert.match(lines[0].error, /Invalid JSON/)
  assert.equal(lines[1].ok, true)
  assert.equal(lines[1].result.protocol, 1)
  assert.ok(lines[1].result.actions.includes('info'))
  assert.ok(lines[1].result.actions.includes('snap'))
  assert.ok(lines[1].result.actions.includes('zoom'))
  assert.ok(lines[1].result.actions.includes('uia'))
  assert.ok(lines[1].result.actions.includes('shortcuts'))
  assert.ok(lines[1].result.actions.includes('state'))
  assert.ok(lines[1].result.actions.includes('focus'))
  assert.ok(lines[1].result.actions.includes('window'))
  assert.ok(lines[1].result.actions.includes('capture'))
  assert.ok(lines[1].result.actions.includes('crop'))
  assert.ok(lines[1].result.actions.includes('jpeg'))
  assert.ok(lines[1].result.actions.includes('compare'))
  assert.ok(lines[1].result.actions.includes('record'))
  assert.ok(lines[1].result.actions.includes('ocr'))
  assert.ok(lines[1].result.actions.includes('clipboard'))
  assert.ok(lines[1].result.actions.includes('warm'))
  assert.ok(lines[1].result.actions.includes('settleSample'))
  assert.ok(lines[1].result.actions.includes('appwindows'))
  assert.ok(lines[1].result.actions.includes('focusapp'))
  assert.ok(lines[1].result.actions.includes('mark'))
  assert.ok(lines[1].result.actions.includes('diffmark'))
  assert.ok(lines[1].result.actions.includes('diffmark2'))
  assert.ok(lines[1].result.actions.includes('invoke'))
  assert.ok(lines[1].result.actions.includes('setvalue'))
  assert.ok(lines[1].result.actions.includes('click'))
  assert.ok(lines[1].result.actions.includes('type'))
  assert.ok(lines[1].result.actions.includes('borrow_begin'))
  assert.equal(lines[2].ok, false)
  assert.match(lines[2].error, /Unknown action/)
  assert.equal(lines[3].ok, false)
  assert.match(lines[3].error, /windowat/)
})

test('native driver handshake and read-only desktop actions work', { skip: skipNative }, async (t) => {
  const dataDir = tempDataDir()
  const driver = new WindowsDriver({ dataDir, host: 'rust', nativeBin })
  t.after(() => {
    driver.stop()
    rmSync(dataDir, { recursive: true, force: true })
  })
  await driver.start()
  assert.equal(driver.hostKind, 'rust')

  const caps = await driver.capabilities()
  assert.equal(caps.native, true)
  assert.equal(caps.protocol, 1)

  const info = await driver.info({ fresh: true })
  assert.ok(info.screen.width > 0 && info.screen.height > 0)
  assert.ok(Array.isArray(info.monitors) && info.monitors.length >= 1)
  assert.equal(typeof info.monitors[0].name, 'string')
  assert.ok(typeof info.cursor.x === 'number' && typeof info.cursor.y === 'number')
  assert.equal(typeof info.foreground.hwnd, 'string')
  assert.ok(Array.isArray(info.foreground.rect) && info.foreground.rect.length === 4)
  assert.equal(typeof info.foreground.secureDesktop, 'boolean')

  const cursor = await driver.cursor()
  assert.ok(typeof cursor.x === 'number' && typeof cursor.y === 'number')
  const activity = await driver.activity()
  assert.ok(activity.idle >= 0)
  assert.ok(typeof activity.cursor.x === 'number')
  const fg = await driver.foreground()
  assert.equal(typeof fg.title, 'string')
  assert.equal(typeof fg.process, 'string')
  const hit = await driver.windowAt(cursor.x, cursor.y)
  assert.equal(typeof hit.hwnd, 'string')
  assert.equal(hit.x, cursor.x)
  assert.equal(hit.y, cursor.y)

  const uia = await driver.uia({ maxItems: 8, maxNodes: 300 })
  assert.ok(Array.isArray(uia))
  for (const it of uia) {
    assert.equal(typeof it.name, 'string')
    assert.equal(typeof it.role, 'string')
    assert.equal(typeof it.invoke, 'boolean')
    assert.equal(typeof it.settable, 'boolean')
    assert.equal(typeof it.sensitive, 'boolean')
    if (it.invoke || it.settable) assert.match(String(it.iid), /^\d+$/)
    else assert.equal(it.iid, null)
    assert.equal(typeof it.automationId, 'string')
  }
})

test('native state, focus, appwindows and mark diff match the PowerShell host shape', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  t.after(() => {
    rust.stop()
    ps.stop()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await rust.start()
  await ps.start()

  const [nativeState, psState] = await Promise.all([
    rust.state({ verifyForeground: true, uia: true, maxItems: 8, maxNodes: 120 }),
    ps.state({ verifyForeground: true, uia: true, maxItems: 8, maxNodes: 120 }),
  ])
  assert.equal(nativeState.mark, null)
  assert.equal(typeof nativeState.foreground.hwnd, 'string')
  assert.equal(nativeState.focus.hwnd, nativeState.foreground.hwnd)
  assert.ok(Array.isArray(nativeState.focus.rect) && nativeState.focus.rect.length === 4)
  assert.ok(Array.isArray(nativeState.items))
  assert.equal(typeof nativeState.verifiedForeground.hwnd, 'string')
  if (String(nativeState.foreground.hwnd) === String(psState.foreground.hwnd)) {
    for (const key of ['title', 'process', 'exe', 'exePath', 'pid', 'rect', 'dpi', 'desktopName', 'secureDesktop', 'defaultBrowser']) {
      assert.deepEqual(nativeState.foreground[key], psState.foreground[key], `foreground.${key}`)
    }
    assert.equal(nativeState.focus.hwnd, psState.focus.hwnd)
    assert.deepEqual(nativeState.focus.rect, psState.focus.rect)
    if (nativeState.focus.field && psState.focus.field) {
      // Raw COM and managed UIA providers can expose different labels/control
      // types for the same focused control; safety flags must still agree.
      for (const key of ['sensitive', 'isPassword']) {
        assert.equal(nativeState.focus.field[key], psState.focus.field[key], `focus.field.${key}`)
      }
    }
    assert.ok(Array.isArray(psState.items))
    const shape = (items) => items.map((it) => ({
      name: it.name, role: it.role, focused: it.focused, x: it.x, y: it.y, w: it.w, h: it.h,
      sensitive: it.sensitive, isPassword: it.isPassword, automationId: it.automationId,
    }))
    const psByAutomationId = new Map(shape(psState.items)
      .filter((it) => it.automationId)
      .map((it) => [it.automationId, it]))
    for (const it of shape(nativeState.items)) {
      assert.equal(typeof it.name, 'string')
      assert.equal(typeof it.role, 'string')
      assert.equal(typeof it.focused, 'boolean')
      assert.equal(typeof it.sensitive, 'boolean')
      assert.equal(typeof it.isPassword, 'boolean')
      for (const key of ['x', 'y', 'w', 'h']) assert.equal(typeof it[key], 'number')
      // Providers do not always agree on live UIA labels/roles (for example
      // Windows Terminal focuses TermControl while managed UIA stops at the
      // input pane), so compare the security flag only for an explicit match.
      const match = it.automationId ? psByAutomationId.get(it.automationId) : null
      if (match) assert.equal(it.sensitive, match.sensitive)
    }
  }

  const [nativeFocus, psFocus] = await Promise.all([rust.focus(), ps.focus()])
  assert.equal(typeof nativeFocus.hwnd, 'string')
  assert.ok(Array.isArray(nativeFocus.rect) && nativeFocus.rect.length === 4)
  assert.ok(nativeFocus.field === null || typeof nativeFocus.field === 'object')
  if (nativeFocus.hwnd === psFocus.hwnd) {
    assert.deepEqual(nativeFocus.rect, psFocus.rect)
    if (nativeFocus.field && psFocus.field) {
      for (const key of ['sensitive', 'isPassword']) {
        assert.equal(nativeFocus.field[key], psFocus.field[key], `focus.field.${key}`)
      }
    }
  }

  const [nativeApps, psApps] = await Promise.all([
    rust.call('appwindows', { calculator: false }),
    ps.call('appwindows', { calculator: false }),
  ])
  assert.deepEqual(
    (nativeApps.handles || []).map(String).sort(),
    (psApps.handles || []).map(String).sort(),
  )

  const lostPayload = { hwnd: '999999999', pid: 1234, source: 0, sourcePid: 0 }
  assert.equal(await rust.call('focusapp', lostPayload), 'lost')
  assert.equal(await ps.call('focusapp', lostPayload), 'lost')

  assert.equal(await rust.diffMark(), undefined)
  assert.equal(await rust.diffMarkPair({ x: 0, y: 0, w: 16, h: 16 }), undefined)
  const mark = await rust.markScreen({ rect: { x: 0, y: 0, width: 64, height: 48 } })
  assert.deepEqual(mark, { left: 0, top: 0, width: 64, height: 48 })
  const whole = await rust.diffMark({ x: 0, y: 0, w: 64, h: 48 })
  assert.equal(whole.mismatch, false)
  assert.equal(whole.total, 64 * 48)
  assert.ok(whole.changed >= 0 && whole.changed <= whole.total)
  assert.equal(typeof whole.ratio, 'number')
  const pair = await rust.diffMarkPair({ x: 0, y: 0, w: 32, h: 24 })
  assert.equal(pair.mismatch, false)
  assert.equal(pair.total, 64 * 48)
  assert.equal(pair.target.total, 32 * 24)

  const markedState = await rust.state({
    mark: true, uia: false, maxItems: 4, maxNodes: 40, markRect: { x: 0, y: 0, width: 32, height: 32 },
  })
  assert.deepEqual(markedState.mark, { left: 0, top: 0, width: 32, height: 32 })
  assert.deepEqual(markedState.items, [])
  const focusSkipped = await rust.state({ mark: false, uia: false, skipFocus: true })
  assert.equal(typeof focusSkipped.foreground.hwnd, 'string')
  assert.equal(focusSkipped.focus.field, null)
  assert.deepEqual(focusSkipped.items, [])
  const region = await rust.diffMark({ x: 0, y: 0, w: 32, h: 32 })
  assert.equal(region.total, 32 * 32)
  assert.deepEqual(await rust.call('diffmark', { rect: [0, 0, 0, 0] }), { mismatch: false, changed: 0, total: 1 })
  for (const [name, drv] of [['rust', rust], ['powershell', ps]]) {
    await drv.state({ mark: true, uia: false, maxItems: 4, maxNodes: 40, markRect: { x: 0, y: 0, width: 32, height: 32 } })
    const settleMark = await drv.markScreen({ rect: { x: 0, y: 0, width: 64, height: 48 } })
    assert.deepEqual(settleMark, { left: 0, top: 0, width: 64, height: 48 })
    const beforePair = await drv.diffMarkPair({ x: 0, y: 0, w: 16, h: 16 })
    assert.equal(beforePair.total, 32 * 32, `${name} diffMarkPair should keep the saved before mark`)
    assert.equal(beforePair.target.total, 16 * 16)
    const current = await drv.diffMark({ x: 0, y: 0, w: 64, h: 48 })
    assert.equal(current.total, 64 * 48, `${name} diffMark should still use the current mark`)
  }
  for (const [name, drv] of [['rust', rust], ['powershell', ps]]) {
    const probe = await drv.snap({ maxEdge: 512, quality: 60, numbers: true, monitor: 'primary' })
    const cap = probe.capture
    await drv.state({ mark: true, uia: false, maxItems: 4, maxNodes: 40, markRect: { x: cap.x, y: cap.y, width: cap.w, height: cap.h } })
    const paired = await drv.snap({ maxEdge: 512, quality: 60, numbers: true, monitor: 'primary', beforeDiff: true, beforeTarget: { x: 0, y: 0, w: 16, h: 16 } })
    assert.ok(paired.beforeDiff && typeof paired.beforeDiff === 'object', `${name} snapshot should carry beforeDiff`)
    assert.equal(paired.beforeDiff.mismatch, false, `${name} beforeDiff rect should match`)
    assert.equal(paired.beforeDiff.total, cap.w * cap.h)
    assert.equal(paired.beforeDiff.target.total, 16 * 16)
  }
  for (const [name, drv] of [['rust', rust], ['powershell', ps]]) {
    const probe = await drv.snap({ maxEdge: 512, quality: 60, numbers: true, monitor: 'primary' })
    const cap = probe.capture
    await drv.state({ mark: true, uia: false, maxItems: 4, maxNodes: 40, markRect: { x: cap.x, y: cap.y, width: cap.w, height: cap.h } })
    const settled = await drv.snap({ maxEdge: 512, quality: 60, numbers: true, monitor: 'primary', settleCheck: true })
    assert.ok(settled.settleDiff && typeof settled.settleDiff === 'object', `${name} snapshot should carry settleDiff`)
    assert.equal(settled.settleDiff.mismatch, false, `${name} settleDiff rect should match`)
    assert.equal(settled.settleDiff.total, cap.w * cap.h)
    assert.ok(settled.settleDiff.changed >= 0 && settled.settleDiff.changed <= cap.w * cap.h)
  }
})

test('PowerShell fallback host lists and controls a real window like the native helper', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  t.after(() => {
    rust.stop()
    ps.stop()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await Promise.all([rust.start(), ps.start()])

  const tag = `openskyd-win-${process.pid}-${Date.now()}`
  const file = join(rustDir, `${tag}.txt`)
  writeFileSync(file, 'probe\n')
  const child = spawn('notepad.exe', [file], { stdio: 'ignore' })
  t.after(() => { try { child.kill() } catch {} })

  const findWindow = async (driver) => {
    for (let i = 0; i < 60; i++) {
      const list = await driver.windows({ text: tag, limit: 10 })
      assert.ok(Array.isArray(list.windows), 'windows should always be an array')
      assert.equal(typeof list.count, 'number')
      assert.equal(typeof list.foreground, 'string')
      const win = list.windows.find((w) => String(w.title).includes(tag))
      if (win) return list
      await delay(120)
    }
    throw Error('temporary Notepad window did not appear')
  }

  const nativeList = await findWindow(rust)
  const win = nativeList.windows.find((w) => String(w.title).includes(tag))
  assert.equal(win.exe.toLowerCase(), 'notepad.exe')
  assert.equal(win.minimized, false)
  const psList = await ps.windows({ text: tag, limit: 10 })
  assert.equal(psList.count, nativeList.count)
  const psWin = psList.windows.find((w) => w.hwnd === win.hwnd)
  assert.ok(psWin, 'PowerShell host should list the same HWND')
  for (const key of ['title', 'pid', 'exe', 'iconic', 'minimized', 'foreground', 'dpi', 'process']) {
    assert.deepEqual(psWin[key], win[key], `listwindows ${key}`)
  }
  assert.deepEqual(psWin.rect, win.rect)

  const movedByPs = await ps.windowControl(win.hwnd, 'move', [200, 170, 760, 500])
  assert.equal(movedByPs.ok, true)
  assert.equal(movedByPs.op, 'move')
  const seenByNative = await rust.window({ hwnd: win.hwnd })
  assert.ok(seenByNative.exists)
  assert.ok(seenByNative.rect.every((v, i) => Math.abs(v - [200, 170, 760, 500][i]) <= 2), JSON.stringify(seenByNative.rect))

  const minimized = await ps.windowControl(win.hwnd, 'minimize')
  assert.equal(minimized.ok, true)
  assert.equal(minimized.iconic, true)
  assert.equal((await rust.window({ hwnd: win.hwnd })).iconic, true)
  assert.equal((await rust.windowControl(win.hwnd, 'restore')).ok, true)
  assert.equal((await ps.window({ hwnd: win.hwnd })).iconic, false)
  assert.equal((await rust.windowControl(win.hwnd, 'maximize')).ok, true)
  assert.equal((await ps.windowControl(win.hwnd, 'restore')).ok, true)
  assert.equal((await ps.window({ hwnd: win.hwnd })).iconic, false)
  assert.equal((await ps.windowControl(win.hwnd, 'activate')).ok, true)
  const closed = await ps.windowControl(win.hwnd, 'close')
  assert.equal(closed.ok, true)
  let gone = false
  for (let i = 0; i < 20; i++) {
    await delay(150)
    if ((await rust.window({ hwnd: win.hwnd })).exists === false) { gone = true; break }
  }
  assert.equal(gone, true, 'PowerShell host WM_CLOSE should close the window')
  await assert.rejects(() => ps.windowControl(win.hwnd, 'move', [1, 2, 0, 10]), /windowctl|window_ctl|rect w\/h/)
})

test('native UIA handles reject stale ids and input actions honor dry runs', { skip: skipNative }, async (t) => {
  const dataDir = tempDataDir()
  const driver = new WindowsDriver({ dataDir, host: 'rust', nativeBin })
  t.after(() => {
    driver.stop()
    rmSync(dataDir, { recursive: true, force: true })
  })
  await driver.start()

  await assert.rejects(() => driver.call('invoke', { iid: '999999999' }), /stale/)
  await assert.rejects(() => driver.call('setvalue', { iid: '999999999', text: 'x' }), /stale/)
  assert.equal(await driver.invoke('999999999'), false)
  assert.equal(await driver.setValue('999999999', 'x'), false)

  for (const [action, payload] of [
    ['invoke', { iid: '999999999', dry: true }],
    ['setvalue', { iid: '999999999', text: 'x', dry: true }],
    ['move', { x: 1, y: 2, dry: true }],
    ['click', { x: 1, y: 2, dry: true }],
    ['scroll', { dy: 120, dry: true }],
    ['press', { vks: [17, 65], dry: true }],
    ['drag', { x1: 1, y1: 2, x2: 3, y2: 4, dry: true }],
    ['type', { text: 'hello', dry: true }],
  ]) {
    assert.equal(await driver.call(action, payload), true, action)
  }

  const end = await driver.call('borrow_end', {})
  assert.equal(end.flags, 0)
  assert.equal(end.restoredForeground, false)
  const release = await driver.call('borrow_release', {})
  assert.equal(release.restoredForeground, false)
  assert.equal((await driver.call('borrow_reset', {})).reset, true)
})

test('native shortcuts rejects non-foreground windows and one-shot mode mirrors the host shape', { skip: skipNative }, async (t) => {
  const dataDir = tempDataDir()
  const driver = new WindowsDriver({ dataDir, host: 'rust', nativeBin })
  t.after(() => {
    driver.stop()
    rmSync(dataDir, { recursive: true, force: true })
  })
  await driver.start()
  const fg = await driver.foreground()
  let other = '999999999'
  if (String(fg.hwnd) === other) other = '999999998'

  const stale = await driver.call('shortcuts', { hwnd: other, maxNodes: 20, maxItems: 5, maxMs: 100 })
  assert.equal(stale.stale, true)
  assert.equal(stale.truncated, true)
  assert.deepEqual(stale.shortcuts, [])
  assert.equal(stale.scanned, 0)
  assert.equal(stale.expanded, 0)
  assert.equal(stale.msaa, 0)
  assert.deepEqual(stale.sources, [])
  assert.equal(typeof stale.ms, 'number')

  const oneShot = await new Promise((resolve, reject) => {
    const child = spawn(nativeBin, ['--shortcuts'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let outBuf = ''
    let errBuf = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { outBuf += chunk })
    child.stderr.on('data', (chunk) => { errBuf += chunk })
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, outBuf, errBuf }))
    child.stdin.write(JSON.stringify({ maxNodes: 20, maxItems: 5, maxMs: 100, hwnd: other }) + '\n')
    child.stdin.end()
  })
  assert.equal(oneShot.code, 0, oneShot.errBuf)
  const parsed = JSON.parse(oneShot.outBuf.trim())
  assert.equal(parsed.stale, true)
  assert.equal(parsed.truncated, true)
  assert.deepEqual(parsed.shortcuts, [])
  assert.deepEqual(parsed.sources, [])
})

test('driver shortcuts uses native one-shot mode with rust host and falls back to PowerShell when missing', { skip: skipNative }, async () => {
  const dir = tempDataDir()
  try {
    const makeChild = () => {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.stdin = new PassThrough()
      child.kill = () => {}
      return child
    }

    const nativeChild = makeChild()
    let nativeSpawn = null
    let nativeStdin = ''
    nativeChild.stdin.on('data', (c) => { nativeStdin += c.toString() })
    const nativeDriver = new WindowsDriver({
      dataDir: dir,
      host: 'rust',
      nativeBin,
      spawnImpl: (file, args, opts) => {
        nativeSpawn = { file, args, opts }
        queueMicrotask(() => {
          nativeChild.stdout.write(JSON.stringify({
            shortcuts: [{ keys: 'Ctrl+S', use: '保存', role: 'menuitem', source: 'uia' }],
            scanned: 3, expanded: 1, truncated: false, stale: false, ms: 12, msaa: 0, sources: ['uia'],
          }) + '\n')
          nativeChild.emit('close', 0)
        })
        return nativeChild
      },
    })
    const out = await nativeDriver.shortcuts({ hwnd: '77', maxMs: 800 })
    assert.equal(nativeSpawn.file, nativeBin)
    assert.deepEqual(nativeSpawn.args, ['--shortcuts'])
    assert.equal(nativeDriver.child, null)
    assert.equal(nativeDriver.shortcutScan, null)
    assert.deepEqual(JSON.parse(nativeStdin.trim()), { maxItems: 160, maxNodes: 600, maxMs: 800, hwnd: '77' })
    assert.equal(out.shortcuts[0].keys, 'Ctrl+S')
    assert.equal(out.shortcuts[0].source, 'uia')
    assert.equal(out.scanned, 3)

    const psChild = makeChild()
    let psSpawn = null
    const psDriver = new WindowsDriver({
      dataDir: dir,
      host: 'rust',
      nativeBin: join(dir, 'missing-openskyd.exe'),
      platform: 'win32',
      spawnImpl: (file, args) => {
        psSpawn = { file, args }
        queueMicrotask(() => {
          psChild.stdout.write(JSON.stringify({
            shortcuts: [], scanned: 0, expanded: 0, truncated: false, stale: false, ms: 1, msaa: 0, sources: [],
          }) + '\n')
          psChild.emit('close', 0)
        })
        return psChild
      },
    })
    const fallback = await psDriver.shortcuts({ hwnd: '77' })
    assert.ok(psSpawn.file.toLowerCase().includes('powershell') || psSpawn.file.toLowerCase().endsWith('pwsh.exe'))
    assert.ok(psSpawn.args.includes('-Shortcuts'))
    assert.deepEqual(fallback.shortcuts, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('native snap and zoom encode valid JPEGs and numbered snap returns UIA items', { skip: skipNative }, async (t) => {
  const dataDir = tempDataDir()
  const driver = new WindowsDriver({ dataDir, host: 'rust', nativeBin })
  t.after(() => {
    driver.stop()
    rmSync(dataDir, { recursive: true, force: true })
  })
  await driver.start()

  const rect = { x: 0, y: 0, width: 640, height: 400 }
  const snap = await driver.snap({ maxEdge: 320, quality: 68, rect })
  assert.ok(Buffer.isBuffer(snap.jpeg) && snap.jpeg.length > 1000)
  assert.equal(snap.bytes, snap.jpeg.length)
  assert.equal(snap.jpeg[0], 0xff)
  assert.equal(snap.jpeg[snap.jpeg.length - 1], 0xd9)
  assert.deepEqual(snap.capture, { x: 0, y: 0, w: 640, h: 400, mode: 'rect' })
  assert.equal(snap.scaledWidth, 320)
  assert.equal(snap.scaledHeight, 200)
  assert.deepEqual(jpegSize(snap.jpeg), { width: 320, height: 200 })
  assert.ok(snap.monitors.length >= 1)
  assert.equal(typeof snap.foreground.hwnd, 'string')

  const full = await driver.snap({ maxEdge: 320, quality: 68 })
  assert.equal(full.capture.mode, 'full')
  assert.ok(full.scaledWidth <= 320 && full.scaledHeight <= 320)
  assert.deepEqual(jpegSize(full.jpeg), { width: full.scaledWidth, height: full.scaledHeight })

  const zoom = await driver.zoom({ rect: { x: 0, y: 0, w: 200, h: 100 }, maxEdge: 800, quality: 80 })
  assert.equal(zoom.width, 800)
  assert.equal(zoom.height, 400)
  assert.deepEqual(jpegSize(zoom.jpeg), { width: 800, height: 400 })
  assert.equal(zoom.bytes, Math.ceil(zoom.jpeg.length / 3) * 4)

  const numbered = await driver.snap({ maxEdge: 320, quality: 60, numbers: true, crop: 'full' })
  assert.ok(Buffer.isBuffer(numbered.jpeg) && numbered.jpeg.length > 1000)
  assert.equal(numbered.bytes, numbered.jpeg.length)
  assert.ok(numbered.capture.mode === 'full' || numbered.capture.mode === 'window')
  assert.ok(Array.isArray(numbered.items) && numbered.items.length <= 30)
  assert.match(numbered.itemsSig, /^[0-9a-f]{40}$/)
  assert.match(numbered.visualHash, /^[0-9a-f]{16}$/)
  assert.match(numbered.pixelHash, /^[0-9a-f]{16}-\d+x\d+$/)
  assert.deepEqual(jpegSize(numbered.jpeg), { width: numbered.scaledWidth, height: numbered.scaledHeight })
  const seenIds = new Set()
  for (const it of numbered.items) {
    assert.ok(Number.isInteger(it.id) && it.id >= 1 && it.id <= 60)
    assert.ok(!seenIds.has(it.id))
    seenIds.add(it.id)
    assert.equal(typeof it.name, 'string')
    assert.ok(it.role.length > 0)
    assert.equal(it.source, 'uia')
    assert.equal(typeof it.window, 'number')
    assert.equal(typeof it.invoke, 'boolean')
    assert.equal(typeof it.settable, 'boolean')
    assert.equal(typeof it.sensitive, 'boolean')
    if (it.invoke || it.settable) assert.match(String(it.iid), /^\d+$/)
    else assert.equal(it.iid, '')
  }
})

test('native default browser, window, crop and settleSample match PowerShell', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  t.after(() => {
    rust.stop()
    ps.stop()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await ps.start()
  await rust.start()

  const [rf, pf] = await Promise.all([rust.foreground(), ps.foreground()])
  assert.equal(typeof rf.defaultBrowser, 'string')
  if (String(rf.hwnd) === String(pf.hwnd)) {
    assert.equal(rf.defaultBrowser, pf.defaultBrowser)
    assert.deepEqual(
      [rf.title, rf.process, rf.exe, rf.exePath, rf.pid, rf.rect, rf.dpi, rf.defaultBrowser],
      [pf.title, pf.process, pf.exe, pf.exePath, pf.pid, pf.rect, pf.dpi, pf.defaultBrowser],
    )
  }

  for (const payload of [{}, { hwnd: 'abc' }, { hwnd: '999999999' }]) {
    const [rw, pw] = await Promise.all([
      rust.call('window', payload),
      ps.call('window', payload),
    ])
    assert.deepEqual(rw, pw, `window ${JSON.stringify(payload)}`)
  }

  const fw = String(rf.hwnd)
  const [rw, pw] = await Promise.all([
    rust.call('window', { hwnd: fw }),
    ps.call('window', { hwnd: fw }),
  ])
  if (rw.exists && pw.exists) assert.deepEqual(rw, pw)

  const [rpm, ppm] = await Promise.all([
    rust.call('window', { hwnd: fw, pid: Number(rf.pid) + 999999 }),
    ps.call('window', { hwnd: fw, pid: Number(rf.pid) + 999999 }),
  ])
  if (Number(fw) > 0 && rpm.hwnd === ppm.hwnd) {
    assert.equal(rpm.reason, 'pid-mismatch')
    assert.equal(rpm.exists, false)
    assert.deepEqual(rpm, ppm)
  }
  const [rtm, ptm] = await Promise.all([
    rust.call('window', { hwnd: fw, title: '__no_such_window_title__' }),
    ps.call('window', { hwnd: fw, title: '__no_such_window_title__' }),
  ])
  if (Number(fw) > 0 && rtm.hwnd === ptm.hwnd) {
    assert.equal(rtm.reason, 'title-mismatch')
    assert.deepEqual(rtm, ptm)
  }
  const probe = String(rf.title || '').trim().slice(0, 4)
  if (probe) {
    const found = await rust.window({ title: probe })
    if (found.exists) assert.ok(found.title.toLowerCase().includes(probe.toLowerCase()))
  }

  const sampleRe = /^(\d+):\{X=(-?\d+),Y=(-?\d+),Width=(\d+),Height=(\d+)\}:([0-9a-f]{16})$/
  const [rs, pss] = await Promise.all([
    rust.settleSample('auto', 'auto'),
    ps.settleSample('auto', 'auto'),
  ])
  const rsm = sampleRe.exec(rs)
  const psm = sampleRe.exec(pss)
  assert.ok(rsm, `native settleSample shape: ${rs}`)
  assert.ok(psm, `PowerShell settleSample shape: ${pss}`)
  if (rsm[1] === psm[1]) {
    assert.deepEqual(rsm.slice(2, 6), psm.slice(2, 6))
  }
  const second = await rust.settleSample('auto', 'auto')
  assert.ok(sampleRe.test(second))

  const frame = await ps.captureFrame({ rect: { x: 0, y: 0, width: 64, height: 48 } })
  const cropRust = join(rustDir, 'crop-rust.png')
  const cropPs = join(psDir, 'crop-ps.png')
  const [cr, cp] = await Promise.all([
    rust.crop(frame.png, { x: 8, y: 6, w: 32, h: 24 }, cropRust),
    ps.crop(frame.png, { x: 8, y: 6, w: 32, h: 24 }, cropPs),
  ])
  assert.deepEqual(cr, { size: '32x24' })
  assert.deepEqual(cr, cp)
  const diff = await ps.compare(cropRust, cropPs)
  assert.equal(diff.mismatch, false)
  assert.equal(diff.changed, 0)
  assert.equal(diff.total, 32 * 24)
  const [edgeR, edgeP] = await Promise.all([
    rust.crop(frame.png, { x: 60, y: 40, w: 100, h: 100 }, join(rustDir, 'edge-rust.png')),
    ps.crop(frame.png, { x: 60, y: 40, w: 100, h: 100 }, join(psDir, 'edge-ps.png')),
  ])
  assert.deepEqual(edgeR, { size: '4x8' })
  assert.deepEqual(edgeR, edgeP)

  await rust.settleSample('auto', 'auto')
  const reused = await rust.snap({ maxEdge: 320, quality: 60, numbers: true, crop: 'auto', reuseSample: true })
  assert.ok(Buffer.isBuffer(reused.jpeg) && reused.jpeg.length > 1000)
  assert.ok(Array.isArray(reused.items))
  assert.match(reused.visualHash, /^[0-9a-f]{16}$/)
  assert.ok(reused.capture.mode === 'full' || reused.capture.mode === 'window')

  const marked = await rust.markSample('auto', 'auto')
  assert.ok(sampleRe.test(marked), `native markSample shape: ${marked}`)
  const markDiff = await rust.diffMark()
  assert.equal(markDiff.mismatch, false)
  assert.ok(markDiff.ratio < 0.2, `markSample baseline should match immediate screen (ratio ${markDiff.ratio})`)
  const prefetched = await rust.prefetchUia({ monitor: 'auto', crop: 'auto' })
  assert.equal(prefetched.ok, true)
  const settled = await rust.snap({ maxEdge: 320, quality: 60, numbers: true, crop: 'auto', monitor: 'auto', settleCheck: true, usePrefetch: true })
  assert.equal(settled.settleDiff.mismatch, false)
  assert.equal(settled.timings.uiaPrefetched, true, 'native prefetched UIA should be consumed for a stable snapshot')
  assert.ok(Buffer.isBuffer(settled.jpeg) && settled.jpeg.length > 1000, 'pre-rendered prefetched snapshot should contain a valid JPEG')
  assert.equal(settled.items.length, prefetched.items, 'prefetched snapshot should keep the prefetched item count')
  const reuse = {
    hwnd: String(settled.foreground.hwnd ?? ''),
    title: String(settled.foreground.title ?? ''),
    capture: { x: settled.capture.x, y: settled.capture.y, w: settled.capture.w, h: settled.capture.h },
    visualHash: settled.visualHash,
    pixelHash: settled.pixelHash,
    itemsSig: settled.itemsSig,
    maxEdge: 320,
    quality: 60,
    ...(settled.monitor && settled.monitor.index != null ? { monitorIndex: settled.monitor.index } : {}),
  }
  let cached = null
  for (let attempt = 0; attempt < 3 && !cached; attempt++) {
    await rust.prefetchUia({ monitor: 'auto', crop: 'auto' })
    const out = await rust.snap({ maxEdge: 320, quality: 60, numbers: true, crop: 'auto', monitor: 'auto', settleCheck: true, usePrefetch: true, reuse })
    if (out.unchanged) cached = out
  }
  // Animated foreground apps can change pixels between the two snapshots, so
  // only assert the no-render contract when a stable reuse hit is observed.
  if (cached) {
    assert.equal(cached.jpeg, null, 'unchanged prefetched snapshot should skip rendering')
    assert.equal(cached.bytes, 0)
    assert.equal(cached.timings.scale, 0)
    assert.equal(cached.timings.render, 0)
    assert.equal(cached.timings.uiaPrefetched, true)
  }
})

test('native capture, jpeg, compare and warm match PowerShell', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  t.after(() => {
    rust.stop()
    ps.stop()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await ps.start()
  await rust.start()

  const [rFrame, pFrame] = await Promise.all([
    rust.captureFrame({ rect: { x: 0, y: 0, width: 64, height: 48 } }),
    ps.captureFrame({ rect: { x: 0, y: 0, width: 64, height: 48 } }),
  ])
  assert.deepEqual([rFrame.left, rFrame.top, rFrame.width, rFrame.height], [0, 0, 64, 48])
  const rPng = readFileSync(rFrame.png)
  assert.deepEqual([...rPng.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  assert.ok(rPng.length > 100)
  const frameDiff = await ps.compare(rFrame.png, pFrame.png)
  assert.equal(frameDiff.mismatch, false)
  assert.equal(frameDiff.total, 64 * 48)
  assert.ok(frameDiff.ratio < 0.5, `capture pixels should match PowerShell (ratio ${frameDiff.ratio})`)

  const info = await rust.info({ fresh: true })
  const bigPng = join(rustDir, 'primary.png')
  const big = await rust.call('capture', { file: bigPng, monitor: 'primary' }, 30000)
  assert.deepEqual(big, {
    left: info.primary.left,
    top: info.primary.top,
    width: info.primary.width,
    height: info.primary.height,
  })
  assert.ok(readFileSync(bigPng).length > 1000)

  const outRust = join(rustDir, 'frame.jpg')
  const outPs = join(psDir, 'frame.jpg')
  const [rj, pj] = await Promise.all([
    rust.call('jpeg', { png: rFrame.png, out: outRust, maxEdge: 32, quality: 78 }),
    ps.call('jpeg', { png: pFrame.png, out: outPs, maxEdge: 32, quality: 78 }),
  ])
  assert.deepEqual(rj, { size: '32x24' })
  assert.deepEqual(rj, pj)
  const rJpeg = readFileSync(outRust)
  assert.equal(rJpeg[0], 0xff)
  assert.equal(rJpeg[1], 0xd8)
  assert.equal(rJpeg[rJpeg.length - 1], 0xd9)
  assert.deepEqual(jpegSize(rJpeg), { width: 32, height: 24 })

  const cachedJpg = await rust.jpegFor(rFrame.png)
  assert.equal(cachedJpg, rFrame.png.replace(/\.png$/i, '.jpg'))
  assert.equal(await rust.jpegFor(rFrame.png), cachedJpg)
  assert.deepEqual(jpegSize(readFileSync(cachedJpg)), { width: 64, height: 48 })

  const solidA = join(rustDir, 'solid-a.png')
  const solidB = join(rustDir, 'solid-b.png')
  const solidC = join(rustDir, 'solid-c.png')
  writeFileSync(solidA, makeSolidPng(4, 4, [10, 20, 30]))
  writeFileSync(solidB, makeSolidPng(4, 4, [10, 20, 30], { x: 1, y: 1, rgb: [22, 20, 30] }))
  writeFileSync(solidC, makeSolidPng(4, 4, [10, 20, 30], { x: 1, y: 1, rgb: [23, 20, 30] }))
  for (const payload of [
    { a: solidA, b: solidB },
    { a: solidA, b: solidC },
    { a: solidA, b: solidC, rect: [0, 0, 2, 2] },
    { a: solidA, b: solidC, rect: [1, 1, 1, 1] },
    { a: solidA, b: solidC, rect: [100, 100, 5, 5] },
    { a: solidA, b: join(rustDir, 'frame.jpg') },
  ]) {
    const [rc, pc] = await Promise.all([
      rust.call('compare', payload),
      ps.call('compare', payload),
    ])
    assert.deepEqual(rc, pc, `compare ${JSON.stringify(payload)}`)
  }
  assert.deepEqual(await rust.call('compare', { a: solidA, b: solidB }), { mismatch: false, changed: 0, total: 16 })
  assert.deepEqual(await rust.call('compare', { a: solidA, b: solidC }), { mismatch: false, changed: 1, total: 16 })
  assert.deepEqual(await rust.call('compare', { a: solidA, b: solidC, rect: [1, 1, 1, 1] }), { mismatch: false, changed: 1, total: 1 })

  assert.equal(await rust.call('warm'), true)
  assert.equal(await ps.call('warm'), true)
  await assert.rejects(() => rust.call('capture', {}), /requires file/)
})

test('native record writes a decodable GIF matching PowerShell metadata', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  t.after(() => {
    rust.stop()
    ps.stop()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await ps.start()
  await rust.start()

  const nativeGif = join(rustDir, 'native.gif')
  const psGif = join(psDir, 'ps.gif')
  const rInfo = await rust.call('record', { seconds: 1, fps: 2, maxEdge: 128, out: nativeGif }, 30000)
  const pInfo = await ps.call('record', { seconds: 1, fps: 2, maxEdge: 128, out: psGif }, 30000)
  assert.deepEqual(rInfo, pInfo, 'record info string')
  assert.match(rInfo.info, /^2 frames \d+x\d+$/)

  const nativeBuf = readFileSync(nativeGif)
  const psBuf = readFileSync(psGif)
  const nativeGifInfo = gifInfo(nativeBuf)
  const psGifInfo = gifInfo(psBuf)
  assert.equal(nativeGifInfo.width, psGifInfo.width)
  assert.equal(nativeGifInfo.height, psGifInfo.height)
  assert.deepEqual(nativeGifInfo.palette, psGifInfo.palette, 'GIF palette matches PowerShell')
  assert.equal(nativeGifInfo.frames.length, 2)
  assert.equal(psGifInfo.frames.length, 2)
  for (const [i, frame] of nativeGifInfo.frames.entries()) {
    assert.equal(frame.delay, 50, '2 fps delay')
    assert.equal(frame.delay, psGifInfo.frames[i].delay)
    assert.equal(frame.width, nativeGifInfo.width)
    assert.equal(frame.height, nativeGifInfo.height)
    assert.ok(frame.lzwBytes > 0)
  }
  assert.equal(pInfo.info, `${nativeGifInfo.frames.length} frames ${psGifInfo.width}x${psGifInfo.height}`)

  // Independent decoder check through GDI+ (System.Drawing) as well as the
  // structural parser above, so an LZW bitstream bug cannot pass unnoticed.
  const decoded = await runPowerShellSta(`
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile(${psQuote(nativeGif)})
$dim = New-Object System.Drawing.Imaging.FrameDimension($img.FrameDimensionsList[0])
$count = $img.GetFrameCount($dim)
for ($i = 0; $i -lt $count; $i++) { [void]$img.SelectActiveFrame($dim, $i) }
Write-Output ("$($img.Width)x$($img.Height):$count")
$img.Dispose()
`)
  assert.equal(decoded.trim(), `${nativeGifInfo.width}x${nativeGifInfo.height}:2`)
  await assert.rejects(() => rust.call('record', {}), /requires out/)
})

test('native ocr recognizes on-screen text and matches PowerShell', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  const ready = join(rustDir, 'form-ready.txt')
  const stop = join(rustDir, 'form-stop.txt')
  const formScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.FormBorderStyle = 'None'
$f.StartPosition = 'Manual'
$f.Bounds = New-Object System.Drawing.Rectangle(80, 80, 900, 260)
$f.BackColor = [System.Drawing.Color]::White
$f.TopMost = $true
$f.ShowInTaskbar = $false
$l = New-Object System.Windows.Forms.Label
$l.Dock = 'Fill'
$l.Text = 'OPENSKY OCR 2026'
$l.ForeColor = [System.Drawing.Color]::Black
$l.BackColor = [System.Drawing.Color]::White
$l.Font = New-Object System.Drawing.Font('Arial', 48, [System.Drawing.FontStyle]::Bold)
$l.TextAlign = 'MiddleCenter'
$f.Controls.Add($l)
$f.Show()
for ($i = 0; $i -lt 10; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 30 }
[IO.File]::WriteAllText(${psQuote(ready)}, 'ready')
$deadline = [DateTime]::UtcNow.AddSeconds(25)
while ([DateTime]::UtcNow -lt $deadline -and -not (Test-Path -LiteralPath ${psQuote(stop)})) {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 30
}
$f.Close()
`
  const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', formScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let formErr = ''
  form.stderr.setEncoding('utf8')
  form.stderr.on('data', (chunk) => { formErr += chunk })
  const formExit = new Promise((resolve) => form.once('close', resolve))
  t.after(async () => {
    rust.stop()
    ps.stop()
    writeFileSync(stop, '1')
    await Promise.race([formExit, new Promise((resolve) => setTimeout(resolve, 3000))])
    if (form.exitCode === null) form.kill()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  const waitDeadline = Date.now() + 10000
  while (!existsSync(ready)) {
    if (form.exitCode !== null) throw new Error(`OCR test form exited early: ${formErr}`)
    if (Date.now() > waitDeadline) throw new Error(`OCR test form did not appear: ${formErr}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  await new Promise((resolve) => setTimeout(resolve, 150))
  await ps.start()
  await rust.start()

  const [nativeOcr, psOcr] = await Promise.all([
    rust.ocr({ maxEdge: 1024 }),
    ps.ocr({ maxEdge: 1024 }),
  ])
  assert.ok(nativeOcr, 'native OCR should return lines/screen/scaled')
  assert.ok(psOcr, 'PowerShell OCR should return lines/screen/scaled')
  assert.deepEqual(nativeOcr.screen, psOcr.screen)
  assert.deepEqual(nativeOcr.scaled, psOcr.scaled)
  assert.ok(Array.isArray(nativeOcr.lines) && nativeOcr.lines.length > 0)
  for (const line of nativeOcr.lines) {
    assert.equal(typeof line.text, 'string')
    for (const key of ['x', 'y', 'w', 'h']) assert.equal(typeof line[key], 'number')
  }
  const combined = nativeOcr.lines.map((l) => l.text).join(' ').toUpperCase()
  assert.match(combined, /OPEN\s*SKY|OPENSKY|2026/, `native OCR should see the form text: ${combined}`)
  const pick = (lines) => lines.find((l) => /OPEN/i.test(l.text)) || lines.find((l) => /2026/.test(l.text))
  const nativeLine = pick(nativeOcr.lines)
  const psLine = pick(psOcr.lines)
  assert.ok(nativeLine, `native OCR should include the form line: ${combined}`)
  assert.ok(psLine, `PowerShell OCR should include the form line: ${JSON.stringify(psOcr.lines)}`)
  const norm = (s) => s.replace(/\s+/g, '').toUpperCase()
  assert.equal(norm(nativeLine.text), norm(psLine.text))
  for (const key of ['x', 'y', 'w', 'h']) {
    assert.ok(Math.abs(nativeLine[key] - psLine[key]) <= 4, `OCR line ${key}: native=${nativeLine[key]} ps=${psLine[key]}`)
  }

  const small = { maxEdge: 100, rect: [0, 0, 640, 480] }
  const [nativeSmall, psSmall] = await Promise.all([rust.call('ocr', small), ps.call('ocr', small)])
  assert.deepEqual(nativeSmall.screen, { left: 0, top: 0, width: 640, height: 480 })
  assert.deepEqual(nativeSmall.scaled, { width: 320, height: 240 })
  assert.deepEqual(nativeSmall.scaled, psSmall.scaled)
  assert.deepEqual(nativeSmall.screen, psSmall.screen)
  assert.ok(Array.isArray(nativeSmall.lines))
})

test('native clipboard publishes cropped CF_DIB images and matches PowerShell errors', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  const snap = await clipboardSnapshot(rustDir)
  t.after(async () => {
    rust.stop()
    ps.stop()
    await clipboardRestore(snap)
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await ps.start()
  await rust.start()

  const src = join(rustDir, 'clip-src.png')
  writeFileSync(src, makeSolidPng(16, 12, [10, 20, 30], { x: 5, y: 5, rgb: [200, 100, 50] }))
  const payload = { png: src, x: 2, y: 1, w: 6, h: 5 }
  assert.equal(await rust.call('clipboard', payload), true)
  const readback = (await runPowerShellSta(`
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [Windows.Forms.Clipboard]::GetImage()
if ($null -eq $img) { Write-Output 'none'; exit 0 }
$c0 = $img.GetPixel(0, 0)
$c1 = $img.GetPixel(3, 4)
Write-Output ("{0}x{1};{2},{3},{4};{5},{6},{7}" -f $img.Width, $img.Height, $c0.R, $c0.G, $c0.B, $c1.R, $c1.G, $c1.B)
$img.Dispose()
`)).trim()
  assert.equal(readback, '6x5;10,20,30;200,100,50')

  const bad = { png: src, x: 12, y: 0, w: 5, h: 1 }
  await assert.rejects(() => rust.call('clipboard', bad), /outside/)
  await assert.rejects(() => ps.call('clipboard', bad))
})

test('native info geometry matches the PowerShell host', { skip: skipNative }, async (t) => {
  const rustDir = tempDataDir()
  const psDir = tempDataDir()
  const rust = new WindowsDriver({ dataDir: rustDir, host: 'rust', nativeBin })
  const ps = new WindowsDriver({ dataDir: psDir, host: 'powershell' })
  t.after(() => {
    rust.stop()
    ps.stop()
    rmSync(rustDir, { recursive: true, force: true })
    rmSync(psDir, { recursive: true, force: true })
  })
  await ps.start()
  await rust.start()
  const [psInfo, nativeInfo] = await Promise.all([
    ps.info({ fresh: true }),
    rust.info({ fresh: true }),
  ])
  assert.deepEqual(nativeInfo.screen, psInfo.screen)
  assert.deepEqual(nativeInfo.primary, psInfo.primary)
  assert.deepEqual(nativeInfo.virtualScreen, psInfo.virtualScreen)
  assert.equal(nativeInfo.monitors.length, psInfo.monitors.length)
  for (const mon of nativeInfo.monitors) {
    const other = psInfo.monitors.find((m) => m.name === mon.name)
    assert.ok(other, `PowerShell host should report monitor ${mon.name}`)
    assert.equal(mon.primary, other.primary)
    assert.deepEqual(mon.bounds, other.bounds)
    assert.deepEqual(mon.workArea, other.workArea)
  }
  assert.ok(Math.abs(nativeInfo.cursor.x - psInfo.cursor.x) <= 20)
  assert.ok(Math.abs(nativeInfo.cursor.y - psInfo.cursor.y) <= 20)

  const rect = { x: 0, y: 0, width: 640, height: 400 }
  const [psSnap, nativeSnap] = await Promise.all([
    ps.snap({ maxEdge: 320, quality: 68, rect }),
    rust.snap({ maxEdge: 320, quality: 68, rect }),
  ])
  assert.deepEqual(nativeSnap.capture, psSnap.capture)
  assert.equal(nativeSnap.scaledWidth, psSnap.scaledWidth)
  assert.equal(nativeSnap.scaledHeight, psSnap.scaledHeight)
  assert.equal(nativeSnap.monitor.index, psSnap.monitor.index)
  assert.equal(nativeSnap.monitor.name, psSnap.monitor.name)
  assert.deepEqual(jpegSize(nativeSnap.jpeg), jpegSize(psSnap.jpeg))
  assert.deepEqual(jpegSize(nativeSnap.jpeg), { width: nativeSnap.scaledWidth, height: nativeSnap.scaledHeight })

  const [psNum, nativeNum] = await Promise.all([
    ps.snap({ maxEdge: 320, quality: 60, numbers: true, crop: 'full' }),
    rust.snap({ maxEdge: 320, quality: 60, numbers: true, crop: 'full' }),
  ])
  assert.deepEqual(nativeNum.capture, psNum.capture)
  assert.equal(nativeNum.scaledWidth, psNum.scaledWidth)
  assert.equal(nativeNum.scaledHeight, psNum.scaledHeight)
  assert.equal(nativeNum.monitor.index, psNum.monitor.index)
  assert.deepEqual(jpegSize(nativeNum.jpeg), jpegSize(psNum.jpeg))
  assert.deepEqual(jpegSize(nativeNum.jpeg), { width: nativeNum.scaledWidth, height: nativeNum.scaledHeight })
  if (String(nativeNum.foreground.hwnd) === String(psNum.foreground.hwnd)) {
    // Both hosts use cached UIA properties; complex providers can still expose
    // pattern-availability differences. Every native item must map to a
    // PowerShell item with the same label, role, geometry and sensitivity.
    const shape = (items) => (items || []).map((it) => ({ name: it.name, role: it.role, x: it.x, y: it.y, w: it.w, h: it.h, sensitive: it.sensitive }))
    const psItems = shape(psNum.items)
    for (const it of shape(nativeNum.items)) {
      const match = psItems.find((p) => p.name === it.name && p.role === it.role &&
        p.x === it.x && p.y === it.y && p.w === it.w && p.h === it.h)
      assert.ok(match, `native numbered item ${it.name} (${it.role}) should exist in PowerShell output`)
      assert.equal(it.sensitive, match.sensitive)
    }
  }
})

test('native cached UIA handles still invoke buttons and set edit values', { skip: skipNative }, async (t) => {
  const dir = tempDataDir()
  const ready = join(dir, 'uia-ready.txt')
  const stop = join(dir, 'uia-stop.txt')
  const clicked = join(dir, 'uia-clicked.txt')
  const textOut = join(dir, 'uia-text.txt')
  const checked = join(dir, 'uia-checked.txt')
  const formScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$f = New-Object System.Windows.Forms.Form
$f.Text = 'OpenSky UIA Cache Probe'
$f.StartPosition = 'Manual'
$f.Bounds = New-Object System.Drawing.Rectangle(120, 120, 420, 260)
$f.TopMost = $true
$tb = New-Object System.Windows.Forms.TextBox
$tb.Name = 'probeBox'
$tb.Bounds = New-Object System.Drawing.Rectangle(20, 24, 360, 30)
$tb.Add_TextChanged({ [IO.File]::WriteAllText(${psQuote(textOut)}, $tb.Text) })
$b = New-Object System.Windows.Forms.Button
$b.Name = 'applyButton'
$b.Text = 'Apply Probe'
$b.Bounds = New-Object System.Drawing.Rectangle(20, 78, 140, 34)
$b.Add_Click({ [IO.File]::WriteAllText(${psQuote(clicked)}, 'clicked') })
$cb = New-Object System.Windows.Forms.CheckBox
$cb.Name = 'probeCheck'
$cb.Text = 'Probe Check'
$cb.Bounds = New-Object System.Drawing.Rectangle(20, 126, 180, 28)
$cb.Add_CheckedChanged({ [IO.File]::WriteAllText(${psQuote(checked)}, $cb.Checked.ToString()) })
$f.Controls.Add($tb)
$f.Controls.Add($b)
$f.Controls.Add($cb)
$f.Show()
for ($i = 0; $i -lt 10; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 30 }
[IO.File]::WriteAllText(${psQuote(ready)}, 'ready')
[Console]::Out.WriteLine($f.Handle.ToInt64())
[Console]::Out.Flush()
$deadline = [DateTime]::UtcNow.AddSeconds(25)
while ([DateTime]::UtcNow -lt $deadline -and -not (Test-Path -LiteralPath ${psQuote(stop)})) {
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 30
}
$f.Close()
`
  const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', formScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  })
  let formOut = ''
  let formErr = ''
  form.stdout.setEncoding('utf8')
  form.stderr.setEncoding('utf8')
  form.stdout.on('data', (chunk) => { formOut += chunk })
  form.stderr.on('data', (chunk) => { formErr += chunk })
  const formExit = new Promise((resolve) => form.once('close', resolve))
  const driver = new WindowsDriver({ dataDir: dir, host: 'rust', nativeBin })
  t.after(async () => {
    driver.stop()
    writeFileSync(stop, '1')
    await Promise.race([formExit, new Promise((resolve) => setTimeout(resolve, 3000))])
    if (form.exitCode === null) form.kill()
    rmSync(dir, { recursive: true, force: true })
  })
  const waitUntil = async (fn, label) => {
    const end = Date.now() + 10000
    while (!fn()) {
      if (form.exitCode !== null) throw new Error(`UIA probe form exited early: ${formErr}`)
      if (Date.now() > end) throw new Error(`timed out waiting for ${label}: ${formOut} ${formErr}`)
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
  }
  await waitUntil(() => existsSync(ready) && /\d+/.test(formOut), 'UIA probe form')
  const hwnd = String(formOut.trim().split(/\s+/).pop())
  await driver.start()
  let button = null
  let edit = null
  let check = null
  let lastItems = []
  for (let attempt = 0; attempt < 20 && (!button || !edit || !check); attempt++) {
    lastItems = await driver.uia({ hwnd, maxItems: 80, maxNodes: 400 })
    button = lastItems.find((it) => it.role === 'button' && it.name === 'Apply Probe' && it.invoke)
    edit = lastItems.find((it) => it.role === 'edit' && it.automationId === 'probeBox' && it.settable)
    check = lastItems.find((it) => it.role === 'checkbox' && it.name === 'Probe Check' && it.invoke)
    if (!button || !edit || !check) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(button, `cached UIA scan should mark the button invokable: ${JSON.stringify(lastItems)}`)
  assert.ok(edit, `cached UIA scan should mark the edit settable: ${JSON.stringify(lastItems)}`)
  assert.equal(edit.valueEmpty, true, 'empty native edit should advertise valueEmpty')
  assert.ok(check, `cached UIA scan should expose a semantic pattern for the checkbox: ${JSON.stringify(lastItems)}`)
  assert.equal(await driver.call('invoke', { iid: button.iid }), true)
  await waitUntil(() => existsSync(clicked), 'button click')
  assert.equal(await driver.call('invoke', { iid: check.iid }), true)
  await waitUntil(() => existsSync(checked) && readFileSync(checked, 'utf8').toLowerCase() === 'true', 'checkbox toggle')
  assert.equal(await driver.call('setvalue', { iid: edit.iid, text: 'phase4-cache-ok' }), true)
  await waitUntil(() => existsSync(textOut) && readFileSync(textOut, 'utf8') === 'phase4-cache-ok', 'edit text')
  const filledItems = await driver.uia({ hwnd, maxItems: 80, maxNodes: 400 })
  const filled = filledItems.find((it) => it.role === 'edit' && it.automationId === 'probeBox')
  assert.equal(filled?.valueEmpty, false, 'filled native edit should no longer advertise valueEmpty')
})