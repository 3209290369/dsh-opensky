// Facade combining guard pointer token, policy and observation-verification method groups.
import { guardPointerTokenMethods } from './guard-pointer-token.js'
import { guardPointerPolicyMethods } from './guard-pointer-policy.js'
import { guardPointerVerifyMethods } from './guard-pointer-verify.js'

export const guardPointerTargetMethods = { ...guardPointerTokenMethods, ...guardPointerPolicyMethods, ...guardPointerVerifyMethods }
