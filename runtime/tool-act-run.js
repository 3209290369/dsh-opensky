// opensky_act one-batch execution: optional fresh observation, guarded steps, result text + screenshot.
import { buildToolResultParts } from './live-loop-format.js'
import { resetTakeoverState } from './tool-act-session.js'
import { folderPath } from './driver-apps-paths.js'
import { openBatchPrefix } from './live-round-plan.js'

const pad2 = (n) => String(n).padStart(2, '0')
// Every act receipt ends with the local clock and the Desktop folder so the
// model can report elapsed time or build a save path without a PowerShell round.
const receiptFooter = () => {
  const d = new Date()
  const offset = -d.getTimezoneOffset() / 60
  const tz = `UTC${offset >= 0 ? '+' : ''}${Number.isInteger(offset) ? offset : offset.toFixed(1)}`
  const time = `Local time: ${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())} (${tz}).`
  let desktop = ''
  try { desktop = folderPath('desktop') } catch {}
  return desktop ? `${time} Desktop folder: ${desktop}.` : time
}

const SAVE_DIALOG_TITLE = /^(?:确认另存为|另存为|Confirm Save As|Save As|Save a Copy|另存副本)(?:\s|$)/i
const BLANK_NOTEPAD_TITLE = /^(?:无标题|Untitled)(?:\s|$)/i
const QUERY_ONLY = new Set(['get_state', 'list_windows'])
const COLD_KEYS = {
  press: new Set(['action', 'effect', 'text', 'repeat', 'hold', 'window']),
  type: new Set(['action', 'effect', 'text', 'window']),
}
const coldPlainKeyboard = (steps) => Array.isArray(steps) && steps.length > 0 && steps.every((step) => {
  const allowed = COLD_KEYS[step?.action]
  return !!allowed && Object.keys(step).every((key) => allowed.has(key))
})
const coldPlainOpen = (steps) => Array.isArray(steps) && steps.length === 1 && steps[0]?.action === 'open'
const fgOfObservation = (guard) => guard?.observation?.app || guard?.observation || {}
const fgTitle = (guard, fallback) => String(guard?.observation?.title || fgOfObservation(guard)?.title || fallback?.title || '').trim()
const isNotepadFg = (fg) => /notepad/i.test(String(fg?.exe || fg?.process || ''))
const isSaveAsPress = (step) => step?.action === 'press' && /^(?:ctrl|control)\+shift\+s$/.test(String(step.text || '').toLowerCase().replace(/\s+/g, ''))
const waitsForSaveDialog = (steps) => {
  let idx = -1
  for (let i = steps.length - 1; i >= 0; i--) if (isSaveAsPress(steps[i])) { idx = i; break }
  return idx >= 0 && steps.slice(idx + 1).every((s) => ['label', 'box', 'line', 'get_state', 'list_windows'].includes(s.action))
}
const noteCompletedSave = (out, beforeFg, afterFg, afterTitle, steps = []) => {
  // The save dialog is foreground at the start of the classic two-round flow;
  // in the single-batch flow the batch itself pressed Ctrl+Shift+S, opened
  // the dialog, waited for its title and filled it, so the call began in the
  // document. Both end with Notepad showing the saved file name.
  const dialogBefore = SAVE_DIALOG_TITLE.test(String(beforeFg?.title || ''))
  const saveAsInBatch = Array.isArray(steps) && steps.some(isSaveAsPress)
  if (!out?.res || (!dialogBefore && !saveAsInBatch) || !isNotepadFg(afterFg)) return
  if (!afterTitle || SAVE_DIALOG_TITLE.test(afterTitle) || !/[-–—]\s*(?:Notepad|记事本)\s*$/i.test(afterTitle)) return
  const file = afterTitle.replace(/\s*[-–—]\s*(?:Notepad|记事本)\s*$/i, '').replace(/^\*/, '').trim()
  if (!file || BLANK_NOTEPAD_TITLE.test(file)) return
  const notes = (out.res.notes || []).filter((n) => !/^BlockedByDialog:/.test(String(n)))
  out.res.notes = [...notes, `Save dialog closed; active Notepad title is "${afterTitle}" (document "${file}"). The save action completed in this batch — report the result now; do not run PowerShell, a read tool, or another get_state to re-verify.`]
  // The end-of-batch screenshot can still catch the closing Save As frame, so
  // the reflection may wrongly classify the batch as BlockedByDialog; the
  // confirmed save note above replaces it.
  if (out.res.reflection && /^BlockedByDialog:/.test(String(out.res.reflection.message || ''))) {
    out.res.reflection = { ...out.res.reflection, classification: 'Changed', action: 'Continue', pause: false, stop: false, message: '' }
  }
}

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
const isOpenReadyResult = (res) => Object.values(OPEN_READY).some((rule) => rule.match.test(String(res?.result || '').trim()))
const round1 = (n) => Math.round(n * 10) / 10
const putNum = (target, key, value) => {
  if (typeof value === 'number' && Number.isFinite(value)) target[key] = round1(value)
}

