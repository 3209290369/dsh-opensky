// User takeover detection for LiveRunner: activity baseline and idle comparison.
export const liveHintTakeoverMethods = {
  async takeBaseline() {
    try {
      const act = await this.driver.activity()
      this.baseline = { at: performance.now(), idle: typeof act?.idle === 'number' ? act.idle : null }
    } catch {
      this.baseline = null
    }
  },

  async tookOver() {
    const baseline = this.baseline
    if (this.busy || baseline?.idle == null) return false
    let act
    try { act = await this.driver.activity() } catch { return false }
    if (this.busy || this.baseline !== baseline || typeof act?.idle !== 'number') return false
    // Idle time that is smaller than the time since our baseline means somebody
    // else sent mouse/keyboard input after our own last action.
    return act.idle + 220 < performance.now() - baseline.at
  },
}
