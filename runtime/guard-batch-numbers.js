// Guard numbered-overlay state: show numbers and resolve a chosen badge.
import { NUMBERS_TTL } from './guard-helpers.js'

export const guardBatchNumberMethods = {
  async showNumbers() {
    const obs = await this.map({ fresh: true })
    const items = obs.items.slice(0, 48)
    // The overlay badges and the "click N" command use number 1..N; overwrite
    // the ids on the live observation copies too so a later desktop click by
    // id resolves to the same control the badge/list showed.
    const numbered = items.map((it, i) => ({ ...it, id: i + 1, number: i + 1 }))
    obs.items = numbered
    this.numbers = { at: this.now(), window: obs.window, obsId: obs.id, items: numbered }
    return numbered
  },

  numberStep(n) {
    if (!this.numbers || this.now() - this.numbers.at > NUMBERS_TTL) {
      this.numbers = null
      throw Error('The numbers expired. Say "show numbers" again.')
    }
    if (this.numbers.obsId && (!this.observation || this.observation.id !== this.numbers.obsId)) {
      this.numbers = null
      throw Error('The screen changed. Say "show numbers" again.')
    }
    const rawNum = n
    const num = typeof rawNum === 'number'
      ? rawNum
      : (typeof rawNum === 'string' && /^[1-9]\d*$/.test(rawNum.trim()) ? Number(rawNum) : NaN)
    if (!Number.isInteger(num) || num < 1) throw Error('No control has that number.')
    const item = this.numbers.items.find((it) => it.number === num)
    if (!item) throw Error('No control has that number.')
    return { action: 'click', x: item.x, y: item.y, effect: 'none', number: num, item }
  },
}
