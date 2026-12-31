// Cost evaluation and hand-required rules for dsh-opensky, ported from
// Opensky 0.9.2 app/controls/cost.js (MIT).
import { LAUNCH_SHORTCUT } from './launch-shortcuts.js'
import { declared, order, named } from './cost-patterns.js'
import { isOpenPath, key, submits } from './cost-keys.js'

// Returns why this step could cost something, or null if it couldn't.
export function cost(step, { item, app, platform = process.platform } = {}) {
  const found = []
  const { action } = step
  if (action === 'open' && isOpenPath(step.text) && !step[LAUNCH_SHORTCUT]) found.push('run')
  if (action === 'record') found.push('record')
  if (declared.includes(step.effect)) found.push(step.effect)
  if (action === 'click' || action === 'double_click' || action === 'right_click' || action === 'drag') {
    const kind = named(item?.name)
    // Nothing on this computer or in the request says what this click does.
    // Unnamed controls are just as unknown as a raw coordinate click.
    if (kind) found.push(kind)
    else if (!item || !String(item.name ?? '').trim()) found.push('unknown')
  }
  if (action === 'press') found.push(key(step, app, platform))
  if (action === 'type' && /[\r\n]/.test(step.text)) found.push(submits(step, app))
  return order.find((kind) => found.includes(kind)) || (found.includes('unknown') ? 'unknown' : null)
}

// A video playing on this computer could say "Allow". Money, deletion and
// terminal commands need a hand, and so does a click nobody can name.
export function needsHand(step, kind, item) {
  return ['pay', 'delete', 'run', 'unknown'].includes(kind) || ((step.action.includes('click') || step.action === 'drag') && !item)
}