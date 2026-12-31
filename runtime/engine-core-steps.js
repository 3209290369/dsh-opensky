// Step-shape predicates and static helpers for foreground-dependent actions and send-like labels.
export const engineStepPredicates = {
  isMutating(step) {
    return !!step && !['wait', 'waitFor', 'ocr', 'zoom', 'zoomTo', 'get_state', 'label', 'box', 'line', 'move', 'copy_region', 'record', 'list_windows'].includes(step.action)
  },

  // A coordinate/token pointer action that relies on the screenshot from the
  // start of the batch. Used to stop blind combo clicks after a UI transition.
  isSpatialPointer(step) {
    if (!step) return false
    if (!['click', 'double_click', 'right_click', 'drag', 'scroll', 'move'].includes(step.action)) return false
    if (step.action === 'scroll' && step.x == null && step.y == null) return false
    if (step.item && step.action === 'click') return false // exact control object re-resolved from an observation
    return step.x != null || step.y != null || step.id != null || step.token != null || step.browserRef != null || step.browser_ref != null || !!step.item
  },

  isTransitionTrigger(step) {
    return !!step && ['click', 'double_click', 'right_click', 'press', 'open'].includes(step.action)
  },

  hasLaterSpatial(steps, index) {
    for (let j = index + 1; j < steps.length; j++) {
      if (this.isSpatialPointer(steps[j])) return true
    }
    return false
  }
}

export const engineStaticMethods = {
  // Steps whose physical/keyboard effect depends on the foreground window.
  // A step can pin its target with step.window = {hwnd?, pid?, title?}; before
  // acting we verify that window still exists, is visible and is foreground.
  windowActions() {
    return ['click', 'double_click', 'right_click', 'drag', 'move', 'scroll', 'press', 'type', 'setValue', 'copy_region']
  },

  // A click on a real "send message" button right after typing in the same batch
  // is almost always just "send the message"; Enter does the same thing faster
  // without pixel aiming. Broader labels such as 发布/分享/提交/搜索 or Reply can
  // live next to multiline editors where Enter inserts a newline (or does
  // nothing) instead of clicking the button, so those keep their pointer click.
  isSendLike(label) {
    const cleaned = String(label ?? '')
      .replace(/[\s\u00a0]+/g, '')
      .replace(/[（(][^）)]*[)）]/g, '')
      .toLowerCase()
    return /^(发送|發送|发送消息|發送訊息|send|sendmessage|sendnow)$/.test(cleaned)
  }
}
