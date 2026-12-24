// Visual helpers for dsh-opensky: screen overlay (label/box/line/numbers) and
// the Opensky-style approval panel. Each is a short-lived PowerShell WinForms process.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export function powershellPath() {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(full) ? full : 'powershell.exe'
}

function encode(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
}

function psArgs(script, payload) {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'scripts', script), '-Payload', payload]
}

// Fire-and-forget overlay. `marks` use screen pixels: {action, x, y, w, h, text}
// or {action:'numbers', points:[{x, y, n}]}. Auto-closes after durationMs.
export function showOverlay(marks, durationMs = 7000) {
  if (!Array.isArray(marks) || !marks.length) return false
  try {
    const child = spawn(powershellPath(), psArgs('overlay.ps1', encode({ marks, durationMs })), {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

// Render overlay marks to a PNG for testing (no window shown).
export function overlaySelftest(marks, outPng) {
  return runSelftest('overlay.ps1', encode({ marks, selftest: outPng }), outPng)
}

function runSelftest(script, payload, outPng, timeoutMs = 30000) {
  return new Promise((resolve) => {
    let child = null
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    timer = setTimeout(() => {
      try { child?.kill() } catch {}
      finish(false)
    }, timeoutMs)
    timer.unref?.()
    try {
      child = spawn(powershellPath(), psArgs(script, payload), {
        stdio: 'ignore',
        windowsHide: true,
      })
      child.on('error', () => finish(false))
      child.on('exit', (code) => finish(code === 0 && existsSync(outPng)))
    } catch {
      finish(false)
    }
  })
}

// Show the approval panel and resolve allowed | denied | timeout | cancelled | error.
export function askPanel(payload, signal) {
  return new Promise((resolve) => {
    let child = null
    let settled = false
    let watchdog = null
    const done = (value) => {
      if (settled) return
      settled = true
      clearTimeout(watchdog)
      try { signal?.removeEventListener?.('abort', onAbort) } catch {}
      resolve(value)
    }
    const onAbort = () => {
      try { child?.kill() } catch {}
      done('cancelled')
    }
    // Do not flash an approval window when the caller has already cancelled.
    if (signal?.aborted) { done('cancelled'); return }
    try {
      child = spawn(powershellPath(), psArgs('approval.ps1', encode(payload)), {
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {
      done('error')
      return
    }
    // JS-side watchdog in case approval.ps1 hangs before its own timer can
    // exit (deadlocked WinForms loop, broken pipe, etc.). Give it a small
    // grace period beyond the panel's internal timeout.
    const timeoutMs = Math.max(1000, Number(payload?.timeoutMs) || 24000)
    watchdog = setTimeout(() => {
      try { child?.kill() } catch {}
      done('timeout')
    }, timeoutMs + 5000)
    watchdog.unref?.()
    try { signal?.addEventListener?.('abort', onAbort, { once: true }) } catch {}
    child.on('error', () => done('error'))
    child.on('exit', (code) => {
      done(code === 0 ? 'allowed' : code === 1 ? 'denied' : code === 2 ? 'timeout' : 'error')
    })
  })
}

export function approvalSelftest(payload, outPng) {
  return runSelftest('approval.ps1', encode({ ...payload, selftest: outPng }), outPng)
}