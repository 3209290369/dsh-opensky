// Workflow recording expectation derivation from before/after observations.
import { norm } from './workflow-compile.js'
import { meaningfulName, obsItems } from './workflow-record-match.js'

export function deriveExpect(action, step, selector, beforeObs, afterObs, titleAllowed = true) {
  const before = beforeObs || {}
  const after = afterObs || {}
  const beforeTitle = String(before.title ?? '').replace(/\s+/g, ' ').trim()
  const afterTitle = String(after.title ?? '').replace(/\s+/g, ' ').trim()
  // Call-level before/after snapshots only describe the UI after the last step
  // of a batch; WorkflowRecorder passes titleAllowed=true only for that last step
  // and gives earlier steps {stable:true} so they do not wait for later results.
  // Keep the same 96-char budget as windowTitle: truncating the expected title
  // at 60 chars could cut off an input value that appears later in the title,
  // so bindRich() would fail to detect and degrade the stale expectation.
  if (titleAllowed && afterTitle && afterTitle !== beforeTitle && afterTitle.length >= 2) {
    return { title: afterTitle.slice(0, 96) }
  }
  const beforeNames = new Set(obsItems(before).map((it) => norm(it.name)).filter(Boolean))
  const afterPool = obsItems(after)
  const newItem = afterPool.find((it) => {
    const n = norm(it.name)
    if (!meaningfulName(it.name) || beforeNames.has(n)) return false
    if (selector && norm(selector.name) === n) return false
    return true
  })
  if (newItem) {
    const exp = { text: String(newItem.name).replace(/\s+/g, ' ').trim().slice(0, 48), ocr: true }
    if (newItem.role) exp.role = String(newItem.role).trim().toLowerCase().slice(0, 24)
    return exp
  }
  if ((action === 'type' || action === 'setValue') && typeof step.text === 'string' && step.text.trim()) {
    const typed = step.text.replace(/\s+/g, ' ').trim()
    if (typed.length >= 2 && typed.length <= 40) {
      const hit = afterPool.find((it) => meaningfulName(it.name) && (norm(it.name).includes(norm(typed)) || norm(typed).includes(norm(it.name))))
      if (hit) {
        const exp = { text: String(hit.name).replace(/\s+/g, ' ').trim().slice(0, 48), ocr: true }
        if (hit.role) exp.role = String(hit.role).trim().toLowerCase().slice(0, 24)
        return exp
      }
    }
  }
  // No concrete control/title could be derived: verify the UI settles after the
  // step instead (replay records a deviation if it never settles).
  return { stable: true }
}

export function finalizeRecordExpectations(steps, startIndex, lastMeta, beforeObs, afterObs, { truncatedInCall, skippedSinceKept, stickySkippedLive }) {
  // Expectations are derived from the call-level before/after snapshots,
  // which only describe the UI after the LAST step of the batch. Assigning
  // them to earlier steps would wait for results that later steps have not
  // produced yet (e.g. click then type then press: the new text/title only
  // appears after pressing Enter), causing guaranteed waitFor timeouts.
  // Earlier steps therefore only check that the UI settles.
  for (let k = startIndex; k < steps.length - 1; k++) {
    steps[k].expect = { stable: true }
  }
  if (truncatedInCall || skippedSinceKept || stickySkippedLive) {
    // The call was cut off mid-batch or included an executed sensitive
    // action that was intentionally not recorded: afterObs reflects UI
    // changes the replay will not reproduce, so the last kept step must
    // only wait for the UI to settle.
    steps[steps.length - 1].expect = { stable: true }
  } else {
    const expect = deriveExpect(lastMeta.action, lastMeta.step, lastMeta.selector, beforeObs, afterObs, true)
    if (expect && Object.keys(expect).length) steps[steps.length - 1].expect = expect
    else delete steps[steps.length - 1].expect
  }
}
