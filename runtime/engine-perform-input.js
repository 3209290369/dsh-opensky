// Input handlers facade: press, type and setValue grouped for perform dispatch.
import { enginePressHandlers } from './engine-perform-press.js'
import { engineTypeHandlers } from './engine-perform-type.js'
import { engineSetValueHandlers } from './engine-perform-set-value.js'

export const engineInputHandlers = {
  ...enginePressHandlers,
  ...engineTypeHandlers,
  ...engineSetValueHandlers,
}
