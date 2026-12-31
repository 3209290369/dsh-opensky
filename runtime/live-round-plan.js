// Validation and planning for one live round: parse desktop calls, reject
// duplicate/invalid calls and never expose executable steps for a partial turn.
import { validate } from '../commands.js'
import { LIVE_WAIT_DEFAULT_MS, LIVE_WAIT_MAX_MS } from './live-contract.js'

function clampLiveWait(step) {
  if (step.action !== 'waitFor') return
  const raw = step.timeoutMs ?? step.expect?.timeoutMs
  const n = raw === undefined || raw === null || raw === '' ? NaN : Number(raw)
  step.timeoutMs = Number.isFinite(n) ? Math.min(LIVE_WAIT_MAX_MS, Math.max(50, n)) : LIVE_WAIT_DEFAULT_MS
}

const BLOCKED_LIVE_SHORTCUTS = {
  'ctrl+shift+escape': 'opens Task Manager, which is outside the task windows and may be elevated',
  'meta+r': 'opens the Run dialog outside the task windows (win+r)',
  'meta+l': 'locks the desktop (win+l)',
  'ctrl+alt+delete': 'opens the secure desktop',
  'meta+d': 'hides the task windows and changes the foreground (win+d)',
}
const OPEN_FOLLOW_ACTIONS = new Set(['press', 'type', 'waitFor'])
const OPEN_BATCH_APPS = new Set(['notepad', 'calculator'])
const OPEN_READY = {
  notepad: {
    match: /^Opened Notepad with a fresh blank tab\./,
    summary: 'Opened Notepad with a fresh blank tab; continued with the remaining actions in the same call.',
  },
  calculator: {
    match: /^Calculator focused\./,
    summary: 'Calculator focused; continued with the remaining actions in the same call.',
  },
}

// `opensky_act` and `opensky_live` may combine a ready app launch with deterministic keyboard steps.
// The runner splits the batch internally and continues only after the app is verified ready.
export function openBatchPrefix(steps) {
  if (!Array.isArray(steps) || steps.length < 2) return null
  const first = steps[0]
  if (first?.action !== 'open') return null
  const app = String(first.text ?? '').trim().toLowerCase()
  if (!OPEN_BATCH_APPS.has(app)) return null
  if (!steps.slice(1).every((step) => OPEN_FOLLOW_ACTIONS.has(step?.action))) return null
  return { app }
}

export function openBatchReady(app, value) {
  const rule = OPEN_READY[app]
  if (!rule) return null
  const text = typeof value === 'string' ? value.trim() : String(value?.result || '').trim()
  return rule.match.test(text) ? rule : null
}

export function isOpenReadyResult(res) {
  return Object.keys(OPEN_READY).some((app) => !!openBatchReady(app, res))
}

export function parseArgs(raw) {
  try {
    // Model tool calls carry JSON text; opensky_act passes an already-built
    // argument object to the same call path, so accept both shapes.
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(value?.steps) ? value : null
  } catch { return null }
}

export function planRound(calls, round, checkMonitor, { allowOpenBatch = false } = {}) {
  const ids = new Set()
  const plan = calls.map(call => {
    const id = call.id || `call_${round}_${call.index}`
    if (ids.has(id)) throw Error(`Duplicate tool call ID: ${id}`)
    ids.add(id)
    try {
      if (call.name !== 'desktop') throw Error(`unknown tool "${call.name || '?'}" (only desktop is available)`)
      const input = parseArgs(call.args)
      if (!input) throw Error('the desktop call arguments are not valid JSON')
      checkMonitor(input.monitor)
      const steps = validate(input.steps.map(step => ({ ...step })))
      for (const step of steps) {
        if (step.action === 'press' && BLOCKED_LIVE_SHORTCUTS[step.text]) {
          throw Error(`Blocked system shortcut "${step.text}" in live mode (${BLOCKED_LIVE_SHORTCUTS[step.text]}). Use "open <app>" or stay inside the task windows.`)
        }
        clampLiveWait(step)
      }
      return { ...call, id, steps, ...(input.finish === true ? { finish: true } : {}) }
    } catch (err) {
      return { ...call, id, error: err.message || 'invalid desktop actions' }
    }
  })
  let switched = false
  for (const call of plan) {
    const openBatch = allowOpenBatch && openBatchPrefix(call.steps)
    for (const step of call.steps || []) {
      if (switched && !['get_state', 'list_windows', 'wait', 'waitFor'].includes(step.action) && !openBatch) {
        call.error = 'Inspect the new window in a separate round before input. Send open alone.'
      }
      if (step.action === 'open' && ['notepad', 'resume notepad', 'notes', 'textedit', 'calculator'].includes(step.text)) switched = true
    }
  }
  const invalid = plan.find(call => call.error)
  if (!invalid) return { calls: plan }
  // Never expose executable steps for a partially validated turn.
  return {
    error: invalid.error,
    calls: plan.map(({ steps, ...call }) => ({
      ...call, error: call.error || `skipped because another call failed validation (${invalid.id})`,
    })),
  }
}