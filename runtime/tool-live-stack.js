// opensky_live desktop stack construction inside the global desktop lock.
import { join } from 'node:path'
import { appendDiag } from './diagnostics.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner } from '../live.js'
import { BrowserCDP } from '../browser-cdp.js'

export function createLiveStack({
  host, config, exec, signal, drv, bounds, llm, attachments,
  liveProvider, liveModel, effort, liveCfg, fastStream, client, transport, routeSource,
}) {
  const guard = new Guard({
    driver: drv,
    bounds,
    approve: host.makeApprover(exec),
    platform: process.platform,
    review: config.review,
    settle: config.settle,
    security: config.security,
    observationTtl: liveCfg?.live?.observationTtlMs,
  })
  guard.dataDir = config.dataDir
  const browserLane = new BrowserCDP({
    endpoint: config.browser.cdpUrl,
    maxElements: config.browser.maxElements,
    disabled: !config.browser.enabled,
    log: (entry) => appendDiag(join(config.dataDir, 'live.log'), entry),
  })
  const registry = host.getShortcutRegistry(config.dataDir)
  const engine = new Engine({
    driver: drv, guard, signal, platform: process.platform, dataDir: config.dataDir, mode: config.mode,
    browser: browserLane, shortcutRegistry: registry, launchIndex: host.getLaunchIndex(),
  })
  engine.typeMode = config.typeMode
  const runner = new LiveRunner({
    llm,
    route: {
      provider: liveProvider, model: liveModel,
      ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    },
    attachments,
    engine,
    driver: drv,
    uiaHints: liveCfg?.live?.uiaHints !== false && process.env.DSH_OPENSKY_UIA_HINTS !== '0',
    som: liveCfg?.live?.som !== false && process.env.DSH_OPENSKY_SOM !== '0',
    keepImages: liveCfg?.live?.keepImages,
    snapMaxEdge: liveCfg?.live?.snapMaxEdge,
    snapQuality: liveCfg?.live?.snapQuality,
    snapCrop: liveCfg?.live?.snapCrop,
    stepVerify: liveCfg?.live?.stepVerify === true || process.env.DSH_OPENSKY_STEP_VERIFY === '1',
    liveSettleMs: liveCfg?.live?.settleMs,
    memory: liveCfg?.live?.memory !== false && process.env.DSH_OPENSKY_MEMORY !== '0',
    workingMemoryRounds: liveCfg?.live?.memoryWindow,
    memorySummaryEvery: liveCfg?.live?.summaryEvery,
    memoryMaxChars: liveCfg?.live?.memoryMaxChars,
    logFile: join(config.dataDir, 'live.log'),
    dataDir: config.dataDir,
    shortcutCache: host.getShortcutCache(config.dataDir),
    fastStream,
    transport: transport === 'direct'
      ? `direct:${client.constructor.name === 'ResponsesClient' ? 'responses' : client.constructor.name === 'GoogleGenerativeAIClient' ? 'google-generative-ai' : 'completions'}`
      : 'dsh',
    routeSource,
    browser: browserLane,
  })
  return { browserLane, engine, runner }
}