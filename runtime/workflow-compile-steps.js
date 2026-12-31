// Workflow step compiler: parse local command lines into validated steps and field names.
import { local, maxSteps, validate } from '../commands.js'

export function compile(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > maxSteps)
    throw Error('Expected 1–' + maxSteps + ' workflow steps.')
  const fields = new Set()
  const steps = lines.map((line) => {
    if (typeof line !== 'string' || line.length > 5000) throw Error('Expected a local command.')
    const command = line.trim()
    if (/^wait$/i.test(command)) return { action: 'wait' }
    const target = /^(click|wait for|expect) (.+)$/i.exec(command)
    const step = target ? { action: target[1].toLowerCase(), text: target[2].trim() } : local(command, 'auto')
    if (!step) throw Error('Unknown workflow step.')
    const field = /^\{\{([a-z][a-z0-9_]{0,31})\}\}$/i.exec(step.text || '')
    if (field && (target || step.action === 'type')) {
      // Field names are case-insensitive in the placeholder syntax, but stored
      // lowercase so fieldsOf(), bindRich() and saved workflow metadata agree.
      const fieldName = field[1].toLowerCase()
      fields.add(fieldName)
      step.field = fieldName
    } else if (step.action === 'type' || /[{}]/.test(line)) {
      throw Error('Use a separate input such as type {{query}}.')
    }
    if (!target) validate([step])
    return step
  })
  return { steps, fields: [...fields] }
}
