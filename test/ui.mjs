// UI helper test: overlay/approval render to PNG, panel auto-cancels on timeout,
// and a real click-through overlay window opens and closes by itself.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { approvalSelftest, askPanel, overlaySelftest, powershellPath } from '../ui.js'

const dir = mkdtempSync(join(tmpdir(), 'opensky-ui-'))
const w = 2880, h = 1920
const marks = [
  { action: 'label', x: Math.round(w * 0.5), y: Math.round(h * 0.4), text: 'Look here' },
  { action: 'box', x: Math.round(w * 0.1), y: Math.round(h * 0.1), w: Math.round(w * 0.2), h: Math.round(h * 0.1), text: 'caption' },
  { action: 'line', x: Math.round(w * 0.1), y: Math.round(h * 0.6), w: Math.round(w * 0.15), h: Math.round(h * 0.15) },
  { action: 'numbers', points: [{ x: Math.round(w * 0.6), y: Math.round(h * 0.3), n: 1 }, { x: Math.round(w * 0.62), y: Math.round(h * 0.32), n: 2 }] },
]

const overlayPng = join(dir, 'overlay.png')
if (!(await overlaySelftest(marks, overlayPng))) throw Error('overlay selftest failed')
console.log('overlay selftest PNG', statSync(overlayPng).size, 'bytes', overlayPng)

const panelPng = join(dir, 'panel.png')
const payload = {
  title: '允许这次桌面操作吗？',
  summary: '点击「Delete project」 @ (100, 200)',
  details: ['动作：click — Delete project  @ (100, 200)', '控件：Delete project（button）', '窗口：Test Window — chrome.exe', '风险类别：delete', '效果声明：none'],
  note: '判断依据仅来自本机事实：控件名 / 前台应用 / 按键语义',
}
if (!(await approvalSelftest(payload, panelPng))) throw Error('approval selftest failed')
console.log('approval selftest PNG', statSync(panelPng).size, 'bytes', panelPng)

// Auto-deny path: a 1.5s panel shows briefly and exits with code 2 → 'timeout'.
const started = Date.now()
const outcome = await askPanel({ ...payload, timeoutMs: 1500 })
console.log('askPanel auto result:', outcome, 'after', Date.now() - started, 'ms')
if (outcome !== 'timeout') throw Error('expected timeout, got ' + outcome)

// Real overlay window: opens click-through and closes itself after 600 ms.
const overlayExit = await new Promise((resolve) => {
  const child = spawn(powershellPath(), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, '..', 'scripts', 'overlay.ps1'),
    '-Payload', Buffer.from(JSON.stringify({ marks: [{ action: 'label', x: 200, y: 200, text: 'dsh-opensky overlay' }], durationMs: 600 })).toString('base64'),
  ], { stdio: 'ignore', windowsHide: true })
  child.on('error', () => resolve(-1))
  child.on('exit', (code) => resolve(code))
})
console.log('overlay window exit code', overlayExit)
if (overlayExit !== 0) throw Error('overlay window failed: ' + overlayExit)

rmSync(dir, { recursive: true, force: true })
console.log('UI OK')