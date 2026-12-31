// opensky_live result shaping and UI projection helpers.

export const cancelledLiveValue = () => ({
  say: '',
  reason: 'cancelled',
  rounds: 0,
  elapsedMs: 0,
  notes: ['Cancelled by user.'],
  log: [],
  image: 'not-attached: no screenshot',
})

export const cancelledLiveOutcome = () => ({
  say: '',
  reason: 'cancelled',
  error: '',
  notes: ['Cancelled by user.'],
  rounds: 0,
  log: [],
  lastImage: null,
  elapsedMs: 0,
})

export function buildLiveResult(args, out, liveOutput) {
  const value = {
    say: out.say || '',
    reason: out.reason,
    stats: out.stats,
    rounds: out.rounds,
    elapsedMs: out.elapsedMs,
    notes: out.notes,
    log: out.log,
    image: out.lastImage ? 'attached' : 'not-attached: no screenshot',
    ...(out.workflowDraft ? { workflowDraft: out.workflowDraft } : {}),
  }
  if (out.error) value.error = out.error
  if (!out.lastImage) return { value, content: null }
  const text = liveOutput.render(args, value)[0].text
  return {
    value,
    content: [
      { type: 'text', text },
      { type: 'image', attachment: out.lastImage },
    ],
  }
}

export function takeLiveProjection(projections, exec, result) {
  const projection = projections.get(exec)
  if (!projection) return undefined
  projections.delete(exec)
  if (result?.isError) return undefined
  return projection.content
}