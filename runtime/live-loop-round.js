// Per-round execution helpers for live-loop: monitor count refresh, call dispatch and result message assembly.
import { randomUUID } from 'node:crypto'
import { parseArgs, dispatchRound } from '../live-round.js'
import { buildToolResultParts } from './live-loop-format.js'

export async function resolveMonitorCount(runner, calls) {
  let monitorCount = runner.lastSnap?.monitorCount ?? runner.knownMonitorCount ?? null
  // Any numeric monitor request refreshes the monitor count from the host (the
  // cached lastSnap/knownMonitorCount may predate a display hot-unplug).
  // Invalid numbers then become tool errors instead of a silent primary-monitor fallback.
  const wantsNumericMonitor = calls.some((b) => {
    if (b.name !== 'desktop') return false
    const a = parseArgs(b.args)
    return a && a.monitor != null && /^(?:display)?[1-9]\d{0,2}$/i.test(String(a.monitor).trim())
  })
  if (wantsNumericMonitor && typeof runner.driver?.info === 'function') {
    try {
      const info = await runner.driver.info({ fresh: true })
      const count = Array.isArray(info?.monitors) ? info.monitors.length : 0
      if (count > 0) {
        monitorCount = count
        runner.knownMonitorCount = count
        runner.knownMonitorCountAt = Date.now()
      }
    } catch {}
  }
  return monitorCount
}

function roundCallPerf(results) {
  const perfs = results.map(r => r.out?.perf).filter(p => p && typeof p === 'object')
  if (!perfs.length) return null
  const perf = { calls: perfs.length }, keys = ['callMs', 'stepsMs', 'zoomMs', 'settleMs', 'refreshMs']
  for (const key of keys) perf[key] = Math.round(perfs.reduce((n, p) => n + (Number(p[key]) || 0), 0) * 10) / 10
  return perf
}

export async function dispatchLiveRound(runner, plan, round, live, lastImage) {
  const actionStart = performance.now()
  const { results, stop, failure } = await dispatchRound(plan, live, block => {
    runner.onProgress?.({ type: 'call-start', round, id: block.id, steps: block.steps.map(s => s.action) })
    return runner.startCall(block, block.steps, live.signal).promise
  }, message => runner.recoverCall(message, live))
  runner.latestZoom = results.findLast(r => r.out)?.out?.zoomRef ?? null
  for (const { out } of results) {
    if (out?.snapError) lastImage = null
    else if (out?.ref) lastImage = out.ref
  }
  return { results, stop, failure, actionStart, lastImage, callPerf: roundCallPerf(results) }
}

export function appendRoundResults({
  runner, messages, roundText, results, callBlocks, recorder, provider, model,
}) {
  const assistantContent = []
  if (roundText) assistantContent.push({ type: 'text', text: roundText })
  for (const b of callBlocks) {
    assistantContent.push({ type: 'tool-call', id: b.id, name: b.name || 'desktop', arguments: b.args })
  }
  const roundMessages = []
  const pushMsg = (m) => { messages.push(m); roundMessages.push(m) }
  pushMsg({
    id: randomUUID(),
    role: 'assistant',
    content: assistantContent,
    source: { kind: 'model', provider, model },
  })
  const actions = []
  let imageState = null
  for (const r of results) {
    const b = r.block
    if (r.error || r.skipped) {
      const detail = r.skipped || `Invalid tool call: ${r.error}. Nothing was executed for this call. Fix the desktop arguments and call desktop again.`
      pushMsg({
        id: randomUUID(),
        role: 'tool',
        toolCallId: b.id,
        content: [{ type: 'text', text: detail }],
        isError: true,
        source: { kind: 'tool', callId: b.id },
      })
      const attemptedSteps = Array.isArray(b.steps) ? b.steps.map((s) => s.action) : []
      actions.push({ steps: attemptedSteps, result: r.skipped || `Invalid tool call: ${r.error}` })
      continue
    }
    const out = r.out
    if (recorder && Array.isArray(out?.res?.trace) && out.res.trace.length) {
      try {
        recorder.addCall({ trace: out.res.trace, beforeObs: out.beforeObs || null, afterObs: out.afterObs || null })
      } catch (e) {
        runner.diag({ type: 'record-step-error', message: e?.message || String(e) })
      }
    }
    const { parts, summary } = buildToolResultParts({
      out, block: b, formatMonitorLine: (monitor, capture) => runner.formatMonitorLine(monitor, capture),
    })
    const content = [{ type: 'text', text: parts.join('\n') }]
    if (out.ref || out.readOnly) runner.frameDetails.set(content[0], {
      frame: out.frameKey, summary, zoom: out.zoomRef,
      withoutZoom: out.zoomRef ? [parts[0], ...parts.slice(2)].join('\n') : null,
    })
    if (out.zoomRef) {
      const crop = { type: 'image', attachment: out.zoomRef }
      runner.zoomBlocks.add(crop)
      content.push(crop)
    }
    const attached = !!out.ref && out.attachImage !== false
    if (attached) content.push({ type: 'image', attachment: out.ref })
    if (out.ref) imageState = !attached
    pushMsg({
      id: randomUUID(),
      role: 'tool',
      toolCallId: b.id,
      content,
      isError: false,
      source: { kind: 'tool', callId: b.id },
    })
    const notes = Array.isArray(out.res?.notes)
      ? out.res.notes.filter((n) => typeof n === 'string' && n.trim())
      : []
    const reflection = out.res?.reflection
    const failure = out.res?.interrupted
      ? (notes.slice(0, 2).join(' ') || reflection?.message || (out.res.stale ? 'StaleObservation' : 'Stopped before finishing'))
      : (reflection && (reflection.stop || reflection.pause) ? (reflection.message || '') : '')
    actions.push({
      steps: b.steps.map((s) => s.action),
      result: out.res?.result || '',
      ...(failure ? { error: String(failure).slice(0, 240) } : {}),
    })
  }
  if (imageState !== null && runner.lastSnap) {
    runner.lastSnap.imageOmitted = imageState
    runner.lastSnap.shown = !imageState
    if (imageState) runner._hadOmittedImage = true
  }
  return { actions, roundMessages }
}