// TakeoverHelper stop-file polling and resolution waiting methods.
// Installed on TakeoverHelper.prototype by takeover.js (non-enumerable).
import { rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { DEFAULT_MESSAGE_WAIT_MS, readJson } from './takeover-ipc.js'

export const takeoverHelperPollMethods = {
  onStop(callback) {
    if (typeof callback === 'function') this.stopHandlers.push(callback)
    return () => {
      this.stopHandlers = this.stopHandlers.filter((fn) => fn !== callback)
    }
  },

  // Read/parse the stop file without needing any win-host RPC.
  pollStop() {
    if (!this.paths) return null
    const doc = readJson(this.paths.stop)
    if (!doc || typeof doc !== 'object') return null
    const key = `${doc.at ?? ''}|${doc.source ?? ''}|${doc.reason ?? ''}`
    if (!key || key === this.lastStopKey) return null
    this.lastStopKey = key
    this.lastStop = {
      reason: String(doc.reason || 'Paused · You took control'),
      source: String(doc.source || 'unknown'),
      takeover: doc.takeover === true,
      at: Number(doc.at) || this.now(),
    }
    for (const cb of [...this.stopHandlers]) {
      try { cb(this.lastStop) } catch {}
    }
    return this.lastStop
  },

  wasTakeoverStop() {
    return this.lastStop?.takeover === true
  },

  readResolution() {
    if (!this.paths) return null
    const doc = readJson(this.paths.resolution)
    if (!doc || typeof doc !== 'object') return null
    // Consume once: a resolution belongs to exactly one takeover wait. Without
    // this, a second wait on the same helper would immediately re-read the old
    // action even though the user already answered.
    try { rmSync(this.paths.resolution, { force: true }) } catch {}
    return {
      action: String(doc.action || ''),
      text: String(doc.text || ''),
      source: String(doc.source || ''),
      at: Number(doc.at) || 0,
    }
  },

  async waitForResolution(timeoutMs = DEFAULT_MESSAGE_WAIT_MS, signal = null) {
    const ms = Number(timeoutMs)
    if (!this.paths || !Number.isFinite(ms) || ms <= 0) return null
    const deadline = this.now() + ms
    for (;;) {
      if (signal?.aborted) return null
      const res = this.readResolution()
      if (res && res.action) return res
      if (this.now() >= deadline) return null
      await delay(Math.min(80, Math.max(20, deadline - this.now())))
    }
  }
}