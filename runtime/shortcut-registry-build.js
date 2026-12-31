// Shortcut registry layered entry builder: curated pack, user overrides, dynamic scan and stats merge.
import { MAX_ENTRIES_PER_APP, cleanChord, cleanScannedChord, normalizeIntentKey } from './shortcut-registry-shared.js'
import { curatedPack } from './shortcut-packs.js'

export function buildRegistryEntries(registry, app) {
  const fp = registry.fingerprint(app)
  const category = fp.category
  const pack = curatedPack(category)
  const byKey = new Map()
  for (const item of pack) {
    const key = normalizeIntentKey(item.intent)
    const chords = (item.chords || []).map(cleanChord).filter(Boolean)
    if (!key || !chords.length) continue
    byKey.set(key, {
      intent: item.intent,
      label: item.label,
      aliases: Array.from(new Set([...(item.aliases || []), item.label, item.intent].filter(Boolean))),
      chords,
      focus: item.focus || 'any',
      verify: item.verify || 'diff',
      category,
      appKey: fp.appKey,
      source: 'builtin',
      confidence: 0.7,
      ...(item.dangerous ? { dangerous: true } : {}),
    })
  }
  for (const rec of registry.overridesFor(fp.appKey)) {
    const key = normalizeIntentKey(rec.intent)
    const chords = (rec.chords || []).map(cleanChord).filter(Boolean)
    if (!key || !chords.length) continue
    byKey.set(key, {
      intent: rec.intent,
      label: rec.label || rec.intent,
      aliases: Array.from(new Set([...(rec.aliases || []), rec.label, rec.intent].filter(Boolean))),
      chords,
      focus: rec.focus || 'any',
      verify: rec.verify || 'diff',
      category: rec.source === 'user' && rec.appKey === '*' ? (byKey.get(key)?.category || category) : category,
      appKey: rec.appKey === '*' ? '*' : fp.appKey,
      source: 'user',
      confidence: 1,
      ...(rec.dangerous ? { dangerous: true } : {}),
    })
  }
  const dyn = registry.dynamicFor(app)
  if (dyn.fresh && dyn.dynamic.length) {
    for (const item of dyn.dynamic) {
      const chord = cleanScannedChord(item.keys)
      if (!chord) continue
      const key = normalizeIntentKey(item.use)
      if (!key) continue
      const existing = byKey.get(key)
      if (existing && existing.source !== 'builtin') continue
      if (existing) continue // curated intent keeps its stable chord
      const rec = {
        intent: item.use,
        label: item.use,
        aliases: [item.use],
        chords: [chord],
        focus: 'any',
        verify: 'diff',
        category,
        appKey: fp.appKey,
        source: (item.source === 'msaa' || item.source === 'dom') ? item.source : 'uia',
        confidence: 0.6,
      }
      byKey.set(key, rec)
    }
  }
  const stats = registry.statsFor(fp.appKey)
  const entries = []
  for (const rec of byKey.values()) {
    const stat = stats[normalizeIntentKey(rec.intent)]
    entries.push({
      ...rec,
      ...(stat ? { stats: { ok: Number(stat.ok) || 0, fail: Number(stat.fail) || 0, lastAt: Number(stat.lastAt) || 0 } } : {}),
    })
    if (entries.length >= MAX_ENTRIES_PER_APP) break
  }
  return entries
}
