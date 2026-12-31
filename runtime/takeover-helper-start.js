// TakeoverHelper.start(): spawn the independent HUD/keyboard-hook helper.
// Installed on TakeoverHelper.prototype by takeover.js (non-enumerable).
import { mkdirSync, rmSync } from 'node:fs'
import { powershellPath } from '../ui.js'
import { activeHelpers, encode } from './takeover-ipc.js'

export const takeoverHelperStartMethods = {
  async start() {
    if (!this.enabled || !this.paths) return false
    if (this.started) return true
    let child = null
    try {
      mkdirSync(this.paths.dir, { recursive: true })
      // One HUD/capture-hook at a time per dataDir: replace the previous run's
      // helper (which may still be in its short final-state hold) immediately.
      const prev = activeHelpers.get(this.paths.dir)
      if (prev && prev !== this) {
        try { prev.stop() } catch {}
      }
      // Remove leftovers from a crashed previous run of this same scope.
      for (const f of [this.paths.state, this.paths.stop, this.paths.close, this.paths.resolution, this.paths.pid, this.paths.ready]) {
        try { rmSync(f, { force: true }) } catch {}
      }
      this.state = {
        active: false,
        phase: 'thinking',
        round: 0,
        goal: '',
        thought: '',
        action: '',
        message: '',
        startedAt: 0,
        elapsedMs: 0,
        updatedAt: this.now(),
      }
      this.lastWriteAt = 0
      this.lastStopKey = ''
      this.lastStop = null
      this.finished = false
      this._writeState(true)
      const payload = encode({
        dataDir: this.paths.dir,
        stateFile: this.paths.state,
        stopFile: this.paths.stop,
        closeFile: this.paths.close,
        resolutionFile: this.paths.resolution,
        pidFile: this.paths.pid,
        readyFile: this.paths.ready,
        parentPid: process.pid,
        escStops: this.escStops,
      })
      const spawned = this.spawnImpl(
        powershellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath, '-Payload', payload],
        { stdio: 'ignore', windowsHide: true },
      )
      child = spawned
      if (!child) throw Error('helper spawn returned no process')
      this.child = child
      const onGone = () => {
        // Spawn failure or an unexpected helper exit: forget the dead helper so
        // later finish/stop calls do not leave timers or IPC files behind.
        if (this.child !== child) return
        this.child = null
        this.started = false
        if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
        if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null }
        if (this.paths && activeHelpers.get(this.paths.dir) === this) activeHelpers.delete(this.paths.dir)
        this._cleanupFiles()
      }
      child?.on?.('error', onGone)
      child?.on?.('exit', onGone)
      try { child?.unref?.() } catch {}
      this.started = true
      activeHelpers.set(this.paths.dir, this)
      this.pollTimer = setInterval(() => {
        try { this.pollStop() } catch {}
      }, this.pollMs)
      this.pollTimer.unref?.()
      return true
    } catch {
      try { child?.kill?.() } catch {}
      this.child = null
      this.started = false
      if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
      if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null }
      if (this.paths && activeHelpers.get(this.paths.dir) === this) activeHelpers.delete(this.paths.dir)
      this._cleanupFiles()
      return false
    }
  }
}
