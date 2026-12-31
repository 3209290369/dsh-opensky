// Engine local fast-path command runner: show/click numbers, workflow replay, literal local actions and Action IR fallback.
import { validate } from '../commands.js'
import { workflow, isWorkflow } from '../workflows.js'
import { NUMBERS_TTL } from '../guard.js'
import { parseActionCommand } from './action-ir.js'
import { SHOW_NUMBERS_RE, CLICK_NUMBER_RE } from './engine-command-builtin.js'

export const engineLocalCommandMethods = {
  async runCommand(text, { language = 'auto', check = () => this.check() } = {}) {
    const input = String(text ?? '').trim()
    if (!input) return { matched: false, result: 'Empty command.' }
    if (SHOW_NUMBERS_RE.test(input)) {
      const items = await this.guard.showNumbers()
      if (!items.length) return { matched: true, result: 'No named controls in the active window.' }
      // Opensky overlay: numbered badges at each control for 20 seconds.
      try {
        const b = this.guard.view ? this.guard.view() : this.guard.bounds
        const points = items.map((it) => ({
          x: Math.round(b.x + (it.x / 1000) * b.width),
          y: Math.round(b.y + (it.y / 1000) * b.height),
          n: it.number,
        }))
        this.overlay([{ action: 'numbers', points }], 20000)
      } catch {}
      const list = items
        .map((it) => `${it.number}. ${it.name} (${it.role}, ${it.x},${it.y})`)
        .join('\n')
      return { matched: true, result: `Numbered controls in the active window (say "click N"):\n${list}` }
    }
    const numbered = CLICK_NUMBER_RE.exec(input)
    if (numbered) {
      const step = this.guard.numberStep(Number(numbered[1]))
      // Number coordinates belong to the window that was active during
      // "show numbers". If the person switched windows (or the old window moved /
      // retitled) during the 20 s number TTL, fail closed instead of clicking
      // stale coordinates in whatever app is now in front.
      if (this.guard.observation && typeof this.guard.verifyObservation === 'function') {
        try {
          // Numbered controls live for NUMBERS_TTL (20 s), not the shorter
          // default observation TTL; the window/rect/DPI/title checks below
          // still apply in full.
          await this.guard.verifyObservation(this.guard.observation, { check, ttlMs: NUMBERS_TTL })
        } catch (e) {
          this.guard.numbers = null
          throw Error(`The screen changed. Say "show numbers" again. (${e?.message || 'window mismatch'})`)
        }
      }
      // numberStep() is built internally from the numbered observation and
      // carries the resolved item; model tool input still rejects `item`.
      validate([step], { allowInternalItem: true })
      const out = await this.runSteps([step], { check })
      return { matched: true, ...out }
    }
    if (isWorkflow(input)) {
      const out = await workflow(input, {
        directory: this.guard.dataDir || this.dataDir,
        voice: false,
        guard: this.guard,
        signal: this.signal,
        check,
        runStep: async (step, opts = {}) => {
          // Rich replay bypasses live JSON validation; validate every stored
          // step (text/coord/chord bounds) before it reaches the engine. The
          // item is resolved internally by replay, not supplied by the model.
          validate([step], { allowInternalItem: true })
          const out = await this.runSteps([step], { check, skipReview: false, ...opts })
          return out
        },
      })
      return { matched: true, result: String(out), notes: [], marks: [] }
    }
    // Keep trailing whitespace in the payload of a literal type command.
    const step = this.local.match(String(text), language)
    if (!step) {
      const ir = parseActionCommand(text, {
        language,
        registry: this.shortcutRegistry,
        launchIndex: this.launchIndex,
        platform: this.platform,
      })
      if (!ir) return { matched: false }
      return this.runActionIR(ir, { check })
    }
    validate([step])
    // Keep the local fast path, but honor an explicitly configured review mode
    // (matters/all/hand) whenever it requires approval for this step. The
    // default review='never' path stays unchanged and zero-prompt.
    const out = await this.runSteps([step], { skipReview: true, honorReview: true, check })
    this.local.completed(step)
    return { matched: true, ...out }
  }
}
