'use strict'

/* Critic round-1 branch C: C1-05 touch targets, C1-08 settings search,
 * C1-09 connect hero, C1-10 modal focus trap, C1-15 fs rows keyboard,
 * C1-16 progressbar semantics, C1-17 context-ring label, C1-18 whale
 * empty-area trigger. Source assertions + vm fakes (no jsdom, no device),
 * mirroring group-drawer-ui / whale-breach test patterns. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const css = read('public/styles.css')
const workflowCss = read('public/workflow.css')
const html = read('public/index.html')
const app = read('public/app.js')
const whale = require('../public/whale-breach.js')

/* ---------- helpers ---------- */

/* All rule bodies declared for an exact selector (selector text before `{`). */
function ruleBodies(source, selector) {
  const bodies = []
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(^|[^\\w-])${escaped}\\s*\\{([^}]*)\\}`, 'g')
  for (const match of source.matchAll(pattern)) bodies.push(match[2])
  return bodies
}

function pxValue(body, property) {
  const match = body.match(new RegExp(`${property}\\s*:\\s*([\\d.]+)px`))
  return match ? Number(match[1]) : null
}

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

/* ---------- C1-05 / C1-17: touch targets + ring label ---------- */

test('C1-05: every listed touch target declares >=44px in styles.css (workflow ring override included)', () => {
  const exact = [
    '.icon-btn', '.custom-select-head .icon-btn', '.composer-attachment-remove',
    '.composer-fs-btn', '.composer-wrap.fs .composer-fs-btn', '.context-ring',
  ]
  for (const selector of exact) {
    const bodies = ruleBodies(css, selector)
    assert.ok(bodies.length, `${selector} rule missing`)
    for (const body of bodies) {
      const width = pxValue(body, 'width')
      const height = pxValue(body, 'height')
      if (width !== null) assert.ok(width >= 44, `${selector} width ${width}px < 44px`)
      if (height !== null) assert.ok(height >= 44, `${selector} height ${height}px < 44px`)
    }
  }
  /* the mobile topbar override (38px) must not shrink the target back down */
  for (const body of ruleBodies(css, '.topbar-right .topbar-btn.icon-btn')) {
    const width = pxValue(body, 'width')
    const height = pxValue(body, 'height')
    if (width !== null) assert.ok(width >= 44, `topbar icon-btn width ${width}px < 44px`)
    if (height !== null) assert.ok(height >= 44, `topbar icon-btn height ${height}px < 44px`)
  }
  const ringBodies = ruleBodies(workflowCss, '.workflow-composer-config .context-ring')
  assert.ok(ringBodies.length, 'workflow context-ring override missing')
  for (const body of ringBodies) {
    const basis = body.match(/flex\s*:\s*0\s+0\s+([\d.]+)px/)
    assert.ok(basis && Number(basis[1]) >= 44, `workflow ring flex-basis ${basis && basis[1]}px < 44px`)
  }
  const imageOption = ruleBodies(css, '.composer-image-option')
  assert.ok(imageOption.length)
  assert.ok(Math.max(...imageOption.map(body => pxValue(body, 'min-height') ?? 0)) >= 44, 'composer-image-option min-height < 44px')
})

test('C1-05: icon visuals keep their old sizes (hit area grows, glyph does not)', () => {
  assert.equal(pxValue(ruleBodies(css, '.icon-btn svg')[0] || '', 'width'), 19)
  assert.equal(pxValue(ruleBodies(css, '.composer-fs-btn svg')[0] || '', 'width'), 15)
  const removeVisual = ruleBodies(css, '.composer-attachment-remove::before')[0] || ''
  assert.equal(pxValue(removeVisual, 'width'), 19, 'attachment-remove keeps its 19px visual circle')
  assert.equal(pxValue(removeVisual, 'height'), 19)
  assert.match(removeVisual, /border-radius:\s*50%/)
  const fsVisual = ruleBodies(css, '.composer-fs-btn::before')[0] || ''
  assert.equal(pxValue(fsVisual, 'width'), 27, 'composer-fs-btn keeps its 27px visual chip')
  /* the ::before chip must paint behind the glyph/icon, not over it */
  assert.match(removeVisual, /z-index:\s*-1/)
  assert.match(fsVisual, /z-index:\s*-1/)
  assert.match(ruleBodies(css, '.composer-attachment-remove')[0] || '', /isolation:\s*isolate/)
  assert.match(ruleBodies(css, '.composer-fs-btn')[0] || '', /isolation:\s*isolate/)
})

test('C1-17: context ring label is at least 10px inside the enlarged 44px ring', () => {
  const label = ruleBodies(css, '.context-ring #context-ring-label')[0] || ''
  const size = pxValue(label, 'font-size')
  assert.ok(size !== null && size >= 10, `#context-ring-label font-size ${size}px < 10px`)
  const ring = ruleBodies(css, '.context-ring')[0] || ''
  assert.ok(pxValue(ring, 'width') >= 44 && pxValue(ring, 'height') >= 44)
})

/* ---------- C1-10: modal focus trap ---------- */

function trapFixture() {
  const focused = []
  const fakeFocusable = name => ({
    name,
    focus() { document.activeElement = this; focused.push(name) },
    getClientRects: () => [{}],
  })
  const first = fakeFocusable('first')
  const middle = fakeFocusable('middle')
  const last = fakeFocusable('last')
  const trigger = fakeFocusable('trigger')
  const background = {
    inert: false,
    attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    getAttribute(key) { return this.attrs[key] ?? null },
    removeAttribute(key) { delete this.attrs[key] },
  }
  const backgroundNoInert = {
    attrs: {},
    setAttribute(key, value) { this.attrs[key] = value },
    getAttribute(key) { return this.attrs[key] ?? null },
    removeAttribute(key) { delete this.attrs[key] },
  }
  const modal = {
    id: 'modal-archive',
    classList: makeClassList(),
    focusables: [first, middle, last],
    querySelectorAll: () => [first, middle, last],
    contains: el => [first, middle, last].includes(el),
    focus() { document.activeElement = this; focused.push('modal') },
    getClientRects: () => [{}],
  }
  const toast = { id: 'toast', inert: false, setAttribute() {}, getAttribute: () => null, removeAttribute() {} }
  const document = {
    activeElement: trigger,
    body: { children: [background, backgroundNoInert, modal, toast] },
  }
  const closed = []
  const nodes = { 'modal-archive': modal }
  const context = vm.createContext({
    document,
    $: id => nodes[id] || null,
    customSelectCurrent: null,
    groupDrawerOpen: () => false,
    closeNewSessionModal: () => closed.push('modal-new-session'),
    closeFsPreview: () => closed.push('modal-file-preview'),
    closeQuestionModal: () => closed.push('modal-question'),
    closeArchiveConfirm: () => { closed.push('modal-archive'); modal.classList.add('hidden') },
  })
  const slice = sliceBetween(app, 'const MODAL_TRAP_IDS', 'function renderServers()')
  vm.runInContext(slice, context)
  return { context, document, modal, first, middle, last, trigger, background, backgroundNoInert, focused, closed }
}

test('C1-10: trapModalFocus focuses the first control, Tab cycles inside, background is inerted', () => {
  const f = trapFixture()
  f.context.trapModalFocus(f.modal)
  assert.equal(f.document.activeElement, f.first, 'focus enters the modal at its first control')
  assert.equal(f.background.inert, true, 'background with inert support is inerted')
  assert.equal(f.backgroundNoInert.attrs['aria-hidden'], 'true', 'background without inert gets aria-hidden')

  let prevented = 0
  const tabEvent = (shiftKey = false) => ({ key: 'Tab', shiftKey, preventDefault: () => { prevented += 1 } })

  f.document.activeElement = f.last
  f.context.keepTrappedModalFocus(tabEvent())
  assert.equal(f.document.activeElement, f.first, 'Tab on last wraps to first')
  f.context.keepTrappedModalFocus(tabEvent(true))
  assert.equal(f.document.activeElement, f.last, 'Shift+Tab on first wraps to last')

  const before = prevented
  f.document.activeElement = f.middle
  f.context.keepTrappedModalFocus(tabEvent())
  assert.equal(f.document.activeElement, f.middle, 'Tab in the middle is left alone')
  assert.equal(prevented, before, 'middle Tab is not prevented')
})

test('C1-10: releaseModalFocus restores the background and returns focus to the trigger; Escape closes via the modal close fn', () => {
  const f = trapFixture()
  f.context.trapModalFocus(f.modal)
  f.context.releaseModalFocus()
  assert.equal(f.background.inert, false, 'inert restored')
  assert.equal(f.backgroundNoInert.attrs['aria-hidden'], undefined, 'aria-hidden removed again')
  assert.equal(f.document.activeElement, f.trigger, 'focus returned to the trigger')

  f.modal.classList.remove('hidden')
  f.context.trapModalFocus(f.modal)
  let prevented = false
  f.context.keepTrappedModalFocus({ key: 'Escape', preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.deepEqual(f.closed, ['modal-archive'], 'Escape routes to the modal own close function')

  /* no trap modal open -> Tab untouched */
  let prevented2 = false
  f.context.keepTrappedModalFocus({ key: 'Tab', shiftKey: false, preventDefault: () => { prevented2 = true } })
  assert.equal(prevented2, false)
})

test('C1-10: trap is wired into new-session / file-preview / question / archive open+close paths and keydown', () => {
  assert.match(app, /document\.addEventListener\('keydown', keepTrappedModalFocus\)/)
  assert.match(sliceBetween(app, 'async function newSession(', '\nasync function prepareNewSessionForm'), /trapModalFocus\(\$\('modal-new-session'\)\)/)
  assert.match(sliceBetween(app, 'function closeNewSessionModal()', '\nasync function createSessionInWorkspace'), /releaseModalFocus\(\)/)
  assert.match(sliceBetween(app, 'async function openFsPreview(', '\nfunction showFsPreviewMode'), /trapModalFocus\(\$\('modal-file-preview'\)\)/)
  assert.match(sliceBetween(app, 'function closeFsPreview()', '\nfunction showFsProgress'), /releaseModalFocus\(\)/)
  assert.match(sliceBetween(app, 'function openQuestionModal(', '\nasync function submitQuestion'), /trapModalFocus\(\$\('modal-question'\)\)/)
  assert.match(app, /function closeQuestionModal\(\)/)
  assert.match(app, /\$\('question-later'\)\.addEventListener\('click', closeQuestionModal\)/)
  assert.match(sliceBetween(app, 'function archiveSession(', '\nfunction closeArchiveConfirm'), /trapModalFocus\(\$\('modal-archive'\)\)/)
  assert.match(sliceBetween(app, 'function closeArchiveConfirm()', '\nasync function confirmArchiveSession'), /releaseModalFocus\(\)/)
})

/* ---------- C1-15: fs rows ---------- */

test('C1-15: fs rows are real buttons; non-preview files announce Download <name>', () => {
  const render = sliceBetween(app, 'function renderFs(', '\nfunction fsIconSvg')
  assert.match(render, /<button type="button" class="fs-row"/, 'row is a <button> (native Enter/Space activation)')
  assert.doesNotMatch(render, /<div class="fs-row"/)
  assert.match(render, /fsRowAriaLabel\(e\.name, isDir, preview\)/)
  assert.match(render, /addEventListener\('click', \(\) => fsOpenEntry\(row\.dataset\.name, row\.dataset\.type, Number\(row\.dataset\.size\)\)\)/)

  const context = vm.createContext({ t: key => (key === 'fs.download' ? 'Download' : key) })
  vm.runInContext(sliceBetween(app, 'function fsRowAriaLabel(', '\nfunction renderFs('), context)
  assert.equal(context.fsRowAriaLabel('archive.zip', false, false), 'Download archive.zip')
  assert.equal(context.fsRowAriaLabel('notes.md', false, true), null, 'previewable files do not announce a download')
  assert.equal(context.fsRowAriaLabel('src', true, false), null, 'directories do not announce a download')

  const rowCss = ruleBodies(css, '.fs-row')[0] || ''
  assert.match(rowCss, /width:\s*100%/, 'button row stretches like the old div row')
  assert.match(rowCss, /text-align:\s*left/)
})

/* ---------- C1-16: progressbar ---------- */

test('C1-16: progress track carries progressbar semantics and the live text is polite', () => {
  assert.match(html, /id="fs-progress-track"[^>]*role="progressbar"[^>]*aria-valuemin="0"[^>]*aria-valuemax="100"[^>]*aria-valuenow="0"/)
  assert.match(html, /id="fs-progress-live"[^>]*aria-live="polite"/)
  /* visual percent text itself must not be the live region (it updates unthrottled) */
  const textTag = html.slice(html.indexOf('id="fs-progress-text"'))
  assert.doesNotMatch(textTag.slice(0, textTag.indexOf('>')), /aria-live/)
  for (const key of ['fs.progressLabel']) {
    assert.ok(html.split(`'${key}':`).length - 1 >= 2, `${key} must exist in zh and en dictionaries`)
  }
})

test('C1-16: aria-valuenow follows the bar while the live announcement is throttled to ~500ms', () => {
  let now = 1000
  const elements = new Map()
  const make = id => ({
    id,
    style: {},
    textContent: '',
    attrs: {},
    classList: makeClassList(id === 'fs-progress' ? ['hidden'] : []),
    setAttribute(key, value) { this.attrs[key] = value },
  })
  for (const id of ['fs-progress', 'fs-progress-bar', 'fs-progress-track', 'fs-progress-text', 'fs-progress-live']) elements.set(id, make(id))
  const context = vm.createContext({
    $: id => elements.get(id) || null,
    fmtSize: value => `${value}B`,
    Date: { now: () => now },
  })
  vm.runInContext(sliceBetween(app, 'let fsProgressLiveAt', '\nfunction setFsButtons('), context)

  context.showFsProgress(10, 10, 100)
  assert.equal(elements.get('fs-progress-track').attrs['aria-valuenow'], '10')
  assert.equal(elements.get('fs-progress-live').textContent, '10%', 'first update announces immediately')
  assert.match(elements.get('fs-progress-text').textContent, /^10% · 10B \/ 100B$/)

  now += 100
  context.showFsProgress(20, 20, 100)
  assert.equal(elements.get('fs-progress-track').attrs['aria-valuenow'], '20', 'valuenow is not throttled')
  assert.equal(elements.get('fs-progress-live').textContent, '10%', 'live text throttled inside 500ms window')
  assert.match(elements.get('fs-progress-text').textContent, /^20%/, 'visual text still updates')

  now += 500
  context.showFsProgress(30, 30, 100)
  assert.equal(elements.get('fs-progress-live').textContent, '30%', 'live text announces again after the window')

  context.hideFsProgress()
  assert.equal(elements.get('fs-progress-track').attrs['aria-valuenow'], '0')
})

/* ---------- C1-18: whale trigger requires the empty area itself ---------- */

test('C1-18: pure predicate requires an empty-state node in the click chain', () => {
  const base = { theme: 'fish', playing: false, reducedMotion: false, hasEmptyState: true, hasSelection: false }
  const outsideChain = [{ tag: 'div', classes: ['stat-strip'] }, { tag: 'body', classes: [] }]
  assert.equal(whale.isTriggerTarget({ ...base, chain: outsideChain }), false,
    'a visible empty state elsewhere in the page no longer triggers the whale')
  const emptyChain = [{ tag: 'div', classes: ['history-empty'] }, { tag: 'body', classes: [] }]
  assert.equal(whale.isTriggerTarget({ ...base, chain: emptyChain }), true)
  const homeEmptyChain = [{ tag: 'span', classes: [] }, { tag: 'div', id: 'home-empty', classes: [] }]
  assert.equal(whale.isTriggerTarget({ ...base, chain: homeEmptyChain }), true)
  assert.equal(whale.isTriggerTarget({ ...base, chain: [{ tag: 'div', id: 'home-empty', classes: ['hidden'] }] }), false,
    'hidden home-empty does not count')
  assert.equal(whale.isTriggerTarget({ ...base, chain: emptyChain, inEmptyState: false }), false,
    'explicit inEmptyState=false (adapter closest() miss) wins over the chain')
  assert.equal(whale.isEmptyChain(emptyChain), true)
  assert.equal(whale.isEmptyChain(outsideChain), false)
})

test('C1-18: adapter requires target.closest(EMPTY_SELECTOR); a click on stats/header with an empty state present does not breach', () => {
  const fakeClassList = () => {
    const set = new Set()
    return { add: n => set.add(n), remove: n => set.delete(n), contains: n => set.has(n) }
  }
  const makeNode = (tag, classes, parent, closestResult) => ({
    tagName: tag.toUpperCase(),
    classList: classes,
    parentElement: parent,
    getAttribute: key => (key === 'id' ? null : null),
    closest: () => closestResult,
  })
  const emptyEl = { getClientRects: () => [{}] }
  const bodyNode = makeNode('body', [], null, null)
  const insideTarget = makeNode('div', [], makeNode('div', ['history-empty'], bodyNode, emptyEl), emptyEl)
  const outsideTarget = makeNode('div', ['stat-strip'], bodyNode, null)

  const created = []
  const listeners = new Map()
  const doc = {
    documentElement: { getAttribute: () => 'fish', dataset: { theme: 'fish' } },
    body: { append(el) { this.children = [...(this.children || []), el] } },
    createElement: () => {
      const el = {
        className: '', innerHTML: '', attrs: {}, classList: fakeClassList(),
        setAttribute(k, v) { this.attrs[k] = v },
        addEventListener() {}, removeEventListener() {}, remove() {},
      }
      created.push(el)
      return el
    },
    querySelectorAll: () => [emptyEl],
    querySelector: () => emptyEl,
    addEventListener: (type, fn) => listeners.set(type, [...(listeners.get(type) || []), fn]),
    removeEventListener: (type, fn) => listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn)),
  }
  const win = { matchMedia: () => ({ matches: false }), getSelection: () => ({ isCollapsed: true }) }
  const instance = whale.init({ document: doc, window: win })
  assert.ok(instance)
  try {
    const click = target => (listeners.get('click') || []).forEach(fn => fn({ type: 'click', target }))
    click(outsideTarget)
    assert.equal(created.length, 0, 'click outside the empty area (stats/header) does not create the whale even while an empty state is visible')
    click(insideTarget)
    assert.equal(created.length, 1, 'click inside the empty area breaches')
    assert.equal(instance.isPlaying(), true)
  } finally {
    instance.destroy()
  }
})

/* ---------- C1-09: connect hero ---------- */

test('C1-09: connect hero sits at the top of home, hidden by default, with Scan QR primary + Paste link + host command chip', () => {
  const homeAt = html.indexOf('id="view-home"')
  const heroAt = html.indexOf('id="connect-hero"')
  const listAt = html.indexOf('id="session-list"')
  assert.ok(homeAt > 0 && heroAt > homeAt && heroAt < listAt, 'hero is inside view-home above the session list')
  const heroTag = html.slice(heroAt, html.indexOf('>', heroAt))
  assert.match(heroTag, /class="[^"]*\bconnect-hero\b[^"]*\bhidden\b/, 'hero starts hidden (shown only without a token)')
  const hero = html.slice(heroAt, html.indexOf('id="session-list"', heroAt))
  assert.match(hero, /<p[^>]*class="connect-hero-desc"[^>]*data-i18n="connect\.heroDesc"/, 'one-sentence pitch')
  const scanTag = hero.slice(hero.indexOf('id="connect-hero-scan"'))
  assert.match(scanTag.slice(0, scanTag.indexOf('>')), /class="[^"]*\bprimary\b/, 'Scan QR is primary')
  assert.match(hero, /id="connect-hero-paste"[^>]*data-i18n="settings\.pastePairLink"|data-i18n="settings\.pastePairLink"[^>]*id="connect-hero-paste"/, 'Paste link is the secondary action')
  assert.match(hero, /<code class="[^"]*pairing-computer-command[^"]*"[^>]*>dsh plugin --profile web add dsh-remote-plugin@latest<\/code>/, 'mono chip with the existing host command')
  for (const key of ['connect.heroDesc', 'connect.scanQr']) {
    assert.ok(html.split(`'${key}':`).length - 1 >= 2, `${key} must exist in zh and en dictionaries`)
  }
})

test('C1-09: hero visibility follows token presence and its buttons reuse scanPair / pastePairLink (no new pairing logic)', () => {
  const hero = { classList: makeClassList(['hidden']) }
  const context = vm.createContext({ $: id => (id === 'connect-hero' ? hero : null), state: { token: '' } })
  vm.runInContext(sliceBetween(app, 'function updateConnectHero()', '\nfunction showView('), context)
  context.updateConnectHero()
  assert.equal(hero.classList.contains('hidden'), false, 'no token -> hero visible')
  context.state.token = 'secret'
  context.updateConnectHero()
  assert.equal(hero.classList.contains('hidden'), true, 'token present -> hero hidden')

  assert.match(app, /\$\('connect-hero-scan'\)\?\.addEventListener\('click', \(\) => scanPair\('CAMERA'\)\)/)
  assert.match(app, /\$\('connect-hero-paste'\)\?\.addEventListener\('click', \(\) => pastePairLink\(\)\)/)
  assert.match(app, /\$\('btn-paste-pair'\)\?\.addEventListener\('click', \(\) => pastePairLink\(\)\)/, 'settings paste button shares the same handler')
  const paste = sliceBetween(app, 'async function pastePairLink()', '\n/**')
  assert.match(paste, /applyPairUrl\(text, \{ confirmExisting: true \}\)/, 'paste reuses applyPairUrl verbatim')
  assert.match(sliceBetween(app, 'function showView(', '\nconst SETTINGS_GROUPS'), /updateConnectHero\(\)/, 'hero refreshes when home is shown')
  assert.match(sliceBetween(app, 'function applyPairUrl(', '\n/** 拍照'), /updateConnectHero\(\)/, 'hero hides right after pairing')
})

/* ---------- C1-08: settings search ---------- */

test('C1-08: settings-home carries the search field + results box on top, with zh/en copy', () => {
  const homeAt = html.indexOf('id="settings-home"')
  const inputAt = html.indexOf('id="settings-search-input"', homeAt)
  const firstGroupAt = html.indexOf('data-settings-group="general"', homeAt)
  assert.ok(homeAt > 0 && inputAt > homeAt && inputAt < firstGroupAt, 'search field is at the top of settings-home, above the groups')
  assert.match(html.slice(inputAt - 200, html.indexOf('>', inputAt)), /data-i18n-placeholder="settings\.searchPlaceholder"/)
  assert.match(html, /id="settings-search-results"[^>]*class="[^"]*\bsettings-search-results\b[^"]*\bhidden\b/)
  for (const key of ['settings.searchPlaceholder', 'settings.searchEmpty']) {
    assert.ok(html.split(`'${key}':`).length - 1 >= 2, `${key} must exist in zh and en dictionaries`)
  }
  assert.match(css, /#settings-home\.settings-search-active\s*>\s*\*:not\(\.settings-search\)\s*\{[^}]*display:\s*none/)
  assert.match(css, /\.settings-search-highlight\s*\{[^}]*outline:/)
})

function fakeSettingsRow({ text, title, desc, group = null, pageId = null, back = false, hidden = false, settingsGroup = null }) {
  const titleEl = title ? { textContent: title } : null
  const descEl = desc ? { textContent: desc } : null
  return {
    textContent: text,
    dataset: settingsGroup ? { settingsGroup } : {},
    hidden,
    querySelector(selector) {
      if (selector.includes('setting-name')) return titleEl
      if (selector.includes('setting-desc')) return descEl
      return null
    },
    querySelectorAll: () => [],
    hasAttribute: name => name === 'data-settings-back' && back,
    closest(selector) {
      if (selector.includes('settings-search')) return null
      if (selector.includes('data-settings-back')) return back ? {} : null
      if (selector.includes('settings-page-')) return pageId ? { id: pageId } : null
      return null
    },
  }
}

test('C1-08: DOM-scan index covers rows from every subpage (workflow-restructure proof), skips back/hidden rows, resolves the owning page', () => {
  const rows = [
    fakeSettingsRow({ text: 'AI cleanup for dictated text tidy dictated text with your own API', title: 'AI cleanup for dictated text', desc: 'tidy dictated text with your own API', pageId: 'settings-page-general' }),
    fakeSettingsRow({ text: 'App lock timeout require fingerprint again after background time', title: 'App lock timeout', desc: 'require fingerprint again after background time', pageId: 'settings-page-notify' }),
    fakeSettingsRow({ text: 'Hosts and connections', title: 'Hosts and connections', settingsGroup: 'servers' }),
    fakeSettingsRow({ text: 'Back', title: 'Back', back: true, pageId: 'settings-page-general' }),
    fakeSettingsRow({ text: 'Steer send (hidden legacy row)', title: 'Steer send', hidden: true, pageId: 'settings-page-general' }),
  ]
  const context = vm.createContext({
    document: { querySelectorAll: selector => { assert.match(selector, /#view-settings/); return rows } },
    $: () => ({}),
  })
  vm.runInContext(sliceBetween(app, 'function settingsSearchText(', '\nfunction filterSettingsSearchEntries('), context)
  const entries = context.buildSettingsSearchIndex()
  assert.equal(entries.length, 3, 'back row and hidden row are excluded, subpage rows are indexed')
  const byTitle = Object.fromEntries(entries.map(entry => [entry.title, entry]))
  assert.equal(byTitle['AI cleanup for dictated text'].group, 'general', 'row group resolved from its settings subpage')
  assert.equal(byTitle['App lock timeout'].group, 'notify')
  assert.equal(byTitle['Hosts and connections'].group, 'servers', 'group-link rows keep their data-settings-group')
  assert.match(byTitle['App lock timeout'].haystack, /fingerprint/, 'haystack includes the description text')
})

test('C1-08: filter matches i18n names/descriptions case-insensitively, multi-term, and empty query returns nothing (groups show again)', () => {
  const context = vm.createContext({})
  vm.runInContext(sliceBetween(app, 'function filterSettingsSearchEntries(', '\nfunction clearSettingsSearchHighlight('), context)
  const entries = [
    { title: 'AI cleanup for dictated text', desc: 'tidy dictated text', haystack: 'ai cleanup for dictated text tidy dictated text' },
    { title: 'App lock timeout', desc: 'fingerprint again', haystack: 'app lock timeout fingerprint again' },
    { title: 'Theme', desc: 'colour palette', haystack: 'theme colour palette' },
  ]
  /* spread first: vm-realm arrays fail deepStrictEqual prototype checks */
  const titles = query => [...context.filterSettingsSearchEntries(entries, query)].map(e => e.title)
  assert.deepEqual(titles('dictation'), [])
  assert.deepEqual(titles('dictated'), ['AI cleanup for dictated text'])
  assert.deepEqual(titles('DICTATED'), ['AI cleanup for dictated text'], 'case-insensitive')
  assert.deepEqual(titles('lock fingerprint'), ['App lock timeout'], 'every term must match name or description')
  assert.deepEqual([...context.filterSettingsSearchEntries(entries, '  ')], [], 'empty query -> no results (caller restores the groups)')
})

test('C1-08: choosing a result navigates to its subpage, opens disclosure ancestors and highlights the row', () => {
  assert.match(app, /\$\('settings-search-input'\)\?\.addEventListener\('input'/)
  const open = sliceBetween(app, 'function openSettingsSearchResult(', '\nfunction renderSettingsSearchResults(')
  assert.match(open, /showSettingsPage\(group\)/, 'result navigates into the owning subpage')
  assert.match(open, /highlightSettingsSearchRow\(entry\.el\)/, 'result highlights its row')
  const highlight = sliceBetween(app, 'function highlightSettingsSearchRow(', '\nfunction openSettingsSearchResult(')
  assert.match(highlight, /settings-search-highlight/)
  assert.match(highlight, /\.open\s*=\s*true/, 'closed workflow disclosures are opened so the row is visible')
  assert.match(highlight, /scrollIntoView/)
  const render = sliceBetween(app, 'function renderSettingsSearchResults(', '\nfunction updateConn(')
  assert.match(render, /settings-search-active/, 'active query hides the group list; empty query removes the class and the results box')
})

test('C1-08: workflow restructure compatibility - index is scanned from the live DOM at search time, not from home children', () => {
  const build = sliceBetween(app, 'function buildSettingsSearchIndex()', '\nfunction filterSettingsSearchEntries(')
  assert.match(build, /document\.querySelectorAll\('#view-settings /, 'scan covers settings-home and all settings-page-* subpages wherever workflow.js moved the rows')
  assert.match(build, /closest\?\.\('\[id\^="settings-page-"\]'\)/, 'owning subpage resolved from the live ancestor after restructuring')
})
