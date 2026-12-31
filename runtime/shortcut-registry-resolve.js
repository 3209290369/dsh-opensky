// Shortcut registry phrase resolver: literal chords, ranked intent matches and ambiguity grouping.
import { cleanChord, normalizeIntentKey } from './shortcut-registry-shared.js'

export function resolveShortcut(registry, app, query) {
  const raw = String(query ?? '').trim()
  if (!raw) return null
  const literalChord = cleanChord(raw)
  const namedKey = /^(?:enter|tab|escape|space|backspace|delete|insert|home|end|left|right|up|down|pageup|pagedown|printscreen|prtsc|capslock|numlock|scrolllock|pause|menu|meta|win|ctrl|alt|shift|f(?:[1-9]|1[0-9]|2[0-4]))$/i
  if (literalChord && (raw.includes('+') || raw.length === 1 || namedKey.test(raw.trim()))) {
    // Genuine chords (Ctrl+S, F5, Enter, single letters) resolve literally;
    // ordinary words such as "save" or "find" fall through to intents.
    return {
      intent: null,
      label: raw,
      chord: literalChord,
      chords: [literalChord],
      alternatives: [],
      source: 'literal',
      literal: true,
      confidence: 1,
      focus: 'any',
      verify: 'diff',
    }
  }
  const qKey = normalizeIntentKey(raw)
  if (!qKey) return null
  const entries = registry.entriesFor(app)
  const matches = entries.filter((rec) => {
    if (normalizeIntentKey(rec.intent) === qKey) return true
    if (normalizeIntentKey(rec.label) === qKey) return true
    return (rec.aliases || []).some((a) => normalizeIntentKey(a) === qKey)
  })
  if (!matches.length) return null
  const rank = (rec) => (rec.source === 'user' ? 0 : rec.source === 'builtin' ? 1 : rec.source === 'uia' ? 2 : 3)
  matches.sort((a, b) => rank(a) - rank(b))
  const topRank = rank(matches[0])
  const top = matches.filter((m) => rank(m) === topRank)
  const intents = new Map()
  for (const rec of top) {
    const k = normalizeIntentKey(rec.intent)
    if (!intents.has(k)) intents.set(k, rec)
  }
  if (intents.size > 1) {
    return {
      ambiguous: true,
      query: raw,
      candidates: duplicatesByChord(top).map((rec) => ({
        intent: rec.intent,
        label: rec.label,
        chord: rec.chords[0],
        chords: rec.chords,
        source: rec.source,
        category: rec.category,
        appKey: rec.appKey,
      })),
    }
  }
  const chosen = matches[0]
  const alternatives = Array.from(new Set(chosen.chords.filter((c) => c !== chosen.chords[0])))
  return {
    intent: chosen.intent,
    label: chosen.label,
    chord: chosen.chords[0],
    chords: chosen.chords,
    alternatives,
    aliases: chosen.aliases,
    focus: chosen.focus,
    verify: chosen.verify,
    source: chosen.source,
    confidence: chosen.confidence,
    category: chosen.category,
    appKey: chosen.appKey,
    danger: chosen.dangerous === true,
  }
}

export function duplicatesByChord(records) {
const seen = new Set()
const out = []
for (const rec of records) {
  const key = `${rec.chords[0]}|${rec.intent}`
  if (seen.has(key)) continue
  seen.add(key)
  out.push(rec)
}
return out
}
