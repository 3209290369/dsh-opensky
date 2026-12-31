// Browser DOM typing lanes: label lookup, explicit refs and the active page input.

export async function typeBrowserByText(host, step, target, driver, btext, text) {
  // Workflow replay targets a recorded DOM field by its label instead
  // of a one-off ref: resolve it freshly in the current page and type
  // through CDP (select-all + insertText) like the original ref did.
  // Fail closed when the field/page is gone: falling back to whatever
  // has focus could type into the wrong field (or an OS password box).
  if (!host.browser || host.browser.enabled === false) {
    throw Error(`Browser field "${String(btext).slice(0, 60)}" is unavailable: the Browser CDP lane is disabled.`)
  }
  const fg = await driver.foreground()
  const att = await host.browserAttached(fg)
  if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
  if (typeof host.browser.ensureObserved === 'function') await host.browser.ensureObserved(fg)
  const hit = host.browser.findRefByText?.(btext, { role: step.browserRole || '', editableOnly: true })
  if (!hit?.ref) {
    throw Error(`Browser field "${String(btext).slice(0, 60)}" was not found in the current page.`)
  }
  await host.browser.typeRef(hit.ref, text)
  host._lastTraceItem = {
    name: String(hit.name || btext).slice(0, 96),
    role: String(hit.role || 'textbox').slice(0, 24),
    source: 'cdp',
    ...(hit.sensitive === true ? { sensitive: true } : {}),
    ...((hit.isPassword === true || String(hit.type || '').toLowerCase() === 'password') ? { isPassword: true } : {}),
  }
  host.guard.noteLastInput({ kind: 'type', name: hit.name || btext, role: hit.role || 'browser', window: target })
  host._lastTypeBrowser = true
  return `Typed ${text.length} characters into browser field "${hit.name || btext}"`
}

export async function typeBrowserByRef(host, step, ctx, target, bref, text) {
  const att = await host.browserAttached()
  if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
  await host.browser.typeRef(bref, text, { screenObsId: ctx.observationId || null })
  let refItem = null
  try { refItem = host.browser.resolveRef?.(bref, { screenObsId: ctx.observationId || null })?.item || null } catch {}
  const refName = refItem?.name || step.browserName || ''
  if (refName) {
    host._lastTraceItem = {
      name: String(refName).slice(0, 96),
      role: String(refItem?.role || step.browserRole || 'textbox').slice(0, 24),
      source: 'cdp',
      ...(refItem?.sensitive === true ? { sensitive: true } : {}),
      ...((refItem?.isPassword === true || String(refItem?.type || '').toLowerCase() === 'password') ? { isPassword: true } : {}),
    }
  }
  host.guard.noteLastInput({ kind: 'type', name: step.browserName || refName || 'browser field', role: 'browser', window: target })
  host._lastTypeBrowser = true
  return `Typed ${text.length} characters into browser field`
}

export async function tryTypeActiveBrowser(host, target, text) {
  if (!host.browser || host.browser.enabled === false) return { usedBrowserLane: false, result: null }
  let att = null
  try { att = await host.browserAttached() } catch {}
  if (!att) return { usedBrowserLane: false, result: null }
  try {
    const typed = await host.browser.typeActive?.(text)
    if (typed) {
      let bf = null
      try { bf = await host.browser.activeFocus?.() } catch {}
      host.guard.noteLastInput({
        kind: 'type',
        name: bf?.label || 'browser active input',
        role: bf?.role || bf?.tag || 'dom',
        window: target,
        automationId: bf?.id || bf?.automationId || '',
        sensitive: bf?.sensitive === true,
        isPassword: bf?.isPassword === true || String(bf?.type || bf?.inputType || '').toLowerCase() === 'password',
      })
      host._lastTypeBrowser = true
      return { usedBrowserLane: true, result: `Typed ${text.length} characters (browser page)` }
    }
  } catch (e) {
    if (/^(?:Refused|StaleObservation|SensitiveFieldRefused)/.test(String(e?.message || '')) || e?.ambiguousInput) throw e
  }
  return { usedBrowserLane: true, result: null }
}