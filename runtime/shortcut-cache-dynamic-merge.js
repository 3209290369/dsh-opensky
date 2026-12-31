// AppShortcutCache dynamic-scan merge: bounded UIA results folded into the app card.
import { describeShortcutCard } from './shortcut-classify.js'
import { MAX_DYNAMIC_SHORTCUTS } from './shortcut-profiles.js'
import {
  cleanScannedKeys, cleanScannedUse, cleanDynamicSource, keyIdentity, baseKeyIdentities,
} from './shortcut-normalize.js'

export const shortcutCacheDynamicMergeMethods = {
  // Merge bounded UIA scan results into the app card: static profile first,
  // then scanned accelerators de-duplicated by normalized chord. Scanned data
  // is persisted in the same temporary cache and cleared with it. A late scan
  // that finishes after clear()/dispose() (or a newer scan reservation) is
  // dropped instead of resurrecting an expired entry or unlocking the new scan.
  mergeDynamic(app, shortcuts = [], scan = null) {
    if (this.disposed) return null
    const info = describeShortcutCard(app)
    if (scan?.epoch != null && scan.epoch !== this.scanEpoch) return null
    if (!this.scanning.has(info.appKey)) return null
    const entry = this.get(app)
    const at = this.now()
    const seen = baseKeyIdentities(entry.keys)
    const merged = []
    for (const existing of Array.isArray(entry.dynamic) ? entry.dynamic : []) {
      const id = keyIdentity(existing?.keys)
      if (!id || seen.has(id)) continue
      seen.add(id)
      merged.push(existing)
    }
    for (const s of Array.isArray(shortcuts) ? shortcuts : []) {
      if (merged.length >= MAX_DYNAMIC_SHORTCUTS) break
      const keys = cleanScannedKeys(s?.keys)
      const use = cleanScannedUse(s?.use)
      if (!keys || !use) continue
      const id = keyIdentity(keys)
      if (!id || seen.has(id)) continue
      seen.add(id)
      merged.push({ keys, use, ...(s?.role ? { role: String(s.role).slice(0, 24) } : {}), source: cleanDynamicSource(s?.source) })
    }
    entry.dynamic = merged
    entry.dynamicScannedAt = at
    if (this.registry) {
      try { this.registry.mergeDynamic(app, merged, { scannedAt: at }) } catch {}
    }
    entry.text = this.composeText(entry)
    entry.lastUsedAt = at
    this.scanning.delete(info.appKey)
    this.scanFailures.delete(info.appKey)
    this.persist()
    return entry
  },
}