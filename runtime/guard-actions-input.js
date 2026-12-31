// Guard input-continuity checks: keystroke recheck and between-chunk focus/foreground guard.
import { recheckBeforeInput } from './guard-actions-input-recheck.js'
import { stays } from './guard-actions-input-stay.js'

export const guardActionInputMethods = {
  recheckBeforeInput,
  stays,
}