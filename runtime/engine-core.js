// Core Engine helpers installed on Engine.prototype by engine.js (non-enumerable).
// Implementation lives in focused runtime modules; this file keeps the public export shape and method order.
import { engineBorrowMethods } from './engine-core-borrow.js'
import { engineRuntimeMethods } from './engine-core-runtime.js'
import { engineWindowMethods } from './engine-core-window.js'
import { engineStepPredicates } from './engine-core-steps.js'

export { engineStaticMethods } from './engine-core-steps.js'

export const engineCoreMethods = {
  ...engineBorrowMethods,
  ...engineRuntimeMethods,
  ...engineWindowMethods,
  ...engineStepPredicates,
}
