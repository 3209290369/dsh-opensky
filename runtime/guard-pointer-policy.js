// Facade combining guard pointer target-window policy, pointer assertion and observation-bound checks.
import { guardPointerWindowMethods } from './guard-pointer-window.js'
import { guardPointerAssertMethods } from './guard-pointer-assert.js'
import { guardPointerObservationMethods } from './guard-pointer-observation.js'

export const guardPointerPolicyMethods = {
  ...guardPointerWindowMethods, ...guardPointerAssertMethods, ...guardPointerObservationMethods,
}