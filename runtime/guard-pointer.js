// Facade combining guard pointer target-policy and observation-lookup method groups.
import { guardPointerTargetMethods } from './guard-pointer-target.js'
import { guardPointerLookupMethods } from './guard-pointer-lookup.js'

export const guardPointerMethods = { ...guardPointerTargetMethods, ...guardPointerLookupMethods }
