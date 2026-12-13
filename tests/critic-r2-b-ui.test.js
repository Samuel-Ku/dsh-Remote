'use strict'

// Critic round-2 branch B: C2-03 (state sections duplicate workspace groups),
// C2-04 (FAB over bottom-nav), C2-06 (touch-target leftovers), C2-08 (static
// pending expiry), C2-20 (home search idSuffix after enhanceCustomSelect).
// Seams: the pure home classifiers/renderers sliced out of app.js (same
// pattern as critic-home-ui.test.js) plus static HTML/CSS contracts and the
// session-search module's public mount/renderSearchHtml surface.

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
const remoteUiCss = read('public/remote-ui.css')
const searchJs = read('public/session-search.js')
const sessionSearch = require('../public/session-search.js')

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

const R2_STR = {
  'home.needsInput': 'Needs input',
  'home.readyToReview': 'Ready to review',
  'home.working': 'Working',
  'home.done': 'Done',
  'sessions.running': 'Running',
  'sessions.statusPending': 'Waiting for your reply',
  'sessions.queueBadge': 'Queue {n}',
  'sessions.goalBadge': 'Goal·{phase}',
  'pending.expiresIn': 'Expires in {time}',
  'pending.expired': 'Expired',
}

function r2Context(overrides = {}) {
  const context = vm.createContext({
    state: {
      approvals: [{ sessionId: 'needs-1' }, { sessionId: 'needs-2' }],
      questions: [],
      queues: {},
      current: null,
      runtimeErrors: new Map(),
      sessionsLoaded: true,
      sessions: [],
    },
    turnDiffController: undefined,
    goalOf: session => session?.goal || null,
    sessionLabelOf: session => session?.title || session?.sessionId,
    sessionWorkspaceName: () => 'alpha',
    sessionWorkspaceLabel: () => '/alpha',
    workspaceForSession: () => null,
    WORKSPACE_UNGROUPED: '__ungrouped__',
    t: (key, params) => {
      let text = R2_STR[key] || key
      for (const [k, v] of Object.entries(params || {})) text = text.replace(`{${k}}`, String(v))
      return text
    },
    esc: value => String(value),
    ...overrides,
  })
  vm.runInContext(
    `${slice(app, 'function sessionNeedsInput(', 'function sortedSessions()')}\n` +
    'this.sessionNeedsInput = sessionNeedsInput; this.sessionHomeSection = sessionHomeSection;' +
    ' this.homeStateSections = homeStateSections; this.renderHomeStateSections = renderHomeStateSections;' +
    ' this.renderNeedsInputSection = renderNeedsInputSection;' +
    ' this.homeMembershipSessions = typeof homeMembershipSessions === "function" ? homeMembershipSessions : null',
    context)
  return context
}

/* ---------- C2-03: state sections must not duplicate workspace groups ---------- */

