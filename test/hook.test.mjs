// End-to-end tests for the independent takeover keyboard hook in
// scripts/takeover.ps1. They install the real WH_KEYBOARD_LL hook in a helper
// process, inject key events through Win32 keybd_event, and verify the stop
// file / hook flags. Production helpers keep AllowInjected=false; the test
// mode flips it on only inside a dedicated hookTest process.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { powershellPath } from '../ui.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const takeoverScript = join(__dirname, '..', 'scripts', 'takeover.ps1')
const skip = process.platform !== 'win32'

// WH_KEYBOARD_LL is system-wide / desktop-wide: two hook tests (for example
// two agents running the suite at once) would see each other's injected Esc
// and F12 events. Hold a cross-process lock for the whole run of this file so
// only one real-keyboard hook tester is active at a time.
const KEY_LOCK = join(tmpdir(), 'dsh-opensky-realkey-hook.lock')
const KEY_LOCK_STALE_MS = 120000

async function acquireKeyLock(timeoutMs = 60000) {
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`
  const end = Date.now() + timeoutMs
  for (;;) {
    try {
      const fd = openSync(KEY_LOCK, 'wx')
      try { writeFileSync(fd, token, 'utf8') } finally { closeSync(fd) }
      return () => {
        try {
          if (readFileSync(KEY_LOCK, 'utf8') === token) unlinkSync(KEY_LOCK)
        } catch {}
      }
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
      let stale = false
      try {
        const st = statSync(KEY_LOCK)
        const [pidStr, tsStr] = readFileSync(KEY_LOCK, 'utf8').split(':')
        const pid = Number(pidStr)
        const ts = Number(tsStr)
        let alive = false
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); alive = true } catch (err) { alive = err?.code === 'EPERM' }
        }
        const age = Date.now() - st.mtimeMs
        stale = age > KEY_LOCK_STALE_MS || (!alive && age > 1000) || (Number.isFinite(ts) && Date.now() - ts > KEY_LOCK_STALE_MS)
      } catch {}
      if (stale) {
        try { unlinkSync(KEY_LOCK) } catch {}
        continue
      }
      if (Date.now() >= end) throw new Error(`timed out waiting for real-key hook test lock (${KEY_LOCK})`)
      await delay(100)
    }
  }
}

let releaseKeyLock = null
if (!skip) {
  releaseKeyLock = await acquireKeyLock()
  after(() => { try { releaseKeyLock?.() } catch {} })
}

const SENDER_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class KeySend {
  [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  const uint UP = 0x0002, EXT = 0x0001;
  static void Down(byte vk, bool ext = false) { keybd_event(vk, 0, ext ? EXT : 0, UIntPtr.Zero); Thread.Sleep(45); }
  static void Up(byte vk, bool ext = false) { keybd_event(vk, 0, (ext ? EXT : 0) | UP, UIntPtr.Zero); Thread.Sleep(45); }
  public static void Esc() { Down(0x1B); Up(0x1B); }
  public static void Hotkey() { Down(0x11); Down(0x12); Down(0x10); Down(0x7B, true); Up(0x7B, true); Up(0x10); Up(0x12); Up(0x11); }
}
'@
$f = New-Object System.Windows.Forms.Form
$f.ShowInTaskbar = $false
$f.FormBorderStyle = 'None'
$f.Size = New-Object System.Drawing.Size(4, 4)
$f.StartPosition = 'Manual'
$f.Location = New-Object System.Drawing.Point(-3000, -3000)
$f.Opacity = 0.02
$f.Show()
$f.Activate()
[System.Windows.Forms.Application]::DoEvents()
Start-Sleep -Milliseconds 180
switch ($args[0]) {
  'esc' { [KeySend]::Esc() }
  'f12' { [KeySend]::Hotkey() }
  'esc+f12' { [KeySend]::Esc(); Start-Sleep -Milliseconds 120; [KeySend]::Hotkey() }
}
Start-Sleep -Milliseconds 220
$f.Close()
`

async function waitFor(fn, timeoutMs = 3000, stepMs = 40) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const v = fn()
    if (v) return v
    await delay(stepMs)
  }
  return fn()
}

