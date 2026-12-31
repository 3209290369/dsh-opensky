// TakeoverHelper state/polling/cleanup methods (all except start()).
// Installed on TakeoverHelper.prototype by takeover.js (non-enumerable).
import { takeoverHelperStateMethods } from './takeover-helper-state.js'
import { takeoverHelperPollMethods } from './takeover-helper-poll.js'

export const takeoverHelperCoreMethods = {
  ...takeoverHelperStateMethods,
  ...takeoverHelperPollMethods,
}