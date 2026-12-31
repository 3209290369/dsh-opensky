// Workflow management command handlers: list, rename, input variable editing,
// save and delete. Shared by the runtime workflow() orchestrator.
import { withoutCommandPrefix } from '../commands.js'
import { compile, fieldsOf, isRich, normName, parseJson, validName } from './workflow-compile.js'
import { save } from './workflow-store.js'

export const request = (text) => withoutCommandPrefix(String(text).trim())
export const managesWorkflows = (text) =>
  /^(?:(?:save|delete|rename|name|set|unset)\s+workflow|list\s+workflows)\b/i.test(request(text))
export const isWorkflow = (text) => managesWorkflows(text) || /^run\s+workflow\b/i.test(request(text))

export function listWorkflows(workflows) {
  const names = Object.keys(workflows).sort().map((n) => (isRich(workflows[n]) && workflows[n].draft ? `${n} (draft)` : n))
  return names.join(', ') || 'No saved workflows'
}

export function renameWorkflow(workflows, file, match) {
  const from = normName(match[1])
  const to = normName(match[2])
  if (!validName(from) || !validName(to)) throw Error('Use a short workflow name with letters, numbers or hyphens.')
  if (!Object.hasOwn(workflows, from)) throw Error('Workflow not found.')
  if (Object.hasOwn(workflows, to)) throw Error('This workflow already exists.')
  const record = workflows[from]
  if (isRich(record)) {
    record.name = to
    record.draft = false
    record.updatedAt = new Date().toISOString()
  }
  delete workflows[from]
  workflows[to] = record
  save(file, workflows)
  return `Named ${from} as ${to}`
}

export function editWorkflowInput(workflows, file, match) {
  const verb = match[1].toLowerCase()
  const name = normName(match[2])
  const index = Number(match[3])
  const field = match[4] ? match[4].toLowerCase() : ''
  if (!validName(name)) throw Error('Use a short workflow name with letters, numbers or hyphens.')
  if (!Object.hasOwn(workflows, name)) throw Error('Workflow not found.')
  const record = workflows[name]
  if (!isRich(record)) throw Error('Only recorded workflows support input variables.')
  if (!Number.isInteger(index) || index < 1 || index > record.steps.length)
    throw Error(`Step number must be 1–${record.steps.length}.`)
  const step = record.steps[index - 1]
  if (verb === 'set') {
    if (!field) throw Error('Specify an input name, e.g. set workflow name input 2 query.')
    if (!['type', 'setValue'].includes(step.action))
      throw Error('Inputs can only be added to type or setValue steps.')
    step.field = field
    record.fields = fieldsOf(record.steps)
    record.updatedAt = new Date().toISOString()
    save(file, workflows)
    return `Workflow ${name} step ${index} now uses input {{${field}}}.`
  }
  if (step.field) {
    delete step.field
    record.fields = fieldsOf(record.steps)
    record.updatedAt = new Date().toISOString()
    save(file, workflows)
    return `Workflow ${name} step ${index} no longer uses an input.`
  }
  return `Workflow ${name} step ${index} has no input variable.`
}

export function saveWorkflow(workflows, file, name, argument) {
  if (Object.hasOwn(workflows, name)) throw Error('This workflow already exists.')
  const lines = parseJson(argument)
  const { fields } = compile(lines)
  workflows[name] = lines
  save(file, workflows)
  return 'Saved ' + [name, ...fields].join(' · ')
}

export function deleteWorkflow(workflows, file, name, single, argument) {
  if (!Object.hasOwn(workflows, name)) throw Error('Workflow not found.')
  if (single || argument) throw Error('Specify only a workflow name.')
  delete workflows[name]
  save(file, workflows)
  return 'Deleted ' + name
}