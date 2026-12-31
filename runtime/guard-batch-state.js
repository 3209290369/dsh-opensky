// Facade combining guard batch control capture, signature/diff and dialog/transition method groups.
import { guardBatchControlMethods } from './guard-batch-controls.js'
import { guardBatchSignatureMethods } from './guard-batch-signatures.js'
import { guardBatchDialogMethods } from './guard-batch-dialog.js'

export const guardBatchStateMethods = { ...guardBatchControlMethods, ...guardBatchSignatureMethods, ...guardBatchDialogMethods }
