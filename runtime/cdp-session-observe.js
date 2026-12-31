// BrowserCDP observation cache: DOM snapshot storage, lookup, invalidation and close.
import { normalizeDomShortcutCandidates } from './cdp-keys.js'
import { OBSERVE_JS } from './cdp-dom-scripts.js'

// A reused attachment is only accepted after the fresh DOM scan confirms the
// page is still the same visible document in the same foreground window.
function reusedObservationMatches(att, page) {
  if (!att || !page || page.ok !== true) return false
  if (page.visibility !== 'visible') return false
  if (typeof page.title !== 'string' || page.title !== String(att.pageTitle || att.title || '')) return false
  if (att.url && (typeof page.url !== 'string' || page.url !== String(att.url))) return false
  return true
}

export const cdpSessionObserveMethods = {
  invalidate() {
    this.obsEpoch = (this.obsEpoch || 0) + 1
    this.obs = null
  },

  bindScreenObservation(obsId, obsToken = null) {
    if (!this.obs) return false
    if (obsToken && this.obs.id !== obsToken) return false
    this.obs.screenObsId = obsId || null
    this.obs.screenObsAt = obsId ? this.now() : null
    return true
  },

  async observe(fg, { fresh = true, observationId = null, freshAttach = null } = {}) {
    // A fresh observation request supersedes the previous DOM snapshot
    // immediately. If attach/scan fails midway, old refs must not survive and
    // be silently reused by ensureObserved()/findRefByText() on this new screen.
    if (fresh) this.obs = null
    const epoch = this.obsEpoch || 0
    const deferredCheck = freshAttach === false
    let att = null
    let tentative = false
    if (deferredCheck && this.enabled && !this.closed && this.conn && !this.conn.closed && this.attached &&
        String(this.attached.hwnd) === String(fg?.hwnd) && this.attached.fgTitle === fg?.title) {
      // Same foreground window and title: read the DOM directly and verify
      // visibility/title/url from that same result instead of paying a
      // separate visibility round-trip first. Any mismatch closes the
      // connection and falls back to the full fresh attach below.
      att = this.attached
      tentative = true
    } else {
      att = await this.attachForForeground(fg, {
        fresh,
        ...(deferredCheck ? { preferReuse: true } : {}),
      })
    }
    if (!att) return null
    if ((this.obsEpoch || 0) !== epoch) return null
    if (!fresh && this.obs && this.now() - this.obs.at < this.obsTtl && this.obs.targetId === att.id &&
        (!observationId || this.obs.screenObsId === observationId)) {
      return { ...this.obs.page, obsId: this.obs.id }
    }
    const scanPage = async () => {
      this.obsSeq += 1
      const seq = `${this.obsSeq}_`
      const prefix = `b${seq}`
      try {
        const page = await this.rawEvaluate(OBSERVE_JS(prefix, this.maxElements), { timeoutMs: 2800 })
        return { prefix, page }
      } catch (e) {
        return { prefix, error: e }
      }
    }
    let result = await scanPage()
    if ((this.obsEpoch || 0) !== epoch) return null
    if (tentative && !(result.page && reusedObservationMatches(att, result.page))) {
      this.obs = null
      this.closeConnection()
      att = await this.attachForForeground(fg, { fresh: true })
      if (!att) return null
      result = await scanPage()
      if ((this.obsEpoch || 0) !== epoch) return null
    }
    if (result.error) {
      this.diag({ type: 'cdp-observe-error', error: result.error?.message || String(result.error) })
      this.closeConnection()
      this.unavailableUntil = this.now() + 2000
      return null
    }
    const { prefix, page } = result
    if (!page || !page.ok) return null
    const refs = new Map()
    for (const el of page.elements || []) refs.set(el.ref, el)
    this.obs = {
      id: `cdp_${this.obsSeq}_${Math.floor(this.now())}`,
      at: this.now(),
      prefix,
      targetId: att.id,
      url: page.url || att.url,
      title: page.title || att.title,
      page,
      refs,
      fgTitle: fg.title,
      screenObsId: observationId || null,
      screenObsAt: observationId ? this.now() : null,
    }
    this.diag({
      type: 'cdp-observe', title: page.title, url: page.url,
      elements: (page.elements || []).length, textLen: (page.text || '').length,
    })
    return { ...page, obsId: this.obs.id }
  },

  // Current saved DOM observation; optionally refresh it by observing first.
  current(fg) {
    if (!this.obs) return null
    if (this.now() - this.obs.at > this.obsTtl) { this.obs = null; return null }
    if (fg && this.attached) {
      if (fg.hwnd != null && this.attached.hwnd != null && String(fg.hwnd) !== String(this.attached.hwnd)) return null
      if (fg.title !== this.attached.fgTitle) return null
    }
    return this.obs
  },

  // Bounded shortcut hints discovered in the latest DOM observation (no new
  // CDP evaluate; returns [] when no matching observation exists).
  shortcutCandidates(fg = null) {
    const obs = this.current(fg)
    if (!obs || !obs.page) return []
    return normalizeDomShortcutCandidates(obs.page.shortcuts || [])
  },

  async ensureObserved(fg) {
    let obs = this.current(fg)
    if (!obs) await this.observe(fg, { fresh: true })
    return this.current(fg)
  },

  close() {
    this.closed = true
    this.closeConnection()
  }
}
