// Workflow input parsing: named comma-separated inputs and single-value forms.
import { parseJson } from './workflow-compile-shape.js'

function parseNamedInputs(fields, text) {
  if (!fields.length) return null
  const known = new Set(fields)
  const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Only split before a known field name; an unknown "word=" inside a value
  // (e.g. "query=hello, note=1") must remain part of that value.
  const splitter = new RegExp(`[,，]\\s*(?=(?:${fields.map(escape).join('|')})\\s*=)`, 'i')
  const parts = String(text).split(splitter)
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

export function parseInputs(fields, argument, single) {
  // A single-variable workflow accepts both the positional form ("with dogs")
  // and the documented named form ("with query=dogs"). Only treat the input as
  // named when it starts with that workflow's own field name + "=", so raw
  // values such as "a=b" are still passed through literally.
  const singleField = fields.length === 1 ? String(fields[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : ''
  const namedMatch = fields.length === 1
    ? new RegExp(`^\\s*${singleField}\\s*=\\s*([\\s\\S]*)$`, 'i').exec(String(single))
    : null
  let inputs
  if (single) {
    if (fields.length === 1) {
      // For a single field everything after "field=" is the literal value,
      // including commas that resemble another "name=value" pair.
      inputs = namedMatch ? { [fields[0]]: namedMatch[1].trim() } : { [fields[0]]: single }
    } else {
      inputs = parseNamedInputs(fields, single)
    }
  } else {
    inputs = argument ? parseJson(argument) : {}
  }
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
