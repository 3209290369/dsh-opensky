// opensky_live pre-lock preparation: goal validation, route selection, reasoning effort,
// direct transport choice, image-model validation and fast-stream construction.
import { createFastClient } from '../fast-client.js'
import {
  readConfig, resolveLiveRoute, resolveLiveTransport, liveReasoningEffort, getAttachmentStore,
  modelSupportsImage, assertImageModel,
} from './plugin-config.js'
import { buildFastStream } from './live-transport.js'

export async function prepareLiveCall({ ctx, exec, args }) {
  const goal = typeof args?.goal === 'string' ? args.goal.trim() : ''
  if (!goal) throw Error('goal is required')
  const signal = exec.signal ?? new AbortController().signal
  if (signal.aborted) return { cancelled: true }
  const config = readConfig()
  if (config.modeError) throw Error(config.modeError)
  const attachments = getAttachmentStore(ctx)
  const llm = ctx.get?.('llm')
  if (!llm || typeof llm.stream !== 'function') throw Error('the llm service is unavailable for live mode')
  let routed
  try { routed = exec.agent?.session?.requestHeader?.()?.config } catch {}
  const provider = routed?.provider ?? exec.agent?.options?.provider
  const model = routed?.model ?? exec.agent?.options?.model
  if (provider === undefined || model === undefined) throw Error('the current model route could not be resolved')
  // Live route: resolveLiveRoute — by default follow the session model;
  // explicit config/env override; "auto" mode falls back to a faster profile
  // vision model only when the session route is a known-slow one.
  // Route selection, reasoning effort and image validation share one lookup
  // per model in this call, never across sessions or configuration changes.
  const models = new Map()
  const lookup = (p, m) => {
    const key = JSON.stringify([p, m])
    if (!models.has(key)) models.set(key, Promise.resolve().then(() => llm.resolveModelInfo(p, m, signal)))
    return models.get(key)
  }
  const canUse = async (p, m) => {
    try {
      const info = await lookup(p, m)
      return modelSupportsImage(info)
    } catch { return false }
  }
  const liveCfg = config.live ? { live: config.live } : null
  const chosen = await resolveLiveRoute({ sessionProvider: provider, sessionModel: model, cfg: liveCfg, env: process.env, canUse })
  if (signal.aborted) return { cancelled: true }
  let liveProvider = chosen.provider
  let liveModel = chosen.model
  let routeSource = chosen.source
  let effort = await liveReasoningEffort(ctx, exec, liveProvider, liveModel, routed?.reasoningEffort, liveCfg?.live?.effort, lookup)
  if (signal.aborted) return { cancelled: true }
  // Low-latency transport: talk to the model's OpenAI-compatible gateway
  // directly (openai-completions or openai-responses; same route/model/key
  // from the DSH profile). Falls back to ctx.llm.stream when the route is
  // not a gateway type we speak directly, its key cannot be read, or the
  // first direct attempt fails before emitting anything.
  // DSH_OPENSKY_TRANSPORT=dsh forces the old path.
  let client = null
  const transportPref = process.env.DSH_OPENSKY_TRANSPORT
  {
    const picked = await resolveLiveTransport({
      provider: liveProvider, model: liveModel, routeSource, transportPref,
      makeClient: (p, m) => createFastClient({ ctx, provider: p, model: m, reasoningEffort: effort }),
    })
    client = picked.client
  }
  if (signal.aborted) return { cancelled: true }
  try {
    await assertImageModel(ctx, exec, liveProvider, liveModel, lookup)
  } catch (error) {
    if (signal.aborted) return { cancelled: true }
    throw error
  }
  if (signal.aborted) return { cancelled: true }
  const fastBuilt = await buildFastStream({
    ctx, exec, llm, config, liveProvider, liveModel, effort, routeSource, routed, liveCfg, signal, lookup, canUse, client,
  })
  if (fastBuilt.cancelled || signal.aborted) return { cancelled: true }
  const { fastStream, transport } = fastBuilt
  return {
    goal, signal, config, attachments, llm, liveProvider, liveModel, effort, routeSource, liveCfg, client, fastStream, transport,
  }
}