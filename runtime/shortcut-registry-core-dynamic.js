// Shortcut registry dynamic entries: app fingerprint cache and dynamic shortcut merge.
import { MAX_DYNAMIC_SHORTCUTS } from '../app-shortcuts.js'
import { MAX_ENTRIES_PER_APP, cleanScannedChord, cleanUse, fingerprintApp } from './shortcut-registry-shared.js'

export const shortcutRegistryDynamicMethods = {
  fingerprint(app) {
    return fingerprintApp(app, { now: this.now, fsImpl: this.fsImpl, locale: this.locale })
  },

  // Snapshot of current app identity; invalidates stale dynamic entries when
  // the executable fingerprint (file size/mtime, version, locale, class) changes.
  getApp(app) {
    const fp = this.fingerprint(app)
    const entry = this.data.apps[fp.appKey]
    if (entry && entry.signature && entry.signature !== fp.signature) {
      entry.dynamic = []
      entry.dynamicScannedAt = 0
      entry.signature = fp.signature
      entry.category = fp.category
      this.persistCache()
    }
    return fp
  },

  appEntry(app, create = false) {
    const fp = this.getApp(app)
    let entry = this.data.apps[fp.appKey]
    if (!entry && create) {
      entry = {
        category: fp.category,
        signature: fp.signature,
        dynamic: [],
        dynamicScannedAt: 0,
        lastUsedAt: this.now(),
        stats: {},
      }
      this.data.apps[fp.appKey] = entry
    }
    if (entry) entry.lastUsedAt = this.now()
    return { fp, entry }
  },

  dynamicFor(app) {
    const { fp, entry } = this.appEntry(app, false)
    if (!entry || !entry.signature || entry.signature !== fp.signature) {
      return { dynamic: [], scannedAt: 0, fresh: false, appKey: fp.appKey }
    }
    const scannedAt = Number(entry.dynamicScannedAt) || 0
    const fresh = scannedAt > 0 && this.now() - scannedAt <= this.ttlMs
    const dynamic = Array.isArray(entry.dynamic) ? entry.dynamic : []
    if (!fresh && dynamic.length) {
      // stale scan results stay in the file for diagnostics/audit, but are not
      // served as fresh knowledge; a new scan will overwrite them.
      return { dynamic: [], scannedAt, fresh: false, appKey: fp.appKey }
    }
    return { dynamic: dynamic.slice(), scannedAt, fresh, appKey: fp.appKey }
  },

  mergeDynamic(app, shortcuts, { scannedAt = this.now(), source = 'uia', max = MAX_DYNAMIC_SHORTCUTS } = {}) {
    const { fp, entry } = this.appEntry(app, true)
    if (entry.signature !== fp.signature) {
      entry.signature = fp.signature
      entry.category = fp.category
      entry.dynamic = []
    }
    const out = []
    const seen = new Set()
    const list = Array.isArray(shortcuts) ? shortcuts : []
    for (const item of list) {
      if (out.length >= Math.min(max, MAX_DYNAMIC_SHORTCUTS, MAX_ENTRIES_PER_APP)) break
      const keys = cleanUse(item?.keys)
      const use = cleanUse(item?.use)
      if (!keys || !use) continue
      const chord = cleanScannedChord(keys)
      if (!chord) continue
      if (seen.has(chord)) continue
      seen.add(chord)
      out.push({
        keys,
        use,
        ...(item?.role ? { role: String(item.role).slice(0, 24) } : {}),
        source: String(item?.source || source || 'uia').slice(0, 16),
      })
    }
    entry.dynamic = out
    entry.dynamicScannedAt = Number(scannedAt) || this.now()
    entry.category = fp.category
    entry.signature = fp.signature
    entry.lastUsedAt = this.now()
    this.persistCache()
    return out.slice()
  }
}
