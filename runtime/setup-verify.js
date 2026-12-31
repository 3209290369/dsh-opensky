// Runtime checks and installed-copy verification for setup.js.
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseJson } from './setup-profile.js'

export function assertRequiredFiles(here, requiredPaths) {
  for (const file of requiredPaths) {
    if (!fs.existsSync(join(here, file))) throw Error(`安装文件不完整，缺少 ${file}。请先完整解压。`)
  }
}

export async function probeDesktopDriver(WindowsDriver, log = console.log) {
  const scratch = fs.mkdtempSync(join(tmpdir(), 'opensky-check-'))
  const driver = new WindowsDriver({ dataDir: scratch })
  try {
    await driver.start()
    const { width, height } = await driver.bounds()
    if (!(width > 0 && height > 0)) throw Error('无法获取桌面大小')
    log(`Windows 桌面驱动正常 · 主屏 ${width} × ${height}`)
  } catch (e) {
    throw Error(`桌面驱动无法启动。请检查 Windows PowerShell 5.1、交互桌面和本机脚本策略。${e.message}`)
  } finally {
    driver.stop()
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 2 }) } catch {}
  }
}

export function verifyInstalled({ here, vendor, files, dirs, version, log = console.log }) {
  const installed = parseJson(fs.readFileSync(join(vendor, 'package.json'), 'utf8'))
  if (installed.version !== version) throw Error(`已安装的 ${installed.version}，当前包 ${version}，请重新安装。`)
  const verify = (rel) => {
    const path = join(here, rel)
    if (!fs.existsSync(join(vendor, rel))) throw Error(`已安装的插件缺少 ${rel}。请用当前包重新安装。`)
    if (fs.statSync(path).isDirectory()) {
      for (const leaf of fs.readdirSync(path)) verify(join(rel, leaf))
    } else if (!fs.readFileSync(path).equals(fs.readFileSync(join(vendor, rel)))) {
      throw Error(`安装文件与当前包不一致：${rel}。请重新安装。`)
    }
  }
  for (const file of [...files, ...dirs]) verify(file)
  log('本机自检通过。请在 DSH 中用支持图片和工具调用的模型试用。自检没有调用外部模型。')
}