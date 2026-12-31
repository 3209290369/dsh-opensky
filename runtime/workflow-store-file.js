// Atomic JSON persistence for workflows.json: write to a unique temp file, then rename.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { parseJson } from './workflow-compile.js'

export function save(file, workflows) {
  const next = file + '.' + randomUUID()
  try {
    fs.writeFileSync(next, JSON.stringify(workflows), { mode: 0o600, flag: 'wx' })
    fs.renameSync(next, file)
  } finally {
    fs.rmSync(next, { force: true })
  }
}

export function load(file) {
  if (!fs.existsSync(file)) return {}
  const workflows = parseJson(fs.readFileSync(file, 'utf8'))
  if (!workflows || typeof workflows !== 'object' || Array.isArray(workflows))
    throw Error('Check the saved workflows.')
  return workflows
}
