// Install / enable or disable dsh-opensky in the local DSH desktop profile.
// Usage: node setup.js          → copy into vendor/, link node_modules, add to bundles
//        node setup.js disable  → remove from bundles (files stay in vendor/)
// Set DSH_PROFILE_DIR to target a non-default profile directory.
import fs from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const name = 'dsh-opensky'
const here = dirname(fileURLToPath(import.meta.url))
const action = process.argv[2] || 'install'
process.on('uncaughtException', err => {
  console.error(`\nOpenSky 操作失败：${err.message}`)
  process.exitCode = 1
})
if (!['install', 'disable', 'check'].includes(action)) throw Error('用法：node setup.js [install|check|disable]')
const parseJson = text => JSON.parse(text.replace(/^\uFEFF/, ''))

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
    const j = parseJson(fs.readFileSync(join(dir, 'package.json'), 'utf8'))
    return Boolean(j && typeof j === 'object' && j.dsh?.profile && Array.isArray(j.dsh.profile.bundles))
  } catch {
    return false
  }
}
function findProfileDir() {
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
const root = findProfileDir()
console.log(`OpenSky · Node ${process.versions.node} · DSH: ${root}`)
const manifest = join(root, 'package.json')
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
config.dependencies ??= {}
const bundles = config.dsh.profile.bundles
const vendor = join(root, 'vendor', name)
const link = join(root, 'node_modules', name)
const source = `file:./vendor/${name}`
if (config.dependencies[name] && config.dependencies[name] !== source) throw Error('已有其他来源的同名插件')

const files = [
  'index.js', 'commands.js', 'shortcuts.js', 'app-shortcuts.js', 'cost.js', 'policy.js', 'guard.js', 'driver.js', 'engine.js',
  'browser-cdp.js', 'workflows.js', 'ui.js', 'live.js', 'live-round.js', 'takeover.js', 'fast-client.js', 'phrases.json', 'cordis.patch.yml', 'package.json',
  'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'config.example.json', 'setup.js', 'install.cmd', 'check.cmd',
]
const dirs = ['scripts', 'test', 'runtime']

if (action !== 'disable') {
  for (const file of [...files, ...dirs, 'scripts/win-host.ps1', 'scripts/overlay.ps1', 'scripts/approval.ps1', 'scripts/takeover.ps1']) {
    if (!fs.existsSync(join(here, file))) throw Error(`安装文件不完整，缺少 ${file}。请先完整解压。`)
  }
  const entry = await import('./index.js')
  const settings = entry.readConfig()
  if (settings.modeError) throw Error(settings.modeError)
  if (typeof entry.apply !== 'function') throw Error('插件入口不可用，请重新解压。')
  const version = parseJson(fs.readFileSync(join(here, 'package.json'), 'utf8')).version
  console.log(`插件 ${version} · 操作确认：${settings.review} · 数据目录：${settings.dataDir}`)
  const existing = fs.lstatSync(link, { throwIfNoEntry: false })
  if (existing && !existing.isSymbolicLink()) throw Error(`同名文件或目录已存在，未覆盖：${link}`)
  if (fs.lstatSync(vendor, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error(`安装目标是外部链接，未写入：${vendor}`)
  const { WindowsDriver } = await import('./driver.js')
  const scratch = fs.mkdtempSync(join(tmpdir(), 'opensky-check-'))
  const driver = new WindowsDriver({ dataDir: scratch })
  try {
    await driver.start()
    const { width, height } = await driver.bounds()
    if (!(width > 0 && height > 0)) throw Error('无法获取桌面大小')
    console.log(`Windows 桌面驱动正常 · 主屏 ${width} × ${height}`)
  } catch (e) {
    throw Error(`桌面驱动无法启动。请检查 Windows PowerShell 5.1、交互桌面和本机脚本策略。${e.message}`)
  } finally {
    driver.stop()
    fs.rmdirSync(join(scratch, 'frames'))
    fs.rmdirSync(scratch)
  }
  if (action === 'check') {
    if (!bundles.includes(name)) throw Error('插件未启用，请运行 install.cmd 并重启 DSH。')
    if (!existing || fs.realpathSync(link) !== fs.realpathSync(vendor)) throw Error('插件链接缺失或目标不匹配，请重新安装。')
    const installed = parseJson(fs.readFileSync(join(vendor, 'package.json'), 'utf8'))
    if (installed.version !== version) throw Error(`已安装 ${installed.version}，当前包 ${version}，请重新安装。`)
    const verify = (rel) => {
      const path = join(here, rel)
      if (fs.statSync(path).isDirectory()) {
        for (const leaf of fs.readdirSync(path)) verify(join(rel, leaf))
      } else if (!fs.readFileSync(path).equals(fs.readFileSync(join(vendor, rel)))) {
        throw Error(`安装文件与当前包不一致：${rel}。请重新安装。`)
      }
    }
    for (const file of [...files, 'runtime', 'scripts']) verify(file)
    console.log('本机自检通过。请在 DSH 中用支持图片和工具调用的模型试用。自检没有调用外部模型。')
    process.exit(0)
  }
}
if (action === 'disable') {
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
  console.log('安装完成。请重启 DSH，选择支持图片和工具调用的模型，试试：“只看屏幕，告诉我当前窗口，不要操作。”')
}
