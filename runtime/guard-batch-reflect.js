// Guard batch reflection: no-change streaks and structured before/after comparison.
import { buildBatchEvidence, classifyBatchChange, compareBatchEvidence } from './guard-batch-evidence.js'
import { guardBatchStreakMethods } from './guard-batch-streak.js'

export const guardBatchReflectMethods = {
  ...guardBatchStreakMethods,

  // Compare before/after batch states and produce a structured reflection.
  async reflectBatch(before, after, steps, { more = false, targetRect = null } = {}) {
    const sig = this.batchSignature(steps)
    const changes = compareBatchEvidence(before, after)
    const { uiaChanged, focusChanged, titleChanged } = changes
    const dialog = this.dialogOf(before, after)
    // Foreground, dialog, UIA, focus and title evidence already decide
    // classification; skip the extra native capture + pixel diff in that case.
    const decided = dialog.appeared || changes.hwndChanged || uiaChanged || focusChanged || titleChanged
    const pixel = decided
      ? { changed: 0, total: 0, ratio: 0, pixelChanged: false, targetChanged: null, targetRect: targetRect || null }
      : await this.diffBatchState(before, targetRect)
    const classification = classifyBatchChange(pixel, changes, dialog)

    let action = 'Continue'
    let pause = false
    let stop = false
    let message = ''
    let sameCount = 0
    let streak = this.reflection.noChangeStreak || 0

    if (classification === 'NoVisibleChange') {
      const counts = this.recordNoChange(sig)
      sameCount = counts.sameCount
      streak = counts.streak
      this.unverified = true
      if (streak >= 3) {
        action = 'PauseForHuman'
        pause = true
        stop = true
        message = 'Paused · No visible progress after 3 consecutive actions. Human help needed.'
      } else if (sameCount >= 2) {
        action = 'SwitchStrategy'
        stop = more
        message = `NoVisibleChange: The same action had no visible effect ${sameCount} times. Re-observe the fresh screenshot and switch strategy (use ocr or exact control names / different keys) — do not repeat it.`
      } else if (more) {
        action = 'ObserveAgain'
        message = 'NoVisibleChange: No visible change yet. Continue with the next action if the target is clear; check the next screenshot before repeating this input.'
      } else {
        action = 'ObserveAgain'
        message = 'NoVisibleChange: No visible change. Inspect the next image. Do not repeat this input or assume it worked; re-observe and switch strategy.'
      }
    } else {
      this.noteProgress(sig)
      this.unverified = false
      if (classification === 'BlockedByDialog') {
        action = 'InspectDialog'
        stop = true
        message = `BlockedByDialog: A dialog/alert appeared${dialog.title ? ` ("${String(dialog.title).slice(0, 60)}")` : ''}.${dialog.hint ? ` ${dialog.hint}` : ''} Inspect the fresh screenshot and handle it explicitly before continuing.`
      } else if (classification === 'WindowChanged') {
        action = 'InspectNewWindow'
        message = `WindowChanged: Active window changed from "${String(before.fg.title).slice(0, 40)}" to "${String(after.fg.title).slice(0, 40)}". Inspect the new window before continuing.`
      } else {
        const bits = []
        if (pixel.pixelChanged) bits.push(`pixels ${(pixel.ratio * 100).toFixed(1)}%`)
        if (pixel.targetChanged != null) bits.push(pixel.targetChanged ? 'target region changed' : 'target region unchanged')
        if (uiaChanged) bits.push(`UIA ${before.uiaCount}->${after.uiaCount}`)
        if (focusChanged) bits.push(after.focus.name ? `focus "${after.focus.name.slice(0, 30)}"` : 'focus changed')
        if (titleChanged) bits.push('title changed')
        message = `Changed: The screen changed${bits.length ? ` (${bits.join(', ')})` : ''}. Check the result in the new image before continuing.`
      }
    }

    return {
      classification,
      message,
      action,
      pause,
      stop,
      signature: sig,
      sameActionCount: sameCount,
      noChangeStreak: streak,
      reflection: {
        beforeObsId: before.obsId,
        afterObsId: after.obsId,
        classification,
        changed: classification !== 'NoVisibleChange',
        action,
        pause,
        stop,
        message,
        sameActionCount: sameCount,
        noChangeStreak: streak,
        evidence: buildBatchEvidence(before, after, pixel, changes, dialog),
      },
    }
  },
}