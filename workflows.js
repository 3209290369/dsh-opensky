// Opensky-style workflows for dsh-opensky, ported from Opensky 0.9.2 app/workflows.js (MIT).
// Text forms: "list workflows", "save workflow <name> [...]", "delete workflow <name>",
// "run workflow <name> [inputs]", plus Record & Replay helpers:
// "rename|name workflow <old> <new>", "set workflow <name> input <step> <field>",
// "unset workflow <name> input <step>".
import fs from 'node:fs'
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { local, maxSteps, validate, withoutCommandPrefix } from './commands.js'

const request = (text) => withoutCommandPrefix(String(text).trim())
export const managesWorkflows = (text) =>
  /^(?:(?:save|delete|rename|name|set|unset)\s+workflow|list\s+workflows)\b/i.test(request(text))
export const isWorkflow = (text) => managesWorkflows(text) || /^run\s+workflow\b/i.test(request(text))

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error('Check the workflow JSON.')
  }
}

const norm = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
const isRich = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.steps)
const normName = (words) => String(words ?? '').trim().toLowerCase().replace(/\s+/g, '-')
const validName = (name) => /^[a-z][a-z0-9-]{0,47}$/.test(name)
const fieldsOf = (steps) => {
  const out = []
  for (const s of Array.isArray(steps) ? steps : []) {
    const f = typeof s?.field === 'string' ? s.field.trim() : ''
    if (/^[a-z][a-z0-9_]{0,31}$/.test(f) && !out.includes(f)) out.push(f)
  }
  return out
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

function parseNamedInputs(fields, text) {
  const known = new Set(fields)
  const parts = String(text).split(/[,，]\s*(?=[a-z][a-z0-9_]{0,31}\s*=)/i)
  const out = {}
  for (const part of parts) {
    const m = /^\s*([a-z][a-z0-9_]{0,31})\s*=\s*([\s\S]*)$/i.exec(part)
    if (!m) return null
    const key = m[1].toLowerCase()
    if (!known.has(key) || Object.hasOwn(out, key)) return null
    out[key] = m[2].trim()
  }
  return Object.keys(out).length === fields.length ? out : null
}

function parseInputs(fields, argument, single) {
  // A single-variable workflow accepts both the positional form ("with dogs")
  // and the documented named form ("with query=dogs"). Only treat the input as
  // named when it starts with that workflow's own field name + "=", so raw
  // values such as "a=b" are still passed through literally.
  const namedSingle = fields.length === 1 && new RegExp(`^\\s*${fields[0]}\\s*=`, 'i').test(String(single))
  const inputs = single
    ? fields.length === 1 && !namedSingle
      ? { [fields[0]]: single }
      : parseNamedInputs(fields, single)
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
  return inputs
}

function bind({ steps, fields }, argument, single) {
  const inputs = parseInputs(fields, argument, single)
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

function bindRich(record, argument, single) {
  const fields = fieldsOf(record.steps)
  const inputs = parseInputs(fields, argument, single)
  const replacedValues = new Set()
  const bound = record.steps.map((raw) => {
    const step = { ...raw }
    if (step.field) {
      if (!Object.hasOwn(inputs, step.field)) throw Error('Expected inputs · ' + fields.join(', '))
      const original = typeof step.text === 'string' ? norm(step.text) : ''
      if (original.length >= 2) replacedValues.add(original)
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
          if (wanted === original || wanted.includes(original)) { stale = true; break }
        }
        if (stale) break
      }
      if (stale) step.expect = { stable: true }
    }
  }
  return bound
}

// Cross-process lock for workflows.json read-modify-write cycles. Atomic
// rename in save() prevents partial files, but two DSH processes could still
// lose each other's updates without this lock.
const WORKFLOW_LOCK_WAIT_MS = 5000
const WORKFLOW_LOCK_STALE_MS = 30000
const workflowSleepCell = new Int32Array(new SharedArrayBuffer(4))
const sleepSync = (ms) => { try { Atomics.wait(workflowSleepCell, 0, 0, ms) } catch {} }

function acquireWorkflowLock(file) {
  const lock = file + '.lock'
  const deadline = Date.now() + WORKFLOW_LOCK_WAIT_MS
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx', 0o600)
      try { fs.writeSync(fd, `${process.pid} ${Date.now()}`) } finally { fs.closeSync(fd) }
      return () => { try { fs.unlinkSync(lock) } catch {} }
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
      try {
        const st = fs.statSync(lock)
        if (Date.now() - st.mtimeMs > WORKFLOW_LOCK_STALE_MS) { try { fs.unlinkSync(lock) } catch {}; continue }
      } catch { continue }
      if (Date.now() >= deadline) throw Error('workflows.json is being updated by another process; try again.')
      sleepSync(20)
    }
  }
}

