// Launcher shortcut marker, built-in AUMID table and lookup-name normalization.
// Internal marker placed on an `open` step that came from a trusted launcher
// shortcut lookup. Model JSON cannot set a Symbol, and cost.js uses it to
// treat opening a registered app shortcut like opening a listed program.
export const LAUNCH_SHORTCUT = Symbol('launch shortcut')

export function markLaunchShortcut(step, meta = {}) {
  Object.defineProperty(step, LAUNCH_SHORTCUT, { value: true, enumerable: false })
  if (meta && typeof meta === 'object') {
    Object.defineProperty(step, 'launchShortcut', { value: meta, enumerable: false })
  }
  return step
}

// Common packaged-app AUMIDs. Target is the shell:AppsFolder\... string that
// Explorer accepts for `start`.
export const AUMID_APPS = [
  { names: ['edge', 'microsoft edge', 'msedge', 'edge浏览器'], aumid: 'MSEdge' },
  { names: ['calculator', 'calc', '计算器', '計算器'], aumid: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' },
  { names: ['photos', 'photo', '照片', '相册'], aumid: 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App' },
  { names: ['paint', '画图', '畫圖'], aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
  { names: ['clock', 'alarms', '闹钟', '时钟'], aumid: 'Microsoft.WindowsAlarms_8wekyb3d8bbwe!App' },
  { names: ['camera', '相机', '相機'], aumid: 'Microsoft.WindowsCamera_8wekyb3d8bbwe!App' },
  { names: ['store', 'microsoft store', '应用商店', '商店'], aumid: 'Microsoft.WindowsStore_8wekyb3d8bbwe!App' },
  { names: ['notepad', '记事本', '記事本'], aumid: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
  { names: ['terminal', 'windows terminal', '终端', '終端'], aumid: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App' },
]

export function normalizeLookupName(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.(?:lnk|exe|app)$/g, '')
    .replace(/[\s_\-./\\:;,()[\]{}]+/g, ' ')
    .replace(/[。.!！?？]+$/g, '')
    .trim()
}
