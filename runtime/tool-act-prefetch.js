// Stream-time prefetch for opensky_act: parse the leading safe keyboard steps
// from agent/assistant-stream tool-call deltas, run the first step as soon as it
// is complete, coalesce follow-up queued steps briefly into shared batches, and
// skip the remaining wait once the assistant message is committed; the real tool
// call reuses every executed step without ever running it twice.

const SAFE_PRESS = new Set([
  'tab', 'shift+tab', 'escape', 'backspace', 'delete', 'home', 'end', 'pageup', 'pagedown',
  'up', 'down', 'left', 'right', 'ctrl+a', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+l',
  'ctrl+home', 'ctrl+end', 'alt+left', 'alt+right',
])
const PRESS_KEYS = new Set(['action', 'effect', 'text', 'repeat', 'hold'])
const TYPE_KEYS = new Set(['action', 'effect', 'text'])
const CLICK_KEYS = new Set(['action', 'effect', 'id', 'token', 'browser_ref', 'text', 'x', 'y'])

const no = () => ({ ok: false })
const isWs = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t'
const skipWs = (raw, i) => { while (i < raw.length && isWs(raw[i])) i++; return i }

function stringEnd(raw, i) {
  i++
  while (i < raw.length) {
    const c = raw[i]
    if (c === '\\') { i += 2; continue }
    if (c === '"') return i + 1
    i++
  }
  return -1
}

function valueEnd(raw, i) {
  i = skipWs(raw, i)
  if (i >= raw.length) return -1
  const c = raw[i]
  if (c === '"') return stringEnd(raw, i)
  if (c === '{' || c === '[') {
    let depth = 0
    while (i < raw.length) {
      const ch = raw[i]
      if (ch === '"') { const end = stringEnd(raw, i); if (end < 0) return -1; i = end; continue }
      if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') { depth--; if (depth === 0) return i + 1; if (depth < 0) return -1 }
      i++
    }
    return -1
  }
  const start = i
  while (i < raw.length && !isWs(raw[i]) && raw[i] !== ',' && raw[i] !== '}' && raw[i] !== ']') i++
  if (i >= raw.length) return -1
  return i > start ? i : -1
}

function parsedResult(steps, top, arrayClosed, objectClosed) {
  return { steps, monitor: top.monitor, observation_id: top.observation_id, arrayClosed, objectClosed }
}

// Parse a growing JSON prefix just far enough to expose every complete object
// in the leading part of top-level `steps`, plus monitor/observation_id when
// they are available before or after the array.
export function scanEarlySteps(raw) {
  if (typeof raw !== 'string' || raw.length > 262144) return null
  let pos = skipWs(raw, 0)
  if (raw[pos] !== '{') return null
  pos++
  const top = { monitor: undefined, observation_id: undefined }
  let steps = null
  let arrayClosed = false
  const partial = () => (steps?.length ? parsedResult(steps, top, arrayClosed, false) : null)
  for (;;) {
    pos = skipWs(raw, pos)
    if (pos >= raw.length) return partial()
    if (raw[pos] === '}') return steps?.length ? parsedResult(steps, top, arrayClosed, true) : null
    if (raw[pos] !== '"') return null
    const keyEnd = stringEnd(raw, pos)
    if (keyEnd < 0) return partial()
    let key
    try { key = JSON.parse(raw.slice(pos, keyEnd)) } catch { return partial() }
    pos = skipWs(raw, keyEnd)
    if (raw[pos] !== ':') return partial()
    pos = skipWs(raw, pos + 1)
    if (pos >= raw.length) return partial()
    if (key === 'steps' && raw[pos] === '[') {
      let p = skipWs(raw, pos + 1)
      const list = []
      let closed = false
      while (p < raw.length) {
        p = skipWs(raw, p)
        if (p >= raw.length) break
        if (raw[p] === ']') { closed = true; p = skipWs(raw, p + 1); break }
        if (raw[p] !== '{') return null
        const end = valueEnd(raw, p)
        if (end < 0) break
        let step
        try { step = JSON.parse(raw.slice(p, end)) } catch { return null }
        if (!step || typeof step !== 'object' || Array.isArray(step)) return null
        list.push(step)
        p = skipWs(raw, end)
        if (p >= raw.length) break
        if (raw[p] === ',') { p = skipWs(raw, p + 1); continue }
        if (raw[p] === ']') { closed = true; p = skipWs(raw, p + 1); break }
        return null
      }
      if (!list.length) return null
      steps = list
      arrayClosed = closed
      pos = p
      if (!closed) return parsedResult(steps, top, false, false)
      pos = skipWs(raw, pos)
      if (pos >= raw.length) return parsedResult(steps, top, true, false)
      if (raw[pos] === ',') { pos++; continue }
      if (raw[pos] === '}') return parsedResult(steps, top, true, true)
      return null
    }
    const end = valueEnd(raw, pos)
    if (end < 0) return partial()
    if (key === 'monitor' || key === 'observation_id') {
      try { top[key] = JSON.parse(raw.slice(pos, end)) } catch { return partial() }
    }
    pos = skipWs(raw, end)
    if (pos >= raw.length) return partial()
    if (raw[pos] === ',') { pos++; continue }
    if (raw[pos] === '}') return steps?.length ? parsedResult(steps, top, arrayClosed, true) : null
    return null
  }
}