function buildActPerf({ started, beforeStart, afterCall, end, runner }) {
  const perf = {
    totalMs: round1(end - started),
    preMs: round1(beforeStart - started),
    callMs: round1(afterCall - beforeStart),
    postMs: round1(end - afterCall),
  }
  const cp = runner.lastCallPerf && typeof runner.lastCallPerf === 'object' ? runner.lastCallPerf : {}
  for (const key of ['callMs', 'stepsMs', 'zoomMs', 'settleMs', 'refreshMs']) {
    if (key === 'callMs') putNum(perf, 'batchMs', cp.callMs)
    else putNum(perf, key, cp[key])
  }
  const snaps = Array.isArray(runner.snapTrace) ? runner.snapTrace : []
  const snapSum = (key) => round1(snaps.reduce((n, p) => n + (Number(p?.[key]) || 0), 0))
  perf.snapCount = snaps.length
  for (const [outKey, inKey] of [
    ['snapMs', 'totalMs'], ['snapPrevMs', 'prevMs'], ['snapAcquireMs', 'acquireMs'], ['snapGateMs', 'gateMs'],
    ['snapSaveMs', 'saveMs'], ['snapBindMs', 'bindMs'], ['snapCtlMs', 'ctlMs'],
    ['hostPrepMs', 'hostPrepMs'], ['hostCaptureMs', 'hostCaptureMs'], ['hostUiaMs', 'hostUiaMs'],
    ['hostHashMs', 'hostHashMs'], ['hostRenderMs', 'hostRenderMs'],
  ]) putNum(perf, outKey, snapSum(inKey))
  const trace = Array.isArray(runner.driver?.rpcTrace) ? runner.driver.rpcTrace : []
  const rpc = trace.filter((r) => r && Number(r.t) >= started)
  const rpcBy = {}
  let rpcMs = 0
  let rpcMax = 0
  for (const row of rpc) {
    const ms = Number(row.ms) || 0
    const action = String(row.a || 'unknown').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'unknown'
    rpcMs += ms
    if (ms > rpcMax) rpcMax = ms
    rpcBy[action] = round1((rpcBy[action] || 0) + ms)
  }
  perf.rpcCount = rpc.length
  perf.rpcMs = round1(rpcMs)
  perf.rpcMaxMs = round1(rpcMax)
  if (Object.keys(rpcBy).length) perf.rpcBy = rpcBy
  return perf
}

