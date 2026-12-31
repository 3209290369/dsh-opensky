// Desktop tool schema and action list.
import { effects } from '../cost.js'
import { appNames } from './command-catalog.js'
import { groupActions, groupStepProperties } from './step-groups.js'

export const actions = [
  'open', 'move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'press', 'type', 'setValue',
  'label', 'box', 'line', 'copy_region', 'zoom', 'zoomTo', 'get_state', 'list_windows', 'window_control', 'record', 'wait', 'waitFor', 'ocr',
  ...groupActions,
]
export const maxSteps = 8
const number = { type: 'number', minimum: 0, maximum: 1000 }
export const tool = {
  type: 'function',
  name: 'desktop',
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. A step may instead be a repeat group (action "repeat", times 1–20) or each group (action "each", values 1–20 strings, {item}/{i} placeholders) wrapping 1–6 keyboard/pointer/wait inner steps; groups expand locally to at most 32 guarded actions. All positions and dimensions in x/y/w/h use 0 to 1000 on each axis. Inspect the new screen before the next batch. For small text/controls, read-only actions "zoom" (x,y,w,h region on the current grid; or hwnd to preview another visible window — whole window or window-local x,y,w,h — or rect {x,y,w,h} in screen pixels) and "zoomTo" (text = control name or id = numbered control; magnifies that control with padding) return an enlarged crop; "get_state" returns the foreground window, live focus (CDP/UIA with source and confidence) and a compact actionable-control summary; "list_windows" lists visible top-level windows (hwnd/title/exe/rect/minimized/foreground). "window_control" targets an existing window with text (title or app name, or "current") or hwnd and op activate/minimize/maximize/restore/move/close; move uses rect {x,y,w,h} in screen pixels. Read-only zoom/zoomTo/get_state/list_windows never change the screen or the bound observation_id.`,
  parameters: {
    type: 'object',
    required: ['steps'],
    properties: {
      observation_id: { type: 'string', description: 'Optional live Observation ID binding this call to a specific screenshot/observation.' },
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: 'object',
          required: ['action', 'effect'],
          properties: {
            action: { type: 'string', enum: actions },
            x: { ...number, description: 'click/move/drag start: position x. zoom: region left edge (0–1000); if w/h are omitted, x,y is the CENTER of a default 420x320 zoom box.' },
            y: { ...number, description: 'click/move/drag start: position y. zoom: region top edge (0–1000); if w/h are omitted, x,y is the CENTER of a default 420x320 zoom box.' },
            w: { ...number, description: 'box/line/copy_region/zoom: region width on the 0–1000 grid (zoom requires > 0 unless using the x,y center shortcut). drag: END x coordinate (not width).' },
            h: { ...number, description: 'box/line/copy_region/zoom: region height on the 0–1000 grid (zoom requires > 0 unless using the x,y center shortcut). drag: END y coordinate (not height).' },
            id: { type: 'integer', minimum: 1, maximum: 60, description: 'click/double_click/right_click: numbered control id from the latest screenshot or Numbered controls line; setValue: numbered id of an editable field (background ValuePattern fill); zoomTo: numbered control id to magnify (read-only)' },
            token: { type: 'string', description: 'click: element token {eN_M} from the latest Named controls list; bound to one observation and rejected when stale.' },
            browser_ref: { type: 'string', description: 'Browser DOM element ref like b1_3 from the latest "Browser DOM (CDP)" line. Only when the foreground Chromium page has a CDP lane; click/double_click/right_click/type. Bound to the latest screenshot and rejected when stale.' },
            window: {
              type: 'object',
              description: 'Optional target-window binding for this step: verify this window still exists, is visible and is the foreground window before acting (HWND + PID + title + rect). Give {"hwnd":"123"} or {"pid":123,"title":"豆包"}; a plain string/number is also accepted (numeric = hwnd, other = title substring). If the window closed, was hidden, or another window took foreground, the batch stops with WindowTargetLost / WindowTargetChanged and nothing is clicked.',
              properties: {
                hwnd: { type: 'string', description: 'Window handle (HWND) from the latest screenshot/tool result' },
                pid: { type: 'integer', description: 'Process id of the target window' },
                title: { type: 'string', description: 'Window title or substring (case-insensitive)' },
              },
              additionalProperties: false,
            },
            expect: {
              type: 'object',
              description: 'waitFor: REQUIRED condition object with at least one of text, title, change:true or stable:true (role alone is invalid), e.g. {"text":"保存"} or {"change":true}',
              properties: {
                text: { type: 'string', description: 'UI Automation control name to wait for' },
                role: { type: 'string', description: 'optional control role, e.g. button/edit' },
                state: { type: 'string', enum: ['appear', 'disappear'], description: 'text condition (default appear)' },
                title: { type: 'string', description: 'foreground window title substring' },
                change: { type: 'boolean', description: 'true: wait until the screen/region visibly changes' },
                stable: { type: 'boolean', description: 'true: wait until two consecutive frames are identical' },
                ocr: { type: 'boolean', description: 'allow OCR fallback for text when UIA is sparse' },
              },
            },
            timeoutMs: { type: 'number', description: 'waitFor timeout 50–20000 ms (default 3000)' },
            intervalMs: { type: 'number', description: 'waitFor poll interval 50–1000 ms (default 180)' },
            op: {
              type: 'string',
              enum: ['activate', 'minimize', 'maximize', 'restore', 'move', 'close'],
              description: 'window_control: action to perform on the target window.',
            },
            hwnd: { type: 'string', description: 'window_control: target window handle from list_windows/get_state (decimal digits). Takes precedence over text. zoom: read-only preview of that visible non-host window (whole window, or window-local 0–1000 region via x,y,w,h).' },
            rect: {
              type: 'object',
              description: 'window_control move: desired screen rectangle in PIXELS (not the 0–1000 grid): {x,y,w,h}. zoom: optional screen-pixel region to preview (instead of hwnd or x,y,w,h).',
              required: ['x', 'y', 'w', 'h'],
              properties: {
                x: { type: 'number' }, y: { type: 'number' },
                w: { type: 'number' }, h: { type: 'number' },
              },
              additionalProperties: false,
            },
            text: {
              type: 'string',
              description:
                'Required non-empty for open, type, press and label; press takes ONE shortcut key/chord such as "enter", "ctrl+a" or "alt+f4" (pure arithmetic text like "+", "*" or "/8" is treated as literal type input). For text/expressions (e.g. "238*47+156") use type. list_windows: optional title/app/exe filter. window_control: target window title or app name (or "current"), e.g. "记事本". Literal typing, label, shortcut or app name: ' + appNames.join(', ') + '; zoomTo: exact/partial control name to magnify (read-only)',
            },
            dy: { type: 'integer', description: 'Scroll amount. Positive down.' },
            seconds: { type: 'number', description: 'record: recording length 1–15 s. wait: how long to wait 0–15 s (default 0.4)' },
            repeat: { type: 'integer', description: 'press: repeat count 1–20' },
            hold: { type: 'integer', description: 'press: hold each key down for this many ms (0–2000)' },
            ...groupStepProperties,
            effect: {
              type: 'string',
              enum: effects,
              description:
                'What this step itself causes. pay: buys, books or orders. delete: removes anything. send: sends, posts, publishes or shares. move: moves or renames files. run: runs a command. agree: accepts terms, installs or grants access. Otherwise none. dsh-opensky asks the person first.',
            },
          },
        },
      },
    },
  },
}
