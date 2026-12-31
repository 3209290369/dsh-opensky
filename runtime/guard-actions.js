// Facade combining guard before/after lifecycle method groups.
import { guardActionBeforeMethods } from './guard-actions-before.js'
import { guardActionAfterMethods } from './guard-actions-after.js'

export const guardActionMethods = { ...guardActionBeforeMethods, ...guardActionAfterMethods }
