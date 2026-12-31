// Guard batch no-change streak state: short-window per-signature counts and global streak.
import { REFLECT_WINDOW_MS } from './guard-helpers.js'

export const guardBatchStreakMethods = {
  noteProgress(sig = '') {
    if (sig) this.attempts.delete(sig)
    this.reflection = { noChangeStreak: 0, lastNoChangeAt: 0 }
  },

  recordNoChange(sig) {
    const now = this.now()
    if (this.reflection.lastNoChangeAt && now - this.reflection.lastNoChangeAt > REFLECT_WINDOW_MS) {
      this.reflection.noChangeStreak = 0
    }
    const prior = this.attempts.get(sig)
    const sameCount = (prior && now - prior.at < REFLECT_WINDOW_MS ? prior.count : 0) + 1
    this.attempts.set(sig, { count: sameCount, at: now })
    this.reflection.noChangeStreak = (this.reflection.noChangeStreak || 0) + 1
    this.reflection.lastNoChangeAt = now
    return { sameCount, streak: this.reflection.noChangeStreak }
  },
}