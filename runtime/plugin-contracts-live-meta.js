// Live tool static metadata used by DSH tool registration.
export const liveToolMeta = {
  name: 'opensky_live',
  description:
    'dsh-opensky 操作电脑的实时工具（需要内层模型自动连续多轮看图执行或录制工作流时使用；能直接看截图分批操作时优先 opensky_act）。仅在用户要求查看或操作 Windows 桌面时调用。按 goal 观察画面并逐轮执行，保留用户指定的限制；仅讨论插件时不调用。默认 120 秒、20 轮。返回停止原因、执行记录和可用的最后截图。用户明确要求录制工作流时传 record:true。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['goal'],
    properties: {
      goal: { type: 'string', description: '要在电脑上完成的目标（用自己的话完整描述，例如“在记事本里写下明天的待办并保存到桌面”）' },
      maxSeconds: { type: 'integer', description: '最长运行秒数 5–120，默认 120' },
      maxRounds: { type: 'integer', description: '最多模型轮数 1–20，默认 20' },
      record: { type: 'boolean', description: '录制本次实时操作为可复用工作流草稿：记录每个成功动作、目标控件选择器（UIA name/role/automationId、窗口标题、OCR 文本）和步骤后的预期结果（控件/文本/标题出现或界面稳定）。结束后草稿保存到 workflows.json，并可用 opensky_command 命名（name workflow）和设置输入变量（set workflow <名称> input <步骤号> <变量>）。用户说“录制/把这个流程存成工作流/教一遍以后复用”时设为 true。' },
      workflowName: { type: 'string', description: '可选：录制工作流的名称（小写字母/数字/连字符，如 send-daily-report）；省略时自动生成 draft-* 草稿名，之后再命名。' },
    },
  },
}