export async function runActCall({ runner, steps, args, signal, lightWhen = null, lightFinalWhen = null }) {
  const started = performance.now()
  runner.snapTrace = []
  const guard = runner.engine?.guard
  if (steps.some((s) => s.action === 'open')) {
    // An explicit open may run from the host window and joins the task-window
    // set; windows this task opened earlier (calculator + notepad) stay
    // controllable, so only reopen a closed set and drop the stale frame.
    if (!runner.taskWindows) runner.taskWindows = new Map()
    runner.taskWindowsClosed = false
    runner.invalidateSnapForFailure()
  }
  const obs = guard?.observation
  const obsNow = typeof guard?.now === 'function' ? guard.now() : performance.now()
  if (obs && Number.isFinite(obs.expiresAt) && obsNow > obs.expiresAt) {
    // A new user prompt often arrives after the 8s observation TTL: refresh
    // silently instead of spending a whole model round on StaleObservation.
    runner.invalidateSnapForFailure()
    resetTakeoverState(guard)
  }
  let first = null
  const lightFirst = coldPlainKeyboard(steps) || coldPlainOpen(steps)
  const freshFirstFrame = async (light = false) => {
    first = await runner.annotatedSnap({ signal, ...(light ? { light: true } : {}) })
    if (runner.lastSnap) runner.lastSnap.shown = true
    if (first.obsId) runner.currentObsId = first.obsId
  }
  if (!runner.lastSnap || !guard?.observation) {
    await freshFirstFrame(lightFirst)
  } else if (steps.length > 0 && steps.every((s) => QUERY_ONLY.has(s.action)) && typeof guard.verifyObservation === 'function') {
    // A pure query (get_state / list_windows) after another tool or a window
    // close must not burn a model round on StaleObservation: when the bound
    // observation no longer matches the desktop, refresh it silently first.
    let stale = false
    try {
      await guard.verifyObservation(guard.observation, { id: guard.observation.id })
    } catch {
      stale = true
    }
    if (stale) {
      runner.invalidateSnapForFailure()
      resetTakeoverState(guard)
      await freshFirstFrame()
    }
  }
  const beforeTitle = fgTitle(guard, runner.lastSnap?.fg)
  runner.turnObsId = runner.currentObsId || null
  const block = { id: 'act', index: 0, name: 'desktop', steps, args: { steps, monitor: args?.monitor, screenshot: args?.screenshot ?? 'auto' } }
  runner.lastCallPerf = null
  const beforeStart = performance.now()
  const callOpts = { waitForSaveDialog: waitsForSaveDialog(steps) }
  if (typeof lightWhen === 'function') callOpts.lightWhen = lightWhen
  if (typeof lightFinalWhen === 'function') callOpts.lightFinalWhen = lightFinalWhen
  const out = await runner.startCall(block, steps, signal, callOpts).promise
  const afterCall = performance.now()
  noteCompletedSave(out, { title: beforeTitle }, runner.lastSnap?.fg || fgOfObservation(guard), fgTitle(guard, runner.lastSnap?.fg), steps)
  if (first && out.readOnly) {
    out.readOnly = false
    out.ref = first.ref
    out.attachImage = true
    out.controls = first.controls || out.controls || ''
    out.monitor = first.monitor || out.monitor || null
    out.capture = first.capture || out.capture || null
    out.obsId = first.obsId || out.obsId
  }
  const { parts } = buildToolResultParts({ out, block, formatMonitorLine: (m, c) => runner.formatMonitorLine(m, c) })
  parts.push(receiptFooter())
  const attached = !!out.ref && out.attachImage !== false
  let image = 'not-attached: no screenshot'
  if (attached) image = 'attached'
  else if (out.snapError) image = `not-attached: ${out.snapError?.message || out.snapError}`
  else if (out.ref) image = out.imageOmittedReason === 'unchanged' ? 'not-attached: unchanged' : 'not-attached: omitted'
  const res = out.res || {}
  const ok = !out.snapError && !res.stale && !res.interrupted && !res.reflection?.pause
  const end = performance.now()
  if (typeof runner.diag === 'function') {
    runner.diag({ type: 'act-perf', perf: buildActPerf({ started, beforeStart, afterCall, end, runner }) })
  }
  return { ok, result: parts.join('\n\n'), image, elapsedMs: Math.round(end - started), ref: attached ? out.ref : null, omittedRef: !attached && out.ref ? out.ref : null }
}

// Run an eligible `open notepad/calculator` prefix and its deterministic keyboard
// remainder inside one tool call. If the app is not verified ready (restored tab,
// alert dialog, generic fallback or missing readiness message), stop after open
// and return its receipt so the model inspects the screen before sending input.
export async function runActOpenBatch({ runner, steps, args, signal }) {
  const prefix = openBatchPrefix(steps)
  if (!prefix) return null
  const openStep = steps[0]
  const rest = steps.slice(1)
  const first = await runActCall({
    runner, steps: [openStep], args: { ...args, steps: [openStep] }, signal,
    lightFinalWhen: (res) => isOpenReadyResult(res),
  })
  if (!first.ok) return first
  const ready = OPEN_READY[prefix.app]
  if (!ready?.match.test(String(first.result || '').trim())) return first
  let second
  try {
    second = await runActCall({ runner, steps: rest, args: { ...args, steps: rest }, signal })
  } catch (error) {
    throw Error(`The open step (${prefix.app}) already executed; the remaining ${rest.length} step(s) failed: ${error?.message || error}. Inspect the screen before retrying.`)
  }
  return {
    ...second,
    ok: second.ok,
    result: `${ready.summary}\n\n${second.result}`,
    elapsedMs: Math.round((Number(first.elapsedMs) || 0) + (Number(second.elapsedMs) || 0)),
  }
}