// Live (Opensky-style realtime) runner for dsh-opensky.
//
// Opensky's Gemini live path keeps a screenshot frame attached to the turn,
// consumes the model's response as a stream, validates the complete batch once
// the stream finishes, then runs it and feeds the fresh screen back into the
// same session and continues without waiting for the user. This module
// reproduces that loop on top of DSH's own `llm.stream` service, so it runs on
// the current DSH session model instead of a separate app / model / floating bar.
// Implementation lives in runtime/live-*.js; this file keeps the public exports
// and constructor.
import { RoundHistory } from './runtime/memory.js'
import { liveFrameMethods } from './runtime/live-frames.js'
import { liveHintMethods } from './runtime/live-hints.js'
import { liveCallMethods } from './runtime/live-call.js'
import { liveReplyMethods } from './runtime/live-reply.js'
import { liveLoopMethods } from './runtime/live-loop.js'

export {
  desktopParameters, desktopDeclaration, liveInstructions, normalizeMonitorArg, formatStepResults,
} from './runtime/live-contract.js'
export { compactStepLabel, extractGoalConstraints } from './runtime/memory.js'

export class LiveRunner {
  /**
   * @param {object} deps
   * @param {{stream:(options:object)=>AsyncIterable<object>}} deps.llm DSH llm service
   * @param {{provider:string, model:string, reasoningEffort?:string}} deps.route
   * @param {{saveImages:(blocks:object[])=>Promise<any[]>}} deps.attachments
   * @param {{exclusive:(fn:Function)=>Promise<any>, runSteps:(steps:object[],opts?:object)=>Promise<object>}} deps.engine
   * @param {{snap:(opts?:object)=>{jpeg:Buffer}, activity:()=>Promise<{idle?:number}>}} deps.driver
   * @param {number} [deps.snapMaxEdge]
   * @param {number} [deps.snapQuality]
   * @param {(entry:object)=>void} [deps.onProgress]
   */
  constructor({ llm, route, attachments, engine, driver, snapMaxEdge = 900, snapQuality = 68, snapCrop = null, uiaHints = true, som = true, stepVerify = false, liveSettleMs = null, onProgress, logFile = null, fastStream = null, transport = null, routeSource = null, shortcutCache = null, browser = null, memory = true, workingMemoryRounds = null, memorySummaryEvery = null, memoryMaxChars = null, keepImages = 2, dataDir = null }) {
    this.dataDir = dataDir
    const count = Number(process.env.DSH_OPENSKY_PRUNE === '1' ? 1 : process.env.DSH_OPENSKY_KEEP_IMAGES || keepImages)
    this.keepImages = Number.isInteger(count) && count >= 1 && count <= 10 ? count : 2
    this.llm = llm
    this.route = route
    this.attachments = attachments
    this.engine = engine
    this.driver = driver
    this.browser = browser || engine?.browser || null
    this.shortcutCache = shortcutCache
    const edgeRaw = snapMaxEdge === null || snapMaxEdge === undefined || snapMaxEdge === '' ? NaN : Number(snapMaxEdge)
    this.snapMaxEdge = Number.isFinite(edgeRaw) ? Math.max(320, Math.min(2000, Math.round(edgeRaw))) : 900
    const qualityRaw = snapQuality === null || snapQuality === undefined || snapQuality === '' ? NaN : Number(snapQuality)
    this.snapQuality = Number.isFinite(qualityRaw) ? Math.max(20, Math.min(95, Math.round(qualityRaw))) : 68
    this.uiaHints = uiaHints !== false
    this.som = som !== false && process.env.DSH_OPENSKY_SOM !== '0'
    this.stepVerify = stepVerify === true
    const settleCfg = liveSettleMs === null || liveSettleMs === undefined || liveSettleMs === '' ? NaN : Number(liveSettleMs)
    this.liveSettleMs = Number.isFinite(settleCfg) ? Math.max(0, Math.min(2000, settleCfg)) : null
    this.onProgress = onProgress
    this.logFile = logFile
    this.routeSource = routeSource
    this.history = new RoundHistory({ memory, workingMemoryRounds, memorySummaryEvery, memoryMaxChars }, entry => this.diag(entry))
    this.memory = null
    // Optional low-latency stream function (direct gateway HTTP). Receives the
    // same options as llm.stream plus imageData (ref → base64 JPEG); returns
    // DSH-shaped chunks. When it is null, DSH's own llm.stream is used.
    this.fastStream = fastStream
    this.transport = transport || (fastStream ? 'direct' : 'dsh')
    // Screenshot bytes by attachment ref so the direct transport can inline
    // them without DSH's attachment re-encoding step. Map (not WeakMap): DSH
    // refs may be objects or strings; a WeakMap silently throws on a string ref
    // (the catch below would drop the image from every direct-transport call).
    this.imageData = new Map()
    this.baseline = null
    this.busy = false // true while our own desktop call is executing (watcher must not see our own input as takeover)
    this.currentObsId = null
    // Snapshot pipeline: 900px preview by default; crop to the foreground window
    // when it is clearly smaller than the screen; reuse the previous frame when
    // window + UIA tree + coarse visual hash are unchanged.
    const cropEnv = process.env.DSH_OPENSKY_CROP
    this.snapCrop = snapCrop || (cropEnv === '0' || cropEnv === 'full' ? 'full' : cropEnv === 'window' ? 'window' : 'auto')
    this.latestZoom = null
    this.frameDetails = new WeakMap()
    this.zoomBlocks = new WeakSet()
    this.lastSnap = null
    // Set when waitScreenSettled ended on two matching lightweight samples;
    // the next snapshot may adopt that host-side frame instead of recapturing.
    this._settleSampleReuse = false
    // Multi-monitor preference: "auto" follows the foreground window's monitor,
    // "primary", "all" (whole virtual desktop) or a 1-based monitor index.
    this.monitor = 'auto'
    const gb = engine?.guard?.bounds
    this.screenBounds = gb && Number.isFinite(gb.x) && Number.isFinite(gb.width)
      ? { x: gb.x, y: gb.y, width: gb.width, height: gb.height }
      : null
  }
}

for (const group of [
  liveFrameMethods,
  liveHintMethods,
  liveCallMethods,
  liveReplyMethods,
  liveLoopMethods,
]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(LiveRunner.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
