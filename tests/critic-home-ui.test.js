'use strict'

// Critic round-1 branch A fixtures: C1-01 (state sections), C1-02 (home
// search), C1-03 (SR status + badges), C1-04 (nested interactive / group
// toggle), C1-11 (single empty + CTA), C1-12 (fixed FAB), C1-19 (loading).
// Seams: the pure home classifiers/renderers sliced out of app.js (same
// pattern as home-workspace-ui.test.js) plus static HTML/CSS contracts.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
const styles = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8')
const workflowCss = fs.readFileSync(path.join(ROOT, 'public', 'workflow.css'), 'utf8')
const searchJs = fs.readFileSync(path.join(ROOT, 'public', 'session-search.js'), 'utf8')

const STR = {
  'home.needsInput': 'Needs input',
  'home.readyToReview': 'Ready to review',
  'home.working': 'Working',
  'home.done': 'Done',
  'sessions.running': 'Running',
  'sessions.statusPending': 'Waiting for your reply',
  'sessions.statusFailed': 'Failed',
  'sessions.statusInterrupted': 'Interrupted',
  'sessions.queueBadge': 'Queue {n}',
  'sessions.goalBadge': 'Goal·{phase}',
}

function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

function homeContext(overrides = {}) {
  const sessions = [
    { sessionId: 'needs', title: 'Needs work', cwd: '/alpha' },
    { sessionId: 'ready', title: 'Ready work', cwd: '/alpha', diffstat: { added: 12, deleted: 3 } },
    { sessionId: 'working', title: 'Working work', cwd: '/alpha', running: true },
    { sessionId: 'done', title: 'Done work', cwd: '/alpha' },
    { sessionId: 'broken', title: 'Broken work', cwd: '/alpha', error: true },
  ]
  const context = vm.createContext({
    state: {
      approvals: [{ sessionId: 'needs' }],
      questions: [],
      queues: { working: [{ placement: 'queued' }, { placement: 'queued' }] },
      current: null,
      runtimeErrors: new Map([['broken', 'boom']]),
      sessionsLoaded: false,
      sessions: [],
    },
    turnDiffController: undefined,
    goalOf: session => session?.goal || null,
    sessionLabelOf: session => session?.title || session?.sessionId,
    sessionWorkspaceName: () => 'alpha',
    t: (key, params) => {
      let text = STR[key] || key
      for (const [k, v] of Object.entries(params || {})) text = text.replace(`{${k}}`, String(v))
      return text
    },
    esc: value => String(value),
    ...overrides,
  })
  vm.runInContext(
    `${slice(app, 'function sessionNeedsInput(', 'function sortedSessions()')}\n` +
    'this.sessionNeedsInput = sessionNeedsInput; this.sessionDiffstatOf = sessionDiffstatOf;' +
    ' this.sessionHomeSection = sessionHomeSection; this.homeStateSections = homeStateSections;' +
    ' this.sessionStatusParts = sessionStatusParts; this.sessionRowLabel = sessionRowLabel;' +
    ' this.renderHomeStateSections = renderHomeStateSections; this.sessionsListPending = sessionsListPending',
    context)
  return { context, sessions }
}

test('C1-01: four-state fixtures land in Needs/Ready/Working/Done with Done as the rest', () => {
  const { context, sessions } = homeContext()
  const byId = Object.fromEntries(sessions.map(s => [s.sessionId, s]))
  assert.equal(context.sessionHomeSection(byId.needs), 'needs')
  assert.equal(context.sessionHomeSection(byId.ready), 'ready', 'completed + diffstat>0 is Ready to review')
  assert.equal(context.sessionHomeSection(byId.working), 'working', 's.running is Working')
  assert.equal(context.sessionHomeSection(byId.done), 'done')
  assert.equal(context.sessionHomeSection(byId.broken), 'done', 'errored idle sessions fall to Done (badge carries Failed)')

  const sections = context.homeStateSections(sessions)
  assert.deepEqual(Array.from(sections, s => s.key), ['ready', 'working', 'done'])
  const ids = section => Array.from(section.items, s => s.sessionId)
  assert.deepEqual(ids(sections[0]), ['ready'])
  assert.deepEqual(ids(sections[1]), ['working'])
  assert.deepEqual(ids(sections[2]), ['done', 'broken'])
  const placed = sections.flatMap(section => Array.from(section.items, s => s.sessionId))
  assert.equal(new Set(placed).size, placed.length, 'each session lives in exactly one state section')
  assert.ok(!placed.includes('needs'), 'needs-input stays out of Ready/Working/Done (its duplicate-show section is separate)')
})

