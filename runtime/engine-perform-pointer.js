// Engine.perform pointer/window handlers facade in original dispatch order.
import { engineOpenHandlers } from './engine-perform-open.js'
import { engineClickHandlers } from './engine-perform-click.js'
import { engineMotionHandlers } from './engine-perform-motion.js'

export const enginePointerHandlers = {
  open: engineOpenHandlers.open,
  move: engineMotionHandlers.move,
  click: engineClickHandlers.click,
  double_click: engineClickHandlers.double_click,
  right_click: engineClickHandlers.right_click,
  drag: engineMotionHandlers.drag,
  scroll: engineMotionHandlers.scroll,
}
