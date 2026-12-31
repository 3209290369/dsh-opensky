// Engine Action IR dispatch: shortcut controls/press, numbered-control search, window switch and generic steps.
import { setTimeout as delay } from 'node:timers/promises'
import { validate } from '../commands.js'
import { irToStep, compileShortcutStep } from './action-ir.js'
import { checkShortcutPreconditions } from './shortcut-registry.js'

export const engineActionIrMethods = {
  async runActionIR(ir, { check } = {}) {
    if (!ir || typeof ir !== 'object') return { matched: false }
    if (ir.op === 'shortcut-control') return this.runShortcutControl(ir, { check })
    if (ir.op === 'press') {
      const registry = this.shortcutRegistry
      if (!registry) return { matched: false }
      const app = await this.currentApp()
      const rec = registry.resolve(app, ir.intent)
      if (!rec) return { matched: false }
      if (rec.ambiguous) {
        const lines = rec.candidates.slice(0, 8).map((c) => `- ${c.intent} = ${c.chord} [${c.source}]`)
        return {
          matched: true,
          result: `Ambiguous shortcut "${ir.intent}"; name the exact intent or send the raw chord:\n${lines.join('\n')}`,
          notes: [],
          marks: [],
        }
      }
      if (rec.literal) {
        const step = compileShortcutStep(rec)
        if (!step) return { matched: false }
        validate([step])
        const out = await this.runSteps([step], { skipReview: true, honorReview: true, check })
        return { matched: true, ...out }
      }
      const field = await this.currentFocusField()
      const pre = checkShortcutPreconditions(rec, { app, field })
      if (!pre.ok) throw Error(`Shortcut "${ir.intent}" (${rec.chord}) blocked: ${pre.reason}`)
      const step = compileShortcutStep(rec)
      validate([step])
      try {
        const out = await this.runSteps([step], { skipReview: true, honorReview: true, check })
        registry.recordResult(app, rec.intent, rec.chord, true)
        const notes = Array.isArray(out?.notes) ? out.notes.slice() : []
        notes.push(`shortcut ${rec.intent} -> ${rec.chord} (${rec.source})`)
        return { matched: true, ...out, notes }
      } catch (e) {
        registry.recordResult(app, rec.intent, rec.chord, false)
        throw e
      }
    }
    if (ir.op === 'find') {
      const items = await this.guard.showNumbers()
      const list = Array.isArray(items) ? items : []
      const q = String(ir.query || '').toLowerCase()
      const hits = list.filter((it) => `${it?.name || ''} ${it?.role || ''}`.toLowerCase().includes(q))
      if (!hits.length) {
        return { matched: true, result: `No control matching "${ir.query}" among ${list.length} numbered controls.`, notes: [], marks: [] }
      }
      try {
        const b = this.guard.view ? this.guard.view() : this.guard.bounds
        const points = hits.map((it) => ({
          x: Math.round(b.x + (it.x / 1000) * b.width),
          y: Math.round(b.y + (it.y / 1000) * b.height),
          n: it.number,
        }))
        this.overlay([{ action: 'numbers', points }], 20000)
      } catch {}
      const lines = hits.slice(0, 40).map((it) => `${it.number}. ${it.name} (${it.role}, ${it.x},${it.y})`).join('\n')
      return { matched: true, result: `Controls matching "${ir.query}" (say "click N"):\n${lines}`, notes: [], marks: [] }
    }
    if (ir.op === 'switch') {
      const query = String(ir.query || '').trim()
      if (!query) throw Error('switch needs a window title or substring')
      let info = null
      if (typeof this.driver?.window === 'function') info = await this.driver.window({ title: query })
      if (!info || info.exists === false || !info.hwnd || String(info.hwnd) === '0') throw Error(`Window not found: "${query}"`)
      let activated = false
      if (typeof this.driver?.activate === 'function') activated = await this.driver.activate(info.hwnd)
      if (activated === false) throw Error(`Could not activate window "${query}"`)
      await delay(120)
      let fg = null
      try { fg = await this.driver.foreground() } catch {}
      if (fg && fg.hwnd && String(fg.hwnd) !== String(info.hwnd)) {
        throw Error(`Could not verify foreground window for "${query}" (active window is "${fg.title || fg.hwnd}")`)
      }
      return {
        matched: true,
        result: `Switched to ${fg?.title || info.title || query} (hwnd ${info.hwnd}).`,
        notes: [],
        marks: [],
      }
    }
    const step = irToStep(ir)
    if (!step) return { matched: false }
    validate([step])
    const out = await this.runSteps([step], { skipReview: true, honorReview: true, check })
    return { matched: true, ...out }
  },
}