test('C1-01: empty sections are omitted from the DOM and order is Needs < Ready < Working < Done < groups', () => {
  const { context, sessions } = homeContext()
  const onlyDone = sessions.filter(s => s.sessionId === 'done')
  const htmlOut = context.renderHomeStateSections(onlyDone)
  assert.match(htmlOut, /data-home-state-section="done"/)
  assert.doesNotMatch(htmlOut, /data-home-state-section="ready"/)
  assert.doesNotMatch(htmlOut, /data-home-state-section="working"/)

  const full = context.renderHomeStateSections(sessions)
  const at = marker => full.indexOf(marker)
  assert.ok(at('data-home-state-section="ready"') < at('data-home-state-section="working"'))
  assert.ok(at('data-home-state-section="working"') < at('data-home-state-section="done"'))
  assert.match(full, /Ready to review/)
  assert.match(full, /data-home-state-session="ready"/)
  assert.doesNotMatch(full, /data-home-state-session="needs"/)

  const renderStart = app.indexOf('function renderSessions()')
  const body = app.slice(renderStart, app.indexOf('\n/* ---------------- 会话详情', renderStart))
  const needsAt = body.indexOf('renderNeedsInputSection(main)')
  const stateAt = body.indexOf('renderHomeStateSections(main)')
  const groupsAt = body.indexOf('renderItems(homeMembershipSessions(main))')
  assert.ok(needsAt !== -1 && stateAt !== -1 && groupsAt !== -1)
  assert.ok(needsAt < stateAt && stateAt < groupsAt, 'state sections render above the workspace groups, Needs input first')
})

