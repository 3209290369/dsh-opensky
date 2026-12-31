// BrowserCDP session page listing and diagnostic logging.
export const cdpSessionPageMethods = {
  diag(entry) {
    if (typeof this.log === 'function') { try { this.log(entry) } catch {} }
  },

  async listPages({ fresh = false, timeoutMs = 700 } = {}) {
    if (!fresh && this.now() - this.pagesAt < 900) return this.pages
    if (typeof this.fetchImpl !== 'function') throw Error('fetch is unavailable')
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await this.fetchImpl(this.endpoint + '/json/list', { signal: ctrl.signal })
      if (!res?.ok) throw Error(`CDP /json/list HTTP ${res?.status ?? 'error'}`)
      const data = await res.json()
      this.pages = (Array.isArray(data) ? data : []).filter((t) =>
        t && t.type === 'page' && t.webSocketDebuggerUrl && t.id && t.title)
      this.pagesAt = this.now()
      return this.pages
    } finally {
      clearTimeout(timer)
    }
  },
}
