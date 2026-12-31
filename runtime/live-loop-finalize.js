// Run-boundary helpers for live-loop: argument normalization, end notes and workflow draft persistence.
import { norm, MAX_GOAL } from './live-contract.js'
import { saveWorkflowDraftAsync } from '../workflows.js'

export function normalizeLiveArgs(goal, { maxSeconds = 120, maxRounds = 20, record = false, workflowName = null } = {}) {
  const text = norm(goal)
  if (!text) throw Error('goal is required')
  if (text.length > MAX_GOAL) throw Error(`goal is too long (max ${MAX_GOAL} characters)`)
  const numArg = (v, fallback) => {
    if (v == null || (typeof v === 'string' && v.trim() === '')) return fallback
    const n = Number(v)
    return Number.isFinite(n) ? n : fallback
  }
  return {
    text,
    maxSeconds: Math.min(120, Math.max(5, numArg(maxSeconds, 120))),
    maxRounds: Math.min(20, Math.max(1, Math.floor(numArg(maxRounds, 20)))),
    recordRequested: record === true || (typeof workflowName === 'string' && workflowName.trim().length > 0),
  }
}

export function buildLiveRunNotes({ reason, error, maxSeconds, maxRounds }) {
  const notes = []
  if (reason === 'timeout') notes.push(`Paused · Time limit reached (${maxSeconds}s).`)
  else if (reason === 'max-rounds') notes.push(`Paused · Round limit reached (${maxRounds} rounds).`)
  else if (reason === 'cancelled') notes.push('Cancelled by user.')
  else if (reason === 'error' && error) notes.push(`Stopped: ${error}`)
  else if (reason === 'paused' && error) notes.push(error)
  else if (reason !== 'done') notes.push(reason)
  return notes
}

export async function finalizeLiveRecording({ recorder, recordRequested, resolveDataDir, notes, diag }) {
  let workflowDraft = null
  if (recorder) {
    try {
      const draft = recorder.build()
      if (draft) {
        const dir = resolveDataDir()
        if (dir) {
          const saved = await saveWorkflowDraftAsync(dir, draft)
          workflowDraft = {
            name: saved.name, draft: saved.draft === true, steps: saved.steps.length,
            fields: saved.fields || [], goal: saved.goal || '',
            ...(saved.truncated ? { truncated: true } : {}),
          }
          const fieldText = saved.fields?.length ? `; inputs: ${saved.fields.join(', ')}` : ''
          if (saved.truncated) notes.push(`Note: the recording exceeded 120 actions and was truncated to the first ${saved.steps.length} steps.`)
          notes.push(saved.draft
            ? `Recorded workflow draft "${saved.name}" (${saved.steps.length} step${saved.steps.length === 1 ? '' : 's'}${fieldText}). Name it with: name workflow ${saved.name} <new-name>; mark an input step with: set workflow <new-name> input <step> <field>; then run it with: run workflow <new-name>.`
            : `Recorded workflow "${saved.name}" (${saved.steps.length} step${saved.steps.length === 1 ? '' : 's'}${fieldText}). Run it with: run workflow ${saved.name}.`)
          diag({ type: 'record-saved', name: saved.name, draft: saved.draft, steps: saved.steps.length, fields: saved.fields })
        } else {
          notes.push('Recording finished but no data directory is configured; the workflow draft was not saved.')
        }
      } else if (recordRequested) {
        notes.push('Recording finished but there were no successful actions to save.')
      }
    } catch (e) {
      notes.push(`Recording failed: ${e?.message || e}`)
      diag({ type: 'record-error', message: e?.message || String(e) })
    }
  }
  return workflowDraft
}