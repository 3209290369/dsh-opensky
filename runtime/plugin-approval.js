// Desktop-step approval helper: local panel first (default), optional DSH approval UI fallback.
import { stepLabel, describeProposalZh } from './plugin-config.js'
import { askPanel } from '../ui.js'

export function createApprover(ctx, exec) {
  // DSH_OPENSKY_APPROVAL: panel (default; Opensky-style local window) | dsh (DSH approval UI) | auto (panel, fall back to DSH on launch failure)
  const mode = process.env.DSH_OPENSKY_APPROVAL || 'panel'
  return async ({ step, kind, item, app }) => {
    if (mode !== 'dsh') {
      const control = item?.name
        ? `${item.name}${item.role ? '（' + item.role + '）' : ''}`
        : step.number != null
          ? `编号 ${step.number}`
          : step.action.includes('click') || step.action === 'drag'
            ? '无名称控件（按坐标操作）'
            : '—'
      const status = await askPanel(
        {
          title: '允许这次桌面操作吗？',
          summary: stepLabel(step),
          details: [
            `动作：${step.action}${step.text && step.action !== 'type' && step.action !== 'setValue' ? ' — ' + String(step.text).slice(0, 80) : ''}${step.action === 'type' || step.action === 'setValue' ? ` — ${String(step.text || '').length} 个字符` : ''}${step.x != null ? `  @ (${step.x}, ${step.y})` : ''}`,
            `控件：${control}`,
            `窗口：${app?.title || '(未知)'} — ${app?.process || ''}`,
            `风险类别：${kind || 'action'}`,
            `效果声明：${step.effect || 'none'}`,
          ],
          note: '判断依据仅来自本机事实：控件名 / 前台应用 / 按键语义',
          timeoutMs: 24000,
        },
        exec.signal,
      )
      if (status === 'allowed') return 'allowed'
      if (status === 'denied' || status === 'timeout' || status === 'cancelled') return status
      if (mode === 'panel') return 'unavailable'
      // status === 'error' with mode=auto → try the DSH approval UI below
    }
    const approval = ctx.get?.('approval')
    if (!approval?.request) return 'unavailable'
    const decision = `OpenSky 需要确认：${stepLabel(step)}`
    const reason = `dsh-opensky needs approval before this desktop step: ${stepLabel(step)} (${kind || 'action'})` +
      (item?.name ? ` on control "${item.name}"` : '') + (app?.title ? ` in window "${app.title}"` : '')
    let outcome
    try {
      outcome = await approval.request({
        agent: exec.agent,
        toolName: exec.name,
        callId: exec.callId,
        reason,
        displayReason: describeProposalZh(step, kind, item, app, decision),
        signal: exec.signal,
      })
    } catch {
      return 'unavailable'
    }
    if (outcome === 'allowed-once') return 'allowed'
    if (outcome === 'rejected') return 'denied'
    if (outcome === 'cancelled') return 'cancelled'
    return 'unavailable'
  }
}