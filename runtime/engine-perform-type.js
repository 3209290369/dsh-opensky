// Keyboard typing handler: browser DOM lanes, focus verification and chunked OS typing.
import { typeBrowserByText, typeBrowserByRef, tryTypeActiveBrowser } from './engine-perform-type-browser.js'
import { verifyTypeFocus } from './engine-perform-type-focus.js'
import { typeTextChunks, recordTypedInput } from './engine-perform-type-os.js'
import { tryBackgroundType } from './engine-perform-type-background.js'

export const engineTypeHandlers = {
  async type(step, check, ctx, target, driver) {
    this._lastTypeBrowser = false
    const bref = step.browserRef || step.browser_ref || null
    const btext = (step.browser_text !== undefined ? step.browser_text : step.browserText) || null
    const text = step.text == null ? '' : String(step.text)
    if (!bref && btext) return typeBrowserByText(this, step, target, driver, btext, text)
    if (bref && this.browser) return typeBrowserByRef(this, step, ctx, target, bref, text)
    const active = await tryTypeActiveBrowser(this, target, text)
    if (active.result) {
      this.guard.focusDeferred = false; this.guard.focusDeferredHwnd = null
      return active.result
    }
    const focusDeferred = this.guard.focusDeferred === true
    this.guard.focusDeferred = false
    const field = await verifyTypeFocus(this, driver, active.usedBrowserLane, focusDeferred)
    const background = await tryBackgroundType(this, step, target, driver, text, field)
    if (background) {
      recordTypedInput(this, step, target, field)
      return background
    }
    await typeTextChunks(this, step, check, target, driver, text, focusDeferred, ctx.deferFinalStay === true)
    if (!this._finalStayDeferred) recordTypedInput(this, step, target, field)
    return 'Typed ' + text.length + ' characters'
  },
}