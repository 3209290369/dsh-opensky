// Runtime workflow entry: parse the command line, route management operations
// to workflow-commands.js, and replay saved workflows through workflow-replay.
import fs from 'node:fs'
import { join } from 'node:path'
import { replay, replayRich } from './workflow-replay.js'
import { bind, bindRich, compile, isRich, normName, validName } from './workflow-compile.js'
import { load, withWorkflowLock } from './workflow-store.js'
import { MAX_RECORDED_STEPS } from './workflow-recorder.js'
import {
  deleteWorkflow, editWorkflowInput, listWorkflows, renameWorkflow, request, saveWorkflow,
} from './workflow-commands.js'

export async function workflow(text, { directory, voice = false, guard, runStep, signal, check }) {
  const file = join(directory, 'workflows.json')
  fs.mkdirSync(directory, { recursive: true })
  const line = voice
    ? request(text).replace(/[.?!。]+$/u, '').trimEnd()
    : request(text)
  let workflows = load(file)
  const locked = (fn) => withWorkflowLock(file, () => {
    workflows = load(file)
    return fn(workflows)
  })
  if (/^list\s+workflows(?:,?\s+please)?$/i.test(line)) return listWorkflows(workflows)

  const renameMatch = /^(?:rename|name)\s+workflow\s+([a-z][a-z0-9 -]*?)\s+([a-z][a-z0-9 -]*?)$/i.exec(line)
  if (renameMatch) return locked((workflows) => renameWorkflow(workflows, file, renameMatch))

  const inputEdit = /^(set|unset)\s+workflow\s+([a-z][a-z0-9 -]*?)\s+input\s+(\d+)(?:\s+([a-z][a-z0-9_]{0,31}))?$/i.exec(line)
  if (inputEdit) return locked((workflows) => editWorkflowInput(workflows, file, inputEdit))

  const match = /^(save|delete|run)\s+workflow\s+([a-z][a-z0-9 -]*?)(?: (?:with (.+)|([\[{].*)))?$/i.exec(line)
  if (!match) throw Error('Check the workflow name and arguments.')
  const [, operation, words, single, argument] = match
  const verb = operation.toLowerCase()
  const name = normName(words)
  if (!validName(name))
    throw Error('Use a short workflow name with letters, numbers or hyphens.')
  if (verb === 'save') return locked((workflows) => saveWorkflow(workflows, file, name, argument))
  if (verb === 'delete') return locked((workflows) => deleteWorkflow(workflows, file, name, single, argument))
  if (!Object.hasOwn(workflows, name)) throw Error('Workflow not found.')
  const record = workflows[name]
  if (isRich(record)) {
    if (!record.steps.length || record.steps.length > MAX_RECORDED_STEPS) throw Error('Check the recorded workflow steps.')
    return replayRich(record, bindRich(record, argument, single), {
      guard, runStep, signal, check, directory, name,
    })
  }
  return replay(bind(compile(record), argument, single), { guard, runStep, signal, check })
}