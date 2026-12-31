// Guard observation methods: capture, item lookup and state summary groups.
import { regionPx, freshFrame, peekFrame, map } from './guard-observation-capture.js'
import { refreshItems, installObservation, attachSnapshot, scanItems } from './guard-observation-items.js'
import { stateInfo } from './guard-observation-state.js'

export const guardObservationMethods = {
  regionPx,
  freshFrame,
  peekFrame,
  map,
  refreshItems,
  installObservation,
  attachSnapshot,
  scanItems,
  stateInfo,
}
