// Plugin host state shared by opensky_command and opensky_live: driver lifecycle,
// per-conversation pending snapshots, shortcut caches, desktop lock, approval helper,
// prewarm and disposal. One instance is created per registerPlugin() call.
import { readConfig } from './plugin-config.js'
import { desktopQueue } from './session.js'
import { createApprover } from './plugin-approval.js'
import { createShortcutHost } from './plugin-shortcuts.js'
import { createPendingStore } from './plugin-pending.js'

export function createPluginHost(ctx, { Driver }) {
  let prewarmTimer = null
  let driver = null
  let bounds = null
  let starting = null
  let disposed = false
  let driverGeneration = 0
  let activeTakeover = null
  const disposeHooks = []
  const shortcuts = createShortcutHost()

  // One desktop at a time across ALL tool calls (opensky_command + opensky_live +
  // opensky_act from any conversation); desktopSeq lets the act cache tell
  // whether another tool touched the desktop between its calls.
  const queue = desktopQueue()
  let desktopSeq = 0
  async function withDesktopLock(fn, signal) {
    try { return await queue(fn, signal) } finally { desktopSeq++ }
  }
  // Only the next command in this conversation may consume a desktop snapshot.
  // Keep one entry per conversation so another session's command cannot consume
  // or clear it. Never retain the old approval callback, cancellation signal or
  // config.
  const pending = createPendingStore()
  const { clearPending, clearAllPending, getPending, setPending } = pending

  async function ensureDriver() {
    if (disposed) throw Error('dsh-opensky disposed')
    if (driver && driver.cancelled) {
      try { driver.stop() } catch {}
      driver = null
      bounds = null
    }
    if (driver && bounds) return { driver, bounds }
    if (driver && !bounds) {
      // Never overwrite a live helper with a second one when bounds is missing.
      try { driver.stop() } catch {}
      driver = null
    }
    if (!starting) {
      const gen = driverGeneration
      starting = (async () => {
        if (disposed || gen !== driverGeneration) throw Error('dsh-opensky disposed')
        const { dataDir, slow } = readConfig()
        const fresh = new Driver({ dataDir, slow })
        try {
          await fresh.start()
          const b = await fresh.bounds()
          // Publish only after both start and bounds() succeeded; a failed
          // startup must not leak a helper process or leave a half-initialized
          // driver behind for the next call. If the plugin was disposed or the
          // driver was reset while startup was in flight, stop the fresh helper
          // instead of publishing a zombie process.
          if (disposed || gen !== driverGeneration) {
            try { fresh.stop() } catch {}
            throw Error('dsh-opensky disposed')
          }
          driver = fresh
          bounds = b
          return { driver, bounds }
        } catch (e) {
          try { fresh.stop() } catch {}
          throw e
        }
      })().finally(() => { starting = null })
    }
    return starting
  }

  function makeApprover(exec) {
    return createApprover(ctx, exec)
  }

  function prewarm() {
    if (process.env.DSH_OPENSKY_PREWARM === '0') return
    prewarmTimer = setTimeout(() => {
      withDesktopLock(async () => {
        if (disposed) return
        const { driver: drv } = await ensureDriver()
        if (!disposed) await drv.call('warm').catch(() => {})
      }).catch(() => {})
    }, 800)
    prewarmTimer.unref?.()
  }

  function onDispose(fn) { if (typeof fn === 'function') disposeHooks.push(fn) }

  function dispose() {
    disposed = true
    for (const fn of disposeHooks.splice(0)) { try { fn() } catch {} }
    clearAllPending()
    driverGeneration++
    if (prewarmTimer) clearTimeout(prewarmTimer)
    prewarmTimer = null
    try { activeTakeover?.stop() } catch {}
    activeTakeover = null
    shortcuts.dispose()
    try { driver?.stop() } catch {}
    driver = null
    bounds = null
  }

  return {
    withDesktopLock,
    ensureDriver,
    makeApprover,
    clearPending,
    clearAllPending,
    getPending,
    setPending,
    getShortcutCache: shortcuts.getShortcutCache,
    getShortcutRegistry: shortcuts.getShortcutRegistry,
    getLaunchIndex: shortcuts.getLaunchIndex,
    prewarm,
    dispose,
    onDispose,
    isDisposed: () => disposed,
    get desktopSeq() { return desktopSeq },
    get driver() { return driver },
    get activeTakeover() { return activeTakeover },
    set activeTakeover(value) { activeTakeover = value },
  }
}