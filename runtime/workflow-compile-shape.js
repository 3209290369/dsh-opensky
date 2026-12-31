// Workflow shape helpers: JSON parsing, names, rich records and field extraction.

export function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw Error('Check the workflow JSON.')
  }
}

export const norm = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
export const isRich = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.steps)
export const normName = (words) => String(words ?? '').trim().toLowerCase().replace(/\s+/g, '-')
export const validName = (name) => /^[a-z][a-z0-9-]{0,47}$/.test(name)
export const fieldsOf = (steps) => {
  const out = []
  for (const s of Array.isArray(steps) ? steps : []) {
    const f = typeof s?.field === 'string' ? s.field.trim() : ''
    if (/^[a-z][a-z0-9_]{0,31}$/.test(f) && !out.includes(f)) out.push(f)
  }
  return out
}
