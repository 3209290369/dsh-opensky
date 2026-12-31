// Workflow recorder: maps live action traces and before/after observations into replayable workflow steps.
import { fieldsOf, normName, validName } from './workflow-compile.js'
import { sensitiveItem, findRecordItem, selectorFromItem } from './workflow-record-match.js'
import { finalizeRecordExpectations } from './workflow-record-expect.js'
import { focusFieldSensitive, selectorFromFocusField } from './workflow-record-focus.js'
import { applyRecordedAction } from './workflow-record-step.js'

const RECORDABLE_ACTIONS = new Set([
  'open', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue',
])
// A recorded workflow spans many live rounds, so it is not limited to the
// 1–8 actions of a single desktop batch. Recordings longer than this keep
// their first 120 steps and are marked truncated instead of failing to save.
export const MAX_RECORDED_STEPS = 120

export class WorkflowRecorder {
  constructor({ goal = '', name = null } = {}) {
    this.goal = String(goal ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
    const candidate = name == null ? '' : normName(name)
    this.explicitName = validName(candidate) ? candidate : ''
    this.steps = []
    this.createdAt = new Date().toISOString()
  }

  addCall({ trace = [], beforeObs = null, afterObs = null } = {}) {
    const startIndex = this.steps.length
    let lastMeta = null
    let truncatedInCall = false
    let skippedSinceKept = false
    let stickySkippedLive = false
    for (const entry of Array.isArray(trace) ? trace : []) {
      const step = entry?.step || entry
      const action = String(entry?.action || step?.action || '')
      if (!RECORDABLE_ACTIONS.has(action)) continue
      if (!step || step.field) continue
      const rawItem = entry?.item || step.item || null
      // Only a skipped action that actually ran and changed the UI contaminates
      // the call-level before/after snapshots. Blocked/no-op sensitive entries
      // (no result and not mutated) must not force the final expectation to
      // stable. Once a live skipped change happened, keep the flag sticky for
      // the rest of this call even if later normal steps are recorded.
      const skippedWasLive = entry?.mutated === true || (typeof entry?.result === 'string' && entry.result.trim().length > 0)
      const markSkipped = () => { skippedSinceKept = true; if (skippedWasLive) stickySkippedLive = true }
      // Never record actions aimed at password / sensitive controls, even when the
      // control cannot be resolved against the observations.
      if (sensitiveItem(rawItem)) { markSkipped(); continue }
      // Typing goes to whatever control currently has focus, so skip it when
      // either snapshot or this step's own focus probe shows a sensitive field.
      // setValue targets an explicit control item instead (checked above/below),
      // so sensitive focus elsewhere must not drop a valid setValue on a normal
      // field.
      if (action === 'type' && (focusFieldSensitive(beforeObs) || focusFieldSensitive(afterObs) || focusFieldSensitive({ focus: { field: entry?.focus } }))) { markSkipped(); continue }
      const item = findRecordItem({ ...step, action }, rawItem, beforeObs, afterObs)
      if (sensitiveItem(item)) { markSkipped(); continue }
      let selector = selectorFromItem(item, { ...step, action })
      // A UIA type step may target the currently focused edit control without a
      // clicked item. Persist that focused field's selector so replay can verify
      // (or restore) focus instead of typing into whatever happens to be focused.
      if (!selector && action === 'type' && entry?.focus) selector = selectorFromFocusField(entry.focus)
      const rec = { action, effect: step.effect || 'none' }
      const beforeTitle = String(beforeObs?.title ?? '').replace(/\s+/g, ' ').trim()
      const afterTitle = String(afterObs?.title ?? '').replace(/\s+/g, ' ').trim()
      // Engine trace carries the foreground window title right before each
      // step, which stays accurate when one batch crosses windows (e.g. click
      // opens a dialog, then type/press runs inside it). Fall back to the
      // call-level snapshots when the trace has no per-step title.
      const stepTitle = String(entry?.windowTitle ?? '').replace(/\s+/g, ' ').trim()
      const windowTitle = stepTitle || beforeTitle || afterTitle
      if (windowTitle) rec.windowTitle = windowTitle.slice(0, 96)
      // Same-window identity across replays: titles often include document /
      // tab names (e.g. "notes.txt - 记事本"), so the hwnd lets replay accept
      // the same window when only its title changed.
      const stepWindowId = String(entry?.windowId ?? '').trim()
      if (stepWindowId) rec.windowId = stepWindowId.slice(0, 32)
      if (selector) rec.selector = selector
      if (!applyRecordedAction(rec, action, step, item, rawItem, selector, markSkipped, skippedWasLive)) continue

      // Only flag truncation when a fully valid recordable step would have been
      // added: trailing non-recordable, sensitive or malformed entries after 120
      // steps do not mean anything was dropped.
      if (this.steps.length >= MAX_RECORDED_STEPS) { this.truncated = true; truncatedInCall = true; break }
      this.steps.push(rec)
      lastMeta = { action, step, selector }
      skippedSinceKept = false
    }
    if (this.steps.length > startIndex) {
      finalizeRecordExpectations(this.steps, startIndex, lastMeta, beforeObs, afterObs, { truncatedInCall, skippedSinceKept, stickySkippedLive })
    }
  }

  build() {
    const steps = this.steps.map((s) => JSON.parse(JSON.stringify(s)))
    if (!steps.length) return null
    const fields = fieldsOf(steps)
    return {
      version: 2,
      name: this.explicitName || null,
      draft: !this.explicitName,
      goal: this.goal,
      createdAt: this.createdAt,
      updatedAt: new Date().toISOString(),
      windowTitle: steps.find((s) => s.windowTitle)?.windowTitle || '',
      steps,
      fields,
      ...(this.truncated ? { truncated: true } : {}),
    }
  }
}