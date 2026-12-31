// Built-in shortcut packs for Word, Excel and PowerPoint.
import { pack, commonEdit } from './shortcut-packs-common.js'

export const officeShortcutPacks = {
  word: pack([
    ['save', '保存', ['save', '保存', '存盘'], ['ctrl+s']],
    ['save-as', '另存为', ['save as', 'save-as', '另存为'], ['f12', 'ctrl+shift+s']],
    ['new', '新建', ['new', '新建'], ['ctrl+n'], { verify: 'title' }],
    ['open', '打开', ['open', '打开'], ['ctrl+o'], { verify: 'title' }],
    ['replace', '替换', ['replace', '替换'], ['ctrl+h']],
    ['bold', '加粗', ['bold', '加粗'], ['ctrl+b'], { verify: 'diff' }],
    ['italic', '斜体', ['italic', '斜体'], ['ctrl+i'], { verify: 'diff' }],
    ['underline', '下划线', ['underline', '下划线'], ['ctrl+u'], { verify: 'diff' }],
    ...commonEdit.filter(([intent]) => !['save', 'print'].includes(intent)),
    ['print', '打印', ['print', '打印'], ['ctrl+p'], { verify: 'title' }],
  ]),
  excel: pack([
    ['save', '保存', ['save', '保存', '存盘'], ['ctrl+s']],
    ['save-as', '另存为', ['save as', 'save-as', '另存为'], ['f12']],
    ['new', '新建', ['new', '新建'], ['ctrl+n'], { verify: 'title' }],
    ['open', '打开', ['open', '打开'], ['ctrl+o'], { verify: 'title' }],
    ['replace', '替换', ['replace', '替换'], ['ctrl+h']],
    ['edit-cell', '编辑单元格', ['edit cell', 'edit-cell', '编辑单元格'], ['f2'], { verify: 'diff' }],
    ['format-cells', '设置单元格格式', ['format cells', 'format-cells', '单元格格式', '设置单元格格式'], ['ctrl+1'], { verify: 'diff' }],
    ['autosum', '自动求和', ['autosum', 'auto sum', '自动求和', '求和'], ['alt+='], { verify: 'diff' }],
    ...commonEdit.filter(([intent]) => !['save', 'print'].includes(intent)),
    ['print', '打印', ['print', '打印'], ['ctrl+p'], { verify: 'title' }],
  ]),
  powerpoint: pack([
    ['save', '保存', ['save', '保存', '存盘'], ['ctrl+s']],
    ['new-slide', '新建幻灯片', ['new slide', 'new-slide', '新建幻灯片'], ['ctrl+m'], { verify: 'diff' }],
    ['duplicate', '复制幻灯片', ['duplicate', '复制幻灯片', '复制'], ['ctrl+d'], { verify: 'diff' }],
    ['replace', '替换', ['replace', '替换'], ['ctrl+h']],
    ['start-slideshow', '从头放映', ['start slideshow', 'slideshow', '开始放映', '从头放映'], ['f5'], { verify: 'title' }],
    ['end-slideshow', '退出放映', ['end slideshow', 'stop slideshow', '退出放映'], ['escape'], { verify: 'title' }],
    ...commonEdit.filter(([intent]) => !['save', 'print'].includes(intent)),
    ['print', '打印', ['print', '打印'], ['ctrl+p'], { verify: 'title' }],
  ]),
}