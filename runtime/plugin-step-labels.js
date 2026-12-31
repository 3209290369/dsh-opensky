// Human-readable desktop step and approval labels.
import { isOpenPath } from '../cost.js'

export function stepLabel(step) {
  const target = step.text ? `「${String(step.text).slice(0, 40)}」` : ''
  const where = step.x != null && step.y != null ? ` @ (${step.x}, ${step.y})` : ''
  switch (step.action) {
    case 'click': return `点击${target}${where}`
    case 'double_click': return `双击${where}`
    case 'right_click': return `右键点击${where}`
    case 'move': return `移动指针到${where}`
    case 'scroll': return `滚动 ${step.dy}`
    case 'press': return `按键 ${target}`
    case 'type': return `输入 ${String(step.text || '').length} 个字符`
    // setValue text is user data and may be tried on a password/secret field
    // before the engine refuses it; never echo it into approval panels / logs.
    case 'setValue': return `填入 ${String(step.text || '').length} 个字符${where}`
    case 'open': return isOpenPath(step.text) ? `打开「${String(step.text).slice(0, 40)}」` : `打开 ${target}`
    case 'copy_region': return `复制屏幕区域`
    case 'zoom': return step.hwnd ? `查看窗口 ${step.hwnd}${where}` : step.rect ? '查看指定屏幕区域' : `放大查看区域${where}`
    case 'zoomTo': return `放大查看控件${target}`
    case 'get_state': return `读取窗口与焦点状态`
    case 'list_windows': return `列出可见窗口`
    case 'window_control': return `${({ activate: '激活', minimize: '最小化', maximize: '最大化', restore: '还原', move: '移动', close: '关闭' })[step.op] || '控制'}窗口${target}`
    case 'record': return `录屏 ${step.seconds || ''} 秒`
    default: return `${step.action}${target}${where}`
  }
}

export function describeProposalZh(step, kind, item, app, decision) {
  const control = item?.name ? `点击的控件是「${item.name}」` : ''
  const why = kind && kind !== 'action' && kind !== 'none' ? `（风险类别：${kind}）` : ''
  const win = app?.title ? `，前台窗口：${app.title}` : ''
  return `${decision}${control}${win}${why}`
}
