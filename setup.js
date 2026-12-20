// Install / enable or disable dsh-opensky in the local DSH desktop profile.
// Usage: node setup.js          → copy into vendor/, link node_modules, add to bundles
//        node setup.js disable  → remove from bundles (files stay in vendor/)
// Set DSH_PROFILE_DIR to target a non-default profile directory.
import fs from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const name = 'dsh-opensky'
const here = dirname(fileURLToPath(import.meta.url))

if (process.platform !== 'win32') {
  throw Error('dsh-opensky 目前仅支持 Windows 10/11（依赖系统自带的 PowerShell 5.1 + WinForms/UIAutomation）。')
}
const nodeMajor = Number(String(process.versions.node).split('.')[0])
if (!Number.isFinite(nodeMajor) || nodeMajor < 20) {
  throw Error(`需要 Node.js >= 20（当前 ${process.versions.node}）。`)
}

// Locate the DSH profile directory. Precedence:
//   1. DSH_PROFILE_DIR
//   2. ~/.dsh/profiles/desktop (the default DSH desktop profile)
//   3. any ~/.dsh/profiles/<x> whose package.json has a dsh.profile manifest
function isProfileDir(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(join(dir, 'package.json'), 'utf8'))
    return Boolean(j && typeof j === 'object' && j.dsh?.profile && Array.isArray(j.dsh.profile.bundles))
  } catch {
    return false
  }
}
function findProfileDir() {
  if (process.env.DSH_PROFILE_DIR) return resolve(process.env.DSH_PROFILE_DIR)
  const base = join(homedir(), '.dsh', 'profiles')
  const preferred = join(base, 'desktop')
  if (isProfileDir(preferred)) return preferred
  let entries = []
  try {
    entries = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch {}
  for (const entry of entries) {
    const dir = join(base, entry)
    if (isProfileDir(dir)) return dir
  }
  return preferred
}
const root = findProfileDir()
const manifest = join(root, 'package.json')
if (!fs.existsSync(manifest)) {
  throw Error(
    `找不到 DSH profile：${manifest}\n` +
    '请先安装并启动一次 DeepSeek Harness 桌面版（会自动生成 ~/.dsh/profiles/desktop），' +
    '或用环境变量 DSH_PROFILE_DIR=<profile 目录> 指定。',
  )
}
const before = fs.readFileSync(manifest, 'utf8')
const config = JSON.parse(before)
if (
  !config || typeof config !== 'object' || !config.dsh?.profile ||
  !Array.isArray(config.dsh.profile.bundles) ||
  (config.dependencies !== undefined &&
    (!config.dependencies || typeof config.dependencies !== 'object' || Array.isArray(config.dependencies)))
) {
  throw Error(`DSH profile manifest has an unsupported shape: ${manifest}`)
}
config.dependencies ??= {}
const bundles = config.dsh.profile.bundles
const vendor = join(root, 'vendor', name)
const link = join(root, 'node_modules', name)
const source = `file:./vendor/${name}`
if (config.dependencies[name] && config.dependencies[name] !== source) throw Error('已有其他来源的同名插件')

const files = [
  'index.js', 'commands.js', 'shortcuts.js', 'app-shortcuts.js', 'cost.js', 'policy.js', 'guard.js', 'driver.js', 'engine.js',
  'browser-cdp.js', 'workflows.js', 'ui.js', 'live.js', 'takeover.js', 'fast-client.js', 'phrases.json', 'cordis.patch.yml', 'package.json',
  'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'config.example.json', 'setup.js',
]
const dirs = ['scripts', 'test']

if (process.argv[2] === 'disable') {
  config.dsh.profile.bundles = bundles.filter((x) => x !== name)
} else {
  fs.mkdirSync(vendor, { recursive: true })
  // Running setup.js from the installed vendor copy itself must not copy
  // files/directories onto themselves (fs.cpSync throws ERR_FS_CP_EINVAL).
  const sameDir = fs.realpathSync(here).toLowerCase() === fs.realpathSync(vendor).toLowerCase()
  if (!sameDir) {
    for (const file of files) fs.copyFileSync(join(here, file), join(vendor, file))
    for (const dir of dirs) fs.cpSync(join(here, dir), join(vendor, dir), { recursive: true })
  }
  const ensureLink = () => {
    let current = null
    try { current = fs.realpathSync(link) } catch {}
    let wanted = null
    try { wanted = fs.realpathSync(vendor) } catch {}
    if (current && wanted && current.toLowerCase() === wanted.toLowerCase()) return
    // A broken junction or one pointing at an old plugin copy makes the module
    // resolver fail (or load stale code). Only replace entries that are links;
    // never delete a real user directory/file with the same name.
    let st = null
    try { st = fs.lstatSync(link) } catch {}
    if (st) {
      if (!st.isSymbolicLink()) throw Error(`node_modules/${name} 已存在且不是链接，请先手动移除：${link}`)
      fs.unlinkSync(link)
    }
    fs.mkdirSync(dirname(link), { recursive: true })
    fs.symlinkSync(vendor, link, 'junction')
  }
  ensureLink()
  if (fs.realpathSync(createRequire(manifest).resolve(name)) !== fs.realpathSync(join(vendor, 'index.js'))) {
    throw Error('插件解析路径不一致')
  }
  config.dependencies[name] = source
  if (!bundles.includes(name)) bundles.push(name)
}

const after = JSON.stringify(config, null, 2) + '\n'
if (after !== before) {
  const temp = `${manifest}.${name}-${Date.now()}`
  try {
    fs.writeFileSync(temp + '.bak', before, { flag: 'wx' })
    fs.writeFileSync(temp, after, { flag: 'wx' })
    if (fs.readFileSync(manifest, 'utf8') !== before) throw Error('配置正在变更，请重试')
    fs.renameSync(temp, manifest)
  } finally {
    // If the concurrent-change check or rename fails, never leave a stray
    // temporary manifest beside package.json for DSH to trip over.
    try { fs.rmSync(temp, { force: true }) } catch {}
  }
}
console.log(name, config.dsh.profile.bundles.includes(name) ? 'enabled' : 'disabled')
if (config.dsh.profile.bundles.includes(name)) {
  console.log('Restart DSH (or reload the profile) to load the plugin. Tools: opensky_command, opensky_live.')
}