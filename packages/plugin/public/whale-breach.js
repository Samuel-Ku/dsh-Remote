/* dsh-remote whale breach — click-triggered mascot easter egg for the
 * Blue Fat Fish (fish) skin, mirroring DSH's PixelWhale discipline:
 * a blank click on empty-state space plays one breach cycle; that is all.
 *
 * No constant motion (DESIGN.md of the fish skin forbids perpetual
 * swaying), no timers, no dependencies: the module only listens for
 * clicks and animationend. All visuals live in
 * public/skins/blue-fish/skin.css under html[data-theme="fish"] and the
 * whole keyframe set is gated behind prefers-reduced-motion:
 * no-preference; the JS gate below mirrors it.
 *
 * Browser: window.DshWhaleBreach.init() (called from app.js boot).
 * Node tests: module.exports exposes the pure predicate + init.
 */
;(function (root) {
  'use strict'

  const THEME = 'fish'

  /* Clicks inside any of these never trigger the breach. */
  const CONTROL_SELECTOR = 'button,a,input,select,textarea,[role="button"],.composer'
  const CONTROL_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea'])

  /* Empty states on this branch: home without sessions (#home-empty,
   * unhidden by app.js while the list is empty) and an empty session
   * (.history-empty, present in the DOM only while history is empty). */
  const EMPTY_SELECTOR = '#home-empty:not(.hidden), .history-empty'

  /* Own silhouette paths (plump whale facing left, fluke on the right
   * in its own group so the tail can wag independently). */
  const WHALE_HTML =
    '<svg viewBox="0 0 128 72" fill="currentColor" aria-hidden="true">' +
    '<path class="whale-body" d="M14 42C8 34 12 24 24 18c14-7 36-8 52-3 10 3 18 8 24 7-1 6-4 10-9 12 4 1 8 0 11-2-2 6-8 11-16 14C66 52 36 54 22 48c-4-2-6-4-8-6Z"/>' +
    '<path class="whale-fin" d="M44 48c5 6 13 8 20 5-2 5-8 9-14 8-6-1-9-7-6-13Z"/>' +
    '<g class="whale-tail"><path d="M98 24l16-12c2 8 0 16-5 22l10 8c-8 4-17 2-22-4-2 3-5 5-8 5 0-7 3-13 9-19Z"/></g>' +
    '<circle class="whale-eye" cx="30" cy="30" r="2.4"/>' +
    '</svg>'

  function classesOf(descriptor) {
    if (!descriptor) return []
    if (Array.isArray(descriptor.classes)) return descriptor.classes
    if (descriptor.classList) return [...descriptor.classList]
    if (typeof descriptor.className === 'string') return descriptor.className.split(/\s+/).filter(Boolean)
    return []
  }

  /* descriptor: { tag?, className?/classes?/classList?, role? } — any node
   * on the path from the click target up to the root. */
  function isControlChain(chain) {
    if (!Array.isArray(chain)) return false
    return chain.some(descriptor => {
      if (!descriptor) return false
      const tag = String(descriptor.tag || descriptor.tagName || '').toLowerCase()
      return CONTROL_TAGS.has(tag)
        || descriptor.role === 'button'
        || classesOf(descriptor).includes('composer')
    })
  }

  /* True when some node on the click path IS an empty state itself:
   * #home-empty (visible) or .history-empty. A merely visible empty
   * state elsewhere on the page does not count (C1-18). */
  function isEmptyChain(chain) {
    if (!Array.isArray(chain)) return false
    return chain.some(descriptor => {
      if (!descriptor) return false
      const classes = classesOf(descriptor)
      if (classes.includes('history-empty')) return true
      const id = descriptor.id || null
      return id === 'home-empty' && !classes.includes('hidden')
    })
  }

  /* Pure trigger predicate. input: { theme, playing, reducedMotion,
   * hasEmptyState, hasSelection, chain, inEmptyState? } — true only for a
   * blank click on the empty area itself under the fish theme. The
   * adapter passes inEmptyState from target.closest(EMPTY_SELECTOR);
   * without it the predicate derives the same fact from the chain. */
  function isTriggerTarget(input) {
    if (!input || typeof input !== 'object') return false
    const chain = input.chain
    const inEmptyState = input.inEmptyState !== undefined ? !!input.inEmptyState : isEmptyChain(chain)
    return input.theme === THEME
      && (input.hasEmptyState === undefined || !!input.hasEmptyState)
      && inEmptyState
      && !input.playing
      && !input.reducedMotion
      && !input.hasSelection
      && Array.isArray(chain)
      && chain.length > 0
      && !isControlChain(chain)
  }

  function describeNode(node) {
    return {
      tag: String(node.tagName || '').toLowerCase(),
      id: node.id || (typeof node.getAttribute === 'function' ? node.getAttribute('id') : null) || null,
      classes: classesOf(node),
      role: typeof node.getAttribute === 'function' ? node.getAttribute('role') : null,
    }
  }

  function chainFor(target) {
    const chain = []
    let node = target
    while (node) {
      chain.push(describeNode(node))
      node = node.parentElement
    }
    return chain
  }

  let instance = null

  function init(options = {}) {
    if (instance) return instance
    const doc = options.document || root.document
    const win = options.window || root
    if (!doc || typeof doc.addEventListener !== 'function' || !doc.body || typeof doc.createElement !== 'function') return null

    let element = null
    let playing = false

    const ensureElement = () => {
      if (element) return element
      element = doc.createElement('div')
      element.className = 'whale-breach'
      element.setAttribute('aria-hidden', 'true')
      element.innerHTML = WHALE_HTML
      element.addEventListener('animationend', onAnimationDone)
      element.addEventListener('animationcancel', onAnimationDone)
      if (typeof doc.body.append === 'function') doc.body.append(element)
      else doc.body.appendChild(element)
      return element
    }

    const stop = () => {
      playing = false
      element?.classList.remove('playing')
    }

    function onAnimationDone(event) {
      /* The tail wag is infinite; only the breach cycle ends playback. */
      if (event?.animationName && event.animationName !== 'whale-breach') return
      stop()
    }

    const onClick = event => {
      const target = event?.target
      if (!target) return
      const theme = doc.documentElement?.getAttribute?.('data-theme')
        || doc.documentElement?.dataset?.theme
        || ''
      const selection = typeof win.getSelection === 'function' ? win.getSelection() : null
      /* A stale empty marker inside a hidden view must not count. */
      const isVisibleEmpty = el => !!el && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0)
      const hasEmptyState = typeof doc.querySelectorAll === 'function'
        ? [...doc.querySelectorAll(EMPTY_SELECTOR)].some(isVisibleEmpty)
        : isVisibleEmpty(typeof doc.querySelector === 'function' ? doc.querySelector(EMPTY_SELECTOR) : null)
      /* C1-18: the click itself must land inside the empty area, not just
       * somewhere on a page that happens to show an empty state. */
      const chain = chainFor(target)
      const closestEmpty = typeof target.closest === 'function' ? target.closest(EMPTY_SELECTOR) : null
      const inEmptyState = closestEmpty ? isVisibleEmpty(closestEmpty) : isEmptyChain(chain)
      const trigger = isTriggerTarget({
        theme,
        playing,
        reducedMotion: typeof win.matchMedia === 'function'
          ? !!(win.matchMedia('(prefers-reduced-motion: reduce)')?.matches)
          : false,
        hasEmptyState,
        inEmptyState,
        hasSelection: !!selection && selection.isCollapsed === false,
        chain,
      })
      if (!trigger) return
      ensureElement()
      playing = true
      element.classList.add('playing')
    }

    doc.addEventListener('click', onClick)

    instance = {
      isPlaying: () => playing,
      getElement: () => element,
      stop,
      destroy() {
        doc.removeEventListener('click', onClick)
        if (element) {
          element.removeEventListener?.('animationend', onAnimationDone)
          element.removeEventListener?.('animationcancel', onAnimationDone)
          element.remove?.()
          element = null
        }
        playing = false
        instance = null
      },
    }
    return instance
  }

  const api = {
    THEME,
    CONTROL_SELECTOR,
    EMPTY_SELECTOR,
    WHALE_HTML,
    isControlChain,
    isEmptyChain,
    isTriggerTarget,
    init,
  }
  root.DshWhaleBreach = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})(typeof window !== 'undefined' ? window : globalThis)