// Compatibility view for one complete first step. Coordinate clicks wait until
// the monitor field has an opportunity to arrive after the steps array.
export function scanEarlyStep(raw) {
  const res = scanEarlySteps(raw)
  if (!res?.steps?.length) return null
  const first = res.steps[0]
  const coordClick = first?.action === 'click' && first.effect === 'none' && (first.x != null || first.y != null)
  if (coordClick && res.monitor == null && !res.objectClosed) return null
  return { step: first, monitor: res.monitor, observation_id: res.observation_id }
}

// Only low-blast-radius steps qualify. `effect` must be none; shortcuts that
// close/save/launch/submit are deliberately left in the full batch.
export function earlyEligibility(step, info = {}) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return no()
  if (step.effect !== 'none') return no()
  const keys = Object.keys(step)
  if (step.action === 'press') {
    if (typeof step.text !== 'string' || !keys.every((k) => PRESS_KEYS.has(k))) return no()
    const key = step.text.trim().toLowerCase().replace(/\s+/g, '')
    if (!SAFE_PRESS.has(key)) return no()
    if (step.repeat != null && step.repeat !== 1) return no()
    if (step.hold != null && step.hold !== 0) return no()
    return { ok: true, action: 'press' }
  }
  if (step.action === 'type') {
    if (typeof step.text !== 'string' || !step.text.length || /[\r\n]/.test(step.text)) return no()
    if (!keys.every((k) => TYPE_KEYS.has(k))) return no()
    return { ok: true, action: 'type' }
  }
  if (step.action === 'click') {
    if (!keys.every((k) => CLICK_KEYS.has(k))) return no()
    const hasXY = step.x != null || step.y != null
    if (hasXY) {
      if (typeof step.x !== 'number' || typeof step.y !== 'number' || !Number.isFinite(step.x) || !Number.isFinite(step.y)) return no()
      if (info.monitor == null) return no()
      return { ok: true, action: 'click' }
    }
    const targeted = (Number.isInteger(step.id) && step.id >= 1 && step.id <= 60) ||
      (typeof step.token === 'string' && step.token.length > 0) ||
      (typeof step.browser_ref === 'string' && step.browser_ref.length > 0) ||
      (typeof step.text === 'string' && step.text.length > 0)
    return targeted ? { ok: true, action: 'click' } : no()
  }
  return no()
}

// Continuous safe keyboard steps from the start of the batch. A click may
// still prefetch alone as the first step (focus207 behavior), but it never
// extends into a multi-step prefix because it changes the interface.
export function earlyPrefix(steps, info = {}) {
  if (!Array.isArray(steps) || !steps.length) return []
  if (!earlyEligibility(steps[0], info).ok) return []
  const out = [steps[0]]
  if (steps[0].action === 'click') return out
  for (let i = 1; i < steps.length; i++) {
    const step = steps[i]
    if (!step || (step.action !== 'press' && step.action !== 'type')) break
    if (!earlyEligibility(step, info).ok) break
    out.push(step)
  }
  return out
}

