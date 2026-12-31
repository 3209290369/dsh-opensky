// Builtin command recognition: show/click-number patterns and side-effect-free routing probe.
import { local } from '../commands.js'
import { isWorkflow } from '../workflows.js'
import { parseActionCommand } from './action-ir.js'

export const SHOW_NUMBERS_RE = /^(?:show numbers|显示编号|顯示編號)[。.!！]?$/i
export const CLICK_NUMBER_RE = /^(?:click|点击|點擊)\s*(\d{1,2})[。.!！]?$/i

// Cheap, side-effect-free check used before cold-starting the desktop helper:
// anything not recognized here is guaranteed to return matched:false from
// Engine.runCommand without touching the driver, unless the plugin carries a
// LocalCommands from the previous scroll (follow-ups like "a little more" are
// recognized through prior.local.peek() in index.js).
export function isBuiltinCommand(text, { language = 'auto', registry = null, launchIndex = null } = {}) {
  const input = String(text ?? '').trim()
  if (!input) return false
  if (SHOW_NUMBERS_RE.test(input)) return true
  if (CLICK_NUMBER_RE.test(input)) return true
  if (isWorkflow(input)) return true
  if (local(String(text), language)) return true
  return Boolean(parseActionCommand(text, { language, registry, launchIndex }))
}
