// Facade combining guard batch number, state and reflection method groups.
import { guardBatchNumberMethods } from './guard-batch-numbers.js'
import { guardBatchStateMethods } from './guard-batch-state.js'
import { guardBatchReflectMethods } from './guard-batch-reflect.js'

export const guardBatchMethods = { ...guardBatchNumberMethods, ...guardBatchStateMethods, ...guardBatchReflectMethods }
