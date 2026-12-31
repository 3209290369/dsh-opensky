// Execution engine for dsh-opensky: runs validated step batches through the
// Opensky-style guard and Windows driver; also serves the local fast path.
// Implementation lives in runtime/engine-*.js; this file keeps the public
// exports, constructor and static helpers.
import { LocalCommands } from './commands.js'
import { showOverlay } from './ui.js'
import { engineCoreMethods, engineStaticMethods } from './runtime/engine-core.js'
import { engineWaitMethods } from './runtime/engine-wait.js'
import { engineZoomMethods } from './runtime/engine-zoom.js'
import { engineStepMethods } from './runtime/engine-steps.js'
import { enginePerformMethods } from './runtime/engine-perform.js'
import { engineCommandMethods } from './runtime/engine-commands.js'

export { CLICK_NUMBER_RE, isBuiltinCommand } from './runtime/engine-commands.js'

export class Engine {
  constructor({ driver, guard, signal, platform = 'win32', dataDir, overlay = showOverlay, mode = 'local', browser = null, shortcutRegistry = null, launchIndex = null }) {
    this.driver = driver
    this.guard = guard
    this.signal = signal
    this.platform = platform
    this.dataDir = dataDir
    this.overlay = overlay
    this.browser = browser || null
    this.shortcutRegistry = shortcutRegistry || null
    this.launchIndex = launchIndex || null
    const m = String(mode || 'local').trim().toLowerCase()
    this.mode = m === 'borrow' || m === 'low-disruption' ? 'borrow' : 'local'
    this.local = new LocalCommands(guard.now ?? (() => performance.now()))
    this.lock = Promise.resolve()
    this._lastTypeBrowser = false
    // Set once any step reaches perform(); callers use it to tell a pre-action
    // rejection (approval denied, stale/unknown target) apart from a failure
    // after input may already have reached the desktop.
    this.actionStarted = false
  }
}

for (const group of [
  engineCoreMethods,
  engineWaitMethods,
  engineZoomMethods,
  engineStepMethods,
  enginePerformMethods,
  engineCommandMethods,
]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(Engine.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
for (const [name, fn] of Object.entries(engineStaticMethods)) {
  Object.defineProperty(Engine, name, { value: fn, writable: true, configurable: true })
}
