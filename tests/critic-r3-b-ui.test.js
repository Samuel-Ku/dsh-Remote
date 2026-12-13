'use strict'

// Critic round-3 branch B: C3-02 (touch leftovers >=44px), C3-04 (connect-hero
// before home search on a fresh profile), C3-05 (FAB bottom clearance on the
// home view), C3-06 (Ready section reads a persisted per-session diffstat, so
// membership no longer depends on the current session).
// Seams: static HTML/CSS contracts plus the pure home classifiers sliced out
// of app.js (same pattern as critic-r2-b-ui.test.js).

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8')
const app = read('public/app.js')
const html = read('public/index.html')
const styles = read('public/styles.css')
const workflowCss = read('public/workflow.css')

function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

function functionSection(source, name) {
  const start = source.search(new RegExp('(?:async )?function ' + name + '\\('))
  assert.ok(start >= 0, `function ${name} exists`)
  const end = source.indexOf('\n}', start)
  assert.ok(end > start, `function ${name} closes`)
  return source.slice(start, end + 2)
}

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

// Every CSS rule whose selector text contains `needle`, as {selector, body}.
function rulesWith(source, needle) {
  const rules = []
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1].includes(needle)) rules.push({ selector: match[1].trim(), body: match[2] })
  }
  return rules
}

// Sum of the plain px constants in a declaration value (vars ignored).
function pxConstantSum(value) {
  return [...String(value).matchAll(/([\d.]+)px/g)].reduce((sum, m) => sum + Number(m[1]), 0)
}

/* ---------- C3-04: connect-hero leads the home view on a fresh profile ---------- */

test('C3-04: connect-hero precedes the home search host in DOM order, hero actions intact', () => {
  const homeStart = html.indexOf('id="view-home"')
  const heroAt = html.indexOf('id="connect-hero"', homeStart)
  const searchAt = html.indexOf('id="home-session-search-host"', homeStart)
  assert.ok(heroAt !== -1 && searchAt !== -1, 'both hero and home search host exist in the home view')
  assert.ok(heroAt < searchAt, 'connect-hero is before #home-session-search-host in DOM order (first screen without a token)')

  const heroBlock = html.slice(heroAt, html.indexOf('</section>', heroAt))
  for (const id of ['connect-hero-scan', 'connect-hero-paste']) {
    assert.ok(heroBlock.includes(`id="${id}"`), `hero keeps ${id}`)
  }
  assert.ok(heroBlock.includes('dsh plugin --profile web add dsh-remote-plugin@latest'),
    'hero keeps the pairing command visible to a fresh profile')
  assert.match(heroBlock, /class="connect-hero hidden"/, 'hero still starts hidden until updateConnectHero runs')

  const update = functionSection(app, 'updateConnectHero')
  assert.match(update, /classList\.toggle\('hidden',\s*!!state\.token\)/,
    'hero visibility still keyed only on the stored token (with a token the search host leads)')
})

/* ---------- C3-05: FAB occlusion - home content gains >=64px bottom clearance ---------- */

test('C3-05: #view-home carries at least 64px bottom clearance in styles.css and workflow.css', () => {
  const declaredClearance = (label, source, needle) => {
    const bodies = rulesWith(source, needle)
      .filter(rule => !rule.selector.includes('btn-new-session'))
      .map(rule => /padding-bottom\s*:\s*([^;]+);/.exec(rule.body)?.[1])
      .filter(Boolean)
    assert.ok(bodies.length, `${label}: a #view-home padding-bottom clearance rule exists`)
    for (const value of bodies) {
      assert.ok(pxConstantSum(value) >= 64,
        `${label}: #view-home bottom clearance is at least 64px (48 FAB + 16 gap), got: ${value.trim()}`)
    }
    return bodies
  }
  declaredClearance('styles.css (non-mobile widths, no bottom nav)', styles, '#view-home')
  declaredClearance('workflow.css (mobile-ui)', workflowCss, '#view-home')

  // The clearance belongs to the home view container, never to body/main
  // globally, so the session view keeps its own bottom spacing untouched.
  const clearanceRules = rulesWith(workflowCss, '#view-home')
    .filter(rule => rule.body.includes('48px + 16px'))
  assert.ok(clearanceRules.length >= 1, 'workflow.css declares the 48+16 clearance on #view-home')
  for (const rule of rulesWith(workflowCss, 'body').concat(rulesWith(workflowCss, '#main'))) {
    const selector = rule.selector.split('\n').at(-1).trim()
    if (selector.includes('#view-home')) continue
    assert.ok(!rule.body.includes('48px + 16px'),
      `body/main rules do not carry the FAB clearance (got selector: ${selector})`)
  }
  assert.match(workflowCss, /padding-bottom\s*:\s*calc\(var\(--mobile-nav-height\)\s*\+\s*var\(--dsr-safe-b\)\)/,
    'existing body bottom padding (nav + safe-area) is unchanged')
  assert.match(workflowCss, /\.history\s*\{[^}]*padding-bottom/,
    'session history bottom spacing rules still exist untouched')
})

