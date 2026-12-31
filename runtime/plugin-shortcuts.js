// Session-scoped shortcut artifacts: persistent registry, per-app shortcut cache and launch index.
import { ShortcutRegistry } from './shortcut-registry.js'
import { LaunchShortcutIndex } from './launch-shortcuts.js'
import { AppShortcutCache } from '../app-shortcuts.js'

export function createShortcutHost() {
  // Session-scoped per-app shortcut cards. Cleared 5 min after the last live
  // run stops and on DSH exit; stale files from dead pids are discarded.
  let shortcutCache = null
  let shortcutRegistry = null
  let shortcutCacheDir = null
  const launchIndex = new LaunchShortcutIndex()
  function getShortcutCache(dir) {
    if (!shortcutCache || shortcutCacheDir !== dir) {
      // Dispose the previous cache so its exit listener and pending clear timer
      // do not outlive the dataDir change (and the old session cache file is
      // removed). The persistent shortcut registry keeps user overrides/scans.
      try { shortcutCache?.dispose?.() } catch {}
      try { shortcutRegistry?.flush?.() } catch {}
      shortcutRegistry = new ShortcutRegistry({ dataDir: dir })
      shortcutCache = new AppShortcutCache({ dataDir: dir, registry: shortcutRegistry })
      shortcutCacheDir = dir
    }
    return shortcutCache
  }
  function getShortcutRegistry(dir) {
    getShortcutCache(dir)
    return shortcutRegistry
  }
  function getLaunchIndex() {
    return launchIndex
  }
  function dispose() {
    try { shortcutCache?.dispose?.() } catch {}
    try { shortcutRegistry?.flush?.() } catch {}
    shortcutCache = null
    shortcutRegistry = null
    shortcutCacheDir = null
  }
  return { getShortcutCache, getShortcutRegistry, getLaunchIndex, dispose }
}