'use strict'

/* Whale breach (Blue Fat Fish click easter egg): source assertions on the
 * fish skin + JS wiring, and unit tests of the pure trigger predicate /
 * DOM init through fakes. No jsdom, no device. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const skin = read('public/skins/blue-fish/skin.css')
const js = read('public/whale-breach.js')
const api = require('../public/whale-breach.js')

/* Extract the brace-balanced block starting at the first `{` at/after index. */
function blockFrom(source, start) {
  const open = source.indexOf('{', start)
  assert.notEqual(open, -1, 'block opening brace missing')
  let depth = 1
  let index = open + 1
  for (; depth && index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') depth -= 1
  }
  assert.equal(depth, 0, 'unbalanced braces')
  return { body: source.slice(open + 1, index - 1), start: open, end: index }
}

const NO_PREFERENCE = '@media (prefers-reduced-motion: no-preference)'
const mediaAt = skin.indexOf(NO_PREFERENCE)
const mediaBlock = blockFrom(skin, mediaAt)
const skinOutsideMedia = skin.slice(0, mediaAt) + skin.slice(mediaBlock.end)

function keyframesBlock(name) {
  const at = skin.indexOf(`@keyframes ${name}`)
  assert.notEqual(at, -1, `@keyframes ${name} missing`)
  assert.ok(at > mediaAt && at < mediaBlock.end, `@keyframes ${name} must live inside the no-preference media block`)
  return blockFrom(skin, at).body
}

/* ---------------- pure trigger predicate ---------------- */

const plainChain = [
  { tag: 'div', classes: ['history-empty'] },
  { tag: 'div', classes: ['history'] },
  { tag: 'body', classes: [] },
]

function triggerInput(overrides = {}) {
  return {
    theme: 'fish',
    playing: false,
    reducedMotion: false,
    hasEmptyState: true,
    hasSelection: false,
    chain: plainChain,
    ...overrides,
  }
}

test('isTriggerTarget: fish theme + empty state + blank click plays', () => {
  assert.equal(api.isTriggerTarget(triggerInput()), true)
})

test('isTriggerTarget: other themes never trigger', () => {
  for (const theme of ['dark', 'light', 'mono', 'penguin', '', undefined]) {
    assert.equal(api.isTriggerTarget(triggerInput({ theme })), false, String(theme))
  }
})

test('isTriggerTarget: no empty state, already playing, reduced motion, or text selection blocks the breach', () => {
  assert.equal(api.isTriggerTarget(triggerInput({ hasEmptyState: false })), false)
  assert.equal(api.isTriggerTarget(triggerInput({ playing: true })), false)
  assert.equal(api.isTriggerTarget(triggerInput({ reducedMotion: true })), false)
  assert.equal(api.isTriggerTarget(triggerInput({ hasSelection: true })), false)
  assert.equal(api.isTriggerTarget(triggerInput({ chain: [] })), false)
  assert.equal(api.isTriggerTarget(triggerInput({ chain: null })), false)
  assert.equal(api.isTriggerTarget(null), false)
})

test('isTriggerTarget: clicks on controls (or inside the composer) never trigger', () => {
  const controlChains = [
    [{ tag: 'button', classes: [] }, { tag: 'div', classes: [] }],
    [{ tag: 'span', classes: [] }, { tag: 'button', classes: [] }],
    [{ tag: 'a', classes: [] }],
    [{ tag: 'input', classes: [] }],
    [{ tag: 'textarea', classes: ['composer-input'] }],
    [{ tag: 'select', classes: [] }],
    [{ tag: 'div', classes: [], role: 'button' }],
    [{ tag: 'div', classes: ['composer-send'] }, { tag: 'div', classes: ['composer'] }],
    [{ tag: 'span', classes: [] }, { tag: 'div', classes: ['composer'] }, { tag: 'div', classes: [] }],
  ]
  for (const chain of controlChains) {
    assert.equal(api.isTriggerTarget(triggerInput({ chain })), false, JSON.stringify(chain))
    assert.equal(api.isControlChain(chain), true, JSON.stringify(chain))
  }
  assert.equal(api.isControlChain(plainChain), false)
})

