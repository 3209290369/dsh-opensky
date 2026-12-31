// Openable folders/apps catalog and friendly app-name aliases.
export const folders = ['desktop', 'downloads', 'documents', 'pictures', 'videos']
export const windowsApps = ['edge', 'word', 'excel', 'vscode', 'whatsapp', 'teams', 'doubao']
export const programs = {
  doubao: ['豆包', 'Doubao.exe'],
  calendar: ['Calendar', 'outlookcal:', 'olk.exe', 'HxOutlook.exe', 'OUTLOOK.EXE', 'Calendar.exe'],
  mail: ['Mail', 'mailto:', 'olk.exe', 'HxOutlook.exe', 'OUTLOOK.EXE'],
  calculator: ['Calculator', 'calc.exe', 'CalculatorApp.exe', 'Calculator.exe'],
  'resume notepad': ['Notepad', 'notepad.exe'],
  notes: ['Notepad', 'notepad.exe'],
  files: ['File Explorer', 'explorer.exe'],
  browser: ['Default browser', 'https://www.google.com', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'chromium.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe'],
  settings: ['System Settings', 'ms-settings:', 'SystemSettings.exe'],
  music: ['Music', 'spotify:', 'Microsoft.Media.Player.exe', 'wmplayer.exe'],
  camera: ['Camera', 'microsoft.windows.camera:', 'WindowsCamera.exe'],
  spotify: ['Spotify', 'spotify:'],
  chrome: ['Google Chrome', 'chrome.exe'],
  edge: ['Microsoft Edge', 'msedge.exe'],
  word: ['Microsoft Word', 'WINWORD.EXE'],
  excel: ['Microsoft Excel', 'EXCEL.EXE'],
  vscode: ['Visual Studio Code', 'Code.exe'],
  whatsapp: ['WhatsApp', 'WhatsApp.exe'],
  teams: ['Microsoft Teams', 'ms-teams.exe', 'Teams.exe'],
  slack: ['Slack', 'slack:'],
  textedit: ['Notepad', 'notepad.exe'],
  notepad: ['Notepad', 'notepad.exe'],
}
export const appNames = [...new Set([...Object.keys(programs), ...folders, ...windowsApps])]
// Names models often use for the same programs.
const aliases = {
  'notepad.exe': 'notepad', 'calc.exe': 'calculator', calc: 'calculator', '返回记事本': 'resume notepad',
  '記事本': 'notepad', '計算機': 'calculator', '計算器': 'calculator', '返回記事本': 'resume notepad',
  safari: 'browser', 'web browser': 'browser', 'default browser': 'browser',
  'google chrome': 'chrome', 'microsoft edge': 'edge', 'microsoft word': 'word',
  'microsoft excel': 'excel', 'microsoft teams': 'teams', 'visual studio code': 'vscode',
  'vs code': 'vscode', finder: 'files', 'file explorer': 'files',
  'system settings': 'settings', 'system preferences': 'settings',
  'photo booth': 'camera', 'apple music': 'music',
  // Common localized names so policy allow/deny/read-only rules match the
  // executable instead of depending on the (untrusted) window title.
  '记事本': 'notepad', '计算器': 'calculator', '资源管理器': 'files',
  '文件资源管理器': 'files', '设置': 'settings', '浏览器': 'browser',
  '谷歌浏览器': 'chrome', '微软浏览器': 'edge', '相机': 'camera', '音乐': 'music',
}
// "Chrome", "Google Chrome.app" and "Safari" mean listed programs.
export function appName(text) {
  const name = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.app$/, '')
  if (name === '豆包' || name === 'doubao app' || name === '豆包桌面端') return 'doubao'
  return Object.hasOwn(aliases, name) ? aliases[name] : name
}
