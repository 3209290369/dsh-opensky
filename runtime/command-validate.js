// Batch validation for desktop tool steps: whole batch is checked before the first step runs.
import { maxSteps } from './command-schema.js'
import { validateBaseFields } from './command-validate-fields.js'
import { validateWaitFor } from './command-validate-wait.js'
import { validateZoom, validateZoomTo } from './command-validate-zoom.js'
import { validateStepRanges } from './command-validate-ranges.js'
import { expandStepGroups } from './step-groups.js'

// Validation mirrors Opensky validate(): whole batch is checked before the first step runs.
export function validate(steps, { allowInternalItem = false } = {}) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps) throw Error(`Expected 1–${maxSteps} actions`)
  const plan = expandStepGroups(steps)
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i]
    const at = `step ${i + 1}${s?.action ? ` (${s.action})` : ''}`
    validateBaseFields(s, at, i + 1, { allowInternalItem })
    const { action: a, x, y, w, h } = s
    if (a === 'waitFor') validateWaitFor(s, at)
    if (a === 'zoom') validateZoom(s, at, x, y, w, h)
    if (a === 'zoomTo') validateZoomTo(s, at)
    validateStepRanges(s, a, x, y, w, h)
  }
  const zooms = plan.filter((s) => s.action === 'zoom' || s.action === 'zoomTo').length
  if (zooms > 1) throw Error('Use at most one zoom/zoomTo action per batch')
  return plan
}
