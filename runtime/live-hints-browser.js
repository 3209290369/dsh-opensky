// Browser DOM hints for LiveRunner: compact page summary for the model.
export const liveHintBrowserMethods = {
  // Optional Browser DOM lane hint. Only returns text when the foreground
  // window is a Chromium page matching a target on an already-running local
  // debugging port (DSH_OPENSKY_CDP_URL / config browser.cdpUrl). Never opens
  // tabs or switches windows; no port/page match → empty string and the normal
  // UIA + screenshot lane is used unchanged.
  formatBrowserHint(page, maxChars = 1200) {
    if (!page || !Array.isArray(page.elements)) return ''
    const seen = new Set()
    const refs = []
    for (const el of page.elements) {
      const ref = String(el?.ref || '').trim()
      const name = String(el?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
      if (!ref || !name) continue
      if (seen.has(ref)) continue
      seen.add(ref)
      const role = String(el.role || '').toLowerCase() || 'element'
      const sensitive = el.sensitive === true || role === 'password'
      const tag = sensitive
        ? '[密码框·禁止自动输入]'
        : role === 'textbox' || role === 'searchbox' || role === 'combobox'
          ? '[输入框]' + (el.focused ? '·已聚焦' : '')
          : (el.focused ? '·已聚焦' : '')
      refs.push(`${ref}:${role} "${name}"${tag}`)
      if (refs.length >= 24) break
    }
    let text = String(page.text || '').replace(/\s+/g, ' ').trim().slice(0, 420)
    const url = String(page.url || '').slice(0, 180)
    const title = String(page.title || '').slice(0, 80)
    let out = `Browser DOM (CDP, DOM-first — prefer browser_ref or click-by-text over pixels for this page): title="${title}"; url=${url}`
    if (refs.length) out += `; interactive: ${refs.join('; ')}`
    if (text) out += `; page text: ${text}`
    if (out.length > maxChars) out = out.slice(0, maxChars - 1) + '…'
    return out
  },

  async browserHint(obsId = null, fgArg = null) {
    if (!this.browser || this.browser.enabled === false) return ''
    try {
      if (typeof this.browser.observe !== 'function') return ''
      const fg = fgArg || (typeof this.driver?.foreground === 'function' ? await this.driver.foreground() : null)
      if (!fg) return ''
      // The DOM snapshot is always re-read fresh; the attachment itself may be
      // reused when it is still the visible page of the same foreground window,
      // skipping a redundant /json/list round-trip on every live snapshot.
      const page = await this.browser.observe(fg, { fresh: true, freshAttach: false, observationId: obsId || null })
      if (!page) return ''
      return this.formatBrowserHint(page, 1200)
    } catch {
      return ''
    }
  },
}
