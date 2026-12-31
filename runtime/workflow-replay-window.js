// Window safety helpers for recorded rich workflow replay.
import { norm } from './workflow-replay-helpers.js'

export function createReplayWindowGuard({ guard, state }) {
  // Recorded window titles are stored truncated to 96 characters. For titles
  // long enough to hit that limit compare as a prefix of the live title instead
  // of requiring exact equality (which could never match and would falsely
  // report "The active window changed.").
  const titleMatches = (obsTitle, stepTitle) => {
    const a = norm(obsTitle)
    const b = norm(stepTitle)
    if (!a || !b) return false
    return a === b || (b.length >= 96 && a.startsWith(b))
  }
  const sameWindowSafe = (obs, step = state.currentStep) => {
    if (!state.expectedWindow) return
    // Once a workflow has adopted a window, missing window identity is not a
    // match: fail closed instead of sending input while the foreground window
    // cannot be verified.
    if (obs?.window == null) throw Error('The active window could not be verified.')
    if (String(obs.window) === String(state.expectedWindow)) return
    // Accept the window the step was recorded in (same hwnd, even if the title
    // changed because of a document/tab name), or a new window whose title
    // matches the recorded one (dialog opened by the previous step).
    const stepWindowId = String(step?.windowId ?? '').trim()
    if (stepWindowId && String(obs.window) === stepWindowId) {
      state.expectedWindow = String(obs.window)
      return
    }
    if (titleMatches(obs.title, step?.windowTitle)) {
      state.expectedWindow = String(obs.window)
      return
    }
    throw Error('The active window changed.')
  }
  // Before the first state-changing step there is no expectedWindow yet. If the
  // step was recorded in a named window, verify the foreground window still has
  // that title before typing/clicking blind (coordinate clicks, drag, scroll,
  // keyboard input); otherwise a replay started in another app would act on the
  // wrong window. Once adopted, expectedWindow protects all later steps.
  const ensureRecordedWindow = async (step = state.currentStep, knownObs = null) => {
    if (state.expectedWindow !== undefined) return
    const stepWindowId = String(step?.windowId ?? '').trim()
    const title = norm(step?.windowTitle)
    const obs = knownObs || ((title || stepWindowId) && typeof guard?.map === 'function'
      ? await guard.map({ fresh: true })
      : null)
    if (!obs) {
      // A step recorded in a named window must not run blind when the live
      // window observation is unavailable. Only metadata-less legacy steps may
      // continue without a window expectation.
      if (title || stepWindowId) throw Error('The active window could not be verified.')
      return
    }
    // Same hwnd as recorded = same window even if its title changed (document /
    // tab names in the title). Only when the hwnd differs (new window or a
    // recording without windowId) fall back to matching the recorded title.
    // A step recorded in a named window needs a real live window identity; an
    // observation with title but no hwnd must not let it run blind (especially
    // a windowId-only step, which would otherwise skip both checks and execute).
    if ((title || stepWindowId) && obs.window == null) throw Error('The active window could not be verified.')
    if (stepWindowId && obs.window != null) {
      if (String(obs.window) === stepWindowId) {
        state.expectedWindow = String(obs.window)
        return
      }
      // A recorded hwnd that no longer matches must not fall through to blindly
      // adopting whatever window is foreground. If a title was recorded too we
      // may still accept a recreated window with the same title below.
      if (!title) throw Error('The active window changed.')
    }
    if (!title) {
      if (obs.window != null) state.expectedWindow = String(obs.window)
      return
    }
    if (!titleMatches(obs.title, step?.windowTitle)) throw Error('The active window changed.')
    if (obs.window != null) state.expectedWindow = String(obs.window)
  }
  return { titleMatches, sameWindowSafe, ensureRecordedWindow }
}