/* ---------- C3-02: touch leftovers reach a 44px hit area ---------- */

test('C3-02: needs rows, wb sessions and the composer cancel button are at least 44px tall', () => {
  const minHeights = selector => ruleBodies(styles, selector)
    .map(body => pxValue(body, 'min-height')).filter(value => value !== null)
  for (const selector of ['.home-needs-input-row', '.wb-session']) {
    const values = minHeights(selector)
    assert.ok(values.length, `${selector} declares min-height`)
    for (const value of values) assert.ok(value >= 44, `${selector} min-height ${value}px < 44px`)
  }
  const cancel = ruleBodies(styles, '.composer-status #btn-cancel')
    .map(body => pxValue(body, 'min-height')).filter(value => value !== null)
  assert.ok(cancel.length, '#btn-cancel declares min-height')
  for (const value of cancel) assert.ok(value >= 44, `#btn-cancel min-height ${value}px < 44px`)
})

test('C3-02: workflow server icons keep a compact visual but reach a 44px hit area via ::before', () => {
  // Effective hit size = declared box + twice the ::before inset extension.
  const beforeExtension = (needle, axis) => {
    const rules = rulesWith(workflowCss, needle).filter(rule => rule.selector.includes('::before'))
    assert.ok(rules.length, `${needle} has a ::before hit-area extension`)
    const inset = rules.map(rule => axis === 'block'
      ? (/-([\d.]+)px/.exec(/inset-block\s*:\s*([^;]+);/.exec(rule.body)?.[1] || '')?.[1])
      : (/-([\d.]+)px/.exec(/inset\s*:\s*([^;]+);/.exec(rule.body)?.[1] || '')?.[1])
      || (/inset\s*:\s*([^;]+);/.exec(rule.body)?.[1] || '').match(/-([\d.]+)px/)?.[1])
      .filter(Boolean).map(Number)
    assert.ok(inset.length, `${needle} ::before declares a negative inset`)
    return Math.max(...inset)
  }
  const effectiveAtLeast44 = (label, needle, declaredPx, axis) => {
    const extension = beforeExtension(needle, axis)
    const effective = declaredPx + 2 * extension
    assert.ok(effective >= 44, `${label}: ${declaredPx}px box + 2x${extension}px ::before = ${effective}px hit area >= 44px`)
  }

  // Group-head speed/delete icons (and ds-mini there): visual stays 32px.
  const groupIconBodies = rulesWith(workflowCss, '.srv-group-speed')
    .filter(rule => !rule.selector.includes('::before'))
    .map(rule => rule.body)
  assert.ok(groupIconBodies.some(body => /width\s*:\s*32px/.test(body) && /height\s*:\s*32px/.test(body)),
    'srv group icons keep their compact 32px visual')
  effectiveAtLeast44('srv-group-head speed/delete', '.srv-group-speed', 32, 'inset')

  // Server-row edit/delete: visual stays 34px on wide screens.
  const editBodies = rulesWith(workflowCss, '.server-edit')
    .filter(rule => !rule.selector.includes('::before'))
    .map(rule => rule.body)
  assert.ok(editBodies.some(body => /min-width\s*:\s*34px/.test(body) && /min-height\s*:\s*34px/.test(body)),
    'server-edit/del keep their compact 34px visual above the 360px breakpoint')
  effectiveAtLeast44('server-edit/del', '.server-edit', 34, 'inset')

  // Group name: 32px visual row, 44px tall hit area.
  const nameBodies = rulesWith(workflowCss, '.srv-group-name')
    .filter(rule => !rule.selector.includes('::before'))
    .map(rule => rule.body)
  assert.ok(nameBodies.some(body => /min-height\s*:\s*32px/.test(body)),
    'srv-group-name keeps its compact 32px visual row')
  effectiveAtLeast44('srv-group-name', '.srv-group-name', 32, 'block')

  // The <=360px media query no longer shrinks edit/delete below 44px, and the
  // address row keeps its grid areas (no one-column collapse).
  const mediaAt = workflowCss.indexOf('@media (max-width:360px)', workflowCss.indexOf('.server-edit'))
  assert.ok(mediaAt !== -1, 'a max-width:360px media block exists after the server rules')
  const mediaBlock = workflowCss.slice(mediaAt, workflowCss.indexOf('\n}', mediaAt) + 2)
  const mediaEdit = /:is\(\.server-edit,\.server-del\)\s*\{([^}]*)\}/.exec(mediaBlock)?.[1] || ''
  assert.ok(pxValue(mediaEdit, 'min-height') === 44 && pxValue(mediaEdit, 'min-width') === 44,
    `<=360px server-edit/del are 44px, got: ${mediaEdit.trim()}`)
  assert.doesNotMatch(mediaBlock, /30px/, 'no 30px touch target remains in the <=360px block')
  assert.ok(mediaBlock.includes('"url edit del"'), 'server address row keeps its url/edit/del grid areas at 360px')
})

