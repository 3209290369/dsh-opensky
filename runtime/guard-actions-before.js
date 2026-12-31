// Facade combining guard pre-action/approval and input-continuity method groups.
import { guardActionPreflightMethods } from './guard-actions-preflight.js'
import { guardActionInputMethods } from './guard-actions-input.js'

export const guardActionBeforeMethods = { ...guardActionPreflightMethods, ...guardActionInputMethods }
