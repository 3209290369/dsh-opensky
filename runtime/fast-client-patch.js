// DSH cordis patch YAML subset parser: quoted scalars and provider route extraction.
export function stripQuotes(raw) {
  let v = String(raw ?? '').trim()
  if (v.startsWith('#')) return ''
  // drop trailing inline comment for unquoted scalars
  if (!v.startsWith('"') && !v.startsWith("'")) {
    const hash = v.search(/\s#/)
    if (hash >= 0) v = v.slice(0, hash).trim()
    return v
  }
  const q = v[0]
  // Quoted scalars may still be followed by a YAML comment: "value" # note.
  for (let i = 1; i < v.length; i++) {
    if (q === '"' && v[i - 1] === '\\') continue
    if (q === "'" && v[i] === "'" && v[i + 1] === "'") { i++; continue }
    if (v[i] === q) {
      const rest = v.slice(i + 1).trim()
      if (!rest || rest.startsWith('#')) v = v.slice(0, i + 1)
      break
    }
  }
  if (v.length >= 2 && v.endsWith(q)) v = v.slice(1, -1)
  if (q === '"') v = v.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  else v = v.replace(/''/g, "'")
  return v
}

const indentOf = (line) => /^[ ]*/.exec(line)[0].length

/**
 * Extract one provider route ({ apiKeyEnv, api, baseURL, … }) from a DSH
 * cordis patch file's `llm-pi-ai` entry. Indentation-based; returns null when
 * the route is not declared there.
 */
export function parseProviderFromPatch(yaml, providerId) {
  const lines = String(yaml ?? '').split(/\r?\n/)
  const starts = []
  for (let i = 0; i < lines.length; i++) if (/^-\s/.test(lines[i])) starts.push(i)
  starts.push(lines.length)
  for (let s = starts.length - 2; s >= 0; s--) {
    const block = lines.slice(starts[s], starts[s + 1])
    let itemId = null
    let itemName = null
    const m1 = /^-\s+id:\s*(.*)$/.exec(block[0] ?? '')
    if (m1) itemId = stripQuotes(m1[1])
    for (const line of block.slice(0, 8)) {
      const m = /^\s+name:\s*(.*)$/.exec(line)
      if (m) { itemName = stripQuotes(m[1]); break }
    }
    if (itemId !== 'llm-pi-ai' && itemName !== '@deepseek-ai/dsh-llm-pi-ai') continue
    let pi = -1
    for (let i = 0; i < block.length; i++) if (/^\s+providers:\s*(#.*)?$/.test(block[i])) { pi = i; break }
    if (pi < 0) continue
    const baseIndent = indentOf(block[pi])
    let childIndent = null
    for (let i = pi + 1; i < block.length; i++) {
      const line = block[i]
      if (!line.trim() || /^\s*#/.test(line)) continue
      const ind = indentOf(line)
      if (ind <= baseIndent) break
      if (childIndent === null) childIndent = ind
      if (ind !== childIndent) continue
      const m = /^\s*("?[^:"]+"?|'[^']+')\s*:\s*(.*)$/.exec(line)
      if (!m) continue
      if (stripQuotes(m[1]) !== providerId) continue
      const fields = { provider: providerId }
      let fieldIndent = null
      for (let j = i + 1; j < block.length; j++) {
        const l2 = block[j]
        if (!l2.trim() || /^\s*#/.test(l2)) continue
        const ind2 = indentOf(l2)
        if (ind2 <= ind) break
        if (fieldIndent === null) fieldIndent = ind2
        if (ind2 !== fieldIndent) continue // nested models / reasoningEfforts maps
        const mm = /^\s*([A-Za-z0-9_]+):\s*(.*)$/.exec(l2)
        if (!mm) continue
        const val = stripQuotes(mm[2])
        if (val) fields[mm[1]] = val
      }
      return fields
    }
  }
  return null
}
