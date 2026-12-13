'use strict'

/* Critic round-4 fixer:
 * C4-01 persistLiveSessionDiffstat must not attribute the CURRENT session's
 *        live totals to a background session on its turn/end;
 * C4-02 releaseModalFocus by identity (releaseModalFocus(modal) removes
 *        exactly that stack entry wherever it sits; blind pop stays only as
 *        the no-argument fallback): identity reset must leave an open
 *        file-preview trapped, and closing a buried LAN dialog must not
 *        pop the modal on top of it;
 * C4-03 removed dynamic modals are unobserved (no detached node leak);
 * C4-04 switch.small in the server-group head reaches a 44px hit area via
 *        ::before without changing the slider visual.
 * Source assertions + vm fakes (no jsdom), mirroring critic-fix3-a-ui. */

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

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `marker missing: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `end marker missing: ${endMarker}`)
  return source.slice(start, end)
}

/* ---------- shared fakes ---------- */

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
  const fire = records => {
    assert.ok(observerInstances.length, 'modal observer must be installed')
    observerInstances[0].callback(records)
  }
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
    fire,
    fireClassChange: target => fire([{ type: 'attributes', attributeName: 'class', target }]),
    fireAdded: node => fire([{ type: 'childList', addedNodes: [node], removedNodes: [] }]),
    fireRemoved: node => fire([{ type: 'childList', addedNodes: [], removedNodes: [node] }]),
  }
}

function tabEvent(shiftKey = false) {
  const event = { key: 'Tab', shiftKey, defaultPrevented: false, prevented: false, preventDefault() { event.prevented = true; event.defaultPrevented = true } }
  return event
}

/* ---------- C4-01: live diffstat persist guard ---------- */

function diffstatContext() {
  const store = new Map()
  const localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
  }
  const context = vm.createContext({
    localStorage,
    state: { current: 'sess-cur' },
    turnDiffController: { isEnabled: () => true, view: () => ({ turns: [{ id: 't1' }] }) },
    window: { DshTurnDiff: { sessionDiffstat: () => ({ added: 4, deleted: 2 }) } },
  })
  const lsStart = app.indexOf('const LS = {')
  const lsEnd = app.indexOf('\n}\n', lsStart)
  assert.ok(lsStart !== -1 && lsEnd !== -1, 'LS storage helper exists in app.js')
  vm.runInContext(
    `${app.slice(lsStart, lsEnd + 3)}\n` +
    `${sliceBetween(app, 'function readPersistedDiffstats()', '\n// C1-01/C1-03:')}\n` +
    'this.persistLiveSessionDiffstat = persistLiveSessionDiffstat;' +
    ' this.persistedSessionDiffstat = persistedSessionDiffstat;' +
    ' this.readPersistedDiffstats = readPersistedDiffstats',
    context)
  return { context, store }
}

test('C4-01: turn/end of a background session does not persist the current session totals under its id', () => {
  const { context, store } = diffstatContext()
  /* background turn/end while the user watches sess-cur with a diff > 0 */
  assert.equal(context.persistLiveSessionDiffstat('sess-bg'), false, 'background persist is a no-op')
  assert.equal(context.persistedSessionDiffstat('sess-bg'), null, 'background session gains no persisted diffstat')
  assert.deepEqual(Object.keys(context.readPersistedDiffstats()), [], 'persisted map stays empty after the background turn/end')
  assert.equal(store.size, 0, 'nothing was written to localStorage')

  /* the current session still persists its own totals */
  assert.equal(context.persistLiveSessionDiffstat('sess-cur'), true, 'current session persists')
  const map = JSON.parse(JSON.stringify(context.readPersistedDiffstats()))
  assert.deepEqual(Object.keys(map), ['sess-cur'], 'map holds only the current session')
  assert.deepEqual(map['sess-cur'], { added: 4, deleted: 2 }, 'current totals recorded under the current id')
})

test('C4-01 wiring: persistLiveSessionDiffstat guards on state.current before reading the live view', () => {
  const start = app.indexOf('function persistLiveSessionDiffstat(')
  assert.notEqual(start, -1, 'persistLiveSessionDiffstat exists')
  const fn = app.slice(start, app.indexOf('\n}', start) + 2)
  assert.match(fn, /sessionId !== state\.current/, 'guard compares the session id with state.current')
  assert.ok(
    fn.indexOf('state.current') < fn.indexOf('sessionDiffstat'),
    'guard runs before the live totals are read for persistence')
})

/* ---------- C4-02: release by identity ---------- */

test('C4-02: identity reset hides listed modals but leaves an open file-preview trapped (Tab cycles)', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const question = f.addModal('modal-question', ['q-input', 'q-ok'])
  const preview = f.addModal('modal-file-preview', ['fp-close', 'fp-open'])
  question.classList.remove('hidden')
  preview.classList.remove('hidden')
  f.context.trapModalFocus(question)
  f.context.trapModalFocus(preview)
  assert.equal(f.context.trappedModal(), preview, 'file-preview is the top trap before reset')

  /* identity reset (token/server change): the setter hides its named list
   * (modal-question is on it, modal-file-preview is not). No blind release
   * may fire; the observer drains the hidden modal itself. */
  question.classList.add('hidden')
  f.fireClassChange(question)
  assert.equal(f.context.trappedModal(), preview, 'file-preview stays trapped after reset hides the question modal')
  assert.equal(f.background.inert, true, 'background stays inert under the surviving preview trap')
  assert.equal(preview.inert, false, 'preview itself is not inert')

  f.rawDocument.activeElement = preview.focusables[1]
  const tab = tabEvent()
  f.context.keepTrappedModalFocus(tab)
  assert.equal(tab.prevented, true, 'Tab is intercepted by the surviving trap')
  assert.equal(f.rawDocument.activeElement, preview.focusables[0], 'Tab cycles inside the file-preview')
})

test('C4-02 wiring: the identity setter reset path no longer blind-releases the trap stack', () => {
  const anchor = "document.getElementById('modal-workspace')?.classList.add('hidden')"
  const start = app.indexOf(anchor)
  assert.notEqual(start, -1, 'reset hide-list exists')
  const block = app.slice(start, start + 600)
  assert.match(block, /modal-question/, 'reset still hides the named modals')
  assert.doesNotMatch(block, /releaseModalFocus/,
    'reset path performs no release; the observer drains each hidden modal')
})

test('C4-02: releasing a buried LAN modal by identity leaves the top modal trapped and focused', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const lanModal = f.addModal('modal-lan-discovery', ['lan-search', 'lan-close'])
  const top = f.addModal('modal-announcement', ['ann-close', 'ann-open'])
  lanModal.classList.remove('hidden')
  top.classList.remove('hidden')
  f.context.trapModalFocus(lanModal)
  f.context.trapModalFocus(top)
  f.rawDocument.activeElement = top.focusables[1]

  /* buried LAN close (e.g. visibilitychange): release its own entry only */
  f.context.releaseModalFocus(lanModal)
  assert.equal(f.context.trappedModal(), top, 'top modal remains the trapped modal')
  assert.equal(f.rawDocument.activeElement, top.focusables[1], 'focus is not moved out of the top modal')
  assert.equal(top.inert, false, 'top modal is not inerted by the buried release')
  assert.equal(f.background.inert, true, 'background stays inert under the top trap')

  /* an identity release for a modal that is not on the stack is a no-op */
  const stranger = f.addModal('modal-stats', ['stats-close'])
  f.context.releaseModalFocus(stranger)
  assert.equal(f.context.trappedModal(), top, 'unknown identity does not pop the top')

  /* the LAN entry is really gone: one blind pop now removes the top itself */
  f.context.releaseModalFocus()
  assert.equal(f.context.trappedModal(), null, 'blind fallback pops the (now top) announcement modal')
  assert.equal(f.background.inert, false, 'background restored at stack end')
})

test('C4-02: blind release fallback still pops the top (object-arg form kept for compatible call sites)', () => {
  const f = trapFixture()
  const a = f.addModal('modal-workspace', ['ws-name'])
  const b = f.addModal('modal-rename', ['rename-input'])
  a.classList.remove('hidden')
  b.classList.remove('hidden')
  f.context.trapModalFocus(a)
  f.context.trapModalFocus(b)
  f.context.releaseModalFocus({ restoreFocus: false })
  assert.equal(f.context.trappedModal(), a, 'object-arg blind release pops the top only')
})

test('C4-02: LAN close releases its own modal entry by identity through the DshModalTrap seam', () => {
  const releaseArgs = []
  const bridge = {
    search() {}, cancel() {},
    getState: () => JSON.stringify({ phase: 'searching', hosts: [] }),
    pair: () => true, takePairResult: () => '{}',
  }
  const makeLanElement = name => ({
    name, textContent: '', disabled: false, value: '',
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
  const modalListeners = {}
  const modal = {
    id: '', className: '', innerHTML: '', attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    querySelector: selector => parts[selector] || null,
    addEventListener(type, fn) { modalListeners[type] = fn },
    remove() { this.removed = true },
  }
  const buttonListeners = {}
  const button = {
    classList: makeClassList(['hidden']),
    addEventListener(type, fn) { buttonListeners[type] = fn },
    focus() { this.focused = true },
  }
  const documentFake = {
    createElement: () => modal,
    body: { append() {} },
    addEventListener() {},
    hidden: false,
  }
  const root = {
    NativeLan: bridge,
    I18N: { lang: 'en' },
    document: documentFake,
    DshModalTrap: { trap() {}, release: (...args) => releaseArgs.push(args) },
  }
  const context = vm.createContext({
    window: root, document: documentFake,
    setTimeout: () => 1, clearTimeout: () => {},
  })
  vm.runInContext(lan, context)
  root.DshLanDiscovery.mount(button, () => {})
  buttonListeners.click()
  modalListeners.keydown({ key: 'Escape', preventDefault() {} })
  assert.equal(releaseArgs.length, 1, 'LAN close releases exactly once')
  assert.equal(releaseArgs[0][0], modal, 'LAN close releases by the modal identity, not blind')
  assert.equal(modal.removed, true, 'LAN close still removes the node after release')
})

/* ---------- C4-03: unobserve removed dynamic modals ---------- */

test('C4-03: removed LAN modal is unobserved and a reopened LAN modal traps again', () => {
  const f = trapFixture()
  f.context.initModalTrapObserver()
  const observer = f.observerInstances[0]

  const first = f.addModal('modal-lan-discovery', ['lan-search', 'lan-close'])
  first.classList.remove('hidden')
  f.fireAdded(first)
  assert.ok(observer.observed.some(entry => entry.target === first), 'first LAN node observed on append')
  assert.equal(f.context.trappedModal(), first, 'first LAN modal trapped')

  f.fireRemoved(first)
  assert.ok(observer.unobserved.includes(first), 'removed LAN node is unobserved (no detached-node leak)')
  assert.equal(f.context.trappedModal(), null, 'trap released on removal')

  /* LAN creates a fresh node per opening: the new one must attach + trap */
  const second = f.addModal('modal-lan-discovery', ['lan-search-2', 'lan-close-2'])
  second.classList.remove('hidden')
  f.rawDocument.activeElement = f.trigger
  f.fireAdded(second)
  assert.ok(observer.observed.some(entry => entry.target === second), 'reopened LAN node is observed')
  assert.equal(f.context.trappedModal(), second, 'reopened LAN modal traps like before')
  f.rawDocument.activeElement = second.focusables[1]
  const tab = tabEvent()
  f.context.keepTrappedModalFocus(tab)
  assert.equal(tab.prevented, true)
  assert.equal(f.rawDocument.activeElement, second.focusables[0], 'Tab cycles in the reopened LAN modal')
})

/* ---------- C4-04: switch.small hit area ---------- */

function cssRules(source) {
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({ selector: match[1].trim(), body: match[2] }))
}

test('C4-04: switch.small in the group head reaches >=44x44 hit area via ::before, visual unchanged', () => {
  const rules = cssRules(workflowCss)

  /* visual box stays compact 34x20 */
  const boxRule = rules.find(rule =>
    rule.selector.includes('.srv-group-head') && rule.selector.includes('.switch.small')
    && !rule.selector.includes('::before') && !rule.selector.includes('.slider'))
  assert.ok(boxRule, 'switch.small group-head box rule exists')
  assert.match(boxRule.body, /width\s*:\s*34px/, 'visual width stays 34px')
  assert.match(boxRule.body, /height\s*:\s*20px/, 'visual height stays 20px')

  /* ::before on the switch itself (not on .slider) extends the hit area */
  const beforeRule = rules.find(rule =>
    rule.selector.includes(':is(.switch.small,.ds-switch)::before')
    && !rule.selector.includes('.slider'))
  assert.ok(beforeRule, 'switch.small has a ::before hit-area extension in workflow.css')
  assert.match(beforeRule.body, /content\s*:\s*''/, '::before is a hit-area-only pseudo-element')
  const insetInline = /inset-inline\s*:\s*-([\d.]+)px/.exec(beforeRule.body)?.[1]
  const insetBlock = /inset-block\s*:\s*-([\d.]+)px/.exec(beforeRule.body)?.[1]
  assert.ok(insetInline && insetBlock, '::before declares negative inset-inline/inset-block')
  assert.ok(34 + 2 * Number(insetInline) >= 44,
    `hit width 34 + 2x${insetInline} >= 44`)
  assert.ok(20 + 2 * Number(insetBlock) >= 44,
    `hit height 20 + 2x${insetBlock} >= 44`)

  /* the slider/knob visuals are untouched */
  const knobRule = rules.find(rule =>
    rule.selector.includes('.switch.small') && rule.selector.includes('.slider') && rule.selector.includes('::before'))
  assert.ok(knobRule && /width\s*:\s*14px/.test(knobRule.body) && /height\s*:\s*14px/.test(knobRule.body),
    'slider knob stays 14px')
})
