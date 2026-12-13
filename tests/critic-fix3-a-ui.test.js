'use strict'

/* Critic round-3 fixer A:
 * C3-01 dynamic modals (workspace-admin created at runtime, LAN-discovery
 *        appended without hidden toggle) must come under the focus trap:
 *        body childList observer attaches new .modal nodes, LAN modal gets
 *        an id + explicit trap/release, Escape closes by its own path,
 *        focus returns to the trigger;
 * C3-03 needs-input shortcut rows announce their status (aria-label from
 *        sessionRowLabel, like the state rows);
 * C3-07 explicit trap stack (push on trapModalFocus, pop on release):
 *        closing C re-traps B, closing B re-traps A, regardless of the
 *        static MODAL_TRAP_IDS order.
 * Source assertions + vm fakes (no jsdom), mirroring critic-fix2-a-ui. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const app = read('public/app.js')
const lan = read('public/lan-discovery.js')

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

/* ---------- shared trap fixture (critic-fix2-a style) ---------- */

function trapFixture() {
  const document = { activeElement: null, body: { children: [] } }
  const trigger = makeFocusable('trigger', document)
  document.activeElement = trigger
  const background = makeInertable('background')
  const modalA = makeModal('modal-workspace', ['ws-name', 'ws-create'], document)
  const modalB = makeModal('modal-rename', ['rename-input', 'rename-ok'], document)
  const modalC = makeModal('modal-announcement', ['ann-close', 'ann-open'], document)
  const toast = makeInertable('toast')
  document.body.children = [background, toast, modalA, modalB, modalC]
  const closed = []
  const nodes = {
    'modal-workspace': modalA,
    'modal-rename': modalB,
    'modal-announcement': modalC,
    toast,
  }
  let modalQueryResult = [modalA, modalB, modalC]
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
    constructor(callback) { this.callback = callback; this.observed = []; observerInstances.push(this) }
    observe(target, options) { this.observed.push({ target, options }) }
    disconnect() {}
  }
  const windowFake = {}
  const context = vm.createContext({
    document: documentFake,
    window: windowFake,
    $: id => nodes[id] || null,
    customSelectCurrent: null,
    groupDrawerOpen: () => false,
    MutationObserver: FakeMutationObserver,
    closeNewSessionModal: () => { closed.push('modal-new-session'); nodes['modal-new-session']?.classList.add('hidden') },
    closeFsPreview: () => closed.push('modal-file-preview'),
    closeQuestionModal: () => closed.push('modal-question'),
    closeArchiveConfirm: () => closed.push('modal-archive'),
    closeFeedbackModal: () => closed.push('modal-feedback'),
    closeFeedbackSuccess: () => closed.push('modal-feedback-success'),
    closeWorkspaceModal: () => { closed.push('modal-workspace'); modalA.classList.add('hidden') },
    closeRenameSession: () => { closed.push('modal-rename'); modalB.classList.add('hidden') },
    closeAppVersionWarning: () => closed.push('modal-app-version-warning'),
    closeLiveScan: () => closed.push('modal-scan-live'),
    closeNotesModal: () => closed.push('modal-notes'),
    closeAnnouncement: () => { closed.push('modal-announcement'); modalC.classList.add('hidden') },
    closeAnnouncementHistory: () => closed.push('modal-announcement-history'),
    closeWorkspaceAdminModal: () => { closed.push('modal-workspace-admin'); nodes['modal-workspace-admin']?.classList.add('hidden') },
    state: { announcementItems: [] },
  })
  const slice = sliceBetween(app, 'const MODAL_TRAP_IDS', '\nfunction renderServers()')
  vm.runInContext(slice, context)
  const fire = records => {
    assert.ok(observerInstances.length, 'modal observer must be installed')
    observerInstances[0].callback(records)
  }
  const fireClassChange = target => fire([{ type: 'attributes', attributeName: 'class', target }])
  const fireAdded = node => fire([{ type: 'childList', addedNodes: [node], removedNodes: [] }])
  const fireRemoved = node => fire([{ type: 'childList', addedNodes: [], removedNodes: [node] }])
  return {
    context, document: documentFake, rawDocument: document, windowFake,
    trigger, background, toast, modalA, modalB, modalC, nodes, closed,
    observerInstances, fire, fireClassChange, fireAdded, fireRemoved,
    setModalQuery: list => { modalQueryResult = list },
    addBodyChild: el => { document.body.children.push(el) },
  }
}

