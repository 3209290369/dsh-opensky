// LaunchShortcutIndex: lazy scan, name index and packaged-app AUMID resolution.
import { basename } from 'node:path'
import { AUMID_APPS, normalizeLookupName } from './launch-shortcut-common.js'
import { scanLaunchShortcuts } from './launch-shortcut-scan.js'

export class LaunchShortcutIndex {
  constructor({ roots = null, env = process.env, aumidApps = AUMID_APPS, maxEntries = 500 } = {}) {
    this.roots = Array.isArray(roots) ? roots : null
    this.env = env
    this.aumidApps = Array.isArray(aumidApps) ? aumidApps : AUMID_APPS
    this.maxEntries = maxEntries
    this.loadedAt = 0
    this.items = []
    this.byName = new Map()
    this.aumidByName = new Map()
    for (const app of this.aumidApps) {
      for (const n of app.names || []) {
        const key = normalizeLookupName(n)
        if (key) this.aumidByName.set(key, app)
      }
    }
  }

  ensure() {
    if (this.loadedAt) return this
    this.refresh()
    return this
  }

  refresh() {
    this.items = scanLaunchShortcuts({ roots: this.roots, env: this.env, maxEntries: this.maxEntries })
    this.byName = new Map()
    for (const item of this.items) {
      const keys = new Set([
        normalizeLookupName(item.name),
        normalizeLookupName(item.linkName),
        normalizeLookupName(item.targetExe),
      ])
      if (item.target) keys.add(normalizeLookupName(basename(item.target)))
      for (const key of keys) {
        if (!key) continue
        if (!this.byName.has(key)) this.byName.set(key, item)
      }
    }
    this.loadedAt = Date.now()
    return this
  }

  invalidate() { this.loadedAt = 0 }

  resolve(query) {
    const key = normalizeLookupName(query)
    if (!key) return null
    this.ensure()
    const hit = this.byName.get(key)
    if (hit) return { ...hit }
    const aumid = this.aumidByName.get(key)
    if (aumid) {
      return {
        kind: 'shell',
        name: aumid.names[0],
        target: `shell:AppsFolder\\${aumid.aumid}`,
        aumid: aumid.aumid,
        source: 'aumid',
      }
    }
    return null
  }

  list() {
    this.ensure()
    return this.items.slice()
  }
}
