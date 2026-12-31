// Shortcut registry data shapes, app fingerprinting and JSON file writing.
import { createHash } from 'node:crypto'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describeShortcutCard } from '../app-shortcuts.js'
import { REGISTRY_VERSION } from './shortcut-registry-schema.js'

export function fingerprintApp(app, { now = () => Date.now(), fsImpl = { statSync }, locale = null } = {}) {
  const desc = describeShortcutCard(app || {})
  const exePath = String(app?.exePath || app?.path || '').trim()
  let fileSig = ''
  if (exePath) {
    try {
      const st = fsImpl.statSync(exePath)
      fileSig = `${Number(st.size) || 0}:${Math.round(Number(st.mtimeMs) || 0)}`
    } catch {}
  }
  const version = String(app?.version || app?.fileVersion || app?.appVersion || '').trim()
  const resolvedLocale = String(locale || app?.locale || app?.language || '').trim().toLowerCase()
  const windowClass = String(app?.windowClass || app?.className || '').trim().toLowerCase()
  const signature = createHash('sha1')
    .update(JSON.stringify([desc.appKey, desc.category, fileSig, version, resolvedLocale, windowClass]))
    .digest('hex')
  return {
    appKey: desc.appKey,
    category: desc.category,
    appName: desc.appName,
    exePath,
    fileSig,
    version,
    locale: resolvedLocale,
    windowClass,
    signature,
    at: now(),
  }
}

export function emptyData() {
  return { version: REGISTRY_VERSION, savedAt: 0, apps: {} }
}

export function emptyOverrides() {
  return { version: REGISTRY_VERSION, savedAt: 0, overrides: {} }
}

export function writeJsonFile(file, data) {
  if (!file) return false
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(data, null, 2))
    return true
  } catch {
    return false
  }
}