// WindowsDriver openVerified: foreground verification for launched, resumed and calculator windows.
import { setTimeout as delay } from 'node:timers/promises'
const POLL_MS = 40

export const driverVerifyMethods = {
  async openVerified(name, prev, check, wait = delay) {
    const calculator = name === 'calculator'
    let resume = name === 'resume notepad'
    // Ctrl+N can create a different top-level editor than the one launched.
    // Remember the window actually being left; resume rechecks class, exe and PID.
    const leavingEditor = calculator && prev?.pid > 0 && prev.hwnd && !prev.secureDesktop &&
      /^notepad$/i.test(prev.process) && /^notepad[.]exe$/i.test(prev.exe)
    const saved = resume && this.lastEditor
    const existing = new Set((await this.call('appwindows', { calculator })).handles.map(String))
    check?.()
    if (resume && (saved ? !existing.has(saved.hwnd) : existing.size > 1)) throw Error('Previous Notepad window not identified. Ask the user to select it.')
    const fallback = resume && !saved && existing.size === 0
    if (fallback) resume = false
    if (!resume && !(calculator && existing.size === 1)) await this.openProgram(fallback ? 'notepad' : name)
    const start = performance.now()
    let attempted = false
    while (performance.now() - start < 3000) {
      check?.()
      const state = await this.call('appwindows', { calculator, includeForeground: true })
      check?.()
      const handles = state.handles.map(String)
      const fg = state.foreground
      if (fg?.secureDesktop) throw Error('Cannot activate an app on a protected desktop.')
      const fresh = handles.filter(h => !existing.has(h))
      const target = resume ? (saved?.hwnd || [...existing][0]) : fresh.length === 1 ? fresh[0] : handles.length === 1 ? handles[0] : null
      const elapsed = performance.now() - start
      const active = String(fg?.hwnd)
      if (handles.includes(active) && (resume ? active === target && (!saved || saved.pid === fg.pid) : calculator || fresh.includes(active) || (!fresh.length && elapsed >= 600))) {
        if (leavingEditor) this.lastEditor = { hwnd: String(prev.hwnd), pid: prev.pid }
        if (!calculator && !resume && existing.has(active)) {
          if (existing.size > 1 && String(prev?.hwnd) === active && prev.title === fg.title) {
            throw Error('Multiple Notepad windows; the original window is still active. Verify the document; do not relaunch or type.')
          }
          this.lastEditor = { hwnd: active, pid: fg.pid }
          return { ...fg, existingEditor: true }
        }
        if (!calculator) this.lastEditor = { hwnd: active, pid: fg.pid }
        return fallback ? { ...fg, fallbackLaunch: true } : fg
      }
      if (target && handles.includes(target) && !attempted && elapsed >= (resume || calculator ? 0 : fresh.length ? 180 : 900) && prev?.hwnd && String(fg?.hwnd) === String(prev.hwnd)) {
        const info = await this.window({ hwnd: target })
        if (!info.pid || (saved && saved.pid !== info.pid)) break
        check?.()
        attempted = true
        if (!prev.pid || prev.pid !== fg.pid) break
        const status = await this.call('focusapp', {
          hwnd: target, pid: info.pid, calculator, source: active, sourcePid: fg.pid,
        })
        if (status === 'changed' || status === 'lost') throw Error('StaleObservation: window changed before activation. Check the foreground before continuing.')
        // Verify successful activation immediately instead of waiting a polling interval.
        if (status === 'activated') continue
      }
      await wait(POLL_MS)
    }
    throw Error('Foreground not verified. Ask the user to select the app; do not retry or use Alt+Tab.')
  },
}
