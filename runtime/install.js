import fs from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

const stat = path => fs.lstatSync(path, { throwIfNoEntry: false })
const canonical = path => fs.realpathSync.native(path).toLowerCase()
export function pointsTo(link, vendor) {
  try { return stat(link)?.isSymbolicLink() && canonical(link) === canonical(vendor) }
  catch { return false }
}

// Copy only ordinary files into a private staging tree. In particular, never
// overwrite the target of a junction embedded in a previous installation.
function copyTree(from, to, verify = false) {
  const info = fs.lstatSync(from)
  if (info.isDirectory()) {
    fs.mkdirSync(to, { recursive: true })
    for (const leaf of fs.readdirSync(from)) copyTree(join(from, leaf), join(to, leaf), verify)
  } else if (info.isFile()) {
    fs.copyFileSync(from, to)
    if (verify && !fs.readFileSync(from).equals(fs.readFileSync(to))) throw Error(`复制校验失败：${from}`)
  } else throw Error(`插件目录含链接或特殊文件，请检查：${from}`)
}

export function updateProfile({ root, vendor, link, here, entries, commit, check, prune = [] }) {
  const lock = join(root, '.dsh-opensky-install')
  try { fs.mkdirSync(lock) } catch (e) {
    if (e.code !== 'EEXIST') throw e
    throw Error(`检测到正在进行或中断的安装，请确认安装已结束并检查备份：${lock}`)
  }
  const stage = join(lock, 'new'), old = join(lock, 'previous'), oldLink = join(lock, 'link')
  const undo = []
  let preserve = false
  try {
    if (entries) {
      for (const path of [dirname(vendor), dirname(link)]) {
        fs.mkdirSync(path, { recursive: true })
        if (!fs.lstatSync(path).isDirectory()) throw Error(`安装目录不能是链接：${path}`)
      }
      const existing = stat(vendor)
      if (existing && !existing.isDirectory()) throw Error(`安装目标不是普通目录：${vendor}`)
      if (stat(link) && !stat(link).isSymbolicLink()) throw Error(`同名目录已存在，未覆盖：${link}`)
      const src = canonical(here)
      if (!existing || src !== canonical(vendor)) {
        if (existing && src.startsWith(canonical(vendor) + sep)) throw Error('请在已安装目录以外解压并安装。')
        if (existing) copyTree(vendor, stage)
        else fs.mkdirSync(stage)
        // Remove directories that older packages copied but no longer ship
        // (for example test/), while leaving unrelated custom files untouched.
        for (const rel of prune) {
          const target = resolve(stage, rel)
          if (!target.startsWith(resolve(stage) + sep)) continue
          fs.rmSync(target, { recursive: true, force: true, maxRetries: 2 })
        }
        for (const rel of entries) copyTree(join(here, rel), join(stage, rel), true)
        if (existing) {
          fs.renameSync(vendor, old)
          undo.push(() => fs.renameSync(old, vendor))
        }
        fs.renameSync(stage, vendor)
        undo.push(() => fs.renameSync(vendor, stage))
      }
      if (!pointsTo(link, vendor)) {
        if (stat(link)) {
          fs.renameSync(link, oldLink)
          undo.push(() => fs.renameSync(oldLink, link))
        }
        fs.symlinkSync(vendor, link, 'junction')
        undo.push(() => fs.unlinkSync(link))
      }
      check()
    }
    commit()
  } catch (error) {
    const failures = []
    for (const restore of undo.reverse()) {
      try { restore() } catch (e) { failures.push(e.message) }
    }
    if (failures.length) {
      preserve = true
      throw Error(`${error.message}；恢复不完整，请保留 ${lock}：${failures.join('; ')}`)
    }
    throw error
  } finally {
    // Only delete the private directory we created under this profile.
    if (!preserve && resolve(lock) === join(resolve(root), '.dsh-opensky-install') && stat(lock)?.isDirectory()) {
      try {
        if (stat(oldLink)?.isSymbolicLink()) fs.unlinkSync(oldLink)
        fs.rmSync(lock, { recursive: true, maxRetries: 2 })
      } catch { console.warn(`安装临时目录未清理：${lock}`) }
    }
  }
}
