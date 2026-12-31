// dsh-opensky — an Opensky-style desktop agent plugin for DeepSeek Harness (DSH).
// Architecture reverse-engineered from Opensky 0.9.2 (MIT): see README.md.
import { WindowsDriver } from './driver.js'
import { effects } from './cost.js'
import { createPluginHost } from './runtime/plugin-host.js'
import { createActTool } from './runtime/tool-act.js'
import { createCommandTool } from './runtime/tool-command.js'
import { createLiveTool } from './runtime/tool-live.js'
import { instructions } from './runtime/plugin-contracts.js'

import {
  DEFAULT_SLOW_LIVE_ROUTES, readConfig, readLiveConfig, resolveLiveRoute, resolveLiveTransport,
  resolveHedgeRoutes, stepLabel, modelSupportsImage, assertImageModel, bindDriverAbort,
} from './runtime/plugin-config.js'

export {
  DEFAULT_SLOW_LIVE_ROUTES, readConfig, readLiveConfig, resolveLiveRoute, resolveLiveTransport,
  resolveHedgeRoutes, stepLabel, modelSupportsImage, assertImageModel, bindDriverAbort,
}

export const name = 'dsh-opensky'
export const inject = ['systemPrompt', 'tools']

export function apply(ctx) {
  return registerPlugin(ctx)
}

export function registerPlugin(ctx, { Driver = WindowsDriver, overlay } = {}) {
  const host = createPluginHost(ctx, { Driver })
  ctx.tools.register(createActTool(host, ctx))
  ctx.tools.register(createCommandTool(host, { overlay }))
  ctx.tools.register(createLiveTool(host, ctx))
  ctx.systemPrompt.section({ name, order: 55, text: instructions })

  // Stop the helper when the plugin is disposed/reloaded, and warm it right after
  // plugin load so the first action does not pay the ~1 s helper spawn cost.
  try {
    if (ctx && 'effect' in ctx && typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        host.dispose()
      }, 'dsh-opensky: desktop helper')
      host.prewarm()
    }
  } catch {}
}

export { effects }
