// Shortcut registry layered entries, phrase resolution and semantic hint cards.
import { cleanChord, normalizeIntentKey } from './shortcut-registry-shared.js'
import { ShortcutRegistryOverrides } from './shortcut-registry-overrides.js'
import { buildRegistryEntries } from './shortcut-registry-build.js'
import { resolveShortcut } from './shortcut-registry-resolve.js'

export class ShortcutRegistryEntries extends ShortcutRegistryOverrides {
  entriesFor(app) {
    return buildRegistryEntries(this, app)
  }

  resolve(app, query) {
    return resolveShortcut(this, app, query)
  }

  recordResult(app, intent, chord, ok) {
    if (!intent) return
    const { entry } = this.appEntry(app, true)
    const key = normalizeIntentKey(intent)
    if (!key) return
    const prev = entry.stats[key] || { ok: 0, fail: 0, lastAt: 0 }
    entry.stats[key] = {
      ok: Number(prev.ok) + (ok ? 1 : 0),
      fail: Number(prev.fail) + (ok ? 0 : 1),
      lastAt: this.now(),
      chord: cleanChord(chord) || String(chord || ''),
    }
    entry.lastUsedAt = this.now()
    this.persistCache()
  }

  // Compact semantic card for injection after the resident shortcut card.
  composeSemanticHint(app, limit = 10) {
    const records = this.entriesFor(app).filter((rec) => rec.source === 'user' || rec.source === 'builtin')
    const out = []
    const seen = new Set()
    for (const rec of records) {
      if (out.length >= limit) break
      const key = normalizeIntentKey(rec.intent)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const chord = rec.chords[0]
      if (!chord) continue
      out.push(`${rec.intent}=${chord}`)
    }
    return out.join('; ')
  }
}
