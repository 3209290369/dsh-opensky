// Window confirmation helpers for recorded rich workflow replay actions.
const STATE_CHANGING_ACTIONS = ['type', 'press', 'setValue', 'scroll', 'drag']

export function createReplayActionWindow({ guard, state, sameWindowSafe, ensureRecordedWindow }) {
  const confirmWindow = async (step) => {
    const obs = typeof guard?.map === 'function' ? await guard.map({ fresh: true }) : guard?.observation
    sameWindowSafe(obs, step)
  }
  const ensureStepWindow = async (step) => {
    if (state.expectedWindow) await confirmWindow(step)
    else await ensureRecordedWindow(step)
  }
  const prepareStepWindow = async (step) => {
    if (state.expectedWindow !== undefined && STATE_CHANGING_ACTIONS.includes(step.action) && typeof guard?.map === 'function') {
      // Window safety covers every state-changing step, not only clicks: if the
      // foreground window changed (dialog / another app), stop before sending
      // keys or clicks to the wrong window.
      const obs = await guard.map({ fresh: true })
      sameWindowSafe(obs, step)
    } else if (state.expectedWindow === undefined && STATE_CHANGING_ACTIONS.includes(step.action)) {
      await ensureRecordedWindow(step)
    }
  }
  return { confirmWindow, ensureStepWindow, prepareStepWindow }
}