// Conservative background typing: fill an empty focused UIA field via ValuePattern.

function focusAutomationId(field) {
  return String(field?.automationId || field?.automation_id || '').trim()
}

export function matchBackgroundField(host, field, target) {
  const guard = host.guard
  const obs = guard?.observation
  const focus = guard?.focusBefore
  if (!obs || !field || !Array.isArray(obs.items) || !focus) return null
  if (field.sensitive || field.isPassword) return null
  if (!['edit', 'combobox'].includes(String(field.role || ''))) return null
  const focusHwnd = String(focus.hwnd ?? '')
  if (!focusHwnd || obs.window == null || String(obs.window) !== focusHwnd) return null
  if (target != null && String(target) !== '' && String(target) !== focusHwnd) return null
  const aid = focusAutomationId(field)
  const candidates = obs.items.filter((it) => (
    it && it.settable === true && !!it.iid && it.valueEmpty === true &&
    !it.sensitive && !it.isPassword &&
    ['edit', 'combobox'].includes(String(it.role || '')) &&
    (it.target?.window == null || String(it.target.window) === focusHwnd)
  ))
  if (!candidates.length) return null
  const picked = candidates.filter((it) => (aid && String(it.automationId || '') === aid) || (!aid && it.focused === true))
  return picked.length === 1 ? picked[0] : null
}

export function backgroundTypePossible(host, driver, text) {
  if (host.typeMode !== 'auto' || typeof driver.setValue !== 'function' || text === '') return false
  const obs = host.guard?.observation
  if (!obs || obs.window == null || !Array.isArray(obs.items)) return false
  return obs.items.some((it) => (
    it && it.settable === true && !!it.iid && it.valueEmpty === true &&
    !it.sensitive && !it.isPassword &&
    ['edit', 'combobox'].includes(String(it.role || '')) &&
    (it.target?.window == null || String(it.target.window) === String(obs.window))
  ))
}

export async function tryBackgroundType(host, step, target, driver, text, field) {
  if (host.typeMode !== 'auto' || typeof driver.setValue !== 'function' || text === '') return null
  const item = matchBackgroundField(host, field, target)
  if (!item) return null
  let ok
  try {
    ok = await driver.setValue(item.iid, text, {
      borrow: host.mode === 'borrow',
      targetHwnd: item.target?.window || target,
    })
  } catch (e) {
    if (/^SensitiveFieldRefused/.test(String(e?.message || ''))) throw e
    return null
  }
  if (ok === false) return null
  await host.guard.ownInput?.()
  host.guard.observation = null
  host._lastTypeBackground = true
  // Background ValuePattern never focuses the field, so a following Send click
  // must stay a real click rather than being rewritten into an OS Enter.
  host._lastTypeBrowser = true
  const name = String(item.name || 'control').slice(0, 40)
  if (ok === null) return `Typed ${text.length} characters (background ValuePattern requested for "${name}")`
  return `Typed ${text.length} characters (background ValuePattern into "${name}")`
}