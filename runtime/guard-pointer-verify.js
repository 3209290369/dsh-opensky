// Guard observation freshness and foreground-window verification for pointer actions.
import { sameSurface } from './observation.js'
import { sameRect, staleObsError } from './guard-helpers.js'

export const guardPointerVerifyMethods = {
  async verifyObservation(obs = this.observation, { id = null, check = () => {}, allowTitleChange = false, step = null, ttlMs = null } = {}) {
    const stale = (reason) => staleObsError(reason)
    // Numbered controls ("show numbers" → "click N") are promised for
    // NUMBERS_TTL; callers may pass that budget explicitly so the shorter
    // default observation TTL does not cut the numbered map short.
    const ttl = Number.isFinite(ttlMs) && ttlMs > this.obsTtl ? ttlMs : this.obsTtl
    check()
    if (!obs) throw stale('no active observation')
    if (id && obs.id !== id) throw stale(`observation ${id} does not match the current observation ${obs.id}`)
    if (this.observation && obs.id !== this.observation.id) throw stale(`observation ${obs.id} has been replaced by ${this.observation.id}`)
    if (obs.screen && !sameSurface(obs.screen, this.view())) throw stale('the captured screen area changed')
    const at = Number(obs.at)
    if (!Number.isFinite(at)) throw stale('observation timestamp is invalid')
    const now = this.now()
    const age = now - at
    if (age < 0 || age > ttl) throw stale(`observation expired (${Math.round(age)} ms > ${ttl} ms TTL)`)
    // Fail closed when the observation itself lacks identity fields: a legacy
    // or partial foreground response must not silently disable process/class/
    // bounds/DPI verification for every later input step.
    if (obs.pid == null || !Number.isFinite(Number(obs.pid)) || Number(obs.pid) <= 0) {
      throw stale('observation has no valid process identity (pid)')
    }
    if (typeof obs.process !== 'string' || !obs.process.trim()) {
      throw stale('observation has no valid window class')
    }
    if (
      !Array.isArray(obs.rect) || obs.rect.length !== 4 ||
      !obs.rect.every((v) => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v)))
    ) {
      throw stale('observation has no valid window bounds')
    }
    if (obs.dpi == null || !Number.isFinite(Number(obs.dpi)) || Number(obs.dpi) <= 0) {
      throw stale('observation has no valid DPI')
    }
    let fg
    try { fg = await this.driver.foreground() } catch { throw stale('the foreground window could not be verified') }
    check()
    if (this.now() - at > ttl) throw stale('observation expired during foreground verification')
    if (obs.screen && !sameSurface(obs.screen, this.view())) throw stale('the captured screen area changed')
    if (fg?.hwnd == null || String(fg.hwnd) !== String(obs.window)) {
      throw stale(`foreground window changed (${obs.window} -> ${fg?.hwnd ?? 'none'})`)
    }
    if (obs.pid != null) {
      if (fg?.pid == null) throw stale('window process identity could not be verified')
      if (Number(fg.pid) !== Number(obs.pid)) {
        throw stale(`foreground process changed (${obs.pid} -> ${fg.pid})`)
      }
    }
    // The window title often changes as a side effect of our own earlier step
    // (e.g. typing adds "*" in editors). Once a batch has already mutated the
    // UI, same-window keyboard follow-ups must not fail because of that.
    if (!allowTitleChange && obs.title !== (fg?.title ?? '')) {
      throw stale(`window title changed ("${String(obs.title).slice(0, 60)}" -> "${String(fg?.title ?? '').slice(0, 60)}")`)
    }
    if (obs.process) {
      if (!fg?.process) throw stale('window class could not be verified')
      if (obs.process !== fg.process) {
        throw stale(`window class changed (${obs.process} -> ${fg.process})`)
      }
    }
    if (Array.isArray(obs.rect)) {
      if (!Array.isArray(fg?.rect)) throw stale('window bounds could not be verified')
      if (!sameRect(obs.rect, fg.rect)) {
        throw stale(`window bounds changed (${obs.rect.join(',')} -> ${fg.rect.join(',')})`)
      }
    }
    if (obs.dpi != null) {
      if (fg?.dpi == null) throw stale('window DPI could not be verified')
      if (Number(obs.dpi) !== Number(fg.dpi)) {
        throw stale(`window DPI changed (${obs.dpi} -> ${fg.dpi})`)
      }
    }
    if (step) await this.assertPointerWithinObservation(step, obs)
    return { ok: true, fg }
  },
}
