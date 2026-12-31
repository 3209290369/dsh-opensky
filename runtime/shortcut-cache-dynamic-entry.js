// AppShortcutCache dynamic-scan entry methods: card lookup and scan reservation.
import { describeShortcutCard } from './shortcut-classify.js'

const DYNAMIC_SCAN_RETRY_MS = 60 * 1000

export const shortcutCacheDynamicEntryMethods = {
  // Build (first time) or reuse (cached for this session) the app's card.
  // Title changes keep the cached entry and any dynamically scanned shortcuts.
  get(app) {
    const info = describeShortcutCard(app)
    // A disposed cache (profile reload / DSH exit) is terminal: never
    // recreate entries or write the cache file from a late live callback.
    if (this.disposed) return { ...info, baseText: info.text, dynamic: [], dynamicScannedAt: 0, createdAt: 0, lastUsedAt: 0, hits: 0, text: info.text }
    const at = this.now()
    let entry = this.entries.get(info.appKey)
    let created = false
    if (!entry || entry.category !== info.category) {
      entry = { ...info, baseText: info.text, dynamic: [], dynamicScannedAt: 0, createdAt: at, lastUsedAt: at, hits: 0 }
      entry.text = this.composeText(entry)
      this.entries.set(info.appKey, entry)
      created = true
    } else if (entry.baseText !== info.text || entry.appName !== info.appName) {
      // Title changes (browser tabs, document names) refresh the in-memory label
      // but must not rewrite the cache file on every live round.
      entry.appName = info.appName
      entry.keys = info.keys
      entry.baseText = info.text
      entry.text = this.composeText(entry)
    }
    if (this.registry) {
      this.applyRegistry(entry, app)
      entry.text = this.composeText(entry)
    }
    entry.lastUsedAt = at
    entry.hits = (entry.hits || 0) + 1
    if (created) this.persist()
    return entry
  },

  // True until a scan attempt has produced a result for this cached app entry.
  needsDynamicScan(app) {
    if (this.disposed) return false
    const info = describeShortcutCard(app)
    if (this.registry) {
      try { if (this.registry.dynamicFor(app)?.fresh) return false } catch {}
    }
    const entry = this.entries.get(info.appKey)
    return !entry || !entry.dynamicScannedAt
  },

  // Reserve the one in-flight scan for an app. Returns null when already
  // scanned, already scanning, backing off, or the cache is disposed.
  beginDynamicScan(app) {
    if (this.disposed) return null
    const info = describeShortcutCard(app)
    if (this.scanning.has(info.appKey)) return null
    if (this.registry) {
      try {
        if (this.registry.dynamicFor(app)?.fresh) return null
      } catch {}
    }
    const entry = this.entries.get(info.appKey)
    if (entry?.dynamicScannedAt) return null
    const failedAt = this.scanFailures.get(info.appKey) || 0
    if (failedAt && this.now() - failedAt < DYNAMIC_SCAN_RETRY_MS) return null
    this.scanning.add(info.appKey)
    return { key: info.appKey, app, epoch: this.scanEpoch }
  },

  endDynamicScan(key, { failed = true, epoch = null } = {}) {
    if (epoch != null && epoch !== this.scanEpoch) return
    this.scanning.delete(key)
    if (failed) this.scanFailures.set(key, this.now())
  },
}