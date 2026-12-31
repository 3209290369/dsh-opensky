// Shortcut registry core: constructor plus storage and dynamic method groups installed on the prototype.
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_REGISTRY_TTL_MS, OVERRIDES_FILE, REGISTRY_FILE, emptyData, emptyOverrides } from './shortcut-registry-shared.js'
import { shortcutRegistryStorageMethods } from './shortcut-registry-core-storage.js'
import { shortcutRegistryDynamicMethods } from './shortcut-registry-core-dynamic.js'

export class ShortcutRegistryCore {
  constructor({
    dataDir = null,
    file = null,
    overridesFile = null,
    ttlMs = DEFAULT_REGISTRY_TTL_MS,
    now = () => Date.now(),
    locale = null,
    fsImpl = { statSync },
  } = {}) {
    this.dataDir = dataDir
    this.file = file || (dataDir ? join(dataDir, REGISTRY_FILE) : null)
    this.overridesFile = overridesFile || (dataDir ? join(dataDir, OVERRIDES_FILE) : null)
    this.ttlMs = ttlMs
    this.now = now
    this.locale = locale
    this.fsImpl = fsImpl
    this.data = emptyData()
    this.overrides = emptyOverrides()
    this.load()
  }
}

for (const group of [shortcutRegistryStorageMethods, shortcutRegistryDynamicMethods]) {
  for (const [name, fn] of Object.entries(group)) {
    Object.defineProperty(ShortcutRegistryCore.prototype, name, { value: fn, writable: true, configurable: true })
  }
}