test('C1-02: home mounts the shared session-search controller under the header, drawer shortcut kept', () => {
  const homeStart = html.indexOf('id="view-home"')
  const homeEnd = html.indexOf('id="view-files"', homeStart)
  const home = html.slice(homeStart, homeEnd)
  const hostAt = home.indexOf('id="home-session-search-host"')
  assert.notEqual(hostAt, -1, 'view-home carries a session-search host')
  assert.ok(hostAt > home.indexOf('mobile-page-head'), 'search host sits under the home header')
  assert.ok(hostAt < home.indexOf('id="session-list"'), 'search host sits above the list')
  assert.match(html, /id="session-search-host"[^>]*data-drawer-panel="search"/, 'drawer host/shortcut path untouched')
  assert.match(app, /window\.DshSessionSearch\.mount\(\$\('home-session-search-host'\)/)
  assert.match(app, /homeSessionSearchMount/)
  assert.match(slice(app, 'function initSessionSearchUi()', 'function refreshDrawerSearch()'), /refreshDrawerSearch\(\)/,
    'boot mounts the home search without any tap')
  assert.match(searchJs, /options\.idSuffix/, 'second mount uniquifies the workspace select id (no duplicate ids)')
})

test('C1-03: row aria-label speaks status as text for running/pending/queue/goal/error', () => {
  const { context, sessions } = homeContext()
  const byId = Object.fromEntries(sessions.map(s => [s.sessionId, s]))
  byId.goal = { sessionId: 'goal', title: 'Goal work', goal: { phase: 'active' } }
  byId.interrupted = { sessionId: 'interrupted', title: 'Cut work', error: true }
  assert.equal(context.sessionRowLabel(byId.working), 'Working work, Running, Queue 2',
    'running + queued count are spoken, not color alone')
  assert.equal(context.sessionRowLabel(byId.needs), 'Needs work, Waiting for your reply')
  assert.equal(context.sessionRowLabel(byId.goal), 'Goal work, Goal·active')
  assert.equal(context.sessionRowLabel(byId.broken), 'Broken work, Failed',
    's.error with a recorded runtime error reads Failed')
  assert.equal(context.sessionRowLabel(byId.interrupted), 'Cut work, Interrupted',
    's.error without a recorded runtime error reads Interrupted')
  assert.equal(context.sessionRowLabel(byId.done), 'Done work', 'no status, no suffix noise')

  const rowStart = app.indexOf('const renderSession = s => {')
  const row = app.slice(rowStart, app.indexOf('const renderItems', rowStart))
  assert.match(row, /aria-label="\$\{esc\(sessionRowLabel\(s\)\)\}"/)
  assert.match(row, /sessions\.statusPending/, 'pending gets a visible text badge, not only a dot')
  assert.match(row, /sessions\.statusFailed/)
  assert.match(row, /sessions\.statusInterrupted/)
  for (const [zh, en] of [
    ["'sessions.statusPending': '等待你回复'", "'sessions.statusPending': 'Waiting for your reply'"],
    ["'sessions.statusFailed': '失败'", "'sessions.statusFailed': 'Failed'"],
    ["'sessions.statusInterrupted': '已中断'", "'sessions.statusInterrupted': 'Interrupted'"],
    ["'home.readyToReview': '待查看'", "'home.readyToReview': 'Ready to review'"],
    ["'home.working': '进行中'", "'home.working': 'Working'"],
    ["'home.done': '已完成'", "'home.done': 'Done'"],
  ]) {
    assert.ok(html.includes(zh), `zh string present: ${zh}`)
    assert.ok(html.includes(en), `en string present: ${en}`)
  }
})

test('C1-04: no button-in-button — swipe wrapper is inert, card is the open button, group toggle is a real 44px button', () => {
  assert.doesNotMatch(app, /data-session-swipe[^>]*role="button"/, 'swipe wrapper must not be a button (archive button lives inside)')
  assert.match(app, /<button type="button" class="session-card/, 'the card itself is the explicit open element')
  assert.match(app, /data-session-open="\$\{esc\(s\.sessionId\)\}"/)
  const rowStart = app.indexOf('const renderSession = s => {')
  const rowAll = app.slice(rowStart, app.indexOf('const renderItems', rowStart))
  const row = rowAll.slice(rowAll.indexOf('return `<div class="session-swipe"'))
  const cardClose = row.indexOf('</button>')
  const archiveAt = row.indexOf('${archiveButton}')
  assert.ok(cardClose !== -1 && archiveAt > cardClose,
    'archive/unarchive button renders after the card button closes, never nested inside it')
  assert.match(rowAll, /data-unarchive-session=/)

  assert.match(app, /<button type="button" class="session-group-toggle" data-home-group-toggle=/,
    'group heading toggle is a real button (native Enter/Space)')
  assert.match(app, /class="session-group-toggle"[^>]*aria-expanded="\$\{open\}"/)
  assert.match(app, /<\/button>\$\{group\.workspaceId \? `<button/,
    'the per-group New button sits after the toggle button closes, not inside it')
  assert.match(styles, /\.session-group-toggle\s*\{[^}]*min-height:\s*44px/)
  assert.match(app, /const groupToggle = e\.target\.closest\('\[data-home-group-toggle\]'\)/)
  assert.ok(app.indexOf("closest('[data-home-new-workspace]')") < app.indexOf("closest('[data-home-group-toggle]')"),
    'group New keeps priority over the toggle in the delegated click handler')
})

test('C1-11: exactly one empty block on home, carrying a New session CTA', () => {
  assert.equal((html.match(/id="home-empty"/g) || []).length, 1)
  const emptyAt = html.indexOf('id="home-empty"')
  const emptyBlock = html.slice(emptyAt, html.indexOf('</section>', emptyAt))
  assert.match(emptyBlock, /id="home-empty-new"[^>]*data-i18n="home\.newSession"/, 'empty block carries the create CTA')
  assert.match(app, /\$\('home-empty-new'\)\?\.addEventListener\('click', \(\) => newSession\(\)\)/)
  assert.doesNotMatch(app, /<div class="empty">\$\{esc\(t\('home\.empty'\)\)\}<\/div>/,
    'the list no longer renders its own competing empty text')
})

test('C1-12: the single New session button is a labeled fixed FAB on home', () => {
  assert.equal((html.match(/id="btn-new-session"/g) || []).length, 1, 'still exactly one create button (moved, not duplicated)')
  const fabCss = styles + workflowCss
  assert.match(fabCss, /#view-home #btn-new-session\s*\{[^}]*position:\s*fixed[^}]*bottom:/,
    'FAB stays pinned to the viewport bottom while the list scrolls')
  assert.match(fabCss, /#view-home #btn-new-session\s*\{[^}]*border-radius:\s*999px/,
    'labeled pill FAB, not a round icon-only button')
})

test('C1-19: loading shows skeleton + aria-busy, empty only after the first response', () => {
  const { context } = homeContext()
  assert.equal(context.sessionsListPending(), true, 'no response and no cache yet -> pending')
  context.state.sessionsLoaded = true
  assert.equal(context.sessionsListPending(), false, 'first response settled -> empty may show')
  context.state.sessionsLoaded = false
  context.state.sessions = [{ sessionId: 'cached' }]
  assert.equal(context.sessionsListPending(), false, 'cached list renders instead of skeleton')

  const renderStart = app.indexOf('function renderSessions()')
  const body = app.slice(renderStart, app.indexOf('\n/* ---------------- 会话详情', renderStart))
  assert.match(body, /aria-busy/)
  assert.match(body, /session-skeleton/)
  assert.match(body, /home-empty'\)\.classList\.toggle\('hidden', visible\.length > 0 \|\| pendingList\)/,
    'empty block stays hidden while the first response is pending')
  assert.match(app, /state\.sessionsLoaded = true/, 'refreshSessions marks the first settled response')
  assert.match(styles, /\.session-skeleton/)
})
