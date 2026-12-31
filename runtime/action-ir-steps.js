// Action IR core mapping: legacy action names, IR ops and lossless step round-trips.
import { markLaunchShortcut, LAUNCH_SHORTCUT } from './launch-shortcuts.js'

export const ACTION_IR_VERSION = 1

const LEGACY_TO_IR = {
  open: 'open',
  move: 'move',
  click: 'click',
  double_click: 'doubleClick',
  right_click: 'rightClick',
  drag: 'drag',
  scroll: 'scroll',
  press: 'press',
  type: 'type',
  setValue: 'setValue',
  label: 'label',
  box: 'box',
  line: 'line',
  copy_region: 'copyRegion',
  zoom: 'zoom',
  zoomTo: 'zoomTo',
  get_state: 'getState',
  record: 'record',
  wait: 'wait',
  waitFor: 'waitFor',
  ocr: 'ocr',
}
const IR_TO_LEGACY = Object.fromEntries(Object.entries(LEGACY_TO_IR).map(([k, v]) => [v, k]))

export const IR_OPS = Object.values(LEGACY_TO_IR)

export function toIR(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return null
  const { action, ...rest } = step
  if (typeof action !== 'string' || !action) return null
  const op = LEGACY_TO_IR[action] || action
  const ir = { op, ...rest }
  if (step[LAUNCH_SHORTCUT]) {
    ir.launch = true
    if (step.launchShortcut) ir.launchMeta = step.launchShortcut
  }
  return ir
}

export function fromIR(ir) {
  if (!ir || typeof ir !== 'object' || Array.isArray(ir) || typeof ir.op !== 'string') return null
  const { op, launch, launchMeta, ...rest } = ir
  const action = IR_TO_LEGACY[op] || op
  const step = { action, ...rest }
  if (launch) markLaunchShortcut(step, launchMeta || {})
  return step
}

export function compileShortcutStep(record) {
  if (!record || !record.chord) return null
  return { action: 'press', text: record.chord }
}
