// Recorded workflow drafts: validation, collision-safe naming and locked save APIs.
import fs from 'node:fs'
import { join } from 'node:path'
import { fieldsOf, isRich, normName, validName } from './workflow-compile.js'
import { MAX_RECORDED_STEPS } from './workflow-recorder.js'
import { load, save } from './workflow-store-file.js'
import { withWorkflowLockSync, withWorkflowLock } from './workflow-store-lock.js'

function draftSlug(goal) {
  const words = String(goal ?? '').toLowerCase().match(/[a-z0-9]+/g) || []
  const slug = words.slice(0, 4).join('-').replace(/^-+|-+$/g, '').slice(0, 28)
  return slug || 'workflow'
}

function uniqueName(workflows, base) {
  let name = base.slice(0, 48)
  if (!validName(name)) name = 'draft-workflow'
  if (!Object.hasOwn(workflows, name)) return name
  const stem = name.slice(0, 44)
  for (let i = 2; i < 1000; i++) {
    const next = `${stem}-${i}`
    if (!Object.hasOwn(workflows, next)) return next
  }
  return `${stem}-${Date.now().toString(36)}`
}

function buildSavedWorkflow(fresh, record) {
  const explicit = record.name ? normName(record.name) : ''
  const wanted = validName(explicit) ? explicit : `draft-${draftSlug(record.goal)}`
  const name = uniqueName(fresh, wanted)
  const cloneStep = (s) => {
    try { return structuredClone(s) } catch { return JSON.parse(JSON.stringify(s)) }
  }
  const saved = {
    version: 2,
    name,
    draft: name !== explicit,
    goal: String(record.goal ?? '').slice(0, 500),
    createdAt: record.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    windowTitle: String(record.windowTitle ?? '').slice(0, 96),
    steps: record.steps.map(cloneStep),
    fields: fieldsOf(record.steps),
    ...(record.truncated ? { truncated: true } : {}),
  }
  fresh[name] = saved
  return saved
}

function validateWorkflowDraft(record) {
  if (!isRecordedWorkflow(record)) throw Error('Check the workflow draft.')
}

// Persist a recorded draft into <directory>/workflows.json. Never overwrites an
// existing workflow: collisions get a numeric suffix and stay marked draft.
export function saveWorkflowDraft(directory, record) {
  validateWorkflowDraft(record)
  fs.mkdirSync(directory, { recursive: true })
  const file = join(directory, 'workflows.json')
  return withWorkflowLockSync(file, () => {
    const fresh = load(file)
    const saved = buildSavedWorkflow(fresh, record)
    save(file, fresh)
    return saved
  })
}

export async function saveWorkflowDraftAsync(directory, record) {
  validateWorkflowDraft(record)
  fs.mkdirSync(directory, { recursive: true })
  const file = join(directory, 'workflows.json')
  return withWorkflowLock(file, () => {
    const fresh = load(file)
    const saved = buildSavedWorkflow(fresh, record)
    save(file, fresh)
    return saved
  })
}

function isRecordedWorkflow(record) {
  return isRich(record) && record.steps.length > 0 && record.steps.length <= MAX_RECORDED_STEPS
}
