// Shared IPC helpers and constants for the independent takeover/HUD helper.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const takeoverScript = join(__dirname, '..', 'scripts', 'takeover.ps1')

export const DEFAULT_MESSAGE_WAIT_MS = 6000
export const DEFAULT_HOTKEY = 'Ctrl+Alt+Shift+F12'

export function encode(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
}

// Each helper invocation gets its own IPC file scope (runId), so an old
// helper's delayed finish timer can never write/delete the next run's files.
export function takeoverPaths(dataDir, runId = '') {
  const dir = join(dataDir)
  const base = runId ? `takeover-${runId}` : 'takeover'
  const pidBase = runId ? `hud-${runId}` : 'hud'
  return {
    dir,
    state: join(dir, `${base}-state.json`),
    stop: join(dir, `${base}.stop`),
    close: join(dir, `${base}.close`),
    resolution: join(dir, `${base}-resolution.json`),
    pid: join(dir, `${pidBase}.pid`),
    ready: join(dir, `${pidBase}.ready`),
  }
}

export const activeHelpers = new Map() // dataDir -> latest TakeoverHelper

export function readJson(file) {
  try {
    const raw = readFileSync(file, 'utf8').trim()
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value), 'utf8')
  try {
    renameSync(tmp, file)
  } catch {
    try { writeFileSync(file, JSON.stringify(value), 'utf8') } catch {}
    try { rmSync(tmp, { force: true }) } catch {}
  }
}