test('C2-03: each session renders exactly once (needs keeps its deliberate shortcut + membership)', () => {
  const context = r2Context()
  assert.equal(typeof context.homeMembershipSessions, 'function',
    'homeMembershipSessions seam exists (sessions kept for workspace-group membership)')
  const sessions = [
    { sessionId: 'ready-1', title: 'Ready 1', diffstat: { added: 3, deleted: 1 } },
    { sessionId: 'needs-1', title: 'Needs 1' },
    { sessionId: 'working-1', title: 'Working 1', running: true },
    { sessionId: 'done-1', title: 'Done 1' },
    { sessionId: 'needs-2', title: 'Needs 2' },
    { sessionId: 'ready-2', title: 'Ready 2', diffstat: { added: 1, deleted: 0 } },
    { sessionId: 'broken-1', title: 'Broken 1', error: true },
  ]

  const shortcutHtml = context.renderNeedsInputSection(sessions)
  const shortcutIds = [...shortcutHtml.matchAll(/data-needs-input-session="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(shortcutIds, ['needs-1', 'needs-2'], 'needs shortcut lists both pending sessions')

  const stateHtml = context.renderHomeStateSections(sessions)
  const stateIds = [...stateHtml.matchAll(/data-home-state-session="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(stateIds, ['ready-1', 'ready-2', 'working-1', 'done-1', 'broken-1'],
    'state sections carry ready/working/done exactly once, in section order')
  assert.ok(stateHtml.indexOf('data-home-state-section="ready"') < stateHtml.indexOf('data-home-state-section="working"'))
  assert.ok(stateHtml.indexOf('data-home-state-section="working"') < stateHtml.indexOf('data-home-state-section="done"'))

  const membership = context.homeMembershipSessions(sessions)
  const membershipIds = membership.map(s => s.sessionId)
  assert.deepEqual(membershipIds, ['needs-1', 'needs-2'],
    'workspace-group membership keeps only needs-input sessions (input order preserved)')
  assert.equal(context.homeMembershipSessions(null).length, 0, 'non-array input yields no members')
  assert.equal(context.homeMembershipSessions([]).length, 0, 'empty input yields no members')

  const appearances = new Map()
  for (const id of [...stateIds, ...membershipIds]) appearances.set(id, (appearances.get(id) || 0) + 1)
  for (const session of sessions) {
    const expected = session.sessionId.startsWith('needs') ? 1 : 1
    assert.equal(appearances.get(session.sessionId), expected,
      `${session.sessionId} appears exactly once across state sections + membership`)
  }
  assert.deepEqual([...appearances.keys()].sort(), sessions.map(s => s.sessionId).sort(),
    'no session is lost between the sections and the groups')
  assert.equal(new Set(stateIds).size, stateIds.length, 'no duplicates inside state sections')
  assert.equal(new Set(membershipIds).size, membershipIds.length, 'no duplicates inside membership')

  const renderStart = app.indexOf('function renderSessions()')
  const body = app.slice(renderStart, app.indexOf('\n/* ---------------- 会话详情', renderStart))
  assert.match(body, /renderItems\(homeMembershipSessions\(main\)\)/,
    'workspace groups render membership sessions only, never the state-section sessions again')
  assert.doesNotMatch(body, /renderItems\(main\)/, 'full main list is no longer rendered under the state sections')
  assert.match(body, /renderItems\(archived\)/, 'archived sessions keep their own membership rendering')
  const needsAt = body.indexOf('renderNeedsInputSection(main)')
  const stateAt = body.indexOf('renderHomeStateSections(main)')
  const groupsAt = body.indexOf('renderItems(homeMembershipSessions(main))')
  assert.ok(needsAt !== -1 && stateAt !== -1 && groupsAt !== -1 && needsAt < stateAt && stateAt < groupsAt,
    'section order preserved: Needs shortcut < state sections < workspace groups')
})

/* ---------- C2-04: FAB must sit fully above the bottom navigation ---------- */

test('C2-04: FAB bottom clears the 64px mobile nav (nav-height + 16px + safe-area) while the nav is visible', () => {
  const navVar = /--mobile-nav-height\s*:\s*(\d+)px/.exec(workflowCss)
  assert.ok(navVar, '--mobile-nav-height is declared in workflow.css')
  const navHeight = Number(navVar[1])
  assert.equal(navHeight, 64, 'mobile nav height token is 64px')
  const navBodies = ruleBodies(workflowCss, '.mobile-ui #mobile-nav')
  assert.ok(navBodies.some(body => /min-height\s*:\s*calc\(var\(--mobile-nav-height\)\s*\+\s*var\(--dsr-safe-b\)\)/.test(body)),
    'mobile nav height is nav-height + safe-area')

  const fabBottom = /bottom\s*:\s*([^;]+);/
  const lifted = /var\(--mobile-nav-height(?:\s*,\s*\d+px)?\)\s*\+\s*16px\s*\+\s*var\(--dsr-safe-b\)/
  const checkLifted = (label, bodies) => {
    assert.ok(bodies.length, `${label} FAB rule exists`)
    for (const body of bodies) {
      const bottom = fabBottom.exec(body)?.[1] || ''
      assert.match(bottom, lifted, `${label} FAB bottom is nav-height + 16px + safe-area, got: ${bottom}`)
      const gap = Number(/\+\s*(\d+)px\s*\+/.exec(bottom.replace(/var\(--mobile-nav-height[^)]*\)/, 'var(--mobile-nav-height)'))?.[1] || 0)
      assert.ok(navHeight + gap > navHeight, `${label} FAB clears the nav by ${gap}px (safe-area cancels on both sides)`)
    }
  }
  checkLifted('styles.css', ruleBodies(styles, '#view-home #btn-new-session'))
  checkLifted('workflow.css (nav visible)', ruleBodies(workflowCss, '.mobile-ui:not(.in-session) #view-home #btn-new-session'))

  for (const [label, source] of [['styles.css', styles], ['workflow.css', workflowCss]]) {
    for (const body of ruleBodies(source, '#view-home #btn-new-session')) {
      assert.doesNotMatch(body, /bottom\s*:\s*calc\(16px\s*\+/, `${label} FAB no longer hangs 16px from the viewport bottom over the nav`)
    }
  }
  assert.match(workflowCss, /\.mobile-ui\.workflow-v8:not\(\.in-session\) #mobile-nav\s*\{[^}]*display\s*:\s*grid/,
    'the nav shows only outside a session, matching the lifted FAB scope')
})

/* ---------- C2-06: leftover touch targets below 44px ---------- */

test('C2-06: plus/composer-image/session-group-new/mini-btn hit areas are at least 44px', () => {
  const declared = (selector, property) => ruleBodies(styles, selector)
    .map(body => pxValue(body, property)).filter(value => value !== null)
  const assertAllAtLeast44 = (selector, property) => {
    const values = declared(selector, property)
    assert.ok(values.length, `${selector} declares ${property}`)
    for (const value of values) assert.ok(value >= 44, `${selector} ${property} ${value}px < 44px`)
    return Math.max(...values)
  }

  // Composer +/image: 42px boxes grow to a 44px hit area; the visible chip
  // stays 42px via the ::before inset technique (as for composer-fs-btn).
  for (const selector of ['.plus-btn', '.composer-image-btn']) {
    assertAllAtLeast44(selector, 'width')
    assertAllAtLeast44(selector, 'height')
    const bodies = ruleBodies(styles, selector).filter(body => /width\s*:/.test(body))
    assert.ok(bodies.some(body => /isolation\s*:\s*isolate/.test(body)), `${selector} isolates its ::before visual behind the glyph`)
    const visual = ruleBodies(styles, `${selector}::before`)
    assert.ok(visual.length, `${selector} keeps its visual chip on ::before`)
    assert.match(visual.join(' '), /inset\s*:\s*1px/, `${selector} visual chip is inset inside the 44px hit area`)
    assert.match(visual.join(' '), /z-index\s*:\s*-1/, `${selector} visual chip paints behind the icon/glyph`)
  }
  const imageBasis = ruleBodies(styles, '.composer-image-btn').map(body => /flex\s*:\s*0\s+0\s+([\d.]+)px/.exec(body)?.[1])
    .filter(Boolean).map(Number)
  assert.ok(imageBasis.length && imageBasis.every(value => value >= 44), 'composer-image-btn flex-basis is at least 44px')

  // Per-group New and the shared mini-btn base: min-height reaches 44px, and
  // no descendant override (e.g. announcement pagination) shrinks it back.
  assertAllAtLeast44('.session-group-new', 'min-height')
  assertAllAtLeast44('.mini-btn', 'min-height')
  assertAllAtLeast44('.announcement-pagination .mini-btn', 'min-height')
  assertAllAtLeast44('.announcement-pagination .mini-btn', 'min-width')

  // remote-ui.css loads after styles.css on admin/plugin pages and its more
  // specific .remote-admin .mini-btn would otherwise shrink the base back
  // below 44px there.
  const remoteMini = ruleBodies(remoteUiCss, '.remote-admin .mini-btn')
    .concat(ruleBodies(remoteUiCss, '.remote-admin .device-key-actions .mini-btn'))
    .map(body => pxValue(body, 'min-height')).filter(value => value !== null)
  assert.ok(remoteMini.length, 'remote-ui.css declares .remote-admin .mini-btn min-height')
  for (const value of remoteMini) assert.ok(value >= 44, `.remote-admin .mini-btn min-height ${value}px < 44px`)
})

/* ---------- C2-08: pending expiry counts down live ---------- */

test('C2-08: pc-expiry elements tick every second, expire to Expired, and the timer stops when none remain', () => {
  let fakeNow = 1700000000000
  const deadline = fakeNow + 90000
  const el = { dataset: { pcExpiry: String(deadline) }, textContent: '' }
  const elements = [el]
  const intervals = []
  const cleared = []
  let nextTimer = 100
  const fakeDocument = {
    querySelectorAll: selector => selector === '[data-pc-expiry]' ? elements : [],
    querySelector: selector => selector === '[data-pc-expiry]' ? (elements[0] || null) : null,
  }
  const context = vm.createContext({
    t: (key, params) => R2_STR[key]?.replace('{time}', params?.time ?? '') || key,
    pendingExpiryTimer: null,
    document: fakeDocument,
    Date: { now: () => fakeNow, parse: value => Date.parse(value) },
    setInterval: (fn, ms) => { const id = ++nextTimer; intervals.push({ id, fn, ms }); return id },
    clearInterval: id => cleared.push(id),
  })
  for (const name of ['approvalExpiryMs', 'approvalExpiryText', 'tickPendingExpiry', 'stopPendingExpiryTicker', 'syncPendingExpiryTicker']) {
    vm.runInContext(functionSection(app, name), context)
  }

  el.textContent = context.approvalExpiryText({ expiresAt: deadline })
  assert.equal(el.textContent, 'Expires in 01:30', 'initial render shows the remaining mm:ss')

  context.syncPendingExpiryTicker()
  assert.equal(intervals.length, 1, 'sync starts exactly one ticker')
  assert.equal(intervals[0].ms, 1000, 'ticker runs on a 1s interval (same cadence as the deck)')
  context.syncPendingExpiryTicker()
  assert.equal(intervals.length, 1, 're-sync while expiry rows exist does not stack intervals')

  fakeNow += 1000
  intervals[0].fn()
  assert.equal(el.textContent, 'Expires in 01:29', 'one tick later the countdown has moved')

  fakeNow = deadline + 1
  intervals[0].fn()
  assert.equal(el.textContent, 'Expired', 'past the deadline the existing i18n Expired label shows')

  elements.length = 0
  intervals[0].fn()
  assert.deepEqual(cleared, [intervals[0].id], 'timer is cleared when no expiry elements remain')
  assert.equal(context.pendingExpiryTimer, null, 'ticker handle resets after cleanup')
  context.syncPendingExpiryTicker()
  assert.equal(intervals.length, 1, 'sync with no expiry rows starts nothing')
})

test('C2-08 wiring: both pending renders stamp data-pc-expiry and sync the ticker', () => {
  const overview = functionSection(app, 'renderPending')
  assert.match(overview, /data-pc-expiry="\$\{approvalExpiryMs\(a\)\}"/, 'overview card carries the deadline ms for the ticker')
  assert.match(overview, /syncPendingExpiryTicker\(\)/, 'overview render syncs the ticker')
  const session = functionSection(app, 'renderSessionPending')
  assert.match(session, /data-pc-expiry="\$\{approvalExpiryMs\(item\)\}"/, 'session fallback card carries the deadline ms')
  assert.match(session, /syncPendingExpiryTicker\(\)/, 'session pending render syncs the ticker')
  assert.match(html, /'pending\.expired': 'Expired'/, 'en Expired label exists')
  assert.match(html, /'pending\.expired': '已过期'/, 'zh Expired label exists')
})

/* ---------- C2-20: home search mount must not duplicate workspace select id ---------- */

test('C2-20: renderSearchHtml parameterizes the workspace select id (exactly one id per mount)', () => {
  const plain = sessionSearch.renderSearchHtml({ status: 'idle', workspaces: [], items: [] })
  assert.equal((plain.match(/id="session-search-workspace"/g) || []).length, 1, 'drawer mount keeps the base id once')
  assert.equal((plain.match(/for="session-search-workspace"/g) || []).length, 1, 'drawer label points at the base id once')
  assert.doesNotMatch(plain, /session-search-workspace-home/, 'drawer mount has no home suffix')

  const home = sessionSearch.renderSearchHtml({ status: 'idle', workspaces: [], items: [] }, { idSuffix: '-home' })
  assert.equal((home.match(/id="session-search-workspace-home"/g) || []).length, 1, 'home mount renders the suffixed id once')
  assert.equal((home.match(/for="session-search-workspace-home"/g) || []).length, 1, 'home label points at the suffixed id once')
  assert.doesNotMatch(home, /(?:id|for)="session-search-workspace"/, 'home mount never renders the bare drawer id')
})

test('C2-20: mount renames before enhance (trigger derives from the final id), titles keyed for both ids, re-render stays unique', () => {
  const titlesBlock = /const CUSTOM_SELECT_TITLES = \{([^}]*)\}/.exec(app)?.[1] || ''
  const titles = vm.runInNewContext(`({${titlesBlock}})`)
  assert.equal(titles['session-search-workspace'], 'workspace.select', 'drawer select keeps its picker title key')
  assert.equal(titles['session-search-workspace-home'], 'workspace.select', 'home select gets the same picker title key (not the generic choose label)')
  assert.doesNotMatch(searchJs, /el\.id = 'session-search-workspace' \+ suffix/, 'no post-enhance id rename remains in mount')
  assert.match(searchJs, /renderSearchHtml\(state,\s*\{[^}]*idSuffix/,
    'mount passes idSuffix into the template so the id is correct before enhanceCustomSelect runs')

  const previousI18N = globalThis.I18N
  globalThis.I18N = { lang: 'en' }
  try {
    const adapter = {
      sessions: () => [{ sessionId: 's1', cwd: '/w', projections: { values: { title: 'One' } } }],
      workspaces: () => [{ workspaceId: 'ws1', path: '/w', title: 'Alpha', sessionIds: ['s1'] }],
      archivedSessionIds: () => [],
      pinnedSessionIds: () => [],
      openSession: async () => {},
      notice: () => {},
      rpc: async () => ({ items: [], hasMore: false }),
    }
    const controller = sessionSearch.createController(adapter)
    const enhanced = []
    const enhanceWorkspaceSelect = select => {
      enhanced.push(select.id)
      select._triggerId = `${select.id}-trigger`
    }
    class FakeElement {
      constructor() { this._html = ''; this.listeners = {}; this.select = null; this.dataset = {}; this.parentNode = null }
      set innerHTML(value) {
        this._html = value
        const id = /<select id="([^"]+)"/.exec(value)?.[1]
        this.select = id ? { id, value: '', innerHTML: '' } : null
      }
      get innerHTML() { return this._html }
      querySelector(selector) {
        if (selector === '[data-dr-search-workspace]') return this.select
        if (selector === '[data-dr-search-submit]') return this._submit || (this._submit = { disabled: false, textContent: '' })
        if (selector === '[data-dr-search]') return { dataset: {} }
        if (selector === '[data-dr-search-feedback]') return this._feedback || (this._feedback = { innerHTML: '' })
        return null
      }
      querySelectorAll() { return [] }
      addEventListener(type, fn) { this.listeners[type] = fn }
      removeEventListener() {}
      appendChild(node) { node.parentNode = this }
      removeChild(node) { node.parentNode = null }
    }
    const mounts = []
    const mountInto = options => {
      const host = new FakeElement()
      const container = new FakeElement()
      container.appendChild(host)
      const mounted = sessionSearch.mount(container, controller, {
        document: { createElement: () => host },
        enhanceWorkspaceSelect,
        ...options,
      })
      mounts.push({ host, mounted })
      return mounts.at(-1)
    }
    const drawer = mountInto({})
    const home = mountInto({ idSuffix: '-home' })

    assert.deepEqual(enhanced, ['session-search-workspace', 'session-search-workspace-home'],
      'enhance sees the final select id for each mount (no rename after enhance)')
    const allHtml = `${drawer.host.innerHTML}\n${home.host.innerHTML}`
    assert.equal((allHtml.match(/id="session-search-workspace"/g) || []).length, 1, 'exactly one base id across both mounts')
    assert.equal((allHtml.match(/id="session-search-workspace-home"/g) || []).length, 1, 'exactly one home id across both mounts')
    assert.equal((allHtml.match(/for="session-search-workspace"/g) || []).length, 1, 'exactly one base label target')
    assert.equal((allHtml.match(/for="session-search-workspace-home"/g) || []).length, 1, 'exactly one home label target')
    assert.notEqual(drawer.host.select._triggerId, home.host.select._triggerId, 'custom-select triggers are unique too')

    home.mounted.refresh()
    assert.equal((home.host.innerHTML.match(/id="session-search-workspace-home"/g) || []).length, 1,
      'same-language refresh does not duplicate the home select')
    globalThis.I18N = { lang: 'zh' }
    home.mounted.refresh()
    assert.equal((home.host.innerHTML.match(/id="session-search-workspace-home"/g) || []).length, 1,
      'language-change re-render does not duplicate the home select')
    assert.equal((home.host.innerHTML.match(/id="session-search-workspace"/g) || []).length, 0,
      'language-change re-render never resurrects the bare drawer id')
    assert.equal(enhanced.at(-1), 'session-search-workspace-home', 're-enhanced home select still carries the suffixed id')
    for (const { mounted } of mounts) mounted.destroy()
  } finally {
    if (previousI18N === undefined) delete globalThis.I18N
    else globalThis.I18N = previousI18N
  }
})
