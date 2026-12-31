// Launcher shortcut roots and recursive .lnk scanning/index deduplication.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve, basename, extname } from 'node:path'
import { normalizeLookupName } from './launch-shortcut-common.js'
import { parseLnk } from './launch-shortcut-lnk.js'

function defaultRoots(env = process.env) {
  if (env.DSH_OPENSKY_START_MENU_DIRS) {
    return env.DSH_OPENSKY_START_MENU_DIRS.split(';').map((s) => s.trim()).filter(Boolean)
  }
  const roots = []
  const add = (p) => { if (p && !roots.includes(p)) roots.push(p) }
  const home = env.USERPROFILE || env.HOME || ''
  const appData = env.APPDATA || (home ? join(home, 'AppData', 'Roaming') : '')
  const programData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData'
  if (appData) {
    add(join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))
    add(join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'))
  }
  if (programData) add(join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'))
  if (home) add(join(home, 'Desktop'))
  if (env.PUBLIC) add(join(env.PUBLIC, 'Desktop'))
  else add('C:\\Users\\Public\\Desktop')
  return roots
}

function walkLnk(root, out, depth, state) {
  if (depth > 5 || out.length >= state.maxEntries) return
  let entries
  try { entries = readdirSync(root, { withFileTypes: true }) } catch { return }
  for (const ent of entries) {
    if (out.length >= state.maxEntries) return
    const full = join(root, ent.name)
    if (ent.isDirectory()) {
      if (state.seenDirs.has(full)) continue
      state.seenDirs.add(full)
      walkLnk(full, out, depth + 1, state)
      continue
    }
    if (!ent.isFile() || extname(ent.name).toLowerCase() !== '.lnk') continue
    if (ent.name.startsWith('~')) continue
    const display = basename(ent.name, extname(ent.name)).trim()
    if (!display) continue
    let parsed = null
    try { parsed = parseLnk(readFileSync(full)) } catch {}
    const target = parsed?.target || (parsed?.relativePath ? resolve(dirname(full), parsed.relativePath) : '')
    const targetBase = target ? basename(target) : ''
    const targetExe = /\.exe$/i.test(targetBase) ? targetBase : ''
    out.push({
      kind: 'lnk',
      path: full,
      name: display,
      linkName: parsed?.name || '',
      target,
      targetExe,
      args: parsed?.args || '',
      workingDir: parsed?.workingDir || '',
      source: 'launcher',
    })
  }
}

// Scan the given roots (or Windows default Start Menu/Desktop/pinned roots).
export function scanLaunchShortcuts({ roots = null, env = process.env, maxEntries = 500 } = {}) {
  const dirs = Array.isArray(roots) ? roots : defaultRoots(env)
  const out = []
  const state = { maxEntries, seenDirs: new Set() }
  for (const dir of dirs) {
    if (!dir) continue
    try { if (!statSync(dir).isDirectory()) continue } catch { continue }
    walkLnk(dir, out, 0, state)
  }
  const seen = new Set()
  return out.filter((item) => {
    const key = `${normalizeLookupName(item.name)}|${item.path.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
