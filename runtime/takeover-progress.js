// Translate LiveRunner onProgress events into HUD state.
function compactText(text, max = 160) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  if (s.length <= max) return s
  return '…' + s.slice(-(max - 1)).trim()
}

/**
 * Translate a LiveRunner onProgress event into HUD state. Mutates `ui` and
 * returns the partial state patch for TakeoverHelper.update(), or null.
 */
export function applyProgress(ui, ev) {
  if (!ui || !ev || typeof ev !== 'object') return null
  if (ev.type === 'waiting' || ev.type === 'thinking' || ev.type === 'verifying') {
    if (Number.isFinite(ev.round)) ui.round = ev.round
    // The HUD lives in another process. Never copy raw reasoning into its IPC files.
    const action = ev.type === 'waiting' ? '等待模型响应…' : ev.type === 'verifying' ? '正在核对操作后的画面…' : '正在分析画面…'
    if (ui.action === action) return null
    ui.action = action
    ui.thought = '可随时点击暂停或接管'
    return { phase: ev.type === 'verifying' ? 'acting' : 'thinking', round: ui.round, thought: ui.thought, action }
  }
  if (ev.type === 'call-start') {
    if (Number.isFinite(ev.round)) ui.round = ev.round
    const steps = Array.isArray(ev.steps) ? ev.steps.filter(Boolean) : []
    const labels = { click: '点击', double_click: '双击', right_click: '右键', press: '按键', type: '输入',
      scroll: '滚动', move: '移动指针', drag: '拖动', open: '打开', setValue: '填写', get_state: '读取状态',
      wait: '等待', waitFor: '等待界面就绪', zoom: '放大', zoomTo: '放大控件', ocr: '识别文字',
      record: '录屏', copy_region: '复制区域', label: '标注', box: '框选', line: '画线' }
    if (steps.length) ui.action = steps.map(s => labels[s] || s).join(' → ')
    return {
      phase: 'acting',
      round: ui.round,
      thought: ui.thought,
      action: ui.action || '执行动作…',
    }
  }
  if (ev.type === 'round') {
    if (Number.isFinite(ev.round)) ui.round = ev.round
    if (ev.say) ui.thought = compactText(ev.say, 160)
    const calls = Array.isArray(ev.calls) ? ev.calls : []
    if (!calls.length) {
      ui.action = '完成'
      return {
        phase: 'done',
        round: ui.round,
        thought: ui.thought,
        action: '完成',
        message: '',
      }
    }
    ui.action = '已收到操作结果，正在检查…'
    return {
      phase: 'thinking',
      round: ui.round,
      thought: ui.thought,
      action: ui.action || '继续',
    }
  }
  return null
}
