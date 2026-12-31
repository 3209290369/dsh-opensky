// Engine pointer handlers: browser-ref clicks and UIA Invoke-first primary click with pointer fallback.
export const engineClickHandlers = {
  async click(step, check, ctx, target, driver) {
    const bref = step.browserRef || step.browser_ref || null
    if (bref && this.browser) {
      const att = await this.browserAttached()
      if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
      await this.browser.clickRef(bref, { button: 'left', count: 1, screenObsId: ctx.observationId || null })
      const name = String(step.browserName || step.text || bref).slice(0, 40)
      return step.number != null ? `Clicked ${step.number}` : `Browser DOM clicked "${name}"`
    }
    // Prefer UI Automation InvokePattern for buttons/links/tabs: it fires the
    // control directly (no cursor travel, no hit-test drift). Only for a
    // single left button click on a control with a live handle; anything
    // that fails falls back to a normal mouse click transparently.
    if (process.env.DSH_OPENSKY_INVOKE !== '0' && typeof driver.invoke === 'function') {
      let item = step.item || null
      if (!item && step.x != null) {
        const obs = this.guard.observation
        if (obs?.items?.length && this.guard.now() - obs.at < 15000) {
          const candidate = typeof this.guard.hitInvokable === 'function'
            ? this.guard.hitInvokable(step.x, step.y)
            : this.guard.hit(step.x, step.y)
          // A coordinate click may only use UIA Invoke for a control whose
          // owning window is the observed foreground window. A control
          // from another window (e.g. an explicit multi-monitor scan)
          // must go through the real pointer lane, whose hit-test/policy
          // was already verified.
          const obsWindow = ctx?.obsWindow ?? target ?? null
          if (candidate && (candidate.target?.window == null || obsWindow == null || String(candidate.target.window) === String(obsWindow))) {
            item = candidate
          }
        }
      }
      if (item?.invoke && item.iid) {
        let ok = false
        try {
          ok = await driver.invoke(item.iid, {
            borrow: this.mode === 'borrow',
            targetHwnd: item.target?.window || target,
          })
        } catch (e) {
          // A stale handle / removed pattern definitely performed no action,
          // so fall back to the normal mouse click as documented. Do NOT
          // fall back after ambiguous failures (RPC timeout / driver closed):
          // UIA Invoke may already have fired and a second click could
          // duplicate a send/payment.
          // .NET's GetCurrentPattern throws "Element does not support the requested
          // pattern." when InvokePattern is absent, so treat that as a definite no-op too.
          const definiteNoop = /that control handle is stale|no InvokePattern|does not support (?:the )?requested pattern|does not support|unsupported pattern|no longer exists|not available|element.*gone/i
            .test(String(e?.message || ''))
          if (!definiteNoop) throw e
          ok = false
        }
        if (ok === true || ok === null) {
          await this.guard.ownInput()
          const name = String(item.name).slice(0, 40)
          if (ok === null) return `Invoked "${name}" (still processing — check the next screenshot)`
          return step.number != null ? `Clicked ${step.number} (invoked "${name}")` : `Invoked "${name}"`
        }
      }
    }
    const p = await this.aimPoint(step)
    await this.withBorrow(target, async () => {
      if (this.guard.slow && p.x != null) await driver.move(p.x, p.y)
      await driver.click({ ...p, button: 'left', count: 1 })
    })
    await this.guard.ownInput()
    {
      let tap = step.item || null
      if (!tap && step.x != null && typeof this.guard.hit === 'function') {
        try {
          const obs = this.guard.observation
          if (obs && this.guard.now() - obs.at < 15000) tap = this.guard.hit(step.x, step.y)
        } catch {}
      }
      if (tap && (/^(?:edit|document|combobox|textbox)$/i.test(String(tap.role || '')) || tap.settable)) {
        this.guard.noteLastInput({
          kind: 'click', name: tap.name || step.text || 'input', role: tap.role || 'input',
          x: step.x, y: step.y, window: tap.target?.window || target,
          automationId: tap.automationId || tap.automation_id || '',
          sensitive: tap.sensitive === true, isPassword: tap.isPassword === true,
        })
      }
    }
    return step.number != null ? 'Clicked ' + step.number : (step.text ? 'Clicked ' + step.text : 'Clicked')
  },

  async double_click(step, check, ctx, target, driver) {
    const bref = step.browserRef || step.browser_ref || null
    if (bref && this.browser) {
      const att = await this.browserAttached()
      if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
      await this.browser.clickRef(bref, { button: 'left', count: 2, screenObsId: ctx.observationId || null })
      return `Browser DOM double-clicked "${String(step.browserName || step.text || bref).slice(0, 40)}"`
    }
    const p = await this.aimPoint(step)
    await this.withBorrow(target, () => driver.click({ ...p, button: 'left', count: 2 }))
    await this.guard.ownInput()
    return 'Double-clicked'
  },

  async right_click(step, check, ctx, target, driver) {
    const bref = step.browserRef || step.browser_ref || null
    if (bref && this.browser) {
      const att = await this.browserAttached()
      if (!att) throw Error('StaleObservation: the foreground browser page is no longer attached over CDP.')
      await this.browser.clickRef(bref, { button: 'right', count: 1, screenObsId: ctx.observationId || null })
      return `Browser DOM right-clicked "${String(step.browserName || step.text || bref).slice(0, 40)}"`
    }
    const p = await this.aimPoint(step)
    await this.withBorrow(target, () => driver.click({ ...p, button: 'right', count: 1 }))
    await this.guard.ownInput()
    return 'Right-clicked'
  },
}
