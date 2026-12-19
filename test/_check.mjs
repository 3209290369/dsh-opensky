import { overlaySelftest, approvalSelftest } from '../ui.js'
const dir = process.env.TEMP + '\\opensky-check\\'
const w = 2880, h = 1920
await overlaySelftest([
  { action: 'label', x: 1440, y: 768, text: 'Look here' },
  { action: 'box', x: 360, y: 200, w: 480, h: 200 },
  { action: 'line', x: 300, y: 1200, w: 420, h: 300 },
  { action: 'numbers', points: [{ x: 1700, y: 600, n: 1 }, { x: 1790, y: 640, n: 2 }] },
], dir + 'overlay.png')
await approvalSelftest({ title: '允许这次桌面操作吗？', summary: '点击「Delete project」 @ (100, 200)', details: ['动作：click — Delete project @ (100, 200)', '控件：Delete project（button）', '窗口：Test Window — chrome.exe', '风险类别：delete', '效果声明：none'], note: '判断依据仅来自本机事实：控件名 / 前台应用 / 按键语义' }, dir + 'panel.png')
console.log(dir)

