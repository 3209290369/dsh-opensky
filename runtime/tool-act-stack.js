// opensky_act desktop stack construction: Guard + Engine + LiveRunner without an inner vision model.
import { join } from 'node:path'
import { appendDiag } from './diagnostics.js'
import { Guard } from '../guard.js'
import { Engine } from '../engine.js'
import { LiveRunner } from '../live.js'
import { BrowserCDP } from '../browser-cdp.js'

export function createActStack({ host, config, exec, signal, drv, bounds, attachments }) {
  const guard = new Guard({
    driver: drv,
    bounds,
    approve: host.makeApprover(exec),
    platform: process.platform,
    review: config.review,
    settle: config.settle,
    security: config.security,
    observationTtl: config.live?.observationTtlMs,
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
  const liveCfg = config.live ? { live: config.live } : null
  const runner = new LiveRunner({
    llm: null,
    route: null,
    attachments,
    engine,
    driver: drv,
    uiaHints: liveCfg?.live?.uiaHints !== false && process.env.DSH_OPENSKY_UIA_HINTS !== '0',
    som: liveCfg?.live?.som !== false && process.env.DSH_OPENSKY_SOM !== '0',
    snapMaxEdge: liveCfg?.live?.snapMaxEdge,
    snapQuality: liveCfg?.live?.snapQuality,
    snapCrop: liveCfg?.live?.snapCrop,
    stepVerify: liveCfg?.live?.stepVerify === true || process.env.DSH_OPENSKY_STEP_VERIFY === '1',
    liveSettleMs: liveCfg?.live?.settleMs,
    memory: false,
    logFile: join(config.dataDir, 'live.log'),
    dataDir: config.dataDir,
    shortcutCache: host.getShortcutCache(config.dataDir),
    browser: browserLane,
  })
  return { guard, engine, runner, browserLane }
}