// DSH profile discovery and manifest parsing for setup.js.
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const parseJson = text => JSON.parse(text.replace(/^\uFEFF/, ''))

// Locate the DSH profile directory. Precedence:
//   1. DSH_PROFILE_DIR
//   2. ~/.dsh/profiles/desktop (the default DSH desktop profile)
//   3. any ~/.dsh/profiles/<x> whose package.json has a dsh.profile manifest
export function isProfileDir(dir) {
  try {
    const j = parseJson(fs.readFileSync(join(dir, 'package.json'), 'utf8'))
    return Boolean(j && typeof j === 'object' && j.dsh?.profile && Array.isArray(j.dsh.profile.bundles))
  } catch {
    return false
  }
}

export function findProfileDir() {
  if (process.env.DSH_PROFILE_DIR) return resolve(process.env.DSH_PROFILE_DIR)
  const base = join(homedir(), '.dsh', 'profiles')
  const preferred = join(base, 'desktop')
  if (fs.existsSync(join(preferred, 'package.json'))) return preferred
  let entries = []
  try {
    entries = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch {}
  const valid = entries.map(entry => join(base, entry)).filter(isProfileDir)
  if (valid.length > 1) throw Error(`发现多套 DSH 环境，请用 DSH_PROFILE_DIR 指定目标：\n${valid.join('\n')}`)
  return valid[0] || preferred
}

export function loadProfileConfig(manifest) {
  if (!fs.existsSync(manifest)) {
    throw Error(
      `找不到 DSH profile：${manifest}\n` +
      '请先安装并启动一次 DeepSeek Harness 桌面版（会自动生成 ~/.dsh/profiles/desktop），' +
      '或用环境变量 DSH_PROFILE_DIR=<profile 目录> 指定。',
    )
  }
  const before = fs.readFileSync(manifest, 'utf8')
  let config
  try { config = parseJson(before) } catch { throw Error(`DSH 配置不是有效的 JSON：${manifest}`) }
  if (
    !config || typeof config !== 'object' || !config.dsh?.profile ||
    !Array.isArray(config.dsh.profile.bundles) ||
    (config.dependencies !== undefined &&
      (!config.dependencies || typeof config.dependencies !== 'object' || Array.isArray(config.dependencies)))
  ) {
    throw Error(`不支持此 DSH 配置格式，需包含 dsh.profile.bundles 数组：${manifest}`)
  }
  return { before, config }
}