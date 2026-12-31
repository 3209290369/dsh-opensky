// Shared helpers and common edit intents for the built-in shortcut packs.
export const pack = (rows) => rows.map(([intent, label, aliases, chords, extra = {}]) => ({
  intent,
  label,
  aliases,
  chords: Array.isArray(chords) ? chords : [chords],
  focus: extra.focus || 'any',
  verify: extra.verify || 'diff',
  ...(extra.dangerous ? { dangerous: true } : {}),
}))

export const commonEdit = [
  ['save', '保存', ['save', '保存', '存盘'], ['ctrl+s']],
  ['find', '查找', ['find', 'search', '查找', '搜索'], ['ctrl+f'], { verify: 'diff' }],
  ['print', '打印', ['print', '打印'], ['ctrl+p'], { verify: 'title' }],
  ['copy', '复制', ['copy', '复制'], ['ctrl+c'], { verify: 'none' }],
  ['paste', '粘贴', ['paste', '粘贴'], ['ctrl+v'], { verify: 'diff' }],
  ['undo', '撤销', ['undo', '撤销'], ['ctrl+z'], { verify: 'diff' }],
  ['redo', '重做', ['redo', '重做'], ['ctrl+y'], { verify: 'diff' }],
  ['select-all', '全选', ['select all', 'select-all', '全选'], ['ctrl+a'], { verify: 'none' }],
]