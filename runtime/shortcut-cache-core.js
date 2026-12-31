// AppShortcutCache storage/registry methods: load/persist the temp cache file,
// compose card text and merge persistent shortcut registry data.
// Methods are installed on AppShortcutCache.prototype by app-shortcuts.js
// (non-enumerable, matching the original class).
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { SHORTCUT_PROFILES_VERSION, MAX_DYNAMIC_SHORTCUTS, K } from './shortcut-profiles.js'
import {
  cleanScannedKeys, cleanScannedUse, cleanDynamicSource, keyIdentity, baseKeyIdentities,
} from './shortcut-normalize.js'

export const shortcutCacheCoreMethods = {
  load() {
    if (!this.file) return
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      if (data?.pid !== this.ownerPid || !data.entries) {
        this.removeFile() // cache from a previous DSH process: discard on startup
        return
      }
      const profileVersion = SHORTCUT_PROFILES_VERSION
      if (data.version !== profileVersion) {
        this.removeFile()
        return
      }
      let dropped = false
      for (const e of data.entries) {
        if (!e?.appKey || !e?.text) { dropped = true; continue }
        if (this.now() - (e.lastUsedAt || 0) > this.ttlMs) { dropped = true; continue }
        if (!e.baseText) e.baseText = String(e.text).split(' | Live UIA shortcuts: ')[0].split(' | Shortcut intents: ')[0]
        if (!Array.isArray(e.dynamic)) e.dynamic = []
        else {
          const seen = baseKeyIdentities(e.keys)
          const cleanDyn = []
          for (const d of e.dynamic) {
            const keys = cleanScannedKeys(d?.keys)
            const use = cleanScannedUse(d?.use)
            if (!keys || !use) continue
            const id = keyIdentity(keys)
            if (!id || seen.has(id)) continue
            seen.add(id)
            cleanDyn.push({ keys, use, ...(d?.role ? { role: String(d.role).slice(0, 24) } : {}), source: cleanDynamicSource(d?.source) })
            if (cleanDyn.length >= MAX_DYNAMIC_SHORTCUTS) break
          }
          e.dynamic = cleanDyn
        }
        e.text = this.composeText(e)
        this.entries.set(e.appKey, e)
      }
      // Expired/invalid entries must not linger in the on-disk cache after a
      // reload: prune them immediately and remove the file when none remain.
      if (dropped) {
        if (this.entries.size) this.persist()
        else this.removeFile()
      }
    } catch {
      this.removeFile()
    }
  },

  persist() {
    if (!this.file || this.disposed) return
    try {
      writeFileSync(this.file, JSON.stringify({ pid: this.ownerPid, version: SHORTCUT_PROFILES_VERSION, savedAt: this.now(), entries: [...this.entries.values()] }))
    } catch {}
  },

  removeFile() {
    if (!this.file) return
    try { rmSync(this.file, { force: true }) } catch {}
  },

  composeText(entry) {
    const base = entry?.baseText ?? entry?.text ?? ''
    const semantic = String(entry?.semantic || '').trim()
    const dyn = Array.isArray(entry?.dynamic) ? entry.dynamic : []
    const parts = [base]
    if (semantic) parts.push(`Shortcut intents: ${semantic}`)
    if (dyn.length) parts.push(`Live UIA shortcuts: ${dyn.map((d) => K(d.keys, d.use)).join('; ')}`)
    return parts.join(' | ')
  },

  // Hydrate an entry from the persistent registry: fresh UIA scans survive a
  // restart (until the app fingerprint/TTL expires), and curated/user intents
  // ride along in the card without changing the legacy path when registry=null.
  applyRegistry(entry, app) {
    if (!this.registry || !entry) return entry
    try {
      const dyn = this.registry.dynamicFor(app)
      if (dyn?.fresh) {
        // Registry is authoritative for persisted scans so a fingerprint/TTL
        // invalidation also clears any stale in-memory dynamic rows.
        const seen = baseKeyIdentities(entry.keys)
        const merged = []
        for (const item of Array.isArray(dyn.dynamic) ? dyn.dynamic : []) {
          if (merged.length >= MAX_DYNAMIC_SHORTCUTS) break
          const keys = cleanScannedKeys(item?.keys)
          const use = cleanScannedUse(item?.use)
          if (!keys || !use) continue
          const id = keyIdentity(keys)
          if (!id || seen.has(id)) continue
          seen.add(id)
          merged.push({ keys, use, ...(item?.role ? { role: String(item.role).slice(0, 24) } : {}), source: cleanDynamicSource(item?.source) })
        }
        entry.dynamic = merged
        entry.dynamicScannedAt = dyn.scannedAt
      } else if (entry.dynamicScannedAt) {
        entry.dynamic = []
        entry.dynamicScannedAt = 0
      }
      entry.semantic = this.registry.composeSemanticHint(app, 10)
    } catch {}
    return entry
  }
}
