// waitFor step validation: expect object, booleans, text/title bounds, change region and polling timings.
export function validateWaitFor(s, at) {
  const { x, y, w, h } = s
  const exp = s.expect
  if (!exp || typeof exp !== 'object' || Array.isArray(exp))
    throw Error(`Invalid expect at ${at}: waitFor needs an "expect" object with a condition, e.g. {"text":"保存"} or {"change":true}`)
  const hasText = typeof exp.text === 'string' && exp.text.trim().length > 0
  const hasTitle = typeof exp.title === 'string' && exp.title.trim().length > 0
  const hasChange = exp.change === true
  const hasStable = exp.stable === true
  if (exp.change !== undefined && typeof exp.change !== 'boolean') throw Error(`Invalid expect.change at ${at}`)
  if (exp.stable !== undefined && typeof exp.stable !== 'boolean') throw Error(`Invalid expect.stable at ${at}`)
  if (exp.ocr !== undefined && typeof exp.ocr !== 'boolean') throw Error(`Invalid expect.ocr at ${at}`)
  if (exp.role !== undefined && (typeof exp.role !== 'string' || !exp.role.trim()))
    throw Error(`Invalid expect.role at ${at}`)
  if (exp.state !== undefined && !['appear', 'disappear'].includes(exp.state))
    throw Error(`Invalid expect.state at ${at}: use "appear" or "disappear"`)
  if (exp.text !== undefined && (typeof exp.text !== 'string' || exp.text.length > 500))
    throw Error(`Invalid expect.text at ${at}`)
  if (exp.title !== undefined && (typeof exp.title !== 'string' || exp.title.length > 500))
    throw Error(`Invalid expect.title at ${at}`)
  if (!hasText && !hasTitle && !hasChange && !hasStable)
    throw Error(`Invalid expect at ${at}: provide at least one of text, title, change:true, stable:true (role alone is invalid; e.g. {"text":"保存"} or {"change":true})`)
  if (hasChange) {
    const region = [x, y, w, h]
    const supplied = region.filter((v) => v !== undefined && v !== null).length
    if (supplied > 0) {
      if (supplied !== 4 || !region.every((n) => typeof n === 'number' && Number.isFinite(n)))
        throw Error(`Invalid waitFor region at ${at}: provide numeric x, y, w and h together`)
      if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1000 || y + h > 1000)
        throw Error(`Invalid waitFor region at ${at}: x,y,w,h must be a positive region inside the 0–1000 grid`)
    }
  }
  const timeoutMs = s.timeoutMs ?? exp.timeoutMs
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 50 || timeoutMs > 20000))
    throw Error('waitFor timeoutMs must be 50–20000 ms')
  const intervalMs = s.intervalMs ?? exp.intervalMs
  if (intervalMs !== undefined && (!Number.isFinite(intervalMs) || intervalMs < 50 || intervalMs > 1000))
    throw Error('waitFor intervalMs must be 50–1000 ms')
}
