// Layered memory rounds: records live round results into a memory object.
import { clipText, compactStepLabel } from './memory-labels.js'

export function recordMemoryRound(memory, { round, roundText = '', results = [], groupMessages = [] }) {
    if (!memory) return
    const calls = []
    let windowTitle = memory.lastWindow?.title || ''
    let windowApp = memory.lastWindow?.app || ''
    let obsId = memory.lastObsId || null
    for (const r of results) {
      const b = r.block || {}
      const out = r.out || {}
      const res = out.res || {}
      const steps = Array.isArray(b.steps) ? b.steps.map(compactStepLabel) : []
      if (r.skipped) {
        calls.push({ steps, result: r.skipped, outcome: 'Skipped', failed: true, obsId: null })
        continue
      }
      if (r.error) {
        calls.push({ steps, result: `Invalid: ${clipText(r.error, 140)}`, outcome: 'Invalid', failed: true, obsId: null })
        continue
      }
      // A failed or unbound new frame invalidates the old identity. Only
      // explicitly read-only calls can carry the existing observation forward.
      if (out.snapError || out.ref || out.frameKey) {
        const fg = out.snapError ? null : out.fg
        windowTitle = fg?.title || ''
        windowApp = fg?.exe || fg?.name || fg?.process || ''
        obsId = out.snapError ? null : out.obsId || null
      } else if (out.obsId) obsId = out.obsId
      const notes = (res.notes || []).filter(Boolean).map((n) => String(n))
      const refl = res.reflection || null
      const result = String(res.result || '')
      const joined = [result, ...notes].join(' ')
      let outcome = refl?.classification || ''
      if (!outcome) {
        if (/StaleObservation/i.test(joined)) outcome = 'StaleObservation'
        else if (/NoVisibleChange|No visible change|SwitchStrategy/i.test(joined)) outcome = 'NoVisibleChange'
        else if (/Nothing executed/i.test(joined)) outcome = 'NothingExecuted'
        else if (/No control named|Unknown control id/i.test(joined)) outcome = 'ControlNotFound'
        else outcome = 'Changed'
      }
      const failed = /Invalid|StaleObservation|NoVisibleChange|No visible change|Nothing executed|No control named|Unknown control id|failed|timed out/i.test(joined) ||
        ['NoVisibleChange', 'BlockedByDialog', 'SwitchStrategy', 'PauseForHuman', 'InspectFreshScreen'].includes(outcome) ||
        refl?.pause === true
      calls.push({
        steps,
        result: clipText(result, 170),
        outcome,
        failed,
        obsId: out.obsId || null,
        notes: notes.slice(0, 4).map((n) => clipText(n, 170)),
        reflection: refl ? { classification: refl.classification || '', action: refl.action || '' } : null,
      })
    }
    memory.lastWindow = { title: windowTitle, app: windowApp }
    memory.lastObsId = obsId
    memory.records.push({
      round,
      at: Date.now(),
      assistantText: clipText(roundText, 220),
      calls,
      windowTitle,
      windowApp,
      obsId,
    })
    if (Array.isArray(groupMessages) && groupMessages.length) memory.groups.push({ round, messages: groupMessages })
  }
