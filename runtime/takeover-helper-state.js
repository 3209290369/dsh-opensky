// TakeoverHelper state persistence and process lifecycle methods.
// Installed on TakeoverHelper.prototype by takeover.js (non-enumerable).
import { rmSync, writeFileSync } from 'node:fs'
import { activeHelpers, writeJsonAtomic } from './takeover-ipc.js'

export const takeoverHelperStateMethods = {
  _cleanupFiles() {
    if (!this.paths) return
    for (const f of [this.paths.state, this.paths.stop, this.paths.close, this.paths.resolution, this.paths.pid, this.paths.ready]) {
      try { rmSync(f, { force: true }) } catch {}
    }
  },

  _writeState(force = true) {
    if (!this.paths) return
    const t = this.now()
    if (!force && t - this.lastWriteAt < 30) return
    this.lastWriteAt = t
    this.state.updatedAt = t
    try { writeJsonAtomic(this.paths.state, this.state) } catch {}
  },

  begin(goal) {
    const t = this.now()
    this.startedAt = t
    this.update({
      active: true,
      phase: 'thinking',
      round: 0,
      goal: String(goal ?? '').slice(0, 500),
      thought: '',
      action: '正在观察屏幕…',
      message: '',
      startedAt: t,
      elapsedMs: 0,
    }, true)
  },

  update(patch = {}, force = false) {
    if (!this.paths || !this.started) return
    if (patch.phase && patch.phase !== this.state.phase) force = true
    Object.assign(this.state, patch)
    if (this.state.active && this.state.startedAt) {
      this.state.elapsedMs = Math.max(0, this.now() - this.state.startedAt)
    }
    this._writeState(force)
  },

  // Show the final HUD state for holdMs, then close the helper process.
  // Non-blocking: callers can return the tool result immediately.
  finishAndStop({ phase = 'done', message = '', action = '', elapsedMs, holdMs = 1200 } = {}) {
    if (!this.started || this.finished) return
    this.finished = true
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
    const patch = {
      active: false,
      phase,
      ...(message ? { message: String(message).slice(0, 300) } : {}),
      ...(action ? { action: String(action).slice(0, 200) } : {}),
    }
    if (Number.isFinite(elapsedMs)) patch.elapsedMs = Math.max(0, elapsedMs)
    this.update(patch, true)
    const wait = Math.max(0, Number(holdMs) || 0)
    if (wait <= 0) { this.stop(); return }
    this.finishTimer = setTimeout(() => { this.stop() }, wait)
    this.finishTimer.unref?.()
  },

  // Kill the helper process and remove its IPC files right now.
  stop() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null }
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null }
    if (this.paths && activeHelpers.get(this.paths.dir) === this) activeHelpers.delete(this.paths.dir)
    if (!this.started) { this._cleanupFiles(); return }
    this.started = false
    try {
      if (this.paths) writeFileSync(this.paths.close, String(this.now()), 'utf8')
    } catch {}
    try { this.child?.kill?.() } catch {}
    this.child = null
    this._cleanupFiles()
  }
}