// Process helpers for the short-lived PowerShell WinForms overlays and panel.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = join(__dirname, '..')

export function powershellPath() {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const full = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(full) ? full : 'powershell.exe'
}

export function encode(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
}

export function psArgs(script, payload) {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(rootDir, 'scripts', script), '-Payload', payload]
}

export function runSelftest(script, payload, outPng, timeoutMs = 30000) {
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