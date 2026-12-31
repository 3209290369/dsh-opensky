// Live tool output contract: schema and text renderer for LiveRunner results.
export const liveOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['say', 'reason', 'rounds', 'notes', 'log', 'elapsedMs', 'image'],
    properties: {
      say: { type: 'string' },
      reason: { type: 'string' },
      error: { type: 'string' },
      rounds: { type: 'number' },
      elapsedMs: { type: 'number' },
      stats: {
        type: 'object',
        additionalProperties: false,
        properties: {
          frames: { type: 'number' },
          reused: { type: 'number' },
          requestImages: { type: 'number' },
          tokens: { type: 'number' },
          usageRounds: { type: 'number' },
        },
      },
      notes: { type: 'array', items: { type: 'string' } },
      log: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: true,
          properties: {
            round: { type: 'number' },
            say: { type: 'string' },
            actions: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                  steps: { type: 'array', items: { type: 'string' } },
                  result: { type: 'string' },
                },
              },
            },
          },
        },
      },
      image: { type: 'string' },
      workflowDraft: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'draft', 'steps', 'fields'],
        properties: {
          name: { type: 'string' },
          draft: { type: 'boolean' },
          steps: { type: 'number' },
          fields: { type: 'array', items: { type: 'string' } },
          goal: { type: 'string' },
          truncated: { type: 'boolean' },
        },
      },
    },
  },
  render(_args, value) {
    const parts = []
    if (value.say) parts.push(value.say)
    const status = {
      timeout: '达到时间上限，操作已停止。',
      'max-rounds': '达到轮数上限，操作已停止。',
      cancelled: '操作已取消。',
      paused: '操作已暂停，请检查当前画面。',
      error: '操作因错误停止。',
    }
    if (status[value.reason]) parts.push(status[value.reason])
    for (const n of value.notes || []) {
      if (!n || /^(Paused · (Time|Round) limit reached|Cancelled by user\.)/.test(n)) continue
      parts.push(/took control/i.test(n) && n.startsWith('Paused') ? '你已接管桌面。' : n)
    }
    const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
    const clip = (s, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s)
    const lines = []
    for (const e of value.log || []) {
      const acts = (e.actions || []).map((a) => {
        let line = text(a.result)
        const stepTag = Array.isArray(a.steps) && a.steps.length ? `[${a.steps.join('+')}] ` : ''
        if (a.error) {
          const reason = clip(text(a.error))
          if (!line) line = '未执行'
          if (reason && !line.includes(reason)) line += `（原因：${reason}）`
        }
        return line ? `${stepTag}${line}` : ''
      }).filter(Boolean)
      if (acts.length) lines.push(`- 第 ${e.round} 轮：${acts.join(' | ')}`)
    }
    if (lines.length) parts.push('操作记录：\n' + lines.join('\n'))
    const secs = ((value.elapsedMs || 0) / 1000).toFixed(1)
    parts.push(`共 ${value.rounds} 轮，用时 ${secs} 秒。`)
    if (value.stats) {
      const { frames, reused, requestImages, tokens, usageRounds } = value.stats
      parts.push(`新画面 ${frames} 张，复用 ${reused} 次，模型请求累计带图 ${requestImages} 张（含历史图和放大图）。`)
      if (usageRounds) parts.push(`模型回报 ${tokens} tokens（覆盖 ${usageRounds}/${value.rounds} 轮）。`)
    }
    if (value.image === 'attached') parts.push('已附最后一张截图。')
    return [{ type: 'text', text: parts.join('\n') }]
  },
}