'use strict'

/* Critic round-5 fixer:
 * C5-01 switch hit-area strip is stolen by the later delete button:
 *       the switch ::before needs z-index:1 (critic-recommended) AND the
 *       exclusive (actually reachable) widths of speed/switch/delete in
 *       the group head must each stay >= 44px - with a 6px gap and the
 *       switch winning both contested strips the neighbours would drop
 *       to 39px exclusive, so the head gap must cover both extensions
 *       (speed 6 + switch 5 = switch 5 + delete 6 = 11px);
 * C5-02 LAN-discovery modal has no entry in MODAL_ESCAPE_CLOSERS: after a
 *       backdrop click drops focus to <body>, document-level Escape finds
 *       the trapped LAN modal but no closer, so it is a no-op. The closer
 *       delegates through the existing [data-lan-close] button seam (LAN
 *       exposes no public close API - only mount(); close() is private to
 *       the mount closure and the button click runs its full cleanup).
 *       A backdrop click also closes LAN, mirroring the other modals.
 * Source/CSS + vm fakes (no jsdom), mirroring critic-fix4-ui. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const app = read('public/app.js')
const lan = read('public/lan-discovery.js')
const workflowCss = read('public/workflow.css')
const stylesCss = read('public/styles.css')

function cssRules(source) {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1].trim(), body: match[2] }))
}

/* ---------- C5-01: switch right strip vs delete hit area ---------- */

test('C5-01: switch ::before carries z-index:1 so its right strip wins over the later delete ::before', () => {
  const rules = cssRules(workflowCss)

  /* the switch itself is already position:relative (C4-04) - the
   * positioned pseudo-element can stack by z-index within the head */
  const boxRule = rules.find(rule =>
    rule.selector.includes(':is(.srv-group-head,.ds-srv-head) :is(.switch.small,.ds-switch)')
    && !rule.selector.includes('::before') && !rule.selector.includes('.slider'))
  assert.ok(boxRule, 'switch group-head box rule exists')
  assert.match(boxRule.body, /position\s*:\s*relative/, 'switch is position:relative')
  assert.match(boxRule.body, /width\s*:\s*34px/, 'visual width stays 34px')
  assert.match(boxRule.body, /height\s*:\s*20px/, 'visual height stays 20px')

  const beforeRule = rules.find(rule =>
    rule.selector.includes(':is(.switch.small,.ds-switch)::before')
    && !rule.selector.includes('.slider'))
  assert.ok(beforeRule, 'switch ::before hit-area extension exists')
  const zIndex = /z-index\s*:\s*(-?\d+)/.exec(beforeRule.body)?.[1]
  assert.ok(zIndex !== undefined, 'switch ::before declares a z-index')
  assert.ok(Number(zIndex) >= 1,
    `switch ::before z-index ${zIndex} lifts it above the z-auto delete/speed ::before extensions`)
})

