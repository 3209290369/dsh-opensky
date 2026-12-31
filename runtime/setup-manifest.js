// Serialize minimal DSH profile manifest changes safely for setup.js.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export function commitManifest({ root, manifest, before, after }) {
  if (fs.readFileSync(manifest, 'utf8') !== before) throw Error('配置正在变更，请重试')
  if (after === before) return
  const temp = join(root, '.dsh-opensky-install', `manifest-${randomUUID()}`)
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