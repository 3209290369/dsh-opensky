// Generic fallback shortcut pack shared by unknown app categories.
import { pack, commonEdit } from './shortcut-packs-common.js'

export const genericShortcutPack = pack([
  ...commonEdit,
  ['close', '关闭窗口', ['close window', 'close', '关闭窗口', '关闭'], ['alt+f4'], { focus: 'not-password', verify: 'title' }],
  ['new', '新建', ['new', '新建'], ['ctrl+n'], { verify: 'title' }],
  ['open', '打开', ['open', '打开'], ['ctrl+o'], { verify: 'title' }],
  ['refresh', '刷新', ['refresh', 'reload', '刷新'], ['f5'], { verify: 'diff' }],
  ['edit', '重命名/编辑', ['rename', 'edit', '重命名', '编辑'], ['f2'], { verify: 'diff' }],
  ['zoom-in', '放大', ['zoom in', 'zoom-in', '放大'], ['ctrl+='], { verify: 'diff' }],
  ['zoom-out', '缩小', ['zoom out', 'zoom-out', '缩小'], ['ctrl+-'], { verify: 'diff' }],
  ['zoom-reset', '恢复缩放', ['reset zoom', 'zoom-reset', '恢复缩放'], ['ctrl+0'], { verify: 'diff' }],
])