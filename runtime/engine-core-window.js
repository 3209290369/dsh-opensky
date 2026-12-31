// Window target verification: stale/lost/foreground checks with WINDOW_TARGET_STALE errors.
export const engineWindowMethods = {
  windowTargetError(message) {
    const err = Error(message)
    err.code = 'WINDOW_TARGET_STALE'
    return err
  },
  async verifyWindowTarget(step, { check = () => this.check(), requireForeground = true } = {}) {
    const spec = step?.window
    if (!spec || typeof spec !== 'object') return null
    check()
    const label = [
      spec.hwnd ? `hwnd ${spec.hwnd}` : '',
      spec.pid ? `pid ${spec.pid}` : '',
      spec.title ? `title "${String(spec.title).slice(0, 60)}"` : '',
    ].filter(Boolean).join(', ') || '(unspecified)'
    let info = null
    if (typeof this.driver?.window === 'function') {
      try { info = await this.driver.window(spec) } catch (e) {
        throw this.windowTargetError(`WindowTargetLost: target window ${label} could not be queried (${e?.message || e}). Nothing was executed; take a fresh screenshot and retry.`)
      }
    } else {
      // Minimal/fake drivers: compare against the foreground window identity.
      let fg = null
      try { fg = await this.driver.foreground() } catch {}
      if (!fg || fg.hwnd == null) info = { exists: false, reason: 'not-found' }
      else {
        const okH = !spec.hwnd || String(fg.hwnd) === String(spec.hwnd)
        const okP = !spec.pid || Number(fg.pid) === Number(spec.pid)
        const okT = !spec.title || String(fg.title || '').toLowerCase().includes(String(spec.title).toLowerCase())
        info = okH && okP && okT
          ? { ...fg, exists: true, visible: true, foreground: true }
          : { ...fg, exists: false, reason: 'identity-mismatch' }
      }
    }
    if (!info || info.exists === false) {
      const reason = info?.reason ? ` (${info.reason})` : ''
      throw this.windowTargetError(`WindowTargetLost: target window ${label} no longer exists${reason}. Nothing was executed; take a fresh screenshot and check the window.`)
    }
    if (info.visible === false || info.iconic === true) {
      const why = info.iconic === true ? 'is minimized' : 'exists but is not visible (hidden)'
      throw this.windowTargetError(`WindowTargetLost: target window ${label}${info.title ? ` ("${String(info.title).slice(0, 60)}")` : ''} ${why}. Nothing was executed; restore the window and take a fresh screenshot.`)
    }
    if (this.guard?.windowObjects) {
      const prev = this.guard.windowObjects.get(String(info.hwnd ?? spec.hwnd ?? ''))
      if (prev?.pid != null && info.pid != null && Number(prev.pid) !== Number(info.pid)) throw this.windowTargetError(`WindowRefStale: target window ${label} now belongs to pid ${info.pid} (was pid ${prev.pid}); the handle was reused. Nothing was executed; take a fresh screenshot and list windows again.`)
    }
    if (requireForeground && info.foreground !== true) {
      throw this.windowTargetError(`WindowTargetChanged: target window ${label}${info.title ? ` ("${String(info.title).slice(0, 60)}")` : ''} is visible but no longer the foreground window. Nothing was executed; another window took focus — use the fresh screenshot and target the current foreground window.`)
    }
    return info
  },
  async assertWindowForeground(info, { check = () => this.check() } = {}) {
    if (!info?.hwnd) return info
    check()
    let fg = null
    try { fg = await this.driver.foreground() } catch {}
    if (!fg || String(fg.hwnd) !== String(info.hwnd)) {
      const now = fg ? `now ${fg.hwnd ?? 'none'}${fg.title ? ` "${String(fg.title).slice(0, 50)}"` : ''}` : 'foreground unavailable'
      throw this.windowTargetError(`WindowTargetChanged: target window hwnd ${info.hwnd}${info.title ? ` ("${String(info.title).slice(0, 60)}")` : ''} lost foreground right before the action (${now}). Nothing was executed.`)
    }
    return fg
  },
}
