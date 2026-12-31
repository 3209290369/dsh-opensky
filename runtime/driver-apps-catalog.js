// Windows app catalog constants for openProgram: known executables, packaged app IDs and shell folders.
export const winApps = {
  edge: { start: 'msedge.exe' },
  word: { paths: ['Microsoft Office/root/Office16/WINWORD.EXE', 'Microsoft Office/Office16/WINWORD.EXE'] },
  excel: { paths: ['Microsoft Office/root/Office16/EXCEL.EXE', 'Microsoft Office/Office16/EXCEL.EXE'] },
  vscode: {
    paths: ['Microsoft VS Code/Code.exe'],
    user: 'Programs/Microsoft VS Code/Code.exe',
  },
  whatsapp: { appId: '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App' },
  teams: { appId: 'MSTeams_8wekyb3d8bbwe!MSTeams' },
  doubao: {
    paths: ['Doubao/Doubao.exe'],
    extra: ['D:/豆包/Doubao/Doubao.exe'],
    user: 'Programs/Doubao/Doubao.exe',
  },
}

export const SHELL_FOLDERS = {
  desktop: 'shell:Desktop',
  downloads: 'shell:Downloads',
  documents: 'shell:Personal',
  pictures: 'shell:My Pictures',
  videos: 'shell:My Video',
}
