// BrowserCDP click methods: ref geometry, viewport and mouse event dispatch.
import { REF_RE } from './cdp-core.js'

export const cdpClickMethods = {
  async _refRect(ref) {
    if (!REF_RE.test(ref)) throw Error('StaleObservation: invalid browser ref')
    const expr = `(() => {
      const el = document.querySelector('[data-dsh-ref="${ref}"]');
      if (!el || !el.isConnected) return { missing: true };
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { disabled: true };
      let r = el.getBoundingClientRect();
      // Scroll whenever any part is outside the viewport (not only when fully
      // off-screen): a half-visible target's centre can sit behind a sticky
      // header or outside the page, so clicking the clamped edge point misses.
      if (r.width < 2 || r.height < 2 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) {
        try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) {}
        r = el.getBoundingClientRect();
      }
      const vx0 = Math.max(0, r.left), vy0 = Math.max(0, r.top);
      const vx1 = Math.min(innerWidth, r.right), vy1 = Math.min(innerHeight, r.bottom);
      const inView = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && vx1 > vx0 && vy1 > vy0;
      // Aim at the centre of the element's visible intersection: for an element
      // larger than the viewport this is guaranteed clickable, unlike its raw
      // geometric centre, which may lie off-screen.
      return { x: (vx0 + vx1) / 2, y: (vy0 + vy1) / 2, w: r.width, h: r.height, inView };
    })()`
    const r = await this.rawEvaluate(expr)
    if (!r || r.missing) throw Error(`StaleObservation: browser ref "${ref}" no longer exists in the page (the UI changed).`)
    if (r.disabled) throw Error(`Browser ref "${ref}" is disabled.`)
    if (!(r.w >= 2 && r.h >= 2) || !r.inView) {
      throw Error(`StaleObservation: browser ref "${ref}" is not visible in the viewport.`)
    }
    const vp = await this._viewport()
    const x = Math.max(1, Math.min(vp.width - 1, r.x))
    const y = Math.max(1, Math.min(vp.height - 1, r.y))
    return { x, y }
  },

  async _viewport() {
    const vp = await this.rawEvaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 })')
    return { width: Number(vp?.width) || 1280, height: Number(vp?.height) || 720, dpr: Number(vp?.dpr) || 1 }
  },

  async clickRef(ref, { button = 'left', count = 1, screenObsId = null } = {}) {
    this.resolveRef(ref, { screenObsId })
    const { x, y } = await this._refRect(ref)
    const bt = button === 'right' ? 'right' : button === 'middle' ? 'middle' : 'left'
    const buttons = bt === 'right' ? 2 : bt === 'middle' ? 4 : 1
    const clickCount = Math.max(1, Math.min(3, Number(count) || 1))
    const markAmbiguous = (e) => {
      const err = e instanceof Error ? e : Error(String(e))
      err.ambiguousInput = true
      return err
    }
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    for (let i = 1; i <= clickCount; i++) {
      try {
        await this.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: bt, buttons, clickCount: i })
        await this.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: bt, buttons: 0, clickCount: i })
      } catch (e) {
        // mousePressed may already have reached the page (or a prior click in
        // this double/triple sequence completed) before the timeout/disconnect.
        // Callers must inspect the screen instead of blindly clicking again.
        throw markAmbiguous(e)
      }
    }
    return { x, y }
  },

  async clickByText(text, { button = 'left', count = 1, role = '', screenObsId = null } = {}) {
    const item = this.findRefByText(text, { role })
    if (!item) return null
    await this.clickRef(item.ref, { button, count, screenObsId })
    return item
  },
}