/* ---------- C3-06: Ready reads a persisted per-session diffstat ---------- */

const R3_STR = {
  'home.needsInput': 'Needs input',
  'home.readyToReview': 'Ready to review',
  'home.working': 'Working',
  'home.done': 'Done',
  'sessions.running': 'Running',
  'sessions.statusPending': 'Waiting for your reply',
  'sessions.queueBadge': 'Queue {n}',
  'sessions.goalBadge': 'Goal·{phase}',
}

function fakeLocalStorage() {
  const store = new Map()
  return {
    store,
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
    removeItem: key => { store.delete(key) },
  }
}

function r3Context(storage, overrides = {}) {
  const { state: stateOverride, ...rest } = overrides
  const context = vm.createContext({
    localStorage: storage,
    state: {
      approvals: [], questions: [], queues: {}, current: null,
      runtimeErrors: new Map(), sessionsLoaded: true, sessions: [],
      wbPinned: [],
      ...stateOverride,
    },
    turnDiffController: undefined,
    goalOf: session => session?.goal || null,
    sessionLabelOf: session => session?.title || session?.sessionId,
    sessionWorkspaceName: () => 'alpha',
    sessionWorkspaceLabel: () => '/alpha',
    workspaceForSession: () => null,
    WORKSPACE_UNGROUPED: '__ungrouped__',
    t: (key, params) => {
      let text = R3_STR[key] || key
      for (const [k, v] of Object.entries(params || {})) text = text.replace(`{${k}}`, String(v))
      return text
    },
    esc: value => String(value),
    ...rest,
  })
  const lsStart = app.indexOf('const LS = {')
  const lsEnd = app.indexOf('\n}\n', lsStart)
  assert.ok(lsStart !== -1 && lsEnd !== -1, 'LS storage helper exists in app.js')
  vm.runInContext(
    `${app.slice(lsStart, lsEnd + 3)}\n` +
    `${slice(app, 'function sessionNeedsInput(', 'function sortedSessions()')}\n` +
    'this.persistSessionDiffstat = persistSessionDiffstat;' +
    ' this.persistLiveSessionDiffstat = persistLiveSessionDiffstat;' +
    ' this.persistedSessionDiffstat = persistedSessionDiffstat;' +
    ' this.sessionDiffstatOf = sessionDiffstatOf;' +
    ' this.sessionHomeSection = sessionHomeSection;' +
    ' this.homeStateSections = homeStateSections',
    context)
  return context
}

