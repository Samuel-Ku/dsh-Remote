'use strict'

/* Critic round-2 fixer A:
 * C2-02 (blocker) modal trap inert must not kill the custom-select sheet
 *        (backdrop/sheet excluded, open clears inert, Tab cycles in sheet);
 * C2-09 trap coverage for every .modal (observer-driven, own Escape close);
 * C2-05 armed danger button contrast >= 4.5 in every theme (token repick);
 * C2-07 model pill aria-label announces the current model name.
 * Source assertions + vm fakes (no jsdom), mirroring critic-fix-c-ui. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const app = read('public/app.js')
const html = read('public/index.html')
const deckCss = read('public/session-deck.css')
const themeCss = read('public/theme-vars.css')
const workflowJs = read('public/workflow.js')

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `marker missing: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `marker missing: ${endMarker}`)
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
    id,
    classList: makeClassList(['hidden']),
    focusables,
    querySelectorAll: () => focusables,
    contains: el => focusables.includes(el),
    getClientRects: () => [{}],
    focus() { doc.activeElement = this },
  }
}

/* ---------- C2-02 + C2-09: trap vs custom-select, observer coverage ---------- */

function trapSheetFixture() {
  const document = { activeElement: null, body: { children: [] } }
  const trigger = makeFocusable('trigger', document)
  document.activeElement = trigger
  const background = makeInertable('background')
  const backdrop = { ...makeInertable('custom-select-backdrop'), classList: makeClassList(['hidden']) }
  const sheet = { ...makeInertable('custom-select-sheet'), classList: makeClassList(['hidden']) }
  const sheetClose = makeFocusable('sheet-close', document)
  const opt1 = makeFocusable('sheet-opt-1', document)
  const opt2 = makeFocusable('sheet-opt-2', document)
  const sheetCancel = makeFocusable('sheet-cancel', document)
  const sheetFocusables = [sheetClose, opt1, opt2, sheetCancel]
  sheet.querySelectorAll = () => sheetFocusables
  sheet.contains = el => sheetFocusables.includes(el)
  const modal = makeModal('modal-new-session', ['ws-trigger', 'create'], document)
  const toast = makeInertable('toast')
  document.body.children = [background, backdrop, sheet, modal, toast]
  const closed = []
  const nodes = {
    'modal-new-session': modal,
    'custom-select-backdrop': backdrop,
    'custom-select-sheet': sheet,
    toast,
  }
  const documentFake = {
    ...document,
    body: document.body,
    querySelectorAll: selector => selector === '.modal' ? [modal] : [],
  }
  documentFake.activeElement = trigger
  // keep one shared activeElement cell: focusables write to `document`, reads go through documentFake
  Object.defineProperty(documentFake, 'activeElement', {
    get: () => document.activeElement,
    set: value => { document.activeElement = value },
  })
  const observerInstances = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.observed = []; observerInstances.push(this) }
    observe(target) { this.observed.push(target) }
    disconnect() {}
  }
  const context = vm.createContext({
    document: documentFake,
    $: id => nodes[id] || null,
    customSelectCurrent: null,
    groupDrawerOpen: () => false,
    MutationObserver: FakeMutationObserver,
    closeNewSessionModal: () => { closed.push('modal-new-session'); modal.classList.add('hidden') },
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
    state: { announcementItems: [] },
  })
  const slice = sliceBetween(app, 'const MODAL_TRAP_IDS', '\nfunction renderServers()')
  vm.runInContext(slice, context)
  const fireClassChange = target => {
    assert.ok(observerInstances.length, 'modal observer must be installed')
    observerInstances[0].callback([{ type: 'attributes', attributeName: 'class', target }])
  }
  return { context, document: documentFake, modal, background, backdrop, sheet, sheetFocusables, trigger, closed, fireClassChange, nodes }
}

test('C2-02: trapModalFocus excludes custom-select backdrop/sheet from inert (like toast)', () => {
  const f = trapSheetFixture()
  f.modal.classList.remove('hidden')
  f.context.trapModalFocus(f.modal)
  assert.equal(f.background.inert, true, 'ordinary background is inerted')
  assert.equal(f.backdrop.inert, false, 'custom-select backdrop must NOT be inerted by the trap')
  assert.equal(f.sheet.inert, false, 'custom-select sheet must NOT be inerted by the trap')
  assert.equal(f.backdrop.attrs['aria-hidden'], undefined)
  assert.equal(f.sheet.attrs['aria-hidden'], undefined)
  f.context.releaseModalFocus()
})

test('C2-02: Tab inside the open sheet cycles within the sheet and never falls back into the modal', () => {
  const f = trapSheetFixture()
  f.modal.classList.remove('hidden')
  f.context.trapModalFocus(f.modal)
  f.context.customSelectCurrent = { select: {}, trigger: f.modal.focusables[0] }
  const sheetFirst = f.sheetFocusables[0]
  const sheetLast = f.sheetFocusables[f.sheetFocusables.length - 1]
  const tab = (shiftKey = false) => {
    let prevented = false
    const event = { key: 'Tab', shiftKey, preventDefault: () => { prevented = true } }
    f.context.keepTrappedModalFocus(event)
    return prevented
  }
  /* last sheet control + Tab wraps to first sheet control, not into the modal */
  f.document.activeElement = sheetLast
  assert.equal(tab(), true)
  assert.equal(f.document.activeElement, sheetFirst, 'Tab wraps inside the sheet')
  /* first sheet control + Shift+Tab wraps to last sheet control */
  assert.equal(tab(true), true)
  assert.equal(f.document.activeElement, sheetLast, 'Shift+Tab wraps inside the sheet')
  /* focus somehow outside the sheet (in the modal) + Tab is pulled into the sheet, not cycled in the modal */
  f.document.activeElement = f.modal.focusables[1]
  assert.equal(tab(), true)
  assert.equal(f.document.activeElement, sheetFirst, 'Tab from the modal enters the sheet instead of escaping it')
  /* Escape while the sheet is open belongs to the sheet, not the modal underneath */
  let prevented = false
  f.context.keepTrappedModalFocus({ key: 'Escape', preventDefault: () => { prevented = true } })
  assert.equal(prevented, false, 'Escape is left to the custom-select handler')
  assert.deepEqual(f.closed, [], 'modal is not closed while its picker sheet is open')
})

test('C2-02: openCustomSelect clears inert on backdrop/sheet and closeCustomSelect restores it', () => {
  const doc = { activeElement: null }
  const backdrop = { ...makeInertable('custom-select-backdrop'), classList: makeClassList(['hidden']) }
  const sheet = { ...makeInertable('custom-select-sheet'), classList: makeClassList(['hidden']) }
  const title = { textContent: '' }
  const options = {
    children: [],
    replaceChildren(...nodes) { this.children = nodes },
    appendChild(node) { this.children.push(node) },
    querySelector() { return this.children.find(child => !child.disabled) || null },
  }
  const triggerLabel = { textContent: '' }
  const trigger = {
    disabled: false,
    attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    querySelector: () => triggerLabel,
    focus() { doc.activeElement = this },
  }
  const optionValues = [
    { value: 'w1', selected: true, disabled: false, textContent: 'Workspace One — /srv/one' },
    { value: 'w2', selected: false, disabled: false, textContent: 'Workspace Two — /srv/two' },
  ]
  const select = {
    id: 'new-session-workspace',
    disabled: false,
    value: 'w1',
    options: optionValues,
    selectedOptions: [optionValues[0]],
    selectedIndex: 0,
    _customSelectTrigger: trigger,
    dispatchEvent() { return true },
  }
  const makeElement = () => ({
    type: '', className: '', textContent: '', disabled: false,
    children: [],
    attrs: {},
    classList: makeClassList(),
    setAttribute(key, value) { this.attrs[key] = value },
    appendChild(node) { this.children.push(node); return node },
    addEventListener() {},
    focus() { doc.activeElement = this },
    getClientRects: () => [{}],
  })
  const nodes = {
    'custom-select-backdrop': backdrop,
    'custom-select-sheet': sheet,
    'custom-select-title': title,
    'custom-select-options': options,
  }
  let pendingTimer = null
  const context = vm.createContext({
    document: { createElement: makeElement, activeElement: null },
    $: id => nodes[id] || null,
    CUSTOM_SELECT_TITLES: {},
    t: key => key,
    Event: class { constructor(type) { this.type = type } },
    setTimeout: fn => { pendingTimer = fn; return 1 },
  })
  const slice = sliceBetween(app, 'let customSelectCurrent = null', '\n/* ---------------- 反馈')
  vm.runInContext(slice, context)

  /* simulate a background that was inerted before the picker opened */
  backdrop.inert = true
  sheet.inert = true
  context.openCustomSelect(select)
  assert.equal(backdrop.inert, false, 'open clears inert on the backdrop so taps land')
  assert.equal(sheet.inert, false, 'open clears inert on the sheet so options are focusable/clickable')
  assert.equal(backdrop.classList.contains('hidden'), false)
  assert.equal(sheet.classList.contains('hidden'), false)
  assert.equal(options.children.length, 2, 'both workspace options rendered')
  assert.equal(typeof pendingTimer, 'function', 'focus is scheduled into the sheet')

  context.closeCustomSelect()
  assert.equal(backdrop.classList.contains('hidden'), true)
  assert.equal(sheet.inert, true, 'close restores the inert captured at open')
  assert.equal(backdrop.inert, true)
})

test('C2-09: every .modal in index.html is covered by the trap id list', () => {
  const modalIds = [...html.matchAll(/<div id="(modal-[^"]+)" class="modal/g)].map(match => match[1])
  assert.equal(modalIds.length, 17, 'fixture sanity: 17 modals in index.html')
  const listSlice = sliceBetween(app, 'const MODAL_TRAP_IDS', 'let modalTrapReturnFocus')
  for (const id of modalIds) assert.ok(listSlice.includes(`'${id}'`), `${id} must be in MODAL_TRAP_IDS`)
})

test('C2-09: observer traps modal-rename on open (Tab cycle, Escape via own close, focus returns)', () => {
  const f = trapSheetFixture()
  /* swap in a rename modal as the observed one */
  const rename = makeModal('modal-rename', ['rename-input', 'rename-ok'], f.document)
  f.nodes['modal-rename'] = rename
  f.document.querySelectorAll = selector => selector === '.modal' ? [rename, f.modal] : []
  f.context.initModalTrapObserver()
  /* open rename the way renameSession() does: remove hidden only */
  rename.classList.remove('hidden')
  f.fireClassChange(rename)
  assert.equal(f.background.inert, true, 'background inerted when rename opens via observer')
  assert.equal(f.document.activeElement, rename.focusables[0], 'focus enters rename')
  /* Tab cycle inside rename */
  f.document.activeElement = rename.focusables[1]
  let prevented = false
  f.context.keepTrappedModalFocus({ key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(f.document.activeElement, rename.focusables[0], 'Tab wraps inside modal-rename')
  /* Escape routes to rename's own close fn */
  f.context.keepTrappedModalFocus({ key: 'Escape', preventDefault: () => {} })
  assert.deepEqual(f.closed, ['modal-rename'], 'Escape closes modal-rename through closeRenameSession')
  /* close completes the hidden transition; observer releases and focus returns to the trigger */
  rename.classList.add('hidden')
  f.fireClassChange(rename)
  assert.equal(f.background.inert, false, 'background restored after rename closes')
  assert.equal(f.document.activeElement, f.trigger, 'focus returns to the opening trigger')
})

test('C2-09: stacked modal re-traps the modal underneath when the top one closes', () => {
  const f = trapSheetFixture()
  const workspace = makeModal('modal-workspace', ['ws-name', 'ws-create'], f.document)
  const rename = makeModal('modal-rename', ['rename-input', 'rename-ok'], f.document)
  f.nodes['modal-workspace'] = workspace
  f.nodes['modal-rename'] = rename
  f.document.querySelectorAll = selector => selector === '.modal' ? [workspace, rename, f.modal] : []
  f.context.initModalTrapObserver()
  workspace.classList.remove('hidden')
  f.fireClassChange(workspace)
  assert.equal(f.document.activeElement, workspace.focusables[0])
  rename.classList.remove('hidden')
  f.fireClassChange(rename)
  assert.equal(f.document.activeElement, rename.focusables[0], 'top modal takes the trap')
  rename.classList.add('hidden')
  f.fireClassChange(rename)
  assert.equal(f.background.inert, true, 'underlying modal keeps the background inerted')
  assert.equal(f.document.activeElement, workspace.focusables[0], 'focus re-enters the underlying modal')
  workspace.classList.add('hidden')
  f.fireClassChange(workspace)
  assert.equal(f.background.inert, false)
  assert.equal(f.document.activeElement, f.trigger, 'final close returns focus to the original trigger')
})

test('C2-09: explicit trapModalFocus + observer stay idempotent (return focus preserved); drawer-hosted new-session is not double-trapped', () => {
  const f = trapSheetFixture()
  const rename = makeModal('modal-rename', ['rename-input'], f.document)
  f.nodes['modal-rename'] = rename
  f.document.querySelectorAll = selector => selector === '.modal' ? [rename, f.modal] : []
  f.context.initModalTrapObserver()
  rename.classList.remove('hidden')
  f.context.trapModalFocus(rename)
  f.fireClassChange(rename)
  rename.classList.add('hidden')
  f.fireClassChange(rename)
  assert.equal(f.document.activeElement, f.trigger, 'return focus survives the explicit+observer double drive')

  /* drawer hosts the new-session card outside the modal element: the drawer trap owns focus there */
  const card = { id: 'new-session-card' }
  const drawerForm = { contains: el => el === card }
  void drawerForm
  f.nodes['new-session-card'] = card
  const newSessionModal = makeModal('modal-new-session', ['create'], f.document)
  newSessionModal.contains = () => false /* card lives in the drawer, not in the modal */
  f.nodes['modal-new-session'] = newSessionModal
  newSessionModal.classList.remove('hidden')
  f.fireClassChange(newSessionModal)
  assert.equal(f.background.inert, false, 'drawer-hosted new-session form is not inert-trapped by the modal observer')
})

test('C2-09: with stacked modals Tab/Escape route to the top (actively trapped) modal, not list order', () => {
  const f = trapSheetFixture()
  const workspace = makeModal('modal-workspace', ['ws-name', 'ws-create'], f.document)
  const rename = makeModal('modal-rename', ['rename-input', 'rename-ok'], f.document)
  f.nodes['modal-workspace'] = workspace
  f.nodes['modal-rename'] = rename
  f.document.querySelectorAll = selector => selector === '.modal' ? [workspace, rename, f.modal] : []
  f.context.initModalTrapObserver()
  workspace.classList.remove('hidden')
  f.fireClassChange(workspace)
  rename.classList.remove('hidden')
  f.fireClassChange(rename)
  /* Both visible, rename on top. modal-workspace precedes modal-rename in
   * MODAL_TRAP_IDS, so list-order routing would escape/tab into workspace. */
  f.document.activeElement = rename.focusables[1]
  let prevented = false
  f.context.keepTrappedModalFocus({ key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(f.document.activeElement, rename.focusables[0], 'Tab cycles in the top modal')
  f.context.keepTrappedModalFocus({ key: 'Escape', preventDefault: () => {} })
  assert.deepEqual(f.closed, ['modal-rename'], 'Escape closes the top modal only')
  /* Top closes for real; the trap falls back to the modal underneath. */
  rename.classList.add('hidden')
  f.fireClassChange(rename)
  assert.equal(f.document.activeElement, workspace.focusables[0], 'focus falls back into the underlying modal')
  f.context.keepTrappedModalFocus({ key: 'Escape', preventDefault: () => {} })
  assert.deepEqual(f.closed, ['modal-rename', 'modal-workspace'], 'next Escape reaches the underlying modal')
})

test('C2-09: observer is installed next to the keydown trap registrations', () => {
  assert.match(app, /document\.addEventListener\('keydown', keepTrappedModalFocus\)/)
  assert.match(app, /initModalTrapObserver\(\)/, 'init wires the .modal observer')
})

/* ---------- C2-05: armed contrast ---------- */

function themeBlocks(cssText) {
  const blocks = []
  const headerPattern = /([^{}]+)\{/g
  let match
  while ((match = headerPattern.exec(cssText))) {
    const selector = match[1].replace(/\s+/g, ' ').trim()
    let depth = 1
    let index = headerPattern.lastIndex
    const start = index
    while (index < cssText.length && depth > 0) {
      if (cssText[index] === '{') depth += 1
      else if (cssText[index] === '}') depth -= 1
      index += 1
    }
    blocks.push({ selector, body: cssText.slice(start, index - 1) })
    headerPattern.lastIndex = index
  }
  return blocks
}

function cssVar(body, name) {
  const match = new RegExp(`${name.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*:\\s*([^;]+);`).exec(body)
  return match ? match[1].trim() : null
}

function hexToRgb(value) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(value).trim())
  if (!match) return null
  const int = Number.parseInt(match[1], 16)
  return [(int >> 16) & 255, (int >> 8) & 255, int & 255]
}

function relativeLuminance([red, green, blue]) {
  const channel = value => {
    const srgb = value / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a)
  const second = relativeLuminance(b)
  const [hi, lo] = first >= second ? [first, second] : [second, first]
  return (hi + 0.05) / (lo + 0.05)
}

test('C2-05: armed danger pair (actual CSS foreground on --dsr-warning) reaches >=4.5 in all 14 themes', () => {
  const armedBody = /^\.deck-decision-danger\.is-armed\s*\{([^}]*)\}/m.exec(deckCss)?.[1] || ''
  assert.ok(armedBody, 'armed rule missing in session-deck.css')
  const fgValue = /(?:^|;)\s*color\s*:\s*([^;]+);/.exec(armedBody)?.[1].trim()
  const bgValue = /background\s*:\s*([^;]+);/.exec(armedBody)?.[1].trim()
  assert.equal(bgValue, 'var(--dsr-warning)', 'armed background stays the warning token')
  assert.equal(fgValue, 'var(--dsr-on-warning)', 'armed foreground must use the on-warning token, not a hardcoded color')

  const blocks = themeBlocks(themeCss)
  const rootBlock = blocks.find(block => block.selector.includes(':root') && cssVar(block.body, '--dsr-warning'))
  assert.ok(rootBlock, ':root warning tokens missing')
  const themes = new Map()
  for (const block of blocks) {
    for (const match of block.selector.matchAll(/html\[data-theme="([^"]+)"\]/g)) {
      if (!cssVar(block.body, '--dsr-warning') && !cssVar(block.body, '--dsr-on-warning') && !cssVar(block.body, '--dsr-bg')) continue
      themes.set(match[1], block.body)
    }
  }
  assert.equal(themes.size, 14, `expected 14 themes with token blocks, got ${[...themes.keys()].join(', ')}`)
  for (const [theme, body] of themes) {
    const warning = cssVar(body, '--dsr-warning') || cssVar(rootBlock.body, '--dsr-warning')
    const onWarning = cssVar(body, '--dsr-on-warning') || cssVar(rootBlock.body, '--dsr-on-warning')
    assert.ok(hexToRgb(warning), `${theme}: --dsr-warning must be a hex color, got ${warning}`)
    assert.ok(hexToRgb(onWarning), `${theme}: --dsr-on-warning must be a hex color, got ${onWarning}`)
    const ratio = contrastRatio(hexToRgb(onWarning), hexToRgb(warning))
    assert.ok(ratio >= 4.5, `${theme}: armed contrast ${ratio.toFixed(2)} < 4.5 (${onWarning} on ${warning})`)
  }
})

/* ---------- C2-07: model pill aria-label ---------- */

function pillFixture(lang, modelName) {
  const caps = {}
  const pills = {}
  const mkPill = id => {
    const cap = { dataset: {}, textContent: '' }
    const pill = {
      title: '', hidden: true, attrs: {},
      querySelector: () => cap,
      setAttribute(key, value) { this.attrs[key] = value },
      getAttribute(key) { return this.attrs[key] ?? null },
    }
    caps[id] = cap
    pills[id] = pill
    return pill
  }
  const context = vm.createContext({
    I18N: { lang },
    $: id => pills[id] || (pills[id] = mkPill(id)),
    t: key => key,
    currentModelLabel: () => modelName,
    currentPermissionPreset: () => null,
  })
  vm.runInContext(sliceBetween(app, 'function updateComposerPills()', '\nlet permissionPresetRequest'), context)
  return { context, pills, caps }
}

test('C2-07: updateComposerPills sets aria-label "Model: <name>" and updates it when the model changes', () => {
  const en = pillFixture('en', 'DeepSeek V4')
  en.context.updateComposerPills()
  assert.equal(en.caps['workflow-models'].textContent, 'DeepSeek V4')
  assert.equal(en.pills['workflow-models'].attrs['aria-label'], 'Model: DeepSeek V4', 'SR hears the actual model name')

  const renamed = pillFixture('en', 'Muse Spark')
  renamed.context.updateComposerPills()
  assert.equal(renamed.pills['workflow-models'].attrs['aria-label'], 'Model: Muse Spark', 'aria-label follows a model change')

  const unnamed = pillFixture('en', '')
  unnamed.context.updateComposerPills()
  assert.notEqual(unnamed.pills['workflow-models'].attrs['aria-label'], 'Model: ', 'empty model must not announce a bare prefix')
})

test('C2-07: workflow.js translate() no longer overwrites the pill aria-label with the generic text', () => {
  const translateSlice = sliceBetween(workflowJs, 'function translate()', '\n  function update()')
  assert.doesNotMatch(translateSlice, /setAttribute\('aria-label',label\('模型与思考深度','Model and reasoning'\)\)/,
    'translate() must not stamp the generic label over the model name on every workflow update')
  assert.match(translateSlice, /`Model: \$\{/, 'translate() derives the aria-label from the live model name')
})
