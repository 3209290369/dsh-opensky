// Live model routing: env/config precedence, fixed/auto/session fallback and hedge candidates.
// Live model routing (which model opensky_live uses INSIDE its loop; always
// one of the user's own DSH profile routes, never a built-in model).
// Precedence:
//   1. env DSH_OPENSKY_PROVIDER + DSH_OPENSKY_MODEL  (fixed)
//   2. <dataDir>/config.json  "live": {
//        "mode": "auto"            ← default when config has no provider/model:
//             follow the session model; if the session route is listed in
//             "slowRoutes" (generic default: [] = none) use "fallback" instead.
//             Example: a gateway whose flash model takes 10–52 s per image
//             round can be listed together with a faster multimodal fallback:
//             "slowRoutes": ["deep/deepseek-v4.1-flash"],
//             "fallback": { "provider": "c", "model": "gpt-6.2-sol" }
//        "mode": "session"         ← follow the session model even if slow;
//             only when it cannot accept images and fallback is usable, use
//             fallback (live sends a screenshot every round).
//        "mode": "fixed"           ← prefer live.provider / live.model, then
//             usable fallback, then the session route (same chain as before);
//             "fixed" without provider/model is a config error.
//        "provider"/"model"        ← legacy shorthand for fixed mode
//        "slowRoutes": [], "fallback": { ... }
//   3. no config → session model.
// The session route is re-read on every opensky_live call, so switching the
// DSH conversation model takes effect on the next call automatically.
export const DEFAULT_SLOW_LIVE_ROUTES = []

export async function resolveLiveRoute({ sessionProvider, sessionModel, cfg, env = process.env, canUse }) {
  const envP = String(env.DSH_OPENSKY_PROVIDER || '').trim()
  const envM = String(env.DSH_OPENSKY_MODEL || '').trim()
  if (envP && envM) return { provider: envP, model: envM, source: 'env' }
  const live = cfg?.live && typeof cfg.live === 'object' ? cfg.live : null
  if (!live) return { provider: sessionProvider, model: sessionModel, source: 'session' }
  const str = (v) => (v === undefined || v === null ? '' : String(v).trim())
  const fixed = str(live.provider) && str(live.model) ? { provider: str(live.provider), model: str(live.model) } : null
  const fbRaw = live.fallback && typeof live.fallback === 'object' ? live.fallback : null
  const fallback = fbRaw && str(fbRaw.provider) && str(fbRaw.model) ? { provider: str(fbRaw.provider), model: str(fbRaw.model) } : fixed
  const mode = str(live.mode).toLowerCase() || (fixed ? 'fixed' : 'auto')
  if (!['auto', 'session', 'fixed'].includes(mode)) {
    throw Error(`live.mode "${mode.slice(0, 32)}" is not supported; use "auto", "session" or "fixed" in config.json`)
  }
  const usable = async (r) => r && (await canUse(r.provider, r.model))
  if (mode === 'fixed' && !fixed) {
    throw Error('live.mode is "fixed" but live.provider / live.model are not configured in config.json')
  }
  if (mode === 'fixed') {
    if (await usable(fixed)) return { ...fixed, source: 'fixed' }
    if (await usable(fallback)) return { ...fallback, source: 'fallback' }
    return { provider: sessionProvider, model: sessionModel, source: 'session' }
  }
  if (mode === 'session') {
    // "session" means strict preference for the session model (even when slow),
    // not a suicide pact: live sends a screenshot every round, so a text-only
    // session model falls back to a configured vision fallback if one is usable.
    if (await usable({ provider: sessionProvider, model: sessionModel })) {
      return { provider: sessionProvider, model: sessionModel, source: 'session' }
    }
    if (await usable(fallback)) return { ...fallback, source: 'fallback' }
    return { provider: sessionProvider, model: sessionModel, source: 'session' }
  }
  // auto: follow the session model unless it is a known-slow route
  const slowList = Array.isArray(live.slowRoutes) ? live.slowRoutes.map((x) => String(x)) : DEFAULT_SLOW_LIVE_ROUTES
  const key = `${sessionProvider}/${sessionModel}`
  const slow = slowList.some((r) => r === key || r === sessionProvider)
  if (!slow && (await usable({ provider: sessionProvider, model: sessionModel }))) {
    return { provider: sessionProvider, model: sessionModel, source: 'session' }
  }
  if (await usable(fallback)) return { ...fallback, source: 'fallback' }
  return { provider: sessionProvider, model: sessionModel, source: 'session' }
}

// Routes that may be raced against the primary stream when it stalls. A
// session-routed run must never switch to a different model: hedging is then
// limited to hedgedStream's own fresh retry of the same primary route.
// Pick an optional direct transport without ever changing the already resolved
// live route. When direct transport is disabled/unavailable, the chosen route
// (session / fixed / env / fallback) is still streamed through DSH's own
// llm.stream; silently switching a fixed/env override back to the session
// model would ignore the user's configured route.
export async function resolveLiveTransport({ provider, model, routeSource, transportPref, makeClient }) {
  const pref = String(transportPref ?? '').trim().toLowerCase()
  let client = null
  if (pref !== 'dsh') {
    try { client = await makeClient(provider, model) } catch {}
  }
  return {
    provider, model, routeSource, client,
    transport: client ? 'direct' : 'dsh',
  }
}

export function resolveHedgeRoutes({ cfg, routeSource, primaryProvider, primaryModel }) {
  if (routeSource === 'session') return []
  const live = cfg?.live && typeof cfg.live === 'object' ? cfg.live : null
  if (!live) return []
  const out = []
  for (const raw of [live.hedge, live.fallback]) {
    if (!raw || typeof raw !== 'object') continue
    const provider = String(raw.provider ?? '').trim()
    const model = String(raw.model ?? '').trim()
    if (!provider || !model) continue
    if (provider === primaryProvider && model === primaryModel) continue
    if (out.some((x) => x.provider === provider && x.model === model)) continue
    out.push({ provider, model })
  }
  return out
}