test('whale markup is an inline SVG silhouette with separate body and tail groups', () => {
  assert.match(api.WHALE_HTML, /<svg\b[^>]*viewBox="0 0 128 72"/)
  assert.match(api.WHALE_HTML, /class="whale-body"/)
  assert.match(api.WHALE_HTML, /<g class="whale-tail"><path d="M/)
  assert.match(api.WHALE_HTML, /d="M\d/)
})

/* ---------------- DOM init through fakes ---------------- */

function fakeClassList() {
  const set = new Set()
  return {
    added: [],
    removed: [],
    add(name) { this.added.push(name); set.add(name) },
    remove(name) { this.removed.push(name); set.delete(name) },
    contains: name => set.has(name),
    [Symbol.iterator]: () => set[Symbol.iterator](),
  }
}

function fakeElement(tag) {
  const listeners = new Map()
  return {
    tagName: tag.toUpperCase(),
    classList: fakeClassList(),
    className: '',
    innerHTML: '',
    attrs: {},
    parentElement: null,
    removed: false,
    setAttribute(key, value) { this.attrs[key] = value },
    getAttribute(key) { return key === 'role' ? null : (this.attrs[key] ?? null) },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(fnMatch => fnMatch !== fn)) },
    fire(type, event = {}) { for (const fn of [...(listeners.get(type) || [])]) fn({ type, ...event }) },
    listenerCount: type => (listeners.get(type) || []).length,
    remove() { this.removed = true },
  }
}

const fakeNode = (tag, classes = [], parent = null, role = null) => ({
  tagName: tag.toUpperCase(),
  classList: classes,
  getAttribute: key => (key === 'role' ? role : null),
  parentElement: parent,
})

function fakeHost({ theme = 'fish', empty = true, emptyVisible = true, reduced = false, selectionCollapsed = true } = {}) {
  const created = []
  const listeners = new Map()
  const doc = {
    documentElement: {
      getAttribute: key => (key === 'data-theme' ? theme : null),
      dataset: { theme },
    },
    body: {
      children: [],
      append(el) { this.children.push(el) },
    },
    createElement(tag) { const el = fakeElement(tag); created.push(el); return el },
    querySelector: selector => (empty ? { selector, getClientRects: () => (emptyVisible ? [{}] : []) } : null),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(fnMatch => fnMatch !== fn)) },
  }
  const win = {
    matchMedia: query => ({ matches: reduced && query.includes('reduce') && !query.includes('no-preference') }),
    getSelection: () => ({ isCollapsed: selectionCollapsed }),
  }
  return {
    doc,
    win,
    created,
    click(target) { for (const fn of [...(listeners.get('click') || [])]) fn({ type: 'click', target }) },
    clickListeners: () => (listeners.get('click') || []).length,
  }
}

/* C1-18: a triggering blank click must land inside the empty area itself
 * (.history-empty in its ancestor chain), not just on a page showing one. */
const blankTarget = () => fakeNode('div', ['history-empty-text'], fakeNode('div', ['history-empty'], fakeNode('div', ['history'], fakeNode('div', ['history-wrap']))))
const outsideEmptyTarget = () => fakeNode('div', ['stat-strip'], fakeNode('div', ['history-wrap']))

