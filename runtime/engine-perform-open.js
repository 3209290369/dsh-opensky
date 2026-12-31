// Engine pointer handlers: app/window opening and foreground-change waiting.
import { setTimeout as delay } from 'node:timers/promises'
import { basename } from 'node:path'
import { programs } from '../commands.js'
import { prepareNotepadBlank, notepadFreshMessage, notepadFallbackMessage } from './notepad-open-ready.js'
const appLabels = {
  edge: 'Microsoft Edge', word: 'Word', excel: 'Excel', vscode: 'VS Code',
  whatsapp: 'WhatsApp', teams: 'Teams', doubao: '豆包',
}
const cap = (s) => s[0].toUpperCase() + s.slice(1)

export const engineOpenHandlers = {
  async open(step, check, ctx, target, driver) {
    // Apps take 1–3 s to show their window (豆包 ~1–2 s); wait for the new
    // foreground window before returning so the next screenshot is useful and
    // the post-action pixel check sees the change.
    let prev = null
    try { prev = await driver.foreground() } catch {}
    this.lastOpenedWindow = null
    if ((programs[step.text]?.[1] === 'notepad.exe' || step.text === 'calculator') && driver.openVerified) {
      const focused = await driver.openVerified(step.text, prev, check)
      this.lastOpenedWindow = focused || null
      if (focused?.existingEditor) return 'Existing Notepad window focused. Do not type until the current tab is blank; Notepad may restore previous text. Press ctrl+n once for a blank tab, then verify before typing.'
      if (step.text === 'calculator') return 'Calculator focused. NEXT desktop call MUST be ONE batch containing both [{"action":"type","text":"238*47+156","effect":"none"},{"action":"press","text":"enter","effect":"none"}] (replace text with the actual expression); do not split type and enter into separate rounds.'
      if (step.text === 'resume notepad' && !focused?.fallbackLaunch) return 'Notepad focused. Verify document before appending.'
      const prep = await prepareNotepadBlank(driver, focused, check)
      if (prep?.blank) {
        this.lastOpenedWindow = prep.fg || focused
        return notepadFreshMessage(prep)
      }
      return notepadFallbackMessage
    }
    await driver.openProgram(step.text)
    if (typeof driver.waitForForegroundChange === 'function') {
      const changed = await driver.waitForForegroundChange(prev, 5000, check)
      await delay(250)
      this.lastOpenedWindow = changed || null
    } else {
      await delay(220)
    }
    const label = /^https?:\/\//i.test(step.text)
      ? step.text
      : /^[a-zA-Z]:[\\/]/.test(step.text)
        ? basename(step.text)
        : programs[step.text]?.[0] || appLabels[step.text] || cap(step.text)
    return 'Opened ' + label
  },
}
