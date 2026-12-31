// Workflow input binding: substitute parsed inputs into compiled steps or rich records.
import { CURSOR_TARGET, markCursorTarget } from '../shortcuts.js'
import { fieldsOf, norm } from './workflow-compile-shape.js'
import { parseInputs } from './workflow-compile-inputs.js'

export function bind({ steps, fields }, argument, single) {
  const inputs = parseInputs(fields, argument, single)
  // Parse commands first. Values can only fill their designated text field.
  return steps.map((raw) => {
    const { field, ...step } = raw
    // The cursor-target marker is a non-enumerable Symbol, so object spread
    // drops it. Re-apply it to the rebound step so saved local "click" /
    // "double-click" / "right-click" workflow lines still pass validation.
    if (raw[CURSOR_TARGET] === true) markCursorTarget(step)
    if (field) step.text = inputs[field]
    if (
      ['click', 'wait for', 'expect'].includes(step.action) &&
      step.text != null &&
      (!step.text.trim() || step.text.length > 96)
    )
      throw Error('Expected a control name up to 96 characters.')
    return step
  })
}

export function bindRich(record, argument, single) {
  const fields = fieldsOf(record.steps)
  const inputs = parseInputs(fields, argument, single)
  const replacedValues = new Set()
  const bound = record.steps.map((raw) => {
    const step = { ...raw }
    if (step.field) {
      if (!Object.hasOwn(inputs, step.field)) throw Error('Expected inputs · ' + fields.join(', '))
      const original = typeof step.text === 'string' ? norm(step.text) : ''
      // Keep 1-char values too: an exact 1-char expectation (e.g. typed "a"
      // echoed in a result) must still degrade when the input changes; only
      // substring matching requires >= 2 chars to avoid over-matching.
      if (original.length >= 1) replacedValues.add(original)
      step.text = inputs[step.field]
      delete step.field
      // The recorded post-step text/title expectation was derived from the
      // original hard-coded value; replay with a variable can legitimately
      // produce different text, so verify that the UI settles instead.
      if (step.expect && typeof step.expect === 'object') step.expect = { stable: true }
    }
    return step
  })
  if (replacedValues.size) {
    // Later steps in the same recording may expect the original typed value to
    // appear (e.g. the sent message bubble or a window title containing the
    // search query). With a variable those strings change, so degrade such
    // text AND title expectations to a visual settle check as well.
    for (const step of bound) {
      const exp = step.expect
      if (!exp || typeof exp !== 'object') continue
      const expected = [exp.text, exp.title].filter((v) => typeof v === 'string').map(norm)
      if (!expected.length) continue
      let stale = false
      for (const wanted of expected) {
        for (const original of replacedValues) {
          const exact = wanted === original
          if (exact) stale = true
          else if (original.length >= 2) {
            if (wanted.includes(original)) stale = true
          } else if (original.length === 1) {
            // A single-char input inside a longer recorded expectation (e.g.
            // "搜索 a" after typing "a") must also degrade, but only when it
            // appears as a standalone token so unrelated text like "data" is
            // not over-matched. Never clear an earlier match: a later
            // unrelated variable must not overwrite stale back to false.
            const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            if (new RegExp(`(?:^|[\\s\\p{P}\\p{S}])${escaped}(?:$|[\\s\\p{P}\\p{S}])`, 'u').test(wanted)) stale = true
          }
          if (stale) break
        }
        if (stale) break
      }
      if (stale) step.expect = { stable: true }
    }
  }
  return bound
}