function readJson(file) {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

async function startHookTester({ allowInjected, durationMs = 15000 }) {
  const dir = mkdtempSync(join(tmpdir(), 'opensky-hook-'))
  const files = {
    stop: join(dir, 'stop.json'),
    result: join(dir, 'result.json'),
    ready: join(dir, 'ready.json'),
    close: join(dir, 'close.flag'),
    resolution: join(dir, 'resolution.json'),
  }
  const payload = Buffer.from(JSON.stringify({
    hookTest: true,
    stopFile: files.stop,
    resolutionFile: files.resolution,
    resultFile: files.result,
    readyFile: files.ready,
    closeFile: files.close,
    allowInjected,
    escStops: true,
    durationMs,
  }), 'utf8').toString('base64')
  const child = spawn(powershellPath(), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', takeoverScript, '-Payload', payload,
  ], { stdio: 'ignore', windowsHide: true })
  const ready = await waitFor(() => readJson(files.ready), 8000)
  return {
    dir,
    files,
    child,
    ready,
    async stopAndRead() {
      writeFileSync(files.close, '1', 'utf8')
      const result = await waitFor(() => readJson(files.result), 4000)
      if (child.exitCode === null) {
        await Promise.race([once(child, 'exit'), delay(1500)])
      }
      if (child.exitCode === null) {
        try { child.kill() } catch {}
      }
      return result
    },
  }
}

async function sendKeys(dir, mode) {
  const script = join(dir, `send-${mode.replace('+', '-')}.ps1`)
  writeFileSync(script, SENDER_SCRIPT, 'utf8')
  const child = spawn(powershellPath(), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, mode,
  ], { stdio: 'ignore', windowsHide: true })
  const [code] = await once(child, 'exit')
  assert.equal(code, 0, `key sender exited cleanly for ${mode}`)
}

test('production hook ignores injected Esc and emergency hotkey', { skip }, async () => {
  const h = await startHookTester({ allowInjected: false })
  try {
    assert.equal(h.ready?.hook, true, 'low-level hook installs')
    assert.equal(h.ready?.allowInjected, false)
    await sendKeys(h.dir, 'esc+f12')
    await delay(250)
    assert.equal(existsSync(h.files.stop), false, 'synthetic input must not write the stop file')
    const res = await h.stopAndRead()
    assert.equal(res?.stopRequested, false)
    assert.equal(res?.takeover, false)
    assert.equal(res?.resumeRequested, false)
    assert.equal(res?.source, '')
  } finally {
    try { h.child.kill() } catch {}
    rmSync(h.dir, { recursive: true, force: true })
  }
})

test('Esc reaches the real hook and writes an independent takeover stop', { skip }, async () => {
  const h = await startHookTester({ allowInjected: true })
  try {
    assert.equal(h.ready?.hook, true)
    await sendKeys(h.dir, 'esc')
    const stop = await waitFor(() => readJson(h.files.stop), 2000)
    assert.ok(stop, 'Esc wrote the stop file from the hook process')
    assert.equal(stop.source, 'esc')
    assert.equal(stop.takeover, true)
    assert.match(stop.reason, /Esc/)
    const res = await h.stopAndRead()
    assert.equal(res?.stopRequested, true)
    assert.equal(res?.takeover, true)
    assert.equal(res?.source, 'esc')
  } finally {
    try { h.child.kill() } catch {}
    rmSync(h.dir, { recursive: true, force: true })
  }
})

test('Ctrl+Alt+Shift+F12 stops, and pressing it again requests resume', { skip }, async () => {
  const h = await startHookTester({ allowInjected: true })
  try {
    assert.equal(h.ready?.hook, true)
    await sendKeys(h.dir, 'f12')
    const stop = await waitFor(() => readJson(h.files.stop), 2000)
    assert.ok(stop, 'emergency hotkey wrote the stop file')
    assert.equal(stop.source, 'hotkey')
    assert.equal(stop.takeover, true)
    assert.match(stop.reason, /Emergency stop/)
    await delay(750) // > 650ms toggle debounce
    await sendKeys(h.dir, 'f12')
    await delay(250)
    const res = await h.stopAndRead()
    assert.equal(res?.stopRequested, true)
    assert.equal(res?.takeover, true)
    assert.equal(res?.resumeRequested, true, 'second hotkey press raised ResumeRequested')
    assert.equal(res?.source, 'hotkey')
  } finally {
    try { h.child.kill() } catch {}
    rmSync(h.dir, { recursive: true, force: true })
  }
})