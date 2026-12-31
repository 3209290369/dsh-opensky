// Known folder and 豆包 desktop install path helpers for WindowsDriver openProgram.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function folderPath(name) {
  const home = process.env.USERPROFILE || ''
  const oneDrive = process.env.OneDrive || join(home, 'OneDrive')
  const map = {
    desktop: 'Desktop',
    downloads: 'Downloads',
    documents: 'Documents',
    pictures: 'Pictures',
    videos: 'Videos',
  }
  const label = map[name]
  if (!label) return ''
  const candidates = [join(home, label), join(oneDrive, label)]
  return candidates.find((p) => p && existsSync(p)) || candidates[0]
}

// Locate the 豆包 (Doubao) desktop app without relying on PATH.
export function doubaoPath() {
  const candidates = []
  const local = process.env.LOCALAPPDATA
  const home = process.env.USERPROFILE
  if (local) candidates.push(join(local, 'Programs', 'Doubao', 'Doubao.exe'), join(local, 'Doubao', 'Doubao.exe'))
  for (const root of [process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)']]) {
    if (root) candidates.push(join(root, 'Doubao', 'Doubao.exe'))
  }
  for (const drive of [home?.slice(0, 2), 'D:', 'C:', 'E:'].filter(Boolean)) {
    candidates.push(drive + '\\豆包\\Doubao\\Doubao.exe', drive + '\\Doubao\\Doubao.exe')
  }
  try {
    for (const dir of [join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'), join(process.env.ProgramData || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs')]) {
      for (const f of readdirSync(dir).filter((n) => /豆包|doubao/i.test(n) && n.endsWith('.lnk'))) {
        candidates.push(join(dir, f))
      }
    }
  } catch {}
  const hit = candidates.find((p) => p && existsSync(p))
  return hit || null
}
