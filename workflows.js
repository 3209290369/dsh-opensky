// Opensky-style workflows for dsh-opensky, ported from Opensky 0.9.2 app/workflows.js (MIT).
// Text forms: "list workflows", "save workflow <name> [...]", "delete workflow <name>", "run workflow <name> [inputs]".
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { local, maxSteps, validate, withoutCommandPrefix } from './commands.js'

const request = (text) => withoutCommandPrefix(String(text).trim())
export const managesWorkflows = (text) =>
  /^(?:(?:save|delete)\s+workflow|list\s+workflows)\b/i.test(request(text))
export const isWorkflow = (text) => managesWorkflows(text) || /^run\s+workflow\b/i.test(request(text))

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error('Check the workflow JSON.')
  }
}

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
      fields.add(field[1])
      step.field = field[1]
    } else if (step.action === 'type' || /[{}]/.test(line)) {
      throw Error('Use a separate input such as type {{query}}.')
    }
    if (!target) validate([step])
    return step
  })
  return { steps, fields: [...fields] }
}

function bind({ steps, fields }, argument, single) {
  const inputs = single
    ? fields.length === 1
      ? { [fields[0]]: single }
      : null
    : argument
      ? parseJson(argument)
      : {}
  if (
    !inputs ||
    Array.isArray(inputs) ||
    typeof inputs !== 'object' ||
    Object.keys(inputs).length !== fields.length ||
    fields.some(
      (k) =>
        !Object.hasOwn(inputs, k) ||
        typeof inputs[k] !== 'string' ||
        !inputs[k].trim() ||
        inputs[k].length > 5000,
    )
  )
    throw Error(fields.length ? 'Expected inputs · ' + fields.join(', ') : 'This workflow takes no inputs.')
  // Parse commands first. Values can only fill their designated text field.
  return steps.map(({ field, ...step }) => {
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

function save(file, workflows) {
  const next = file + '.' + randomUUID()
  try {
    fs.writeFileSync(next, JSON.stringify(workflows), { mode: 0o600, flag: 'wx' })
    fs.renameSync(next, file)
  } finally {
    fs.rmSync(next, { force: true })
  }
}

function load(file) {
  if (!fs.existsSync(file)) return {}
  const workflows = parseJson(fs.readFileSync(file, 'utf8'))
  if (!workflows || typeof workflows !== 'object' || Array.isArray(workflows))
    throw Error('Check the saved workflows.')
  return workflows
}

async function replay(steps, { guard, runStep, signal, check }) {
  let expectedWindow
  const abort = () => signal?.throwIfAborted?.()
  const sameWindow = (obs) => {
    if (expectedWindow && obs.window !== expectedWindow) throw Error('The active window changed.')
  }
  for (const step of steps) {
    abort()
    await check?.()
    if (step.action === 'wait') {
      await delay(400)
      continue
    }
    const waiting = step.action === 'wait for'
    const named = step.action === 'click' && step.text
    if (waiting || step.action === 'expect') {
      const until = performance.now() + 4000
      for (;;) {
        abort()
        const obs = await guard.map({ fresh: true })
        sameWindow(obs)
        const item = guard.findLabel(step.text)
        if (item) {
          expectedWindow ??= item.target.window
          break
        }
        if (!waiting || performance.now() >= until)
          throw Error('Expected one matching control in the active window.')
        await delay(150)
      }
      continue
    }
    if (named) {
      const obs = await guard.map({ fresh: true })
      sameWindow(obs)
      const item = guard.findLabel(step.text)
      if (!item) throw Error('Expected one matching control in the active window.')
      expectedWindow = item.target.window
      await runStep({ action: 'click', x: item.x, y: item.y, effect: 'none', item, text: step.text })
      continue
    }
    if (expectedWindow) {
      const obs = await guard.map({ fresh: true })
      sameWindow(obs)
    }
    await runStep(step)
  }
  abort()
  return guard.unverified ? 'No visible change. Workflow paused.' : 'Workflow complete'
}

export async function workflow(text, { directory, voice = false, guard, runStep, signal, check }) {
  const file = join(directory, 'workflows.json')
  fs.mkdirSync(directory, { recursive: true })
  const line = voice
    ? request(text).replace(/[.?!。]+$/u, '').trimEnd()
    : request(text)
  const workflows = load(file)
  if (/^list\s+workflows(?:,?\s+please)?$/i.test(line))
    return Object.keys(workflows).sort().join(', ') || 'No saved workflows'
  const match = /^(save|delete|run)\s+workflow\s+([a-z][a-z0-9 -]*?)(?: (?:with (.+)|([\[{].*)))?$/i.exec(line)
  if (!match) throw Error('Check the workflow name and arguments.')
  const [, operation, words, single, argument] = match
  const verb = operation.toLowerCase()
  const name = words.trim().toLowerCase().replace(/\s+/g, '-')
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(name))
    throw Error('Use a short workflow name with letters, numbers or hyphens.')
  const exists = Object.hasOwn(workflows, name)
  if (verb === 'save') {
    if (exists) throw Error('This workflow already exists.')
    const lines = parseJson(argument)
    const { fields } = compile(lines)
    workflows[name] = lines
    save(file, workflows)
    return 'Saved ' + [name, ...fields].join(' · ')
  }
  if (!exists) throw Error('Workflow not found.')
  if (verb === 'delete') {
    if (single || argument) throw Error('Specify only a workflow name.')
    delete workflows[name]
    save(file, workflows)
    return 'Deleted ' + name
  }
  return replay(bind(compile(workflows[name]), argument, single), { guard, runStep, signal, check })
}