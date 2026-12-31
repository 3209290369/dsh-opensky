// Independent takeover / HUD helper lifecycle for dsh-opensky.
// The actual UI and low-level keyboard hook live in scripts/takeover.ps1;
// Node talks to it through tiny JSON IPC files, so a stuck win-host RPC can
// never block Esc or the emergency hotkey. Public facade: implementation lives
// in runtime/takeover-*.js.
import { spawn } from 'node:child_process'
import { takeoverPaths, takeoverScript } from './runtime/takeover-ipc.js'
import { takeoverHelperCoreMethods } from './runtime/takeover-helper-core.js'
import { takeoverHelperStartMethods } from './runtime/takeover-helper-start.js'

export { DEFAULT_MESSAGE_WAIT_MS, DEFAULT_HOTKEY, takeoverPaths } from './runtime/takeover-ipc.js'
export { applyProgress } from './runtime/takeover-progress.js'
export { takeoverSelftest } from './runtime/takeover-selftest.js'

export class TakeoverHelper {
  constructor({
    dataDir,
    enabled = true,
    escStops = true,
    platform = process.platform,
    spawnImpl = spawn,
    now = () => Date.now(),
    pollMs = 70,
    scriptPath = takeoverScript,
  } = {}) {
    this.dataDir = dataDir
    this.enabled = enabled !== false && platform === 'win32' && !!dataDir
    this.escStops = escStops !== false
    this.platform = platform
    this.spawnImpl = spawnImpl
    this.now = now
    this.pollMs = pollMs
    this.scriptPath = scriptPath
    this.runId = `${process.pid.toString(36)}-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    this.paths = dataDir ? takeoverPaths(dataDir, this.runId) : null
    this.child = null
    this.started = false
    this.finished = false
    this.state = {
      active: false,
      phase: 'idle',
      round: 0,
      goal: '',
      thought: '',
      action: '',
      message: '',
      startedAt: 0,
      elapsedMs: 0,
      updatedAt: 0,
    }
    this.lastWriteAt = 0
    this.lastStopKey = ''
    this.lastStop = null
    this.stopHandlers = []
    this.pollTimer = null
    this.finishTimer = null
  }
}

for (const group of [takeoverHelperCoreMethods, takeoverHelperStartMethods]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(TakeoverHelper.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
