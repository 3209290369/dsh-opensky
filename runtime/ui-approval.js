// Opensky-style approval panel process and its bounded selftest renderer.
import { spawn } from 'node:child_process'
import { encode, powershellPath, psArgs, runSelftest } from './ui-powershell.js'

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