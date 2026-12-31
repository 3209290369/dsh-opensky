// Engine command context probes: current foreground app and focused field.
export const engineCommandContextMethods = {
  async currentApp() {
    try {
      if (typeof this.driver?.foreground === 'function') {
        const fg = await this.driver.foreground()
        if (fg && typeof fg === 'object' && (fg.exe || fg.exePath || fg.process || fg.id || fg.title)) return fg
      }
    } catch {}
    try {
      const app = this.guard?.observation?.app
      if (app && typeof app === 'object') return app
    } catch {}
    return null
  },

  async currentFocusField() {
    try {
      if (typeof this.driver?.focus === 'function') {
        const f = await this.driver.focus()
        if (!f || typeof f !== 'object') return null
        return f.field && typeof f.field === 'object' ? f.field : f
      }
    } catch {}
    return null
  },
}
