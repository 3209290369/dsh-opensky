// Provider route lookup, profile directory discovery and API key/credential resolution.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseProviderFromPatch, stripQuotes } from './fast-client-patch.js'

/** Profile directory of an installed vendor copy: <profile>/vendor/dsh-opensky[/runtime...]. */
export function profileDirFromRuntime(here) {
  let dir = here
  for (let depth = 0; depth < 4; depth++) {
    if (/^dsh-opensky$/i.test(basename(dir)) && /^vendor$/i.test(basename(dirname(dir)))) return dirname(dirname(dir))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/** Profile directories to scan, the one this host was launched with first. */
// Never send a screenshot to a same-named provider in another profile.
// Without an unambiguous local route, createFastClient falls back to DSH.
export function profileDirs() {
  if (process.env.DSH_PROFILE_DIR) return [resolve(process.env.DSH_PROFILE_DIR)]
  const installed = profileDirFromRuntime(dirname(fileURLToPath(import.meta.url)))
  if (installed) return [installed]
  const dirs = (process.argv ?? []).filter(a => typeof a === 'string' &&
    /[\\/]profiles[\\/][^\\/]+$/.test(a) && existsSync(join(a, 'cordis.patch.yml')))
  return dirs.length === 1 ? dirs : []
}

/** Find the `llm-pi-ai` provider route declaration for `providerId`. */
export function findProviderConfig(providerId, { dirs = profileDirs(), env = process.env } = {}) {
  if (env.DSH_OPENSKY_BASE_URL || env.DSH_OPENSKY_API) {
    return {
      provider: providerId,
      api: env.DSH_OPENSKY_API || 'openai-completions',
      baseURL: env.DSH_OPENSKY_BASE_URL || '',
      apiKeyEnv: env.DSH_OPENSKY_API_KEY_ENV || '',
    }
  }
  for (const dir of dirs) {
    // cordis.patch.yml is the user's override layer; read it before the base
    // cordis.yml so a patched api/baseURL/key wins over the default declaration.
    for (const file of ['cordis.patch.yml', 'cordis.yml']) {
      const p = join(dir, file)
      if (!existsSync(p)) continue
      let text
      try { text = readFileSync(p, 'utf8') } catch { continue }
      const hit = parseProviderFromPatch(text, providerId)
      if (hit) return hit
    }
  }
  return null
}

/** Very small reader for `KEY: value` lines in ~/.dsh/.credentials.yaml. */
export function readCredentialMap(home = homedir()) {
  const out = {}
  try {
    const text = readFileSync(join(home, '.dsh', '.credentials.yaml'), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.+?)\s*$/.exec(line)
      if (m) out[m[1]] = stripQuotes(m[2])
    }
  } catch {}
  return out
}

export async function resolveApiKey(ctx, ref, { env = process.env } = {}) {
  if (!ref) return undefined
  try {
    const cred = ctx?.get?.('credentials')
    if (cred?.resolve) {
      const hit = await cred.resolve(ref)
      const value = hit?.value ?? hit
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  } catch {}
  if (env[ref]) return String(env[ref]).trim()
  return readCredentialMap()[ref] || undefined
}
