// BrowserCDP session lifecycle: page listing and foreground page attachment.
import { browserTitleHint, matchPageTarget } from './cdp-core.js'
import { CDPConnection } from './cdp-websocket.js'
import { cdpSessionPageMethods } from './cdp-session-pages.js'
import { reuseAttachedForeground } from './cdp-session-reuse.js'

export const cdpSessionAttachMethods = {
  ...cdpSessionPageMethods,

  // Attach to the page target matching the foreground browser window. Returns
  // null (and remembers a short negative cache) when CDP is unavailable or the
  // foreground window is not a Chromium page we can match safely.
  async attachForForeground(fg, { fresh = false, preferReuse = false } = {}) {
    if (!this.enabled || this.closed) return null
    if (!fg || !browserTitleHint(fg.title)) return null
    if (this.conn?.closed) this.closeConnection()
    if (this.conn && this.attached && (!fresh || preferReuse)) {
      const reused = await reuseAttachedForeground(this, fg)
      if (reused) return reused
    }
    if (!this.conn && this.now() < this.unavailableUntil) return null
    const key = `${fg.hwnd ?? ''}|${fg.title ?? ''}|${Array.isArray(fg.rect) ? fg.rect.join(',') : ''}`
    if (this.connecting) {
      // A concurrent attach for the same foreground can share the in-flight
      // work. A different window must never receive the first window's result.
      if (this.connectingKey === key) return this.connecting
      try { await this.connecting } catch {}
      if (this.closed) return null
      return this.attachForForeground(fg, { fresh })
    }
    const task = (async () => {
      let pages
      try {
        const staleAttach = this.attached && this.attached.fgTitle !== fg.title
        pages = await this.listPages({ fresh: fresh || preferReuse || !!staleAttach })
      } catch (e) {
        this.unavailableUntil = this.now() + 5000
        this.lastUnavailable = e?.message || String(e)
        return null
      }
      if (this.closed) return null
      let candidates = []
      const seen = new Set()
      for (const p of pages) {
        const m = matchPageTarget([p], fg.title)
        if (m && !seen.has(m.id)) { seen.add(m.id); candidates.push(m) }
      }
      if (!candidates.length) {
        this.unavailableUntil = this.now() + 1500
        this.lastUnavailable = 'no page target matches the foreground window title'
        return null
      }
      candidates.sort((a, b) => String(b.title).length - String(a.title).length)
      for (const target of candidates) {
        if (this.closed) return null
        try {
          if (this.conn && (this.attached?.id !== target.id || this.attached?.wsUrl !== target.webSocketDebuggerUrl)) {
            this.closeConnection()
          }
          if (!this.conn) {
            const socket = await this.openSocket(target.webSocketDebuggerUrl, 1800)
            if (this.closed) {
              try { socket.close?.() } catch {}
              return null
            }
            this.conn = new CDPConnection(socket)
          }
          // Always confirm this target is the visible foreground page. A
          // single title-substring match can still be a background tab; and
          // several tabs/windows can share a title (e.g. two 豆包 tabs in one
          // Chrome window). If it cannot be disambiguated, fail closed instead
          // of attaching to an arbitrary or hidden tab.
          let geo = null
          try {
            geo = await this.rawEvaluate('({ sx: window.screenX, sy: window.screenY, ow: window.outerWidth, oh: window.outerHeight, ix: window.screenLeft, iy: window.screenTop, vis: document.visibilityState })')
          } catch {}
          if (!geo || typeof geo !== 'object' || geo.vis === 'hidden' || geo.vis === 'prerender') { this.closeConnection(); continue }
          if (candidates.length > 1) {
            // A visible tab alone is not enough to tell two same-title browser
            // windows apart: without the foreground window geometry we cannot
            // know which one the user is looking at, so stay unattached
            // instead of acting on the first arbitrary tab.
            if (!Array.isArray(fg.rect)) { this.closeConnection(); continue }
            if (!(geo.ow > 80 && geo.oh > 80)) { this.closeConnection(); continue }
            const sx = fg.rect[2] / geo.ow
            const sy = fg.rect[3] / geo.oh
            const dx = Math.abs((geo.sx ?? geo.ix ?? 0) * sx - fg.rect[0])
            const dy = Math.abs((geo.sy ?? geo.iy ?? 0) * sy - fg.rect[1])
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx > 120 || dy > 120) {
              // Drop this rejected socket AND any previous attachment: leaving
              // the old conn/attached alive would let the next non-fresh call
              // reuse a target that this fresh disambiguation just rejected.
              this.closeConnection()
              continue // wrong browser window/tab; try the next same-title target
            }
          }
          if (this.closed) {
            this.closeConnection()
            return null
          }
          this.attached = {
            id: target.id, title: target.title, pageTitle: target.title, url: target.url,
            wsUrl: target.webSocketDebuggerUrl, hwnd: fg.hwnd, pid: fg.pid ?? null,
            fgTitle: fg.title, fg, at: this.now(),
          }
          this.unavailableUntil = 0
          this.lastUnavailable = ''
          this.diag({ type: 'cdp-attach', title: target.title, url: target.url })
          return this.attached
        } catch (e) {
          this.closeConnection()
          this.lastUnavailable = e?.message || String(e)
        }
      }
      this.unavailableUntil = this.now() + 3000
      return null
    })()
    this.connecting = task
    this.connectingKey = key
    const clear = () => {
      if (this.connecting === task) {
        this.connecting = null
        this.connectingKey = ''
      }
    }
    task.then(clear, clear)
    return task
  },
}
