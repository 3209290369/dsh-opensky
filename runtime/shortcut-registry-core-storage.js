// Shortcut registry cache storage: load from disk, TTL prune, persist and clear.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { REGISTRY_VERSION, emptyData, emptyOverrides, writeJsonFile } from './shortcut-registry-shared.js'

export const shortcutRegistryStorageMethods = {
  load() {
    if (this.file && existsSync(this.file)) {
      try {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'))
        if (raw && raw.version === REGISTRY_VERSION && raw.apps && typeof raw.apps === 'object') {
          this.data = { version: REGISTRY_VERSION, savedAt: Number(raw.savedAt) || 0, apps: raw.apps }
        } else {
          this.data = emptyData()
        }
      } catch {
        this.data = emptyData()
      }
    }
    if (this.overridesFile && existsSync(this.overridesFile)) {
      try {
        const raw = JSON.parse(readFileSync(this.overridesFile, 'utf8'))
        if (raw && raw.version === REGISTRY_VERSION && raw.overrides && typeof raw.overrides === 'object') {
          this.overrides = { version: REGISTRY_VERSION, savedAt: Number(raw.savedAt) || 0, overrides: raw.overrides }
        } else {
          this.overrides = emptyOverrides()
        }
      } catch {
        this.overrides = emptyOverrides()
      }
    }
    this.prune()
  },

  prune() {
    const now = this.now()
    let changed = false
    for (const [appKey, entry] of Object.entries(this.data.apps)) {
      if (!entry || typeof entry !== 'object') { delete this.data.apps[appKey]; changed = true; continue }
      const last = Math.max(Number(entry.lastUsedAt) || 0, Number(entry.dynamicScannedAt) || 0)
      if (last && now - last > this.ttlMs) {
        delete this.data.apps[appKey]
        changed = true
      }
    }
    if (changed) this.data.savedAt = now
  },

  persistCache() {
    this.data.version = REGISTRY_VERSION
    this.data.savedAt = this.now()
    return writeJsonFile(this.file, this.data)
  },

  persistOverrides() {
    this.overrides.version = REGISTRY_VERSION
    this.overrides.savedAt = this.now()
    return writeJsonFile(this.overridesFile, this.overrides)
  },

  flush() {
    this.persistCache()
    this.persistOverrides()
    return this
  },

  clearCache() {
    this.data = emptyData()
    if (this.file) {
      try { rmSync(this.file, { force: true }) } catch {}
    }
    return this
  }
}
