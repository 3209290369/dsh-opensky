// Render HUD and takeover panel to PNG without showing a window (unit test).
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { powershellPath } from '../ui.js'
import { encode, takeoverScript } from './takeover-ipc.js'

// Render HUD and takeover panel to PNG without showing a window (unit test).
export function takeoverSelftest(outputDir) {
  return new Promise((resolve) => {
    try {
      mkdirSync(outputDir, { recursive: true })
      const hud = join(outputDir, 'takeover-hud.png')
      const panel = join(outputDir, 'takeover-panel.png')
      for (const f of [hud, panel]) { try { rmSync(f, { force: true }) } catch {} }
      const payload = encode({ selftest: { hud, panel } })
      const child = spawn(
        powershellPath(),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', takeoverScript, '-Payload', payload],
        { stdio: 'ignore', windowsHide: true },
      )
      child.on('error', () => resolve({ ok: false, hud, panel }))
      child.on('exit', (code) => {
        resolve({ ok: code === 0 && existsSync(hud) && existsSync(panel), hud, panel })
      })
    } catch {
      resolve({ ok: false, hud: '', panel: '' })
    }
  })
}