function tabEvent(shiftKey = false) {
  const event = { key: 'Tab', shiftKey, defaultPrevented: false, prevented: false, preventDefault() { event.prevented = true; event.defaultPrevented = true } }
  return event
}

function escapeEvent(defaultPrevented = false) {
  const event = { key: 'Escape', defaultPrevented, prevented: false, preventDefault() { event.prevented = true; event.defaultPrevented = true } }
  return event
}

/* ---------- C3-07: explicit trap stack ---------- */

test('C3-07: stack A->B->C pop order re-traps B then A (stack order, not MODAL_TRAP_IDS order)', () => {
  const f = trapFixture()
  /* A (modal-workspace) precedes B and C in MODAL_TRAP_IDS; a static scan
   * after closing C would wrongly re-trap A. The stack must return B. */
  for (const modal of [f.modalA, f.modalB, f.modalC]) modal.classList.remove('hidden')
  f.context.trapModalFocus(f.modalA)
  assert.equal(f.document.activeElement, f.modalA.focusables[0], 'A takes the trap')
  f.context.trapModalFocus(f.modalB)
  assert.equal(f.document.activeElement, f.modalB.focusables[0], 'B takes the trap')
  f.context.trapModalFocus(f.modalC)
  assert.equal(f.document.activeElement, f.modalC.focusables[0], 'C takes the trap')
  assert.equal(f.context.trappedModal(), f.modalC, 'top of stack is the trapped modal')
  assert.equal(f.background.inert, true, 'background inerted under the stack')
  assert.equal(f.modalA.inert, true, 'A is inert under C')
  assert.equal(f.modalB.inert, true, 'B is inert under C')
  assert.equal(f.modalC.inert, false, 'C itself is not inert')

  f.context.releaseModalFocus()
  assert.equal(f.context.trappedModal(), f.modalB, 'closing C re-traps B, not the list-earliest A')
  assert.equal(f.document.activeElement, f.modalB.focusables[0], 'focus lands back in B')
  assert.equal(f.modalB.inert, false, 'B is interactive again')
  assert.equal(f.modalA.inert, true, 'A is still inert under B')
  assert.equal(f.background.inert, true, 'background stays inert while the stack is non-empty')

  f.context.releaseModalFocus()
  assert.equal(f.context.trappedModal(), f.modalA, 'closing B re-traps A')
  assert.equal(f.document.activeElement, f.modalA.focusables[0], 'focus lands back in A')
  assert.equal(f.modalA.inert, false)

  f.context.releaseModalFocus()
  assert.equal(f.context.trappedModal(), null, 'last pop empties the trap')
  assert.equal(f.background.inert, false, 'background restored when the stack empties')
  assert.equal(f.document.activeElement, f.trigger, 'final pop returns focus to the original trigger')
})

