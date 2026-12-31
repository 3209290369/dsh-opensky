// opensky_act direct fast-path tool contract: metadata, output schema and renderer.
import { desktopParameters } from './live-contract.js'
import { maxSteps } from '../commands.js'

export const actToolMeta = {
  name: 'opensky_act',
  description:
    `dsh-opensky 直接操作 Windows 桌面的快速路径（不调用内层视觉模型）：用户要求操作电脑、查看屏幕或指定 dsh-opensky 时优先调用。一次传 1–${maxSteps} 步（repeat/each 展开后 ≤32），执行后直接返回最新截图、编号控件、Observation ID 与任务窗口状态；你看截图决定下一批。open notepad / open calculator 后可以直接跟 press/type/waitFor 放同一批一次执行，其他 open 或需要看新界面再点击的操作仍单独一轮；每步都要带 effect（无风险用 "none"）。支持 click/double_click/right_click/type/press/scroll/drag/wait/waitFor/open/setValue/window_control/zoom/zoomTo/get_state/list_windows/label/ocr 以及 repeat/each 本地循环。键盘批量输入、选择后批量删除、计算器整条表达式优先放同一批，不要一步一轮。需要内层模型自动连续多轮看图执行或录制工作流时用 opensky_live。`,
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['steps'],
    properties: {
      steps: desktopParameters.properties.steps,
      monitor: desktopParameters.properties.monitor,
      screenshot: desktopParameters.properties.screenshot,
    },
  },
}

export const actOutput = {
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'result', 'image', 'elapsedMs'],
    properties: {
      ok: { type: 'boolean' },
      result: { type: 'string' },
      image: { type: 'string' },
      elapsedMs: { type: 'number' },
    },
  },
  render(_args, value) {
    return [{ type: 'text', text: value.result || '' }]
  },
}