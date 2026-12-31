// Local step groups for desktop batches: repeat / each expand into flat steps
// before validation so every expanded action still passes Guard review/verify.
export const groupActions = ['repeat', 'each']
export const innerActions = ['click', 'double_click', 'right_click', 'scroll', 'press', 'type', 'setValue', 'wait', 'waitFor']
export const MAX_PLAN_STEPS = 32
export const MAX_GROUP_ITEMS = 20
export const MAX_GROUP_INNER = 6
export const MAX_GROUP_CHARS = 4000

const grid = { type: 'number', minimum: 0, maximum: 1000 }

export const groupStepProperties = {
  times: {
    type: 'integer',
    minimum: 1,
    maximum: MAX_GROUP_ITEMS,
    description: `repeat: iteration count 1–${MAX_GROUP_ITEMS}; inner steps repeat locally (total expanded actions per call ≤${MAX_PLAN_STEPS}).`,
  },
  values: {
    type: 'array',
    minItems: 1,
    maxItems: MAX_GROUP_ITEMS,
    items: { type: 'string', maxLength: 1000 },
    description: `each: 1–${MAX_GROUP_ITEMS} string values to iterate; use {item} and {i} (1-based) inside inner step strings.`,
  },
  steps: {
    type: 'array',
    minItems: 1,
    maxItems: MAX_GROUP_INNER,
    description: `repeat/each inner steps (1–${MAX_GROUP_INNER}); allowed actions: ${innerActions.join(', ')}. Inner steps accept the same fields as top-level steps for their action (x/y/id/token/browser_ref/window/dy/seconds/expect/timeoutMs/intervalMs/text/repeat/hold/effect) and inherit the group's effect unless they set their own.`,
    items: {
      type: 'object',
      additionalProperties: true,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: innerActions },
        x: grid,
        y: grid,
        w: grid,
        h: grid,
        id: { type: 'integer', minimum: 1, maximum: 60 },
        token: { type: 'string' },
        browser_ref: { type: 'string' },
        window: { type: 'object', additionalProperties: true },
        expect: { type: 'object', additionalProperties: true },
        timeoutMs: { type: 'number' },
        intervalMs: { type: 'number' },
        dy: { type: 'integer' },
        seconds: { type: 'number' },
        repeat: { type: 'integer' },
        hold: { type: 'integer' },
        text: { type: 'string' },
        effect: { type: 'string' },
      },
    },
  },
}

function fillTemplate(value, item, index) {
  if (typeof value === 'string') {
    return value.replace(/\{item\}|\{i\}/g, (token) => (token === '{i}' ? String(index) : item))
  }
  if (Array.isArray(value)) return value.map((v) => fillTemplate(v, item, index))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = fillTemplate(v, item, index)
    return out
  }
  return value
}

function groupItems(step, at) {
  const { action, times, values, steps } = step
  if (!Array.isArray(steps) || !steps.length || steps.length > MAX_GROUP_INNER) {
    throw Error(`Invalid ${action} group at ${at}: "steps" must contain 1–${MAX_GROUP_INNER} inner actions`)
  }
  for (let j = 0; j < steps.length; j++) {
    const inner = steps[j]
    if (!inner || typeof inner !== 'object' || !innerActions.includes(inner.action)) {
      throw Error(`Invalid ${action} group at ${at}: inner step ${j + 1} must be one of ${innerActions.join(', ')} (no nested groups, open, window_control, zoom, ocr or record)`)
    }
  }
  if (action === 'repeat') {
    if (!Number.isInteger(times) || times < 1 || times > MAX_GROUP_ITEMS) {
      throw Error(`Invalid repeat group at ${at}: "times" must be an integer 1–${MAX_GROUP_ITEMS}`)
    }
    return Array.from({ length: times }, (_, idx) => ({ item: String(idx + 1), index: idx + 1 }))
  }
  if (!Array.isArray(values) || !values.length || values.length > MAX_GROUP_ITEMS || values.some((v) => typeof v !== 'string')) {
    throw Error(`Invalid each group at ${at}: "values" must contain 1–${MAX_GROUP_ITEMS} strings`)
  }
  const chars = values.reduce((n, v) => n + v.length, 0)
  if (chars > MAX_GROUP_CHARS) throw Error(`Invalid each group at ${at}: values exceed ${MAX_GROUP_CHARS} characters`)
  return values.map((item, idx) => ({ item, index: idx + 1 }))
}

export function expandStepGroups(steps) {
  if (!Array.isArray(steps) || !steps.some((s) => groupActions.includes(s?.action))) return steps
  const out = []
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    const at = `step ${i + 1}`
    if (!groupActions.includes(step?.action)) {
      out.push(step)
      continue
    }
    for (const { item, index } of groupItems(step, at)) {
      for (const inner of step.steps) {
        const cloned = fillTemplate(inner, item, index)
        if (cloned.effect === undefined && step.effect !== undefined) cloned.effect = step.effect
        out.push(cloned)
      }
    }
  }
  if (out.length > MAX_PLAN_STEPS) {
    throw Error(`Batch plan expands to ${out.length} actions; limit is ${MAX_PLAN_STEPS}. Split it into smaller desktop calls.`)
  }
  return out
}