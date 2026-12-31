// Engine shortcut registry control commands: list, resolve, learn and forget.
export const engineShortcutControlMethods = {
  async runShortcutControl(ir, { check } = {}) {
    if (!this.shortcutRegistry) throw Error('Shortcut registry is not available.')
    const registry = this.shortcutRegistry
    const app = await this.currentApp()
    const fp = registry.fingerprint(app || {})
    const label = fp.appName || fp.category || 'current app'
    if (ir.control === 'list') {
      const entries = registry.entriesFor(app)
      if (!entries.length) return { matched: true, result: `No shortcut intents for ${label}.`, notes: [], marks: [] }
      const lines = entries.slice(0, 50).map((r) => `${r.intent} = ${r.chords.join(' / ')} [${r.source}]`)
      return {
        matched: true,
        result: `Shortcut intents for ${label} (${fp.category}):\n${lines.join('\n')}`,
        notes: [],
        marks: [],
      }
    }
    if (ir.control === 'resolve') {
      const rec = registry.resolve(app, ir.query)
      if (!rec) return { matched: true, result: `No shortcut intent matches "${ir.query}" for ${label}.`, notes: [], marks: [] }
      if (rec.ambiguous) {
        const lines = rec.candidates.slice(0, 8).map((c) => `- ${c.intent} = ${c.chord} [${c.source}]`)
        return {
          matched: true,
          result: `Ambiguous shortcut "${ir.query}" for ${label}; use a more specific intent (or the raw chord):\n${lines.join('\n')}`,
          notes: [],
          marks: [],
        }
      }
      if (rec.literal) return { matched: true, result: `Shortcut chord "${rec.chord}" (literal).`, notes: [], marks: [] }
      const tail = rec.alternatives?.length ? ` (also: ${rec.alternatives.join(', ')})` : ''
      return {
        matched: true,
        result: `"${ir.query}" -> ${rec.intent} = ${rec.chord}${tail} [${rec.source}, confidence ${rec.confidence}]`,
        notes: [],
        marks: [],
      }
    }
    if (ir.control === 'learn') {
      if (ir.invalid || !ir.chord) {
        throw Error(`Unsupported shortcut: "${ir.rawChord || ir.chord || ''}" — use a chord like ctrl+shift+s, f5, or enter`)
      }
      const target = ir.scope === 'global' || !app ? '*' : app
      const rec = registry.setOverride(target, ir.intent, ir.chord, { focus: ir.focus })
      registry.flush?.()
      const scopeText = target === '*' ? 'global' : label
      const chordText = rec.chord || rec.chords?.[0] || ir.chord
      return {
        matched: true,
        result: `Learned shortcut "${rec.intent}" = ${chordText} for ${scopeText}${rec.focus && rec.focus !== 'any' ? ` (${rec.focus})` : ''}.`,
        notes: [],
        marks: [],
      }
    }
    if (ir.control === 'forget') {
      const target = ir.scope === 'global' || !app ? '*' : app
      const removed = registry.forgetOverride(target, ir.intent)
      if (!removed) return { matched: true, result: `No user override "${ir.intent}" for ${target === '*' ? 'global' : label}.`, notes: [], marks: [] }
      registry.flush?.()
      return { matched: true, result: `Forgot shortcut "${ir.intent}" for ${target === '*' ? 'global' : label}.`, notes: [], marks: [] }
    }
    throw Error('Usage: shortcut list | shortcut resolve <intent> | shortcut learn [global] <intent> <chord> | shortcut forget [global] <intent>')
  },
}
