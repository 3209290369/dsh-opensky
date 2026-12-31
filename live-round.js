// A round has one decision boundary: finish reading, then validate, then dispatch.
// This module never has access to the desktop driver. Public facade:
// implementation lives in runtime/live-round-*.js.
export { readReply } from './runtime/live-round-read.js'
export { parseArgs, planRound } from './runtime/live-round-plan.js'
export { stopAfter, dispatchRound } from './runtime/live-round-dispatch.js'