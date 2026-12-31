// Install / enable or disable dsh-opensky in the local DSH desktop profile.
// Usage: node setup.js          → copy into vendor/, link node_modules, add to bundles
//        node setup.js disable  → remove from bundles (files stay in vendor/)
// Set DSH_PROFILE_DIR to target a non-default profile directory. Public CLI entry:
// profile discovery, checks and manifest commit live in runtime/setup-*.js.
import fs from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { INSTALL_FILES, INSTALL_DIRS, REQUIRED_PATHS } from './runtime/manifest.js'
import { parseJson, findProfileDir, loadProfileConfig } from './runtime/setup-profile.js'
import { assertRequiredFiles, probeDesktopDriver, verifyInstalled } from './runtime/setup-verify.js'
import { commitManifest } from './runtime/setup-manifest.js'

const name = 'dsh-opensky'
const here = dirname(fileURLToPath(import.meta.url))
const action = process.argv[2] || 'install'
process.on('uncaughtException', err => {
  console.error(`\nOpenSky 操作失败：${err.message}`)
  process.exitCode = 1
})
if (!['install', 'disable', 'check'].includes(action)) throw Error('用法：node setup.js [install|check|disable]')

if (process.platform !== 'win32') {
  throw Error('dsh-opensky 目前仅支持 Windows 10/11（依赖系统自带的 PowerShell 5.1 + WinForms/UIAutomation）。')
}
const nodeMajor = Number(String(process.versions.node).split('.')[0])
if (!Number.isFinite(nodeMajor) || nodeMajor < 20) {
  throw Error(`需要 Node.js >= 20（当前 ${process.versions.node}）。`)
}

const root = findProfileDir()
console.log(`OpenSky · Node ${process.versions.node} · DSH: ${root}`)
const manifest = join(root, 'package.json')
const { before, config } = loadProfileConfig(manifest)
if (action !== 'disable') config.dependencies ??= {}
const bundles = config.dsh.profile.bundles
const vendor = join(root, 'vendor', name)
const link = join(root, 'node_modules', name)
const source = `file:./vendor/${name}`
if (config.dependencies?.[name] && config.dependencies[name] !== source) throw Error('已有其他来源的同名插件')

const files = INSTALL_FILES
const dirs = INSTALL_DIRS

if (action !== 'disable') {
  assertRequiredFiles(here, REQUIRED_PATHS)
  const entry = await import('./index.js')
  const settings = entry.readConfig()
  if (settings.modeError) throw Error(settings.modeError)
  if (typeof entry.apply !== 'function') throw Error('插件入口不可用，请重新解压。')
  const version = parseJson(fs.readFileSync(join(here, 'package.json'), 'utf8')).version
  const { buildId } = await import('./runtime/diagnostics.js')
  console.log(`插件 ${version} · 构建 ${buildId} · 操作确认：${settings.review} · 数据目录：${settings.dataDir}`)
  const existing = fs.lstatSync(link, { throwIfNoEntry: false })
  if (existing && !existing.isSymbolicLink()) throw Error(`同名文件或目录已存在，未覆盖：${link}`)
  if (fs.lstatSync(vendor, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error(`安装目标是外部链接，未写入：${vendor}`)
  const { WindowsDriver } = await import('./driver.js')
  await probeDesktopDriver(WindowsDriver)
  if (action === 'check') {
    if (!bundles.includes(name)) throw Error('插件未启用，请运行 install.cmd 并重启 DSH。')
    if (config.dependencies[name] !== source || !(await import('./runtime/install.js')).pointsTo(link, vendor)) throw Error('插件链接缺失或目标不匹配，请重新安装。')
    verifyInstalled({ here, vendor, files, dirs, version })
    process.exit(0)
  }
}
if (action === 'disable') {
  config.dsh.profile.bundles = bundles.filter((x) => x !== name)
} else {
  config.dependencies[name] = source
  if (!bundles.includes(name)) bundles.push(name)
}

// Keep untouched manifests byte-for-byte intact, including BOM/formatting.
const after = JSON.stringify(config) === JSON.stringify(parseJson(before))
  ? before : JSON.stringify(config, null, 2) + '\n'
const { updateProfile } = await import('./runtime/install.js')
updateProfile({ root, vendor, link, here, entries: action === 'disable' ? null : [...files, ...dirs],
  prune: action === 'disable' ? [] : ['test'],
  check() {
    if (fs.realpathSync.native(createRequire(manifest).resolve(name)) !== fs.realpathSync.native(join(vendor, 'index.js'))) {
      throw Error('插件解析路径不一致')
    }
  },
  commit: () => commitManifest({ root, manifest, before, after }),
})
console.log(name, config.dsh.profile.bundles.includes(name) ? 'enabled' : 'disabled')
if (config.dsh.profile.bundles.includes(name)) {
  console.log('安装完成。请重启 DSH，选择支持图片和工具调用的模型，试试：“只看屏幕，告诉我当前窗口，不要操作。”')
}