function withWorkflowLockSync(file, fn) {
  const release = acquireWorkflowLock(file)
  try { return fn() } finally { release() }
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

// ---- Recording (LiveRunner -> workflow draft) -----------------------------

const RECORDABLE_ACTIONS = new Set([
  'open', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue',
])
// A recorded workflow spans many live rounds, so it is not limited to the
// 1–8 actions of a single desktop batch. Recordings longer than this keep
// their first 120 steps and are marked truncated instead of failing to save.
const MAX_RECORDED_STEPS = 120
const CLICK_ACTIONS = new Set(['click', 'double_click', 'right_click'])
const IGNORE_CONTROL_NAMES = new Set([
  '最小化', '最大化', '恢复', '关闭', '还原', 'minimize', 'maximize', 'restore', 'close',
  '系统菜单', 'system menu', '标题栏', 'title bar',
])

function meaningfulName(name) {
  const s = String(name ?? '').replace(/\s+/g, ' ').trim()
  if (s.length < 2 || s.length > 48) return false
  if (IGNORE_CONTROL_NAMES.has(norm(s))) return false
  return true
}

function obsItems(obs) {
  return Array.isArray(obs?.items) ? obs.items.filter((it) => it && !it.sensitive && !it.isPassword) : []
}

function findRecordItem(step, item, beforeObs, afterObs) {
  if (item && item.name && !item.sensitive && !item.isPassword) return item
  if (step.browserRef || step.browser_ref) {
    const name = step.browserName || item?.name || ''
    if (name) return { name, role: step.browserRole || item?.role || 'element', source: 'cdp' }
  }
  const pools = [obsItems(beforeObs), obsItems(afterObs)]
  const token = step.token
  if (token) {
    for (const pool of pools) {
      const hit = pool.find((it) => it.token === token)
      if (hit) return hit
    }
  }
  if (step.id != null) {
    for (const pool of pools) {
      const hit = pool.find((it) => Number(it.id) === Number(step.id))
      if (hit && hit.name) return hit
    }
  }
  if (CLICK_ACTIONS.has(step.action) && typeof step.text === 'string' && step.text.trim()) {
    const wanted = norm(step.text)
    for (const pool of pools) {
      const exact = pool.find((it) => norm(it.name) === wanted)
      if (exact) return exact
      const partial = pool.find((it) => meaningfulName(it.name) && wanted.length >= 2 && (norm(it.name).includes(wanted) || wanted.includes(norm(it.name))))
      if (partial) return partial
    }
  }
  return null
}

function selectorFromItem(item, step) {
  if (!item || item.sensitive || item.isPassword) return null
  const name = String(item.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 96)
  if (!name) return null
  const sel = { name }
  const role = String(item.role ?? '').trim().toLowerCase()
  if (role) sel.role = role.slice(0, 24)
  const aid = String(item.automationId ?? item.automation_id ?? '').trim()
  if (aid) sel.automationId = aid.slice(0, 96)
  const src = String(item.source || '').trim()
  if (src && src !== 'uia') sel.source = src.slice(0, 16)
  if (step.browserRef || step.browser_ref) {
    sel.source = 'cdp'
    if (step.browserName) sel.name = String(step.browserName).replace(/\s+/g, ' ').trim().slice(0, 96)
    if (step.browserRole) sel.role = String(step.browserRole).trim().toLowerCase().slice(0, 24)
  }
  return sel
}

function deriveExpect(action, step, selector, beforeObs, afterObs, titleAllowed = true) {
  const before = beforeObs || {}
  const after = afterObs || {}
  const beforeTitle = String(before.title ?? '').replace(/\s+/g, ' ').trim()
  const afterTitle = String(after.title ?? '').replace(/\s+/g, ' ').trim()
  // Call-level before/after snapshots only describe the UI after the last step
  // of a batch; WorkflowRecorder passes titleAllowed=true only for that last step
  // and gives earlier steps {stable:true} so they do not wait for later results.
  if (titleAllowed && afterTitle && afterTitle !== beforeTitle && afterTitle.length >= 2) {
    return { title: afterTitle.slice(0, 60) }
  }
  const beforeNames = new Set(obsItems(before).map((it) => norm(it.name)).filter(Boolean))
  const afterPool = obsItems(after)
  const newItem = afterPool.find((it) => {
    const n = norm(it.name)
    if (!meaningfulName(it.name) || beforeNames.has(n)) return false
    if (selector && norm(selector.name) === n) return false
    return true
  })
  if (newItem) {
    const exp = { text: String(newItem.name).replace(/\s+/g, ' ').trim().slice(0, 48), ocr: true }
    if (newItem.role) exp.role = String(newItem.role).trim().toLowerCase().slice(0, 24)
    return exp
  }
  if ((action === 'type' || action === 'setValue') && typeof step.text === 'string' && step.text.trim()) {
    const typed = step.text.replace(/\s+/g, ' ').trim()
    if (typed.length >= 2 && typed.length <= 40) {
      const hit = afterPool.find((it) => meaningfulName(it.name) && (norm(it.name).includes(norm(typed)) || norm(typed).includes(norm(it.name))))
      if (hit) {
        const exp = { text: String(hit.name).replace(/\s+/g, ' ').trim().slice(0, 48), ocr: true }
        if (hit.role) exp.role = String(hit.role).trim().toLowerCase().slice(0, 24)
        return exp
      }
    }
  }
  // No concrete control/title could be derived: verify the UI settles after the
  // step instead (replay records a deviation if it never settles).
  return { stable: true }
}

function focusFieldSensitive(obs) {
  const field = obs?.focus?.field || obs?.focus || null
  if (!field || typeof field !== 'object') return false
  if (field.sensitive === true || field.isPassword === true) return true
  const role = String(field.role || '').toLowerCase()
  const type = String(field.type || field.inputType || '').toLowerCase()
  if (role === 'password' || type === 'password') return true
  const label = `${field.name || ''} ${field.label || ''} ${field.placeholder || ''}`
  return /password|passwd|passcode|密码|口令|验证码|otp|one[- ]time|cvv|cvc|银行卡|信用卡|安全码/i.test(label)
}

export class WorkflowRecorder {
  constructor({ goal = '', name = null } = {}) {
    this.goal = String(goal ?? '').replace(/\s+/g, ' ').trim().slice(0, 500)
    const candidate = name == null ? '' : normName(name)
    this.explicitName = validName(candidate) ? candidate : ''
    this.steps = []
    this.createdAt = new Date().toISOString()
  }

  addCall({ trace = [], beforeObs = null, afterObs = null } = {}) {
    const startIndex = this.steps.length
    let lastMeta = null
    let truncatedInCall = false
    for (const entry of Array.isArray(trace) ? trace : []) {
      const step = entry?.step || entry
      const action = String(entry?.action || step?.action || '')
      if (!RECORDABLE_ACTIONS.has(action)) continue
      if (!step || step.field) continue
      const rawItem = entry?.item || step.item || null
      // Never record actions aimed at password / sensitive controls, even when the
      // control cannot be resolved against the observations.
      if (rawItem && (rawItem.sensitive || rawItem.isPassword)) continue
      if ((action === 'type' || action === 'setValue') && (focusFieldSensitive(beforeObs) || focusFieldSensitive(afterObs))) continue
      const item = findRecordItem({ ...step, action }, rawItem, beforeObs, afterObs)
      if (item && (item.sensitive || item.isPassword)) continue
      const selector = selectorFromItem(item, { ...step, action })
      const rec = { action, effect: step.effect || 'none' }
      const beforeTitle = String(beforeObs?.title ?? '').replace(/\s+/g, ' ').trim()
      const afterTitle = String(afterObs?.title ?? '').replace(/\s+/g, ' ').trim()
      // Engine trace carries the foreground window title right before each
      // step, which stays accurate when one batch crosses windows (e.g. click
      // opens a dialog, then type/press runs inside it). Fall back to the
      // call-level snapshots when the trace has no per-step title.
      const stepTitle = String(entry?.windowTitle ?? '').replace(/\s+/g, ' ').trim()
      const windowTitle = stepTitle || beforeTitle || afterTitle
      if (windowTitle) rec.windowTitle = windowTitle.slice(0, 96)
      // Same-window identity across replays: titles often include document /
      // tab names (e.g. "notes.txt - 记事本"), so the hwnd lets replay accept
      // the same window when only its title changed.
      const stepWindowId = String(entry?.windowId ?? '').trim()
      if (stepWindowId) rec.windowId = stepWindowId.slice(0, 32)
      if (selector) rec.selector = selector
      if (CLICK_ACTIONS.has(action)) {
        if (Number.isFinite(Number(step.x)) && Number.isFinite(Number(step.y))) {
          rec.coords = { x: Math.round(Number(step.x)), y: Math.round(Number(step.y)) }
        }
        if (!selector && !rec.coords) continue
      } else if (action === 'type' || action === 'setValue') {
        if (typeof step.text !== 'string' || !step.text.length) continue
        rec.text = step.text.slice(0, 5000)
      } else if (action === 'press') {
        if (typeof step.text !== 'string' || !step.text.trim()) continue
        rec.text = step.text.trim().slice(0, 80)
        if (Number(step.repeat) > 1) rec.repeat = Math.min(20, Math.round(Number(step.repeat)))
        if (Number(step.hold) > 0) rec.hold = Math.min(2000, Math.round(Number(step.hold)))
      } else if (action === 'open') {
        if (typeof step.text !== 'string' || !step.text.trim()) continue
        rec.text = step.text.trim().slice(0, 500)
      } else if (action === 'scroll') {
        rec.dy = Number.isFinite(Number(step.dy)) ? Math.round(Number(step.dy)) : 600
        if (Number.isFinite(Number(step.x)) && Number.isFinite(Number(step.y))) {
          rec.coords = { x: Math.round(Number(step.x)), y: Math.round(Number(step.y)) }
        }
      } else if (action === 'drag') {
        if (![step.x, step.y, step.w, step.h].every((v) => Number.isFinite(Number(v)))) continue
        rec.x = Math.round(Number(step.x))
        rec.y = Math.round(Number(step.y))
        rec.w = Math.round(Number(step.w))
        rec.h = Math.round(Number(step.h))
      }
      // Only flag truncation when a fully valid recordable step would have been
      // added: trailing non-recordable, sensitive or malformed entries after 120
      // steps do not mean anything was dropped.
      if (this.steps.length >= MAX_RECORDED_STEPS) { this.truncated = true; truncatedInCall = true; break }
      // Expectations are derived from the call-level before/after snapshots,
      // which only describe the UI after the LAST step of the batch. Assigning
      // them to earlier steps would wait for results that later steps have not
      // produced yet (e.g. click then type then press: the new text/title only
      // appears after pressing Enter), causing guaranteed waitFor timeouts.
      // Earlier steps therefore only check that the UI settles.
      this.steps.push(rec)
      lastMeta = { action, step, selector }
    }
    if (this.steps.length > startIndex) {
      for (let k = startIndex; k < this.steps.length - 1; k++) {
        this.steps[k].expect = { stable: true }
      }
      if (truncatedInCall) {
        // The call was cut off mid-batch: afterObs reflects actions that were
        // not kept, so the last kept step must only wait for the UI to settle.
        this.steps[this.steps.length - 1].expect = { stable: true }
      } else {
        const expect = deriveExpect(lastMeta.action, lastMeta.step, lastMeta.selector, beforeObs, afterObs, true)
        if (expect && Object.keys(expect).length) this.steps[this.steps.length - 1].expect = expect
        else delete this.steps[this.steps.length - 1].expect
      }
    }
  }

  build() {
    const steps = this.steps.map((s) => JSON.parse(JSON.stringify(s)))
    if (!steps.length) return null
    const fields = fieldsOf(steps)
    return {
      version: 2,
      name: this.explicitName || null,
      draft: !this.explicitName,
      goal: this.goal,
      createdAt: this.createdAt,
      updatedAt: new Date().toISOString(),
      windowTitle: steps.find((s) => s.windowTitle)?.windowTitle || '',
      steps,
      fields,
      ...(this.truncated ? { truncated: true } : {}),
    }
  }
}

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

// Persist a recorded draft into <directory>/workflows.json. Never overwrites an
// existing workflow: collisions get a numeric suffix and stay marked draft.
export function saveWorkflowDraft(directory, record) {
  if (!isRecordedWorkflow(record)) throw Error('Check the workflow draft.')
  fs.mkdirSync(directory, { recursive: true })
  const file = join(directory, 'workflows.json')
  return withWorkflowLockSync(file, () => {
    const fresh = load(file)
    const explicit = record.name ? normName(record.name) : ''
    const wanted = validName(explicit) ? explicit : `draft-${draftSlug(record.goal)}`
    const name = uniqueName(fresh, wanted)
    const saved = {
      version: 2,
      name,
      draft: name !== explicit,
      goal: String(record.goal ?? '').slice(0, 500),
      createdAt: record.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      windowTitle: String(record.windowTitle ?? '').slice(0, 96),
      steps: record.steps.map((s) => JSON.parse(JSON.stringify(s))),
      fields: fieldsOf(record.steps),
      ...(record.truncated ? { truncated: true } : {}),
    }
    fresh[name] = saved
    save(file, fresh)
    return saved
  })
}

function isRecordedWorkflow(record) {
  return isRich(record) && record.steps.length > 0 && record.steps.length <= MAX_RECORDED_STEPS
}

// ---- Replay ------------------------------------------------------------------

// Workflow waits must stay interruptible: a plain delay(15s) would ignore Esc /
// user takeover and stale-session checks for the whole wait.
async function waitInterruptible(step, { signal, check } = {}) {
  const raw = Number(step?.seconds)
  const secs = Number.isFinite(raw) ? Math.max(0, Math.min(15, raw)) : 0.4
  const until = performance.now() + secs * 1000
  for (;;) {
    signal?.throwIfAborted?.()
    await check?.()
    const left = until - performance.now()
    if (left <= 0) break
    await delay(Math.min(150, left))
  }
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
      await waitInterruptible(step, { signal, check })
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
    // Classic workflows can contain "open <app>": like rich replay, opening an
    // app replaces the foreground window, so the previous window expectation
    // must be cleared instead of rejecting the next click as a window change.
    if (step.action === 'open') {
      await runStep(step)
      expectedWindow = undefined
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

function waitFailed(out) {
  if (out && typeof out === 'object' && out.ok === false) return true
  const text = typeof out === 'string' ? out : [out?.result ?? '', ...(Array.isArray(out?.notes) ? out.notes : [])].join(' ')
  // Only the engine's own timeout wording means a failed waitFor. A successful
  // waitFor whose "last state" textual detail happens to contain "timed out"
  // (e.g. OCR text on screen) must not be reported as a missed expectation.
  return /waitFor timed out/i.test(text)
}

async function findRichItem(guard, selector, { allowOcr = false } = {}) {
  if (!guard || !selector || !selector.name) return null
  const wanted = norm(selector.name)
  if (!wanted) return null
  const wantedRole = String(selector.role ?? '').trim().toLowerCase()
  const pick = (items) => {
    const list = Array.isArray(items) ? items : []
    const exact = list.filter((it) => norm(it.name) === wanted)
    let pool = exact.length
      ? exact
      : list.filter((it) => {
          const n = norm(it.name)
          if (!n) return false
          return n.includes(wanted) || (wanted.length >= 3 && n.length >= 2 && wanted.includes(n))
        })
    if (!pool.length) return null
    if (wantedRole && wantedRole !== 'ocr-text' && wantedRole !== 'element') {
      const byRole = pool.filter((it) => String(it.role ?? '').trim().toLowerCase() === wantedRole)
      if (byRole.length) pool = byRole
    }
    if (selector.automationId) {
      const byAid = pool.filter((it) => String(it.automationId ?? it.automation_id ?? '') === selector.automationId)
      if (byAid.length) pool = byAid
    }
    return pool.slice().sort((a, b) => {
      const ai = a.invoke ? 0 : 1
      const bi = b.invoke ? 0 : 1
      if (ai !== bi) return ai - bi
      return (Number(a.w) || 0) * (Number(a.h) || 0) - (Number(b.w) || 0) * (Number(b.h) || 0)
    })[0] || null
  }
  let obs = null
  try { obs = await guard.map({ fresh: true }) } catch {}
  let item = pick(obs?.items || guard.observation?.items || [])
  if (!item && allowOcr && typeof guard.refreshOcr === 'function') {
    try {
      await guard.refreshOcr({ force: true })
      item = pick(guard.ocr?.lines || [])
    } catch {}
  }
  return item
}

async function replayRich(record, steps, { guard, runStep, signal, check, directory, name } = {}) {
  let expectedWindow
  // Rich replay verifies each step itself via waitFor (pre-wait on the control,
  // post-wait on the recorded expectation), so skip the engine's per-step pixel
  // mark/diff verification (save ~0.25–0.5 s per action). Security policy and
  // approval still run inside runSteps.
  const exec = (step) => runStep(step, { verify: false })
  const deviations = []
  const abort = () => signal?.throwIfAborted?.()
  const logDeviation = (index, step, kind, detail) => {
    const entry = {
      step: index + 1,
      action: step?.action || '',
      kind,
      detail: String(detail ?? '').slice(0, 260),
    }
    deviations.push(entry)
    if (directory) {
      try {
        appendFileSync(
          join(directory, 'workflow-deviations.log'),
          JSON.stringify({ t: new Date().toISOString(), workflow: name || record?.name || '', ...entry }) + '\n',
        )
      } catch {}
    }
  }
  const runWait = async (expect, timeoutMs = 3000, extra = null) => {
    try {
      const step = { action: 'waitFor', expect, timeoutMs, intervalMs: 150, effect: 'none' }
      if (extra && extra.x != null && extra.w != null && extra.h != null) {
        step.x = extra.x; step.y = extra.y; step.w = extra.w; step.h = extra.h
      }
      const out = await exec(step)
      return { ok: !waitFailed(out), out }
    } catch (e) {
      if (/took control|Paused|aborted|cancel/i.test(String(e?.message || ''))) throw e
      return { ok: false, error: e }
    }
  }
  const isOcrItem = (item) => item && (item.role === 'ocr-text' || item.source === 'ocr')
  const resolveClickTarget = async (index, step) => {
    const selector = step.selector
    // One UIA map; only fall through to OCR when UIA did not resolve the
    // selector (avoids paying for a second UIA scan on OCR-only windows).
    const item = await findRichItem(guard, selector, { allowOcr: true })
    if (item) {
      if (isOcrItem(item)) {
        logDeviation(index, step, 'OcrFallback', `UIA miss; OCR located "${selector?.name || item.name}"`)
      }
      return { item }
    }
    if (step.coords && Number.isFinite(Number(step.coords.x)) && Number.isFinite(Number(step.coords.y))) {
      // A pure coordinate click recorded without any control selector uses
      // coords as its primary target — that is not a fallback deviation.
      if (selector?.name) {
        logDeviation(index, step, 'VisualCoordinateFallback', `UIA/OCR miss; using recorded coordinates (${step.coords.x},${step.coords.y})`)
      }
      return { x: Number(step.coords.x), y: Number(step.coords.y) }
    }
    return null
  }
  let currentStep = null
  // Recorded window titles are stored truncated to 96 characters. For titles
  // long enough to hit that limit compare as a prefix of the live title instead
  // of requiring exact equality (which could never match and would falsely
  // report "The active window changed.").
  const titleMatches = (obsTitle, stepTitle) => {
    const a = norm(obsTitle)
    const b = norm(stepTitle)
    if (!a || !b) return false
    return a === b || (b.length >= 96 && a.startsWith(b))
  }
  const sameWindowSafe = (obs, step = currentStep) => {
    if (!expectedWindow || obs?.window == null) return
    if (String(obs.window) === String(expectedWindow)) return
    // Accept the window the step was recorded in (same hwnd, even if the title
    // changed because of a document/tab name), or a new window whose title
    // matches the recorded one (dialog opened by the previous step).
    const stepWindowId = String(step?.windowId ?? '').trim()
    if (stepWindowId && String(obs.window) === stepWindowId) {
      expectedWindow = String(obs.window)
      return
    }
    if (titleMatches(obs.title, step?.windowTitle)) {
      expectedWindow = String(obs.window)
      return
    }
    throw Error('The active window changed.')
  }
  // Before the first state-changing step there is no expectedWindow yet. If the
  // step was recorded in a named window, verify the foreground window still has
  // that title before typing/clicking blind (coordinate clicks, drag, scroll,
  // keyboard input); otherwise a replay started in another app would act on the
  // wrong window. Once adopted, expectedWindow protects all later steps.
  const ensureRecordedWindow = async (step = currentStep, knownObs = null) => {
    if (expectedWindow !== undefined) return
    const stepWindowId = String(step?.windowId ?? '').trim()
    const title = norm(step?.windowTitle)
    const obs = knownObs || ((title || stepWindowId) && typeof guard?.map === 'function'
      ? await guard.map({ fresh: true })
      : null)
    if (!obs) return
    // Same hwnd as recorded = same window even if its title changed (document /
    // tab names in the title). Only when the hwnd differs (new window or a
    // recording without windowId) fall back to matching the recorded title.
    if (stepWindowId && obs.window != null) {
      if (String(obs.window) === stepWindowId) {
        expectedWindow = String(obs.window)
        return
      }
      // A recorded hwnd that no longer matches must not fall through to blindly
      // adopting whatever window is foreground. If a title was recorded too we
      // may still accept a recreated window with the same title below.
      if (!title) throw Error('The active window changed.')
    }
    if (!title) {
      if (obs.window != null) expectedWindow = String(obs.window)
      return
    }
    if (!titleMatches(obs.title, step?.windowTitle)) throw Error('The active window changed.')
    if (obs.window != null) expectedWindow = String(obs.window)
  }

  for (let i = 0; i < steps.length; i++) {
    abort()
    await check?.()
    const step = steps[i]
    currentStep = step
    if (!step || typeof step !== 'object') {
      logDeviation(i, { action: '' }, 'UnsupportedAction', 'invalid workflow step')
      continue
    }
    if (step.action === 'wait') {
      await waitInterruptible(step, { signal, check })
      continue
    }
    if (step.action === 'waitFor') {
      const wait = await runWait(step.expect || {}, Number(step.timeoutMs) || 3000, step.w != null ? step : null)
      if (!wait.ok) logDeviation(i, step, 'WaitForTimeout', 'waitFor condition not met')
      continue
    }
    if (step.action === 'open') {
      await exec({ action: 'open', text: step.text, effect: step.effect || 'none' })
      expectedWindow = undefined
    } else if (expectedWindow !== undefined && ['type', 'press', 'setValue', 'scroll', 'drag'].includes(step.action) && typeof guard?.map === 'function') {
      // Window safety covers every state-changing step, not only clicks: if the
      // foreground window changed (dialog / another app), stop before sending
      // keys or clicks to the wrong window.
      const obs = await guard.map({ fresh: true })
      sameWindowSafe(obs, step)
    } else if (expectedWindow === undefined && ['type', 'press', 'setValue', 'scroll', 'drag'].includes(step.action)) {
      await ensureRecordedWindow(step)
    }
    if (step.action === 'open') {
      // handled above
    } else if (step.action === 'type' || step.action === 'press') {
      const actionStep = { action: step.action, text: step.text, effect: step.effect || 'none' }
      if (step.action === 'press') {
        if (Number(step.repeat) > 1) actionStep.repeat = Math.min(20, Math.round(Number(step.repeat)))
        if (Number(step.hold) > 0) actionStep.hold = Math.min(2000, Math.round(Number(step.hold)))
      }
      await exec(actionStep)
    } else if (step.action === 'setValue') {
      const found = await findRichItem(guard, step.selector, { allowOcr: false })
      if (found && found.settable && found.iid) {
        await exec({ action: 'setValue', item: found, text: step.text, effect: step.effect || 'none' })
      } else {
        logDeviation(i, step, 'SetValueFallbackClickType', 'background setValue unavailable; using click + type')
        const target = await resolveClickTarget(i, step)
        if (!target) {
          logDeviation(i, step, 'StepFailed', 'control not found by UIA, OCR or recorded coordinates')
          throw Error(`Step ${i + 1}: control "${step.selector?.name || ''}" not found for setValue fallback.`)
        }
        if (target.item) await exec({ action: 'click', x: target.item.x, y: target.item.y, effect: 'none', item: target.item, text: target.item.name })
        else await exec({ action: 'click', x: target.x, y: target.y, effect: 'none' })
        await exec({ action: 'type', text: step.text, effect: step.effect || 'none' })
      }
    } else if (CLICK_ACTIONS.has(step.action)) {
      if (step.selector?.name) {
        const exp = { text: step.selector.name, ocr: true }
        if (step.selector.role && step.selector.role !== 'ocr-text' && step.selector.role !== 'element') exp.role = step.selector.role
        const pre = await runWait(exp, Number(step.waitTimeoutMs) || 2500)
        if (!pre.ok) logDeviation(i, step, 'PreWaitMissed', `selector "${step.selector.name}" was not ready before the step`)
      }
      const target = await resolveClickTarget(i, step)
      if (target?.item) {
        const clickStep = {
          action: step.action, x: target.item.x, y: target.item.y,
          effect: step.effect || 'none', item: target.item, text: step.selector?.name || target.item.name,
        }
        sameWindowSafe(guard?.observation)
        await ensureRecordedWindow(step, guard?.observation)
        expectedWindow = expectedWindow ?? target.item.target?.window ?? guard?.observation?.window
        await exec(clickStep)
      } else if (target) {
        // Pure coordinate fallback: no text/name (engine would try to resolve the
        // label again and throw "No control named ..." instead of using x,y).
        // Coordinates are only valid in the recorded window, so re-check the
        // foreground window before clicking them blindly.
        if (expectedWindow) {
          const obs = typeof guard?.map === 'function' ? await guard.map({ fresh: true }) : guard?.observation
          sameWindowSafe(obs, step)
        } else {
          await ensureRecordedWindow(step)
        }
        try {
          await exec({ action: step.action, x: target.x, y: target.y, effect: step.effect || 'none' })
        } catch (e) {
          logDeviation(i, step, 'VisualClickFailed', e?.message || String(e))
          throw e
        }
      } else {
        logDeviation(i, step, 'StepFailed', 'control not found by UIA, OCR or recorded coordinates')
        throw Error(`Step ${i + 1}: control "${step.selector?.name || ''}" not found by UIA, OCR or recorded coordinates.`)
      }
    } else if (step.action === 'scroll') {
      const scrollStep = { action: 'scroll', dy: Number.isFinite(Number(step.dy)) ? Number(step.dy) : 600, effect: step.effect || 'none' }
      const pt = step.coords || (step.x != null && step.y != null ? { x: step.x, y: step.y } : null)
      if (pt) { scrollStep.x = pt.x; scrollStep.y = pt.y }
      await exec(scrollStep)
    } else if (step.action === 'drag') {
      await exec({ action: 'drag', x: step.x, y: step.y, w: step.w, h: step.h, effect: step.effect || 'none' })
    } else {
      logDeviation(i, step, 'UnsupportedAction', `action "${step.action}" is not supported in recorded workflows`)
      continue
    }

    // Post-step expectation: wait for the recorded control/text/title (or for
    // the screen to settle). On timeout degrade to OCR/text + visual fallback
    // and record the deviation; never silently claim the step matched.
    const exp = step.expect && typeof step.expect === 'object' ? step.expect : null
    if (exp && Object.keys(exp).length) {
      const wanted = exp.text ? { ...exp, ocr: exp.ocr !== false } : { ...exp }
      const timeout = exp.stable ? 2200 : 3000
      const post = await runWait(wanted, timeout, exp.change ? step : null)
      if (!post.ok) {
        let ocrFallback = false
        if (wanted.text) {
          const ocrItem = await findRichItem(guard, { name: wanted.text, role: wanted.role }, { allowOcr: true })
          ocrFallback = !!ocrItem
        }
        logDeviation(
          i,
          step,
          ocrFallback ? 'ExpectOcrFallback' : 'ExpectMissedVisualFallback',
          `${ocrFallback ? 'OCR text found after waitFor timeout' : 'expected condition not observed; degraded to visual verification'}: ${JSON.stringify(wanted)}`,
        )
      } else if (wanted.stable) {
        // stable is a visual settle check; success needs no deviation.
      }
    }
    abort()
  }
  abort()
  if (!deviations.length) return 'Workflow complete'
  const brief = deviations.slice(0, 6).map((d) => `step ${d.step} ${d.kind}`).join('; ')
  return `Workflow complete with ${deviations.length} fallback(s): ${brief}`
}

export async function workflow(text, { directory, voice = false, guard, runStep, signal, check }) {
  const file = join(directory, 'workflows.json')
  fs.mkdirSync(directory, { recursive: true })
  const line = voice
    ? request(text).replace(/[.?!。]+$/u, '').trimEnd()
    : request(text)
  let workflows = load(file)
  const locked = (fn) => withWorkflowLockSync(file, () => {
    workflows = load(file)
    return fn()
  })
  if (/^list\s+workflows(?:,?\s+please)?$/i.test(line)) {
    const names = Object.keys(workflows).sort().map((n) => (isRich(workflows[n]) && workflows[n].draft ? `${n} (draft)` : n))
    return names.join(', ') || 'No saved workflows'
  }

  const renameMatch = /^(?:rename|name)\s+workflow\s+([a-z][a-z0-9 -]*?)\s+([a-z][a-z0-9 -]*?)$/i.exec(line)
  if (renameMatch) {
    return locked(() => {
      const from = normName(renameMatch[1])
      const to = normName(renameMatch[2])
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
    })
  }

  const inputEdit = /^(set|unset)\s+workflow\s+([a-z][a-z0-9 -]*?)\s+input\s+(\d+)(?:\s+([a-z][a-z0-9_]{0,31}))?$/i.exec(line)
  if (inputEdit) {
    return locked(() => {
      const verb = inputEdit[1].toLowerCase()
      const name = normName(inputEdit[2])
      const index = Number(inputEdit[3])
      const field = inputEdit[4] ? inputEdit[4].toLowerCase() : ''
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
    })
  }

  const match = /^(save|delete|run)\s+workflow\s+([a-z][a-z0-9 -]*?)(?: (?:with (.+)|([\[{].*)))?$/i.exec(line)
  if (!match) throw Error('Check the workflow name and arguments.')
  const [, operation, words, single, argument] = match
  const verb = operation.toLowerCase()
  const name = normName(words)
  if (!validName(name))
    throw Error('Use a short workflow name with letters, numbers or hyphens.')
  if (verb === 'save') {
    return locked(() => {
      if (Object.hasOwn(workflows, name)) throw Error('This workflow already exists.')
      const lines = parseJson(argument)
      const { fields } = compile(lines)
      workflows[name] = lines
      save(file, workflows)
      return 'Saved ' + [name, ...fields].join(' · ')
    })
  }
  if (verb === 'delete') {
    return locked(() => {
      if (!Object.hasOwn(workflows, name)) throw Error('Workflow not found.')
      if (single || argument) throw Error('Specify only a workflow name.')
      delete workflows[name]
      save(file, workflows)
      return 'Deleted ' + name
    })
  }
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