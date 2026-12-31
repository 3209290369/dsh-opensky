// Recorded rich workflow replay orchestration. Classic replay and shared
// helpers live in workflow-replay-basic.js / workflow-replay-helpers.js;
// window guards, target resolution and step actions live in
// workflow-replay-window.js / workflow-replay-target.js / workflow-replay-actions.js.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { waitInterruptible } from './workflow-replay-helpers.js'
import { createReplayWindowGuard } from './workflow-replay-window.js'
import { createReplayTargetResolver } from './workflow-replay-target.js'
import { createReplayActions } from './workflow-replay-actions.js'
export { replay } from './workflow-replay-basic.js'

export async function replayRich(record, steps, { guard, runStep, signal, check, directory, name } = {}) {
  const state = { expectedWindow: undefined, currentStep: null }
  // Rich replay verifies each step itself via waitFor (pre-wait on the control,
  // post-wait on the recorded expectation), so skip the engine's per-step pixel
  // mark/diff verification (save ~0.25–0.5 s per action). Security policy and
  // approval still run inside runSteps.
  const exec = (step) => runStep(step, { verify: false })
  const deviations = []
  const abort = () => signal?.throwIfAborted?.()
  const logDeviation = (index, step, kind, detail) => {
    const entry = {
      step: index + 1,
      action: step?.action || '',
      kind,
      detail: String(detail ?? '').slice(0, 260),
    }
    deviations.push(entry)
    if (directory) {
      try {
        appendFileSync(
          join(directory, 'workflow-deviations.log'),
          JSON.stringify({ t: new Date().toISOString(), workflow: name || record?.name || '', ...entry }) + '\n',
        )
      } catch {}
    }
  }
  const { sameWindowSafe, ensureRecordedWindow } = createReplayWindowGuard({ guard, state })
  const { runWait, resolveClickTarget, verifyResolvedTargetWindow } = createReplayTargetResolver({
    guard, state, exec, logDeviation, sameWindowSafe, ensureRecordedWindow,
  })
  const { runAction, verifyExpectation } = createReplayActions({
    guard, state, exec, logDeviation, runWait, resolveClickTarget,
    verifyResolvedTargetWindow, sameWindowSafe, ensureRecordedWindow,
  })

  for (let i = 0; i < steps.length; i++) {
    abort()
    await check?.()
    const step = steps[i]
    state.currentStep = step
    if (!step || typeof step !== 'object') {
      logDeviation(i, { action: '' }, 'UnsupportedAction', 'invalid workflow step')
      continue
    }
    if (step.action === 'wait') {
      await waitInterruptible(step, { signal, check })
      continue
    }
    if (step.action === 'waitFor') {
      const wait = await runWait(step.expect || {}, Number(step.timeoutMs) || 3000, step.w != null ? step : null)
      if (!wait.ok) logDeviation(i, step, 'WaitForTimeout', 'waitFor condition not met')
      continue
    }
    if (!(await runAction(i, step))) continue
    await verifyExpectation(i, step)
    abort()
  }
  abort()
  if (!deviations.length) return 'Workflow complete'
  const brief = deviations.slice(0, 6).map((d) => `step ${d.step} ${d.kind}`).join('; ')
  return `Workflow complete with ${deviations.length} fallback(s): ${brief}`
}