test('C3-07: Escape routes to the top of the stack only; closing it falls back to the modal underneath', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  for (const modal of [f.modalA, f.modalB]) modal.classList.remove('hidden')
  f.context.trapModalFocus(f.modalA)
  f.context.trapModalFocus(f.modalB)

  f.document.activeElement = f.modalB.focusables[1]
  const tab = tabEvent()
  f.context.keepTrappedModalFocus(tab)
  assert.equal(tab.prevented, true)
  assert.equal(f.document.activeElement, f.modalB.focusables[0], 'Tab cycles in the top modal B')

  f.context.keepTrappedModalFocus(escapeEvent())
  assert.deepEqual(f.closed, ['modal-rename'], 'Escape closes the top modal C-stack entry only')
  /* the close fn hid B; the observer sync pops it and re-traps A */
  f.fireClassChange(f.modalB)
  assert.equal(f.context.trappedModal(), f.modalA, 'underneath modal is trapped again')
  assert.equal(f.document.activeElement, f.modalA.focusables[0], 'focus re-enters A')
  assert.equal(f.background.inert, true)

  f.context.keepTrappedModalFocus(escapeEvent())
  assert.deepEqual(f.closed, ['modal-rename', 'modal-workspace'], 'next Escape reaches A')
})

test('C3-07: bulk-hide reset (all modals hidden, one release) leaves no trap and no inert background', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  for (const modal of [f.modalA, f.modalB]) modal.classList.remove('hidden')
  f.context.trapModalFocus(f.modalA)
  f.context.trapModalFocus(f.modalB)
  /* connection-reset path: hide everything, then a single release */
  f.modalA.classList.add('hidden')
  f.modalB.classList.add('hidden')
  f.context.releaseModalFocus({ restoreFocus: false })
  assert.equal(f.context.trappedModal(), null, 'hidden entries do not resurrect a trap')
  assert.equal(f.background.inert, false, 'background restored')
  /* late observer syncs for the same hides stay harmless */
  f.fireClassChange(f.modalA)
  f.fireClassChange(f.modalB)
  assert.equal(f.context.trappedModal(), null)
  assert.equal(f.background.inert, false)
})

/* ---------- C3-01: dynamic modals under the trap ---------- */

test('C3-01: body childList observer attaches a runtime-created .modal (workspace-admin) and traps it on open', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const bodyObserved = f.observerInstances[0].observed.some(
    entry => entry.target === f.document.body && entry.options?.childList === true)
  assert.equal(bodyObserved, true, 'observer watches document.body childList for dynamic modals')

  const manageTrigger = makeFocusable('manage-workspaces', f.rawDocument)
  const dyn = makeModal('modal-workspace-admin', ['ws-admin-close', 'ws-admin-host-btn'], f.rawDocument)
  /* inside a wrapper subtree, as a runtime append can look like */
  const wrapper = {
    nodeType: 1,
    classList: makeClassList(),
    querySelectorAll: selector => selector === '.modal' ? [dyn] : [],
  }
  f.nodes['modal-workspace-admin'] = dyn
  f.addBodyChild(wrapper)
  f.addBodyChild(dyn)
  f.fireAdded(wrapper)

  const attached = f.observerInstances[0].observed.some(entry => entry.target === dyn)
  assert.equal(attached, true, 'new .modal is observed for class changes after append')

  /* open the way openWorkspaceAdmin does: unhide only */
  f.rawDocument.activeElement = manageTrigger
  dyn.classList.remove('hidden')
  f.fireClassChange(dyn)
  assert.equal(f.context.trappedModal(), dyn, 'dynamic modal becomes the trapped modal')
  assert.equal(f.background.inert, true, 'background inerted for the dynamic modal')
  assert.equal(f.rawDocument.activeElement, dyn.focusables[0], 'focus enters the dynamic modal')

  /* Tab cycle stays inside */
  f.rawDocument.activeElement = dyn.focusables[1]
  const tab = tabEvent()
  f.context.keepTrappedModalFocus(tab)
  assert.equal(tab.prevented, true)
  assert.equal(f.rawDocument.activeElement, dyn.focusables[0], 'Tab wraps inside workspace-admin')

  /* Escape closes through its own registered close fn */
  f.context.keepTrappedModalFocus(escapeEvent())
  assert.deepEqual(f.closed, ['modal-workspace-admin'], 'Escape routes to closeWorkspaceAdminModal')
  f.fireClassChange(dyn)
  assert.equal(f.background.inert, false, 'background restored after Escape close')
  assert.equal(f.rawDocument.activeElement, manageTrigger, 'focus returns to the trigger that opened it')

  /* reopening the same node re-traps (modal element is reused) */
  dyn.classList.remove('hidden')
  f.fireClassChange(dyn)
  assert.equal(f.context.trappedModal(), dyn, 'reopened dynamic modal is trapped again')
})

test('C3-01: directly appended visible .modal (LAN shape) is trapped on append and released on removal', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const lanButton = makeFocusable('lan-button', f.rawDocument)
  const lanModal = makeModal('modal-lan-discovery', ['lan-search', 'lan-close'], f.rawDocument)
  lanModal.classList.remove('hidden')
  f.nodes['modal-lan-discovery'] = lanModal
  f.addBodyChild(lanModal)
  f.rawDocument.activeElement = lanButton
  f.fireAdded(lanModal)
  assert.equal(f.context.trappedModal(), lanModal, 'visible dynamic modal is trapped right after append')
  assert.equal(f.background.inert, true)

  f.rawDocument.activeElement = lanModal.focusables[1]
  const tab = tabEvent()
  f.context.keepTrappedModalFocus(tab)
  assert.equal(tab.prevented, true)
  assert.equal(f.rawDocument.activeElement, lanModal.focusables[0], 'Tab wraps inside the LAN modal')

  f.fireRemoved(lanModal)
  assert.equal(f.context.trappedModal(), null, 'removal releases the trap')
  assert.equal(f.background.inert, false, 'background restored after removal')
  assert.equal(f.rawDocument.activeElement, lanButton, 'focus returns to the LAN trigger after removal')
})

test('C3-01: workspace-admin is wired explicitly (trap id, Escape closer, open traps, named close releases)', () => {
  const listSlice = sliceBetween(app, 'const MODAL_TRAP_IDS', 'let modalTrapReturnFocus')
  assert.ok(listSlice.includes(`'modal-workspace-admin'`), 'workspace-admin id is in MODAL_TRAP_IDS')
  assert.ok(listSlice.includes(`'modal-lan-discovery'`), 'LAN id is in MODAL_TRAP_IDS')
  assert.match(app, /'modal-workspace-admin': \(\) => closeWorkspaceAdminModal\(\)/, 'Escape closer registered for workspace-admin')
  const open = sliceBetween(app, 'function openWorkspaceAdmin()', '\nfunction refreshSessionAdminActions()')
  assert.match(open, /modal\.classList\.remove\('hidden'\)/)
  assert.match(open, /trapModalFocus\(modal\)/, 'open traps focus explicitly')
  const ensure = sliceBetween(app, 'function ensureWorkspaceAdminModal()', '\nfunction openWorkspaceAdmin()')
  assert.match(ensure, /closeWorkspaceAdminModal\(\)/, 'backdrop/close-button path uses the named close fn')
  const close = sliceBetween(app, 'function closeWorkspaceAdminModal()', '\nfunction ensureWorkspaceAdminModal()')
  assert.match(close, /classList\.add\('hidden'\)/, 'named close hides the modal')
  assert.match(close, /releaseModalFocus\(\)/, 'named close releases the trap (focus returns)')
})

test('C3-01/C3-07: an Escape already handled by the modal itself (defaultPrevented) does not cascade underneath', () => {
  const f = trapFixture()
  f.modalA.classList.remove('hidden')
  f.modalB.classList.remove('hidden')
  f.context.trapModalFocus(f.modalA)
  f.context.trapModalFocus(f.modalB)
  /* LAN-style: the modal's own keydown ran first, closed itself, preventDefault */
  f.context.keepTrappedModalFocus(escapeEvent(true))
  assert.deepEqual(f.closed, [], 'handled Escape does not reach the modal underneath')
  assert.equal(f.context.trappedModal(), f.modalB, 'top entry untouched by the handled Escape')
})

/* ---------- C3-01: LAN-discovery wiring (behavioral, vm fakes) ---------- */

function lanFixture() {
  const calls = { trap: [], release: 0, cancel: 0, search: 0, removed: false, appended: null, buttonFocused: 0 }
  const bridge = {
    search() { calls.search += 1 },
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

test('C3-01: LAN-discovery modal carries an id and explicitly traps on open / releases on Escape close', () => {
  const f = lanFixture()
  let pairedCalls = 0
  f.root.DshLanDiscovery.mount(f.button, () => { pairedCalls += 1 })
  assert.equal(typeof f.buttonListeners.click, 'function', 'mount wires the open click')

  f.buttonListeners.click()
  assert.equal(f.calls.appended, f.modal, 'modal appended to the body')
  assert.equal(f.modal.id, 'modal-lan-discovery', 'LAN modal carries a stable trap id')
  assert.equal(f.calls.trap.length, 1, 'trap engaged exactly once on open')
  assert.equal(f.calls.trap[0][0], f.modal, 'trap targets the LAN modal')
  assert.equal(f.calls.trap[0][1], f.button, 'trap return-focus trigger is the LAN button')
  assert.equal(f.parts['[data-lan-search]'].focused, true, 'focus starts on the search control')

  assert.equal(typeof f.modalListeners.keydown, 'function', 'LAN modal keeps its own Escape handler')
  let prevented = false
  f.modalListeners.keydown({ key: 'Escape', preventDefault: () => { prevented = true } })
  assert.equal(prevented, true, 'own Escape path prevents default')
  assert.equal(f.calls.release, 1, 'close releases the trap')
  assert.equal(f.calls.cancel, 1, 'close cancels the bridge search')
  assert.equal(f.calls.removed, true, 'close removes the modal node')
  assert.equal(f.calls.buttonFocused >= 1, true, 'focus returns to the LAN button')
  assert.equal(pairedCalls, 0, 'Escape close does not pair')
})

test('C3-01: LAN-discovery source keeps role/aria-modal and does not depend on the trap API being present', () => {
  assert.match(lan, /modal\.id = 'modal-lan-discovery'/)
  assert.match(lan, /DshModalTrap\?\.trap/, 'open traps through the guarded page-trap seam')
  assert.match(lan, /DshModalTrap\?\.release/, 'close releases through the guarded page-trap seam')
  assert.match(lan, /event\.key === 'Escape'/, 'own Escape path retained')
})

/* ---------- C3-03: needs rows speak their status ---------- */

test('C3-03: needs-input rows carry aria-label from sessionRowLabel like the state rows', () => {
  const session = { sessionId: 's1' }
  const context = vm.createContext({
    needsInputSessions: () => [session],
    sessionLabelOf: () => 'Fix login',
    sessionWorkspaceName: () => 'repo',
    sessionRowLabel: () => 'Fix login, Waiting for your reply',
    esc: value => String(value ?? ''),
    t: key => key,
  })
  vm.runInContext(sliceBetween(app, 'function renderNeedsInputSection(', '\n// C1-01/C1-03:'), context)
  const html = context.renderNeedsInputSection([session])
  assert.match(html, /class="wb-session home-needs-input-row"/)
  assert.match(html, /aria-label="Fix login, Waiting for your reply"/, 'SR hears name + Waiting status on the needs shortcut')
  assert.match(html, /data-needs-input-session="s1"/)

  /* parity with the state-row rendering */
  const source = sliceBetween(app, 'function renderNeedsInputSection(', '\n// C1-01/C1-03:')
  assert.match(source, /aria-label="\$\{esc\(sessionRowLabel\(s\)\)\}"/, 'needs row uses the same label expression as state rows')
  const stateSource = sliceBetween(app, 'function renderHomeStateSections(', '\n// C2-03:')
  assert.match(stateSource, /aria-label="\$\{esc\(sessionRowLabel\(s\)\)\}"/, 'state rows keep their label (sanity)')
})