test('C3-06: diffstat persisted for two sessions survives a reload and ignores state.current', () => {
  const storage = fakeLocalStorage()
  const first = r3Context(storage)
  assert.equal(typeof first.persistSessionDiffstat, 'function', 'persistSessionDiffstat seam exists')
  assert.equal(first.persistSessionDiffstat('sess-1', { added: 4, deleted: 2 }), true, 'sess-1 diffstat persists')
  assert.equal(first.persistSessionDiffstat('sess-2', { added: 0, deleted: 3 }), true, 'sess-2 diffstat persists (deletions only)')
  assert.equal(first.persistSessionDiffstat('sess-3', { added: 0, deleted: 0 }), false, 'an all-zero diffstat is not persisted')
  assert.equal(first.persistedSessionDiffstat('sess-3'), null, 'sess-3 has no persisted diffstat')

  // Reload: a fresh context over the same localStorage, current = sess-2.
  const second = r3Context(storage, { state: { current: 'sess-2' } })
  const roundTripped = second.persistedSessionDiffstat('sess-1')
  assert.equal(roundTripped?.added, 4, 'sess-1 added round-trips through localStorage')
  assert.equal(roundTripped?.deleted, 2, 'sess-1 deleted round-trips through localStorage')
  assert.equal(second.sessionHomeSection({ sessionId: 'sess-1' }), 'ready',
    'non-current sess-1 is Ready to review from the persisted diffstat')
  assert.equal(second.sessionHomeSection({ sessionId: 'sess-2' }), 'ready', 'current sess-2 is Ready too')

  // Switching the current session must not move section membership.
  const sectionIds = items => JSON.parse(JSON.stringify(
    second.homeStateSections(items).map(section => [section.key, section.items.map(s => s.sessionId)])))
  const sectionItems = [{ sessionId: 'sess-1' }, { sessionId: 'sess-2' }, { sessionId: 'sess-9' }]
  const sectionsBefore = sectionIds(sectionItems)
  second.state.current = 'sess-1'
  const sectionsAfter = sectionIds(sectionItems)
  assert.deepEqual(sectionsAfter, sectionsBefore, 'changing state.current does not move any session between sections')
  assert.deepEqual(sectionsAfter, [['ready', ['sess-1', 'sess-2']], ['done', ['sess-9']]],
    'both persisted sessions sit in Ready; the unknown session stays Done')

  // Host-provided diffstat still takes precedence over the persisted map.
  const hostFirst = second.sessionDiffstatOf({ sessionId: 'sess-1', diffstat: { added: 9, deleted: 9 } })
  assert.equal(hostFirst?.added, 9, 'host diffstat wins over the persisted entry (added)')
  assert.equal(hostFirst?.deleted, 9, 'host diffstat wins over the persisted entry (deleted)')
})

test('C3-06: persisted diffstat map is capped with least-recently-recorded eviction', () => {
  const storage = fakeLocalStorage()
  const context = r3Context(storage)
  for (let i = 1; i <= 50; i++) context.persistSessionDiffstat(`s-${i}`, { added: i, deleted: 0 })
  context.persistSessionDiffstat('s-1', { added: 100, deleted: 0 })
  context.persistSessionDiffstat('s-51', { added: 51, deleted: 0 })

  const diffstatKeys = [...storage.store.keys()].filter(key => key.toLowerCase().includes('diffstat'))
  assert.equal(diffstatKeys.length, 1, 'exactly one persisted diffstat map in localStorage')
  const entries = JSON.parse(storage.store.get(diffstatKeys[0]))
  assert.ok(Object.keys(entries).length <= 50,
    `persisted map holds at most 50 sessions, got ${Object.keys(entries).length}`)
  assert.equal(context.persistedSessionDiffstat('s-2'), null, 'least-recently-recorded s-2 was evicted')
  assert.equal(context.persistedSessionDiffstat('s-1')?.added, 100, 're-recorded s-1 was refreshed and kept')
  assert.equal(context.persistedSessionDiffstat('s-51')?.added, 51, 'newest s-51 is kept')
})

test('C3-06 wiring: turn completion and the diffstat render persist the live totals', () => {
  const onView = functionSection(app, 'updateComposerDiffstat')
  assert.match(onView, /persistSessionDiffstat\(state\.current,\s*stats\)/,
    'rendering the composer diffstat persists its totals for the current session')

  const onEventStart = app.indexOf('function onSessionEvent(')
  const onEvent = app.slice(onEventStart, app.indexOf('\nfunction ', onEventStart + 10))
  assert.match(onEvent, /turn\/end/, 'onSessionEvent still reacts to turn/end')
  assert.match(onEvent, /persistLiveSessionDiffstat\(sessionId\)/,
    'turn/end persists the live diffstat for that session')

  const live = functionSection(app, 'persistLiveSessionDiffstat')
  assert.match(live, /turnDiffController/, 'live persist reads the existing turn-diff controller data')
  assert.match(live, /sessionDiffstat/, 'live persist uses the existing sessionDiffstat totals')
})