const sortedValue = (value) => {
  if (Array.isArray(value)) return value.map(sortedValue)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = sortedValue(value[key])
    return out
  }
  return value
}
export function canonicalStep(step) {
  return JSON.stringify(sortedValue(step))
}

// DSH 0.4 hands block-end the re-serialized (canonical) arguments while the
// streamed deltas keep the model's original whitespace and escapes. Compare
// parsed values so formatting alone never disqualifies a running prefetch;
// only a real semantic change or unparseable text counts as "changed".
function sameArgumentsJson(rawA, rawB) {
  if (rawA === rawB) return true
  try {
    return canonicalStep(JSON.parse(rawA)) === canonicalStep(JSON.parse(rawB))
  } catch {
    return false
  }
}

export function createActPrefetcher({ toolName = 'opensky_act', start, interrupted, coalesceMs = 15 } = {}) {
  const perAgent = new WeakMap()
  const orphans = new WeakMap()
  const entries = new Set()
  const attempts = new WeakMap()
  let disposed = false
  const followupCoalesceMs = Number.isFinite(coalesceMs) && coalesceMs >= 0 ? coalesceMs : 15

  const ownerOf = (agent) => agent?.session ?? agent
  const agentMap = (agent) => {
    let map = perAgent.get(agent)
    if (!map) { map = new Map(); perAgent.set(agent, map) }
    return map
  }
  const clearCoalesce = (entry) => {
    if (!entry?.coalesceTimer) return
    clearTimeout(entry.coalesceTimer)
    entry.coalesceTimer = null
  }
  const dropEntry = (entry) => {
    clearCoalesce(entry)
    clearTimeout(entry.timer)
    entries.delete(entry)
    const map = perAgent.get(entry.agent)
    if (map?.get(entry.id) === entry) map.delete(entry.id)
  }
  const addWarning = (agent, message) => {
    const owner = ownerOf(agent)
    if (!owner) return
    const list = orphans.get(owner) || []
    list.push(message)
    orphans.set(owner, list)
  }
  const armTimer = (entry, ms = 15000) => {
    clearTimeout(entry.timer)
    entry.timerAt = Date.now() + ms
    entry.timer = setTimeout(() => { if (!entry.consumed && !entry.interrupted) interrupt(entry, 'was not executed') }, ms)
    entry.timer.unref?.()
  }
  const touchTimer = (entry) => {
    if (!entry.timer || entry.consumed || entry.interrupted) return
    if (entry.timerAt - Date.now() > 5000) return
    armTimer(entry)
  }
  const abortRecords = (entry, reason, onlyActive = false) => {
    for (const record of entry.records || []) {
      if (onlyActive && record.settled) continue
      try { record.controller?.abort?.(reason) } catch {}
    }
  }
  const interrupt = (entry, why) => {
    if (!entry || entry.interrupted || entry.consumed) return
    entry.interrupted = true
    entry.queue.length = 0
    clearCoalesce(entry)
    abortRecords(entry, new Error(`opensky_act stream ${why}`), true)
    if (!entry.started) return
    const steps = entry.records.flatMap((r) => r.steps || [])
    const actions = steps.map((step) => step?.action || 'desktop action')
    try {
      interrupted?.({
        agent: entry.agent,
        callId: entry.id,
        step: steps[0] || null,
        steps,
        why,
        settled: entry.records.every((r) => r.settled),
      })
    } catch {}
    const message = steps.length <= 1
      ? `A previous opensky_act call was interrupted while its first step was running (${actions[0] || 'desktop action'}); it may already have executed. Check the current screen before repeating it.`
      : `A previous opensky_act call was interrupted while its first ${steps.length} steps were running (${actions.join(', ')}); they may already have executed. Check the current screen before repeating it.`
    addWarning(entry.agent, message)
  }
  const newCall = (agent, index, attempt) => {
    if (attempt.firstToolIndex == null) attempt.firstToolIndex = index
    return {
      agent, index, attempt, primary: attempt.firstToolIndex === index,
      id: null, name: '', raw: '', disqualified: false, prefixClosed: false,
      plannedSteps: [], queue: [], records: [], pumping: false, coalesceTimer: null,
      streamEnded: false, started: false, failed: false, consumed: false, interrupted: false,
      status: 'pending', timer: null,
    }
  }
  const callOf = (attempt, agent, index) => {
    let entry = attempt.calls.get(index)
    if (!entry) { entry = newCall(agent, index, attempt); attempt.calls.set(index, entry) }
    return entry
  }

  function pump(entry, coalesceReady = false) {
    if (disposed || entry.pumping || entry.interrupted || entry.consumed || entry.failed) return
    if (!entry.queue.length || !entry.id || typeof start !== 'function') return
    if (entry.records.some((record) => !record.settled)) return
    // The first early step starts the moment it is complete. Follow-up batches
    // wait a short coalescing window so steps arriving back-to-back get merged
    // into the same snapshot/settle instead of launching one batch per step.
    if (entry.records.length > 0 && !coalesceReady && !entry.streamEnded) {
      if (!entry.coalesceTimer) {
        entry.coalesceTimer = setTimeout(() => {
          entry.coalesceTimer = null
          pump(entry, true)
        }, followupCoalesceMs)
        entry.coalesceTimer.unref?.()
      }
      return
    }
    clearCoalesce(entry)
    entry.pumping = true
    try {
      // Run everything already queued as one guarded batch: first step starts
      // immediately, later queued steps avoid one snapshot/settle per step.
      const jobs = entry.queue.splice(0, entry.queue.length)
      const steps = jobs.map((job) => job.step)
      const monitor = jobs.find((job) => job.monitor !== undefined)?.monitor
      const observationId = jobs.find((job) => job.observationId !== undefined)?.observationId
      let handle = null
      try {
        handle = start({
          agent: entry.agent, callId: entry.id, steps, monitor, observationId,
          hasQueuedSteps: () => !entry.interrupted && !entry.consumed && !entry.failed && entry.queue.length > 0,
        })
      } catch { handle = null }
      if (!handle?.promise) {
        entry.prefixClosed = true
        entry.queue.length = 0
        return
      }
      const record = {
        steps: Array.isArray(handle.steps) && handle.steps.length ? handle.steps : steps,
        monitor: handle.monitor,
        controller: handle.controller || null,
        promise: null, settled: false, status: 'running', value: null, error: null,
      }
      entry.records.push(record)
      entry.started = true
      entry.status = 'running'
      agentMap(entry.agent).set(entry.id, entry)
      entries.add(entry)
      armTimer(entry)
      record.promise = Promise.resolve(handle.promise).then(
        (value) => {
          record.settled = true
          record.status = entry.interrupted ? 'interrupted' : 'done'
          record.value = value
          return value
        },
        (error) => {
          record.settled = true
          record.status = 'failed'
          record.error = error
          throw error
        },
      )
      record.promise.catch(() => {})
      record.promise.then(
        (value) => {
          if (entry.interrupted || entry.consumed || entry.failed) return
          if (value?.value?.ok === false) {
            entry.failed = true
            entry.prefixClosed = true
            entry.queue.length = 0
            clearCoalesce(entry)
            return
          }
          pump(entry)
        },
        () => {
          entry.failed = true
          entry.prefixClosed = true
          entry.queue.length = 0
          clearCoalesce(entry)
        },
      )
    } finally {
      entry.pumping = false
    }
  }

  function applyScan(entry, res) {
    const first = res.steps[0]
    const info = { monitor: res.monitor, observation_id: res.observation_id }
    const waitingMonitor = first?.action === 'click' && first.effect === 'none' &&
      (first.x != null || first.y != null) && res.monitor == null && !res.objectClosed
    if (waitingMonitor) return
    const prefix = earlyPrefix(res.steps, info)
    const prev = entry.plannedSteps
    if (prefix.length > prev.length) {
      for (let i = prev.length; i < prefix.length; i++) {
        entry.queue.push({ step: prefix[i], monitor: info.monitor, observationId: info.observation_id })
      }
      entry.plannedSteps = prefix
      pump(entry)
    }
    if (prefix.length > 0) {
      if (prefix[0]?.action === 'click') entry.prefixClosed = true
      else if (res.steps.length > prefix.length) entry.prefixClosed = true
      else if (res.arrayClosed) entry.prefixClosed = true
    } else if (res.steps.length > 0) {
      entry.prefixClosed = true
    }
  }

  function onFrame(payload) {
    if (disposed) return
    const agent = payload?.agent
    const frame = payload?.frame
    if (!agent || !frame) return
    if (frame.type === 'start') {
      attempts.set(agent, { attemptId: frame.attemptId, firstToolIndex: null, calls: new Map(), byId: new Map() })
      return
    }
    if (frame.type === 'end') {
      const attempt = attempts.get(agent)
      if (frame.outcome?.kind === 'committed' && frame.outcome?.eventType === 'assistant/message') {
        if (attempt) {
          for (const entry of new Set([...attempt.calls.values(), ...attempt.byId.values()])) {
            entry.streamEnded = true
            if (entry.started && !entry.consumed && !entry.interrupted) armTimer(entry)
            if (entry.coalesceTimer) {
              clearCoalesce(entry)
              pump(entry, true)
            }
          }
        }
        attempts.delete(agent)
        return
      }
      if (attempt) for (const entry of new Set(attempt.calls.values())) interrupt(entry, 'ended without a tool call')
      attempts.delete(agent)
      return
    }
    if (frame.type !== 'chunk') return
    let attempt = attempts.get(agent)
    if (!attempt) { attempt = { attemptId: frame.attemptId, firstToolIndex: null, calls: new Map(), byId: new Map() }; attempts.set(agent, attempt) }
    const chunk = frame.chunk || {}
    if (chunk.type === 'block-start') {
      if (chunk.blockType === 'tool-call' && !attempt.calls.has(chunk.index)) callOf(attempt, agent, chunk.index)
      return
    }
    if (chunk.type === 'tool-call-delta') {
      const entry = callOf(attempt, agent, chunk.index)
      if (chunk.id) { entry.id = String(chunk.id); attempt.byId.set(entry.id, entry) }
      if (chunk.name) entry.name = chunk.name
      if (typeof chunk.argumentsDelta === 'string' && !entry.disqualified) entry.raw += chunk.argumentsDelta
      if (entry.started) touchTimer(entry)
      if (entry.name !== toolName || entry.disqualified || entry.prefixClosed || entry.interrupted || entry.consumed || !entry.primary) return
      const parsed = scanEarlySteps(entry.raw)
      if (parsed) applyScan(entry, parsed)
      return
    }
    if (chunk.type === 'block-end') {
      const block = chunk.block
      if (block?.type !== 'tool-call') return
      const entry = attempt.calls.get(chunk.index) || (block.id ? attempt.byId.get(String(block.id)) : null)
      if (!entry) return
      if (typeof block.id === 'string') { entry.id = block.id; attempt.byId.set(entry.id, entry) }
      if (typeof block.name === 'string') entry.name = block.name
      if (typeof block.arguments === 'string' && !sameArgumentsJson(block.arguments, entry.raw)) {
        if (!entry.started) entry.disqualified = true
        else {
          entry.disqualified = true
          entry.queue.length = 0
          entry.prefixClosed = true
          clearCoalesce(entry)
          abortRecords(entry, new Error('opensky_act arguments changed in block-end'), true)
        }
      }
      return
    }
    if (chunk.type === 'finish') {
      const kind = chunk.reason?.kind
      if (kind === 'error' || kind === 'aborted' || kind === 'max-tokens') {
        for (const entry of new Set(attempt.calls.values())) interrupt(entry, `finished with ${kind}`)
      }
    }
  }

  function take(agent, callId) {
    const map = agent ? perAgent.get(agent) : null
    if (!map) return null
    const id = callId != null ? String(callId) : ''
    const entry = id ? map.get(id) : null
    if (!entry || entry.consumed) return null
    entry.consumed = true
    entry.queue.length = 0
    clearCoalesce(entry)
    dropEntry(entry)
    return entry
  }

  function takeWarnings(owner) {
    const list = owner ? orphans.get(owner) : null
    if (!list?.length) return []
    orphans.delete(owner)
    return list
  }

  function dispose() {
    disposed = true
    for (const entry of new Set(entries)) {
      abortRecords(entry, new Error('opensky_act disposed'))
      entry.queue.length = 0
      dropEntry(entry)
    }
  }

  return { onFrame, take, takeWarnings, dispose }
}