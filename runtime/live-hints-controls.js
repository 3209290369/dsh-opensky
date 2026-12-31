// UIA controls hint for LiveRunner: compact named controls in 0-1000 grid space.
export const liveHintControlMethods = {
  // Compact list of named UI Automation controls in the foreground window,
  // with 0–1000 grid centres. Gives the model precise anchors for named buttons
  // (and targets for click-by-text) so small client-drawn controls are not
  // missed by pixel guessing. Editable fields are tagged 输入框 / 输入框·已聚焦
  // so the model knows it can type straight away without clicking, and icon
  // buttons with only HelpText/AutomationId are still listed by win-host.
  async controlsHint(limit = 30, maxChars = 1100) {
    if (!this.uiaHints) return ''
    try {
      const guard = this.engine?.guard
      const b = guard?.view ? guard.view() : guard?.bounds
      let items = null
      // Prefer the Guard's item cache: it is already in 0–1000 grid space and
      // the same observation is reused by aimPoint() so a following click does
      // not pay a second UIA round-trip (~100 ms).
      if (guard && typeof guard.refreshItems === 'function') {
        const obs = await guard.refreshItems()
        items = obs?.items || []
      } else {
        if (typeof this.driver?.uia !== 'function' || !b) return ''
        const raw = await this.driver.uia({ maxItems: 48 })
        if (!Array.isArray(raw) || !raw.length) return ''
        items = []
        for (const it of raw) {
          const w = Number(it.w) || 0
          const h = Number(it.h) || 0
          if (w < 8 || h < 8 || w * h > b.width * b.height * 0.8) continue
          const cx = (Number(it.x) || 0) + w / 2
          const cy = (Number(it.y) || 0) + h / 2
          if (cx < b.x || cy < b.y || cx > b.x + b.width || cy > b.y + b.height) continue
          items.push({
            name: it.name, role: it.role, focused: it.focused === true,
            ...(it.automationId ? { automationId: String(it.automationId).slice(0, 96) } : {}),
            x: Math.round(((cx - b.x) / b.width) * 1000),
            y: Math.round(((cy - b.y) / b.height) * 1000),
            w: Math.round((w / b.width) * 1000), h: Math.round((h / b.height) * 1000),
          })
        }
      }
      let text = this.formatControls(items, limit, maxChars)
      text = this.withOcrHint(text, items.length, guard)
      return text
    } catch {
      return ''
    }
  },
}
