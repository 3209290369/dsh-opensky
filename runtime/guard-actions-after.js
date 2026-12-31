// Facade combining guard post-action comparison and verification method groups.
import { guardActionCompareMethods } from './guard-actions-compare.js'
import { guardActionVerifyMethods } from './guard-actions-verify.js'

export const guardActionAfterMethods = { ...guardActionCompareMethods, ...guardActionVerifyMethods }
