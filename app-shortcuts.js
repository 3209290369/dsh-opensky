// Per-app shortcut knowledge cards with a short-lived session cache.
// The first time an app is seen, classify it from its window title / class /
// process and build a COMPLETE shortcut card for that app family. The card is
// cached in memory + a temp JSON file (tagged with this DSH pid) and injected
// into every live round so the inner model uses the app's full keyboard
// vocabulary instead of guessing clicks. The cache is cleared 5 minutes after
// the last live session stops and immediately when DSH exits (stale files from
// dead pids are discarded on startup).
// Implementation lives in runtime/shortcut-*.js and shortcut-cache-*.js; this
// file keeps the public exports, constructor and method installation.
import { join } from 'node:path'
import { SHORTCUT_CACHE_TTL_MS } from './runtime/shortcut-profiles.js'
import { shortcutCacheCoreMethods } from './runtime/shortcut-cache-core.js'
import { shortcutCacheDynamicMethods } from './runtime/shortcut-cache-dynamic.js'

export { SHORTCUT_CACHE_TTL_MS, MAX_DYNAMIC_SHORTCUTS, RESIDENT_SHORTCUTS } from './runtime/shortcut-profiles.js'
export { classifyApp, describeShortcutCard } from './runtime/shortcut-classify.js'

export class AppShortcutCache {
  constructor({ dataDir = null, ttlMs = SHORTCUT_CACHE_TTL_MS, now = () => Date.now(), registry = null } = {}) {
    this.dataDir = dataDir
    this.file = dataDir ? join(dataDir, 'app-shortcuts.cache.json') : null
    this.ttlMs = ttlMs
    this.now = now
    this.registry = registry
    this.entries = new Map()
    this.activeRuns = 0
    this.timer = null
    this.scanning = new Set()
    this.scanFailures = new Map()
    this.scanEpoch = 0
    this.disposed = false
    this.ownerPid = process.pid
    this.load()
    this.onExit = () => this.clear('dsh-exit')
    try { process.once('exit', this.onExit) } catch {}
  }
}

for (const group of [shortcutCacheCoreMethods, shortcutCacheDynamicMethods]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(AppShortcutCache.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
