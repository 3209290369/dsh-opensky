// Guard post-action outcome classification: window change, visible change, repeat count and pause.
export const guardActionOutcomeMethods = {
  // Shared tail of after(): maps "did the screen change?" to a structured
  // classification. Two no-change attempts of the same action require a fresh
  // observation + strategy switch; three consecutive failures pause for a human.
  outcome(step, before, changed, more, meta = {}) {
    const sig = this.signature(step, before.app?.hwnd)
    if (changed) {
      this.noteProgress(sig)
      this.unverified = false
      if (meta.windowChanged) {
        return {
          changed: true,
          status: 'changed',
          classification: 'WindowChanged',
          action: 'InspectNewWindow',
          message: 'WindowChanged: The active window changed. Check the new image/window before continuing.',
          stop: false,
        }
      }
      return {
        changed: true,
        status: 'changed',
        classification: 'Changed',
        action: 'Continue',
        message: 'Changed: The screen changed. Check the result in the new image before continuing.',
        stop: false,
      }
    }
    const { sameCount, streak } = this.recordNoChange(sig)
    this.unverified = true
    if (streak >= 3) {
      return {
        changed: false,
        status: 'repeat',
        classification: 'NoVisibleChange',
        action: 'PauseForHuman',
        pause: true,
        message: 'Paused · No visible progress after 3 consecutive actions. Human help needed.',
        stop: true,
      }
    }
    if (sameCount >= 2) {
      return {
        changed: false,
        status: 'repeat',
        classification: 'NoVisibleChange',
        action: 'SwitchStrategy',
        stop: more,
        message: `NoVisibleChange: The same action had no visible effect ${sameCount} times. Re-observe the fresh screenshot and switch strategy (use ocr or exact control names / different keys) — do not repeat it.`,
      }
    }
    if (more) {
      // Do not abort the rest of a reviewed batch just because the first step
      // produced no pixels yet (e.g. clicking an already-focused text field).
      return {
        changed: false,
        status: 'nochange',
        classification: 'NoVisibleChange',
        action: 'ObserveAgain',
        message: 'NoVisibleChange: No visible change yet. Continue with the next action if the target is clear; check the next screenshot before repeating this input.',
        stop: false,
      }
    }
    return {
      changed: false,
      status: 'nochange',
      classification: 'NoVisibleChange',
      action: 'ObserveAgain',
      message: 'NoVisibleChange: No visible change. Inspect the next image. Do not repeat this input or assume it worked; re-observe and switch strategy.',
      stop: false,
    }
  }
}
