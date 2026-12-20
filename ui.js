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
  return new Promise((resolve) => {
    try {
      const child = spawn(powershellPath(), psArgs('overlay.ps1', encode({ marks, selftest: outPng })), {
        stdio: 'ignore',
        windowsHide: true,
      })
      child.on('error', () => resolve(false))
      child.on('exit', (code) => resolve(code === 0 && existsSync(outPng)))
    } catch {
      resolve(false)
    }
  })
}

// Show the approval panel and resolve allowed | denied | timeout | cancelled | error.
export function askPanel(payload, signal) {
  return new Promise((resolve) => {
    let child
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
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
    try { signal?.addEventListener?.('abort', onAbort, { once: true }) } catch {}
    child.on('error', () => done('error'))
    child.on('exit', (code) => {
      done(code === 0 ? 'allowed' : code === 1 ? 'denied' : code === 2 ? 'timeout' : 'error')
    })
  })
}

export function approvalSelftest(payload, outPng) {
  return new Promise((resolve) => {
    try {
      const child = spawn(powershellPath(), psArgs('approval.ps1', encode({ ...payload, selftest: outPng })), {
        stdio: 'ignore',
        windowsHide: true,
      })
      child.on('error', () => resolve(false))
      child.on('exit', (code) => resolve(code === 0 && existsSync(outPng)))
    } catch {
      resolve(false)
    }
  })
}