test('init: blank click in an empty fish state creates the whale once and plays; repeat click while playing is ignored', () => {
  const host = fakeHost()
  const instance = api.init({ document: host.doc, window: host.win })
  assert.ok(instance)
  try {
    host.click(blankTarget())
    assert.equal(host.created.length, 1, 'whale element created lazily on first trigger')
    const el = host.created[0]
    assert.equal(el.className, 'whale-breach')
    assert.equal(el.attrs['aria-hidden'], 'true')
    assert.match(el.innerHTML, /whale-tail/)
    assert.equal(el.classList.contains('playing'), true)
    assert.equal(instance.isPlaying(), true)

    host.click(blankTarget())
    assert.equal(host.created.length, 1, 'element is created only once')
    assert.equal(el.classList.added.filter(name => name === 'playing').length, 1, 'second click during playback is ignored')

    el.fire('animationend', { animationName: 'whale-tail-wag' })
    assert.equal(instance.isPlaying(), true, 'tail wag (infinite) never ends the breach')

    el.fire('animationend', { animationName: 'whale-breach' })
    assert.equal(instance.isPlaying(), false)
    assert.equal(el.classList.contains('playing'), false)

    host.click(blankTarget())
    assert.equal(el.classList.contains('playing'), true, 'a later blank click replays on the same element')
    el.fire('animationcancel', { animationName: 'whale-breach' })
    assert.equal(instance.isPlaying(), false, 'animationcancel also stops playback')
  } finally {
    instance.destroy()
  }
  assert.equal(host.created[0].removed, true, 'destroy removes the whale element')
  assert.equal(host.clickListeners(), 0, 'destroy removes the click listener')
})

test('init: control clicks, non-fish themes, non-empty states and reduced motion never create the whale', () => {
  const scenarios = [
    { host: fakeHost(), target: outsideEmptyTarget() },
    { host: fakeHost(), target: fakeNode('span', [], fakeNode('button', [])) },
    { host: fakeHost(), target: fakeNode('div', ['composer'], fakeNode('div', [])) },
    { host: fakeHost({ theme: 'dark' }), target: blankTarget() },
    { host: fakeHost({ empty: false }), target: blankTarget() },
    { host: fakeHost({ emptyVisible: false }), target: blankTarget() },
    { host: fakeHost({ reduced: true }), target: blankTarget() },
    { host: fakeHost({ selectionCollapsed: false }), target: blankTarget() },
  ]
  for (const { host, target } of scenarios) {
    const instance = api.init({ document: host.doc, window: host.win })
    assert.ok(instance)
    host.click(target)
    assert.equal(host.created.length, 0, 'no whale element created')
    instance.destroy()
  }
})

test('init is idempotent and safe without a document', () => {
  assert.equal(api.init(), null, 'no document: no-op instead of throwing')
  const host = fakeHost()
  const first = api.init({ document: host.doc, window: host.win })
  const second = api.init({ document: host.doc, window: host.win })
  assert.equal(first, second)
  assert.equal(host.clickListeners(), 1)
  first.destroy()
})

/* ---------------- skin CSS source assertions ---------------- */

test('breach CSS: all whale keyframes live inside the prefers-reduced-motion no-preference gate', () => {
  assert.notEqual(mediaAt, -1, 'no-preference media block missing')
  assert.doesNotMatch(skinOutsideMedia, /@keyframes\s+whale-/, 'whale keyframes outside the media gate')
  assert.doesNotMatch(skinOutsideMedia, /animation:\s*whale-/, 'whale animation outside the media gate')
  assert.match(mediaBlock.body, /@keyframes whale-breach/)
  assert.match(mediaBlock.body, /@keyframes whale-tail-wag/)
})

test('breach CSS: every selector is scoped to the fish theme (one display:none safety rule aside)', () => {
  for (const match of skin.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const [, selectorText, body] = match
    if (!selectorText.includes('.whale-')) continue
    for (const rawPart of selectorText.split(',').map(value => value.trim()).filter(Boolean)) {
      /* The flat rule regex merges an @media prelude into the next selector. */
      const part = rawPart
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .trim()
        .replace(/^@media[^{]*\)\s*/, '')
      if (!part.includes('.whale-')) continue
      const safetyRule = part === '.whale-breach' && body.trim() === 'display: none;'
      assert.ok(
        safetyRule || part.startsWith('html[data-theme="fish"]'),
        `unscoped whale selector: ${part}`,
      )
    }
  }
})

test('breach CSS: breach arc is transform/opacity only, rotate ≤12deg, opacity peak 0.18–0.30, duration 4–6s', () => {
  const body = keyframesBlock('whale-breach')
  assert.doesNotMatch(body, /\b(top|left|right|bottom|width|height|margin|padding):/, 'keyframe animates layout properties')
  const rotates = [...body.matchAll(/rotate\((-?[\d.]+)deg\)/g)].map(match => Math.abs(Number(match[1])))
  assert.ok(rotates.length >= 2, 'breach arc rotates')
  assert.ok(Math.max(...rotates) <= 12, `rotate peak ${Math.max(...rotates)}deg exceeds 12deg`)
  const opacities = [...body.matchAll(/opacity:\s*([\d.]+)/g)].map(match => Number(match[1]))
  const peak = Math.max(...opacities)
  assert.ok(peak >= 0.18 && peak <= 0.3, `opacity peak ${peak} outside 0.18–0.30`)
  const duration = skin.match(/animation:\s*whale-breach\s+([\d.]+)s/)
  assert.ok(duration, 'whale-breach animation shorthand missing')
  const seconds = Number(duration[1])
  assert.ok(seconds >= 4 && seconds <= 6, `breach duration ${seconds}s outside 4–6s`)
  assert.match(skin, /translateY\(/)
})

test('breach CSS: tail wags −7deg/+6deg at 1.6s during the breach only', () => {
  assert.match(skin, /\.playing\s+\.whale-tail\s*\{[^}]*animation:\s*whale-tail-wag\s+1\.6s/)
  const wag = keyframesBlock('whale-tail-wag')
  assert.match(wag, /rotate\(-7deg\)/)
  assert.match(wag, /rotate\(6deg\)/)
})

test('breach CSS: grayscale during playback, will-change only while playing, layer under content', () => {
  assert.match(skin, /\.playing\s+svg\s*\{[^}]*filter:\s*grayscale\(1\)/)
  for (const match of skin.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!match[2].includes('will-change')) continue
    assert.match(match[1], /\.playing\b/, `will-change outside .playing: ${match[1].trim()}`)
  }
  assert.match(skin, /html\[data-theme="fish"\]\s+\.whale-breach\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*-1;[^}]*pointer-events:\s*none;/)
  assert.match(skin, /html\[data-theme="fish"\]\s+\.whale-breach\s+svg\s*\{[^}]*opacity:\s*0;/, 'whale is hidden at rest')
})

test('theme parity: no other skin references the whale breach', () => {
  const skinsRoot = path.join(ROOT, 'public/skins')
  for (const entry of fs.readdirSync(skinsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'blue-fish') continue
    const file = path.join(skinsRoot, entry.name, 'skin.css')
    if (!fs.existsSync(file)) continue
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /whale-breach|whale-tail-wag/, entry.name)
  }
})

/* ---------------- JS + wiring source assertions ---------------- */

test('whale-breach.js: control filter, fish theme and empty-state selectors are literal', () => {
  assert.ok(js.includes("button,a,input,select,textarea,[role=\"button\"],.composer"))
  assert.ok(js.includes('#home-empty:not(.hidden)'))
  assert.ok(js.includes('.history-empty'))
  assert.match(js, /getAttribute\?\.\('data-theme'\)|dataset\?\.theme/)
  assert.ok(js.includes("'fish'"))
  assert.match(js, /animationend/)
  assert.doesNotMatch(js, /setInterval|setTimeout/, 'no timers: event-driven only, nothing runs at idle')
  assert.doesNotMatch(js, /require\(|import\s/, 'zero dependencies')
})

test('wiring: script tag before app.js and a typeof-guarded init call in app.js boot', () => {
  const html = read('public/index.html')
  const scriptAt = html.indexOf('src="whale-breach.js"')
  const appAt = html.indexOf('src="app.js"')
  assert.notEqual(scriptAt, -1, 'whale-breach.js script tag missing')
  assert.ok(scriptAt < appAt, 'whale-breach.js must load before app.js')
  assert.match(read('public/app.js'), /typeof window !== 'undefined'\)\s*window\.DshWhaleBreach\?\.init\?\.\(\)/)
})