test('C5-01: speed/switch/delete each keep >=44px of exclusive hit width in the group head', () => {
  const rules = cssRules(workflowCss)

  /* neighbour extension: speed/delete (::before inset:-6px on a 32px box) */
  const neighbourRule = rules.find(rule =>
    rule.selector.includes(':is(.srv-group-speed,.srv-group-del,.ds-mini)::before'))
  assert.ok(neighbourRule, 'speed/delete ::before extension exists')
  const neighbourInset = Number(/inset\s*:\s*-([\d.]+)px/.exec(neighbourRule.body)[1])
  assert.equal(neighbourInset, 6, 'speed/delete extend 6px per side')

  const switchRule = rules.find(rule =>
    rule.selector.includes(':is(.switch.small,.ds-switch)::before')
    && !rule.selector.includes('.slider'))
  assert.ok(switchRule, 'switch ::before extension exists')
  const switchInline = Number(/inset-inline\s*:\s*-([\d.]+)px/.exec(switchRule.body)[1])
  assert.equal(switchInline, 5, 'switch extends 5px inline per side')

  /* effective head gap: a workflow.css override for the head itself wins
   * over the base 6px gap in styles.css (.srv-group-head) */
  assert.match(stylesCss, /\.srv-group-head \{[^}]*gap\s*:\s*6px/, 'base head gap is 6px in styles.css')
  const gapRule = rules.find(rule =>
    /srv-group-head/.test(rule.selector) && /ds-srv-head/.test(rule.selector)
    && !rule.selector.includes('::before') && !/:(is\(|srv-group-speed|switch|ds-mini|slider)/.test(rule.selector.replace(/:is\(\.srv-group-head,\.ds-srv-head\)/, ''))
    && /gap\s*:/.test(rule.body))
  const gap = gapRule ? Number(/gap\s*:\s*([\d.]+)px/.exec(gapRule.body)[1]) : 6

  /* Interval model of the head row (DOM order speed -> switch -> delete):
   * speed box 32, gap G, switch box 34, gap G, delete box 32.
   * Extensions: speed +/-6, switch +/-5, delete +/-6.
   * The switch ::before has z-index:1 (asserted above) and is later than
   * speed in the DOM, so it wins BOTH contested strips; the neighbours
   * keep only the part of their extension outside the switch strip.
   *   speed exclusive  = 32 + 6 (left)  + max(0, G - 5) (right, up to switch strip)
   *   switch exclusive = 34 + 5 + 5     (wins both sides -> full 44)
   *   delete exclusive = 32 + max(0, G - 5) (left, up to switch strip) + 6 (right)
   * With G = 6 the neighbours drop to 39px: the tap that should land on
   * delete's left strip (or speed's right strip) lands on the switch,
   * and symmetrically the switch strip was stolen by delete before. */
  const speedExclusive = 32 + neighbourInset + Math.max(0, gap - switchInline)
  const switchExclusive = 34 + 2 * switchInline
  const deleteExclusive = 32 + Math.max(0, gap - switchInline) + neighbourInset
  assert.ok(switchExclusive >= 44, `switch exclusive hit width ${switchExclusive}px >= 44`)
  assert.ok(speedExclusive >= 44,
    `speed exclusive hit width ${speedExclusive}px >= 44 (gap ${gap}px must cover switch 5 + neighbour 6)`)
  assert.ok(deleteExclusive >= 44,
    `delete exclusive hit width ${deleteExclusive}px >= 44 (gap ${gap}px must cover switch 5 + neighbour 6)`)
})

/* ---------- shared vm fakes (mirroring critic-fix4-ui) ---------- */

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `marker missing: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `end marker missing: ${endMarker}`)
  return source.slice(start, end)
}

function makeClassList(initial = []) {
  const classes = new Set(initial)
  return {
    add: (...names) => names.forEach(name => classes.add(name)),
    remove: (...names) => names.forEach(name => classes.delete(name)),
    contains: name => classes.has(name),
    toggle: (name, force) => { if (force === undefined ? !classes.has(name) : force) classes.add(name); else classes.delete(name); return classes.has(name) },
    _set: classes,
  }
}

function makeFocusable(name, doc) {
  return {
    name,
    disabled: false,
    getClientRects: () => [{}],
    focus() { doc.activeElement = this },
  }
}

function makeInertable(id = '') {
  return {
    id,
    inert: false,
    attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    getAttribute(key) { return this.attrs[key] ?? null },
    removeAttribute(key) { delete this.attrs[key] },
  }
}

function makeModal(id, focusableNames, doc) {
  const focusables = focusableNames.map(name => makeFocusable(`${id}:${name}`, doc))
  return {
    ...makeInertable(id),
    nodeType: 1,
    classList: makeClassList(['modal', 'hidden']),
    focusables,
    querySelectorAll: selector => selector === '.modal' ? [] : focusables,
    contains: el => focusables.includes(el),
    getClientRects: () => [{}],
    focus() { doc.activeElement = this },
  }
}

function trapFixture() {
  const document = { activeElement: null, body: { children: [] } }
  const trigger = makeFocusable('trigger', document)
  document.activeElement = trigger
  const background = makeInertable('background')
  document.body.children = [background, trigger]
  const nodes = { background, trigger }
  let modalQueryResult = []
  const documentFake = {
    body: document.body,
    querySelectorAll: selector => selector === '.modal' ? modalQueryResult : [],
  }
  Object.defineProperty(documentFake, 'activeElement', {
    get: () => document.activeElement,
    set: value => { document.activeElement = value },
  })
  const observerInstances = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.observed = []; this.unobserved = []; observerInstances.push(this) }
    observe(target, options) { this.observed.push({ target, options }) }
    unobserve(target) { this.unobserved.push(target) }
    disconnect() {}
  }
  const windowFake = {}
  const closed = []
  const context = vm.createContext({
    document: documentFake,
    window: windowFake,
    $: id => nodes[id] || null,
    customSelectCurrent: null,
    groupDrawerOpen: () => false,
    MutationObserver: FakeMutationObserver,
    closeNewSessionModal: () => closed.push('modal-new-session'),
    closeFsPreview: () => closed.push('modal-file-preview'),
    closeQuestionModal: () => closed.push('modal-question'),
    closeArchiveConfirm: () => closed.push('modal-archive'),
    closeFeedbackModal: () => closed.push('modal-feedback'),
    closeFeedbackSuccess: () => closed.push('modal-feedback-success'),
    closeWorkspaceModal: () => closed.push('modal-workspace'),
    closeRenameSession: () => closed.push('modal-rename'),
    closeAppVersionWarning: () => closed.push('modal-app-version-warning'),
    closeLiveScan: () => closed.push('modal-scan-live'),
    closeNotesModal: () => closed.push('modal-notes'),
    closeAnnouncement: () => closed.push('modal-announcement'),
    closeAnnouncementHistory: () => closed.push('modal-announcement-history'),
    closeWorkspaceAdminModal: () => closed.push('modal-workspace-admin'),
    state: { announcementItems: [] },
  })
  const slice = sliceBetween(app, 'const MODAL_TRAP_IDS', '\nfunction renderServers()')
  vm.runInContext(slice, context)
  const addModal = (id, focusableNames) => {
    const modal = makeModal(id, focusableNames, document)
    nodes[id] = modal
    document.body.children.push(modal)
    modalQueryResult = [...modalQueryResult, modal]
    return modal
  }
  return {
    context, document: documentFake, rawDocument: document, windowFake,
    trigger, background, nodes, closed, observerInstances, addModal,
  }
}

function escapeEvent(defaultPrevented = false) {
  const event = { key: 'Escape', defaultPrevented, prevented: false, preventDefault() { event.prevented = true; event.defaultPrevented = true } }
  return event
}

/* ---------- C5-02: LAN Escape closer via the [data-lan-close] seam ---------- */

test('C5-02 wiring: MODAL_ESCAPE_CLOSERS registers modal-lan-discovery delegating to the LAN close button', () => {
  assert.match(app, /'modal-lan-discovery'\s*:/, 'LAN id has an Escape closer entry')
  const entry = /'modal-lan-discovery'\s*:\s*[^\n]+/.exec(app)?.[0] || ''
  assert.match(entry, /\[data-lan-close\]/, 'closer delegates through the existing [data-lan-close] button seam')
  assert.match(entry, /click/, 'closer activates the LAN close button (full LAN cleanup: cancel, identity release, remove)')
})

test('C5-02: Escape with focus outside the trapped LAN modal (backdrop click dropped it to body) closes LAN', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const lanModal = f.addModal('modal-lan-discovery', ['lan-search', 'lan-close'])
  const closeBtn = {
    clicks: 0,
    /* stands in for the listener LAN registers on [data-lan-close]:
     * its close() releases the trap entry by identity (C4-02 seam) */
    click() { this.clicks += 1; f.context.releaseModalFocus(lanModal) },
  }
  lanModal.querySelector = selector => selector === '[data-lan-close]' ? closeBtn : null
  lanModal.classList.remove('hidden')
  f.context.trapModalFocus(lanModal)
  assert.equal(f.context.trappedModal(), lanModal, 'LAN is the trapped modal')

  /* backdrop click: focus falls out of the modal onto <body>, so LAN's
   * own modal-level keydown handler never sees the next Escape */
  f.rawDocument.activeElement = null
  const event = escapeEvent()
  f.context.keepTrappedModalFocus(event)
  assert.equal(event.prevented, true, 'document Escape handler intercepts the key')
  assert.equal(closeBtn.clicks, 1, 'closer clicks [data-lan-close] exactly once')
  assert.equal(f.context.trappedModal(), null, 'LAN trap released by its own close path')
  assert.equal(f.background.inert, false, 'background restored after LAN Escape close')
})

test('C5-02: a LAN Escape already handled inside the modal (defaultPrevented) does not cascade underneath', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const underneath = f.addModal('modal-workspace', ['ws-name'])
  const lanModal = f.addModal('modal-lan-discovery', ['lan-search', 'lan-close'])
  const closeBtn = { clicks: 0, click() { this.clicks += 1 } }
  lanModal.querySelector = selector => selector === '[data-lan-close]' ? closeBtn : null
  underneath.classList.remove('hidden')
  lanModal.classList.remove('hidden')
  f.context.trapModalFocus(underneath)
  f.context.trapModalFocus(lanModal)

  /* focus inside LAN: LAN's own keydown ran first, preventDefaulted and
   * closed; the document handler must stand down completely */
  f.context.keepTrappedModalFocus(escapeEvent(true))
  assert.equal(closeBtn.clicks, 0, 'handled Escape does not re-click the LAN close button')
  assert.deepEqual(f.closed, [], 'handled Escape does not cascade into the modal underneath')
  assert.equal(f.context.trappedModal(), lanModal, 'top entry untouched by the handled Escape')
})

/* ---------- C5-02: LAN backdrop click (own seam, mirroring other modals) ---------- */

function lanFixture() {
  const calls = { trap: [], release: 0, cancel: 0, removed: false, appended: null, buttonFocused: 0 }
  const bridge = {
    search() {},
    cancel() { calls.cancel += 1 },
    getState: () => JSON.stringify({ phase: 'searching', hosts: [] }),
    pair: () => true,
    takePairResult: () => '{}',
  }
  const modalListeners = {}
  const makeLanElement = name => ({
    name,
    textContent: '',
    disabled: false,
    value: '',
    classList: makeClassList(),
    listeners: {},
    focus() { this.focused = true },
    addEventListener(type, fn) { this.listeners[type] = fn },
    replaceChildren() { this.children = [] },
    children: [],
  })
  const parts = {}
  for (const sel of ['[data-lan-status]', '[data-lan-pair]', '[data-lan-list]', '[data-lan-selected]', '[data-lan-code]', '[data-lan-search]', '[data-lan-connect]', '[data-lan-close]', '[data-lan-title]', '[data-lan-label]']) {
    parts[sel] = makeLanElement(sel)
  }
  const modal = {
    id: '',
    className: '',
    innerHTML: '',
    attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    querySelector: selector => parts[selector] || null,
    addEventListener(type, fn) { modalListeners[type] = fn },
    remove() { calls.removed = true },
  }
  const buttonListeners = {}
  const button = {
    classList: makeClassList(['hidden']),
    addEventListener(type, fn) { buttonListeners[type] = fn },
    focus() { calls.buttonFocused += 1 },
  }
  const documentFake = {
    createElement: () => modal,
    body: { append(el) { calls.appended = el } },
    addEventListener() {},
    hidden: false,
  }
  const root = {
    NativeLan: bridge,
    I18N: { lang: 'en' },
    document: documentFake,
    DshModalTrap: {
      trap: (el, trigger) => calls.trap.push([el, trigger]),
      release: () => { calls.release += 1 },
    },
  }
  const context = vm.createContext({
    window: root,
    document: documentFake,
    setTimeout: () => 1,
    clearTimeout: () => {},
  })
  vm.runInContext(lan, context)
  return { root, button, buttonListeners, modal, modalListeners, parts, calls }
}

test('C5-02: LAN backdrop click closes LAN through its own close path; clicks inside the card do not', () => {
  const f = lanFixture()
  f.root.DshLanDiscovery.mount(f.button, () => {})
  f.buttonListeners.click()
  assert.equal(f.calls.appended, f.modal, 'LAN modal opened')

  /* clicks inside the card must not close */
  assert.equal(typeof f.modalListeners.click, 'function', 'LAN modal has a click handler')
  f.modalListeners.click({ target: f.parts['[data-lan-search]'] })
  assert.equal(f.calls.removed, false, 'click inside the card does not close LAN')
  assert.equal(f.calls.cancel, 0, 'bridge untouched by an inside click')

  /* backdrop click (target is the .modal backdrop element itself, as in
   * the other modals' backdrop handlers) closes through LAN close() */
  f.modalListeners.click({ target: f.modal })
  assert.equal(f.calls.release, 1, 'backdrop close releases the trap by identity')
  assert.equal(f.calls.cancel, 1, 'backdrop close cancels the bridge search')
  assert.equal(f.calls.removed, true, 'backdrop close removes the LAN modal node')
})

test('C5-02 wiring: LAN keeps its own inside-focus Escape handler alongside the backdrop handler', () => {
  assert.match(lan, /modal\.addEventListener\('keydown'[^)]*Escape/, 'own Escape handler retained')
  assert.match(lan, /event\.target === modal/, 'backdrop handler closes only when the backdrop itself is the target')
})
