// BrowserCDP shortcut methods: chord capability checks and guarded key dispatch.
import { randomBytes } from 'node:crypto'
import { normalizeShortcut } from '../commands.js'
import { isSafePasswordKey } from '../policy.js'
import { buildKeyDef, isBrowserChromeChord } from './cdp-keys.js'
import { shortcutGuardExpression, shortcutGuardStatusExpression, sensitiveFieldError } from './cdp-dom-scripts.js'

export const cdpShortcutMethods = {
  supportsShortcut(chord) {
    if (isBrowserChromeChord(chord)) return false
    return !!buildKeyDef(chord)
  },

  async pressShortcut(chord, { repeat = 1 } = {}) {
    if (isBrowserChromeChord(chord)) return false
    const def = buildKeyDef(chord)
    if (!def) return false
    const times = Math.max(1, Math.min(20, Number(repeat) || 1))
    // Ctrl/Alt/Meta chords are shortcuts, not text: rawKeyDown avoids producing
    // a stray character event. Shift-only and plain printable keys still need
    // keyDown + the shifted text so the page receives the right character.
    // Named keys that carry explicit text (Enter -> "\r") keep it so forms and
    // editable fields still see the submit/newline character.
    const hasCommandMod = (def.modifiers & (2 | 1 | 4)) !== 0
    const isShortcut = hasCommandMod || (def.raw && !def.text)
    const sendText = !!def.text && (!hasCommandMod || !!def.raw)
    // Guard the active DOM element for every key that is not on the password-
    // field safe list (text, paste/select/cut chords, Enter submit, Backspace).
    // OS UIA focus is not reliable inside Chromium, so page-level shortcuts
    // must follow the same rule as the OS lane: only harmless navigation keys
    // (Escape, Tab, arrows, Home/End, PageUp/PageDown) may reach a password box.
    const chordNorm = normalizeShortcut(chord)
    const needsFieldProbe = !isSafePasswordKey(chordNorm)
    let guardId = null
    try {
      for (let i = 0; i < times; i++) {
        // Re-check the active element before every repeated key press and, on
        // real pages, install a capturing keydown guard in the same page task.
        // The guard re-checks the active element at actual keydown dispatch
        // time and blocks the event if focus moved to a sensitive/other field
        // between the CDP probe and Input.dispatchKeyEvent.
        if (needsFieldProbe) {
          const id = randomBytes(6).toString('hex')
          let probe
          try {
            probe = await this.rawEvaluate(shortcutGuardExpression(id))
          } catch {
            throw sensitiveFieldError('could not verify the active page field before sending this key. Ask the user to type it.')
          }
          if (!probe || typeof probe !== 'object') {
            throw sensitiveFieldError('could not verify the active page field before sending this key. Ask the user to type it.')
          }
          if (probe.sensitive) {
            throw sensitiveFieldError('password field is protected. Ask the user to type it.')
          }
          if (probe.guardId !== id) {
            throw sensitiveFieldError('could not install the page key guard before sending this key. Ask the user to type it.')
          }
          guardId = id
        }
        const base = {
          modifiers: def.modifiers,
          key: def.key,
          code: def.code,
          windowsVirtualKeyCode: def.vk,
          nativeVirtualKeyCode: def.vk,
        }
        await this.cdp('Input.dispatchKeyEvent', {
          type: isShortcut ? 'rawKeyDown' : 'keyDown',
          ...base,
          ...(sendText ? { text: def.text } : {}),
        })
        await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
        if (guardId) {
          const id = guardId
          let status = null
          try { status = await this.rawEvaluate(shortcutGuardStatusExpression(id)) } catch {}
          guardId = null
          // Without a readable guard status we cannot tell whether page focus
          // moved to a sensitive field at dispatch time. Treat the dispatch as
          // ambiguous so the caller never retries it through the OS lane.
          if (!status || typeof status !== 'object' || Array.isArray(status) || !Object.hasOwn(status, 'blocked')) {
            const err = Error('Could not verify the page key guard after sending the key; check whether the key took effect before retrying.')
            err.ambiguousInput = true
            throw err
          }
          if (status.blocked === 'sensitive') {
            throw sensitiveFieldError('password field is protected. Ask the user to type it.')
          }
          if (status.blocked) {
            throw Error('Refused: the active page field changed before sending the key; check the field and retry.')
          }
        }
      }
    } catch (e) {
      if (guardId) {
        try { await this.rawEvaluate(shortcutGuardStatusExpression(guardId)) } catch {}
        guardId = null
      }
      // The first keyDown may already have reached the page before the CDP
      // call failed/timed out. Mark it so the engine never falls back to the
      // OS keyboard lane and fires the same key/shortcut a second time.
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      throw err
    }
    return true
  },
}
