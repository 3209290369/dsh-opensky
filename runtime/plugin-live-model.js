// Live model checks: reasoning effort selection, model image capability and abort-safe verification.
// Speed first: the inner live loop answers with the cheapest effort the model
// declares (default "low"; live.effort or DSH_OPENSKY_LIVE_EFFORT can request
// minimal/low/medium/high/max/inherit — env wins over config). g8/gpt-6.3-astra
// at low already uses the UIA/controls hints well; the big latency is gateway
// TTFC.
export async function liveReasoningEffort(ctx, exec, provider, model, routedEffort, cfgEffort = null, lookup = null) {
  const setting = String(process.env.DSH_OPENSKY_LIVE_EFFORT || cfgEffort || 'low').trim().toLowerCase()
  if (setting === 'inherit') return routedEffort
  let efforts
  try {
    const info = lookup ? await lookup(provider, model) : await ctx.get?.('llm')?.resolveModelInfo?.(provider, model, exec.signal)
    efforts = info?.reasoning?.efforts?.map((e) => e?.id).filter((id) => typeof id === 'string')
  } catch {}
  if (!Array.isArray(efforts) || !efforts.length) return setting === 'inherit' ? routedEffort : undefined
  if (efforts.includes(setting)) return setting
  const order = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'max'].filter((id) => efforts.includes(id))
  // The requested level is not declared by this model: stay on the fast side.
  return order[0] ?? efforts[0] ?? routedEffort
}

export function getAttachmentStore(ctx) {
  const attachments = ctx.get?.('attachments')
  if (!attachments) throw Error('no attachment store is mounted')
  return attachments
}

export function modelSupportsImage(info) {
  const modalities = Array.isArray(info?.inputModalities)
    ? info.inputModalities
    : (Array.isArray(info?.input) ? info.input : [])
  return modalities.includes('image')
}

// Verify the route that live actually uses (which may differ from the session
// route via fixed/auto/session fallback) can accept screenshots.
export async function assertImageModel(ctx, exec, provider, model, lookup = null) {
  const llm = ctx.get?.('llm')
  if (!llm) throw Error('the current model route could not be resolved')
  let info
  try {
    info = lookup ? await lookup(provider, model) : await llm.resolveModelInfo(provider, model, exec.signal)
  } catch (error) {
    // A cancelled tool call is not a broken model route: preserve the abort
    // (AbortError / signal.reason) so the caller can return reason:'cancelled'
    // instead of reporting a misleading verification failure.
    if (exec?.signal?.aborted) {
      if (exec.signal.reason instanceof Error) throw exec.signal.reason
      if (error?.name === 'AbortError') throw error
      const aborted = Error('Aborted')
      aborted.name = 'AbortError'
      throw aborted
    }
    throw Error('the current model route could not be verified')
  }
  if (!modelSupportsImage(info)) {
    throw Error(`model "${model}" does not declare image input; opensky_live needs a vision model every round. Switch to a session model with image input, or configure a vision-capable live.fallback (or live.mode "fixed" with live.provider / live.model) in config.json.`)
  }
}
