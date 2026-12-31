// Shortcut hints for LiveRunner: static card lookup, DOM candidates and bounded dynamic scan.
export const liveHintShortcutMethods = {
  shortcutCardFor(app) {
    try { return this.shortcutCache?.get(app)?.text || '' } catch { return '' }
  },

  // DOM shortcut hints from an existing CDP observation (no fresh evaluate).
  domShortcutCandidates(app) {
    try {
      if (!this.browser || this.browser.enabled === false) return []
      if (typeof this.browser.shortcutCandidates !== 'function') return []
      const fg = app && (app.hwnd != null || app.title) ? { hwnd: app.hwnd, title: app.title } : null
      const list = this.browser.shortcutCandidates(fg)
      return Array.isArray(list) ? list : []
    } catch { return [] }
  },

  // Kick off the bounded UIA + MSAA menu/ribbon shortcut scan in the background.
  // It merges into the app's temporary cache card and is picked up by later
  // rounds; failures are logged and silently fall back to the static card.
  scheduleShortcutScan(app, signal = null) {
    if (process.env.DSH_OPENSKY_DYNAMIC_SHORTCUTS === '0') return
    try {
      if (!app || typeof this.driver?.shortcuts !== 'function' || !this.shortcutCache?.beginDynamicScan) return
      const req = this.shortcutCache.beginDynamicScan(app)
      if (!req) return
      const domCandidates = typeof this.domShortcutCandidates === 'function' ? this.domShortcutCandidates(app) : []
      this.diag({ type: 'shortcut-scan-start', appKey: req.key, dom: domCandidates.length })
      Promise.resolve()
        .then(() => {
          if (signal?.aborted) {
            try { this.shortcutCache.endDynamicScan?.(req.key, { failed: false, epoch: req.epoch }) } catch {}
            return null
          }
          return this.driver.shortcuts({
            maxNodes: 600, maxItems: 160, maxMs: 1500,
            ...(app?.hwnd ? { hwnd: app.hwnd } : {}),
          })
        })
        .then((out) => {
          if (!out) {
            // A driver/RPC can return null without throwing. Always release the
            // reservation so this app can be scanned again on a later round.
            try { this.shortcutCache.endDynamicScan?.(req.key, { failed: false, epoch: req.epoch }) } catch {}
            return
          }
          if (signal?.aborted) {
            try { this.shortcutCache.endDynamicScan?.(req.key, { failed: false, epoch: req.epoch }) } catch {}
            return
          }
          if (out.stale) {
            // The foreground window changed before/during the scan, so these
            // accelerators may belong to another app. Drop them and allow a
            // later round to scan the requested app cleanly (no failure cooldown).
            try { this.shortcutCache.endDynamicScan?.(req.key, { failed: false, epoch: req.epoch }) } catch {}
            this.diag({ type: 'shortcut-scan-stale', appKey: req.key })
            return
          }
          try {
            const candidates = [...(Array.isArray(out?.shortcuts) ? out.shortcuts : []), ...domCandidates]
            const entry = this.shortcutCache.mergeDynamic(app, candidates, req)
            this.diag({
              type: 'shortcut-scan-done', appKey: req.key,
              dynamic: Array.isArray(entry?.dynamic) ? entry.dynamic.length : 0,
              scanned: out?.scanned ?? 0, expanded: out?.expanded ?? 0,
              ms: out?.ms ?? 0, truncated: out?.truncated === true,
              msaa: out?.msaa ?? 0, dom: domCandidates.length,
              sources: out?.sources || [],
            })
          } catch (err) {
            try { this.shortcutCache.endDynamicScan?.(req.key, { failed: true, epoch: req.epoch }) } catch {}
            this.diag({ type: 'shortcut-scan-error', appKey: req.key, error: String(err?.message || err).slice(0, 160) })
          }
        }, (err) => {
          const aborted = signal?.aborted || /cancel|abort/i.test(String(err?.message || err))
          try { this.shortcutCache.endDynamicScan?.(req.key, { failed: !aborted, epoch: req.epoch }) } catch {}
          this.diag({ type: 'shortcut-scan-error', appKey: req.key, error: String(err?.message || err).slice(0, 160) })
        })
        .catch((err) => {
          try { this.diag({ type: 'shortcut-scan-error', appKey: req.key, error: String(err?.message || err).slice(0, 160) }) } catch {}
        })
    } catch {}
  }
}
