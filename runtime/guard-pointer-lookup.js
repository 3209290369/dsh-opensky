// Guard observation lookups: OCR cache and element search groups.
import { refreshOcr, ocrHint } from './guard-pointer-ocr.js'
import { adoptSnapshot, resolveId, hit, hitInvokable, findLabel } from './guard-pointer-elements.js'

export const guardPointerLookupMethods = {
  refreshOcr,
  adoptSnapshot,
  resolveId,
  ocrHint,
  hit,
  hitInvokable,
  findLabel,
}
