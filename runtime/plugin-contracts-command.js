// Command tool contract: output schema/renderer and static metadata.
const marksSchema = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: true,
    properties: {
      action: { type: 'string' },
      x: { type: 'number' },
      y: { type: 'number' },
      w: { type: 'number' },
      h: { type: 'number' },
      text: { type: 'string' },
    },
  },
}

export const commandOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['matched', 'result', 'notes', 'marks'],
    properties: {
      matched: { type: 'boolean' },
      result: { type: 'string' },
      notes: { type: 'array', items: { type: 'string' } },
      marks: marksSchema,
    },
  },
  render(_args, value) {
    const parts = [value.result]
    for (const note of value.notes) if (note) parts.push(note)
    if (!value.matched) parts.push('Not a built-in Opensky command. Use opensky_live with the user goal, or "show numbers".')
    return [{ type: 'text', text: parts.join('\n') }]
  },
}

export const commandToolMeta = {
  name: 'opensky_command',
  description:
    'Opensky 本地快速命令（不调用视觉模型）：open <应用/文件夹/开始菜单快捷方式名称>、scroll up/down [a little more|more|N]、press <快捷键或语义意图如 save/address bar>、type <文字>、label <文字>、record <秒>、show numbers、click N（按 UIA 编号点击）、click <控件名称>、find <控件文字>、switch <窗口标题>、wait <时长如 500ms / 2s>、run workflow <名称>、save workflow <名称> [...动作] 、list workflows、delete workflow <名称>、name workflow <旧名> <新名>（给录制草稿命名/改名）、set workflow <名称> input <步骤号> <变量名>、unset workflow <名称> input <步骤号>；shortcut list|resolve <意图>|learn [global] <意图> <快捷键>|forget [global] <意图> 管理语义快捷方式。输入不是本地命令时返回 matched:false，改用 opensky_live。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['command'],
    properties: {
      command: { type: 'string', description: '本地命令文本，例如 "scroll down"、"open chrome"、"show numbers"、"click 3"' },
      language: { type: 'string', description: '界面语言代码（可选，默认 auto）' },
    },
  },
}