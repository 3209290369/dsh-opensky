// Action IR rendering: convert parsed IR back to legacy steps and produce short summaries.
import { markLaunchShortcut } from './launch-shortcuts.js'
import { fromIR } from './action-ir-steps.js'

export function irToStep(ir) {
  if (!ir || typeof ir !== 'object') return null
  if (ir.op === 'shortcut-control' || ir.op === 'find' || ir.op === 'switch') return null
  if (ir.op === 'wait') {
    if (!Number.isFinite(ir.seconds) || ir.seconds <= 0) return null
    return { action: 'wait', seconds: ir.seconds }
  }
  if (ir.op === 'click') return { action: 'click', text: ir.target }
  if (ir.op === 'press') {
    if (ir.chord) return { action: 'press', text: ir.chord }
    return null
  }
  if (ir.op === 'open') {
    const launch = ir.launch
    if (!launch) return null
    // Open the .lnk itself through the shell so its arguments/working directory
    // survive; packaged apps use their shell:AppsFolder AUMID target.
    const text = launch.kind === 'shell' ? launch.target : (launch.path || launch.target)
    if (!text) return null
    const step = { action: 'open', text }
    return markLaunchShortcut(step, { kind: launch.kind, name: launch.name || '', path: launch.path || '', target: launch.target || '' })
  }
  return fromIR(ir)
}

export function summarizeIR(ir) {
  if (!ir || !ir.op) return ''
  if (ir.op === 'shortcut-control') return `shortcut ${ir.control}${ir.intent ? ` ${ir.intent}` : ir.query ? ` ${ir.query}` : ''}`
  if (ir.op === 'press') return `press intent ${ir.intent || ir.chord || ''}`.trim()
  if (ir.op === 'click') return `click ${ir.target}`
  if (ir.op === 'find') return `find ${ir.query}`
  if (ir.op === 'switch') return `switch ${ir.query}`
  if (ir.op === 'wait') return `wait ${ir.ms}ms`
  if (ir.op === 'open') return `open ${ir.launch?.name || ir.launch?.target || ir.target || ''}`.trim()
  return ir.op
}
