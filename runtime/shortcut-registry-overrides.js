// Shortcut registry user overrides: app keys, set/forget/merge and stats.
import { describeShortcutCard } from '../app-shortcuts.js'
import { curatedPack, SHORTCUT_PACKS } from './shortcut-packs.js'
import { cleanChord, cleanIntentDisplay, normalizeIntentKey } from './shortcut-registry-shared.js'
import { ShortcutRegistryCore } from './shortcut-registry-core.js'

export class ShortcutRegistryOverrides extends ShortcutRegistryCore {
  overrideKey(appOrKey) {
    if (appOrKey === '*' || appOrKey === 'global' || appOrKey === '全局') return '*'
    if (typeof appOrKey === 'string') {
      const k = appOrKey.trim()
      if (!k) return '*'
      if (k === '*') return '*'
      return k
    }
    if (appOrKey && typeof appOrKey === 'object') return describeShortcutCard(appOrKey).appKey
    return '*'
  }

  setOverride(appOrKey, intent, chord, opts = {}) {
    const appKey = this.overrideKey(appOrKey)
    const display = cleanIntentDisplay(intent)
    const key = normalizeIntentKey(display)
    if (!key) throw new Error('Shortcut intent is required')
    const clean = cleanChord(chord)
    if (!clean) throw new Error(`Invalid shortcut chord: ${chord}`)
    const bucket = this.overrides.overrides[appKey] || (this.overrides.overrides[appKey] = {})
    const existing = bucket[key]
    // Keep curated aliases (e.g. English "address bar" ↔ 中文 "地址栏") when a
    // user override replaces a builtin intent, so either phrase still resolves.
    let baseAliases = []
    if (appOrKey && typeof appOrKey === 'object') {
      const category = describeShortcutCard(appOrKey).category
      baseAliases = curatedPack(category).find((r) => normalizeIntentKey(r.intent) === key)?.aliases || []
    } else {
      for (const pack of Object.values(SHORTCUT_PACKS)) {
        const hit = pack.find((r) => normalizeIntentKey(r.intent) === key)
        if (hit) { baseAliases = hit.aliases || []; break }
      }
    }
    const aliases = Array.isArray(opts.aliases) && opts.aliases.length
      ? opts.aliases.map((a) => String(a).trim()).filter(Boolean)
      : Array.from(new Set([display, ...(existing?.aliases || []), ...baseAliases].map((a) => String(a).trim()).filter(Boolean)))
    const record = {
      intent: display || key,
      label: String(opts.label || display || key),
      aliases,
      chords: [clean],
      focus: opts.focus || 'any',
      verify: opts.verify || 'diff',
      updatedAt: this.now(),
      ...(opts.dangerous ? { dangerous: true } : {}),
    }
    bucket[key] = record
    this.persistOverrides()
    return { appKey, key, ...record, chord: clean, source: 'user' }
  }

  forgetOverride(appOrKey, intent) {
    const appKey = this.overrideKey(appOrKey)
    const key = normalizeIntentKey(intent)
    const bucket = this.overrides.overrides[appKey]
    if (!bucket || !bucket[key]) return false
    delete bucket[key]
    if (!Object.keys(bucket).length) delete this.overrides.overrides[appKey]
    this.persistOverrides()
    return true
  }

  overridesFor(appKey) {
    const global = this.overrides.overrides['*'] || {}
    const local = appKey && appKey !== '*' ? (this.overrides.overrides[appKey] || {}) : {}
    const merged = {}
    for (const [key, rec] of Object.entries(global)) merged[key] = { ...rec, source: 'user', appKey: '*' }
    for (const [key, rec] of Object.entries(local)) merged[key] = { ...rec, source: 'user', appKey }
    return Object.values(merged)
  }

  statsFor(appKey) {
    return this.data.apps[appKey]?.stats || {}
  }
}
