'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')

function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

// HOME seams (ui-01/ui-03, tickets §HOME while WS1 lands in parallel):
// membership/order stay whatever workspaceForSession() says on this base;
// these tests only pin the render/default layer on top of it.
function homeContext() {
  const alpha = { workspaceId: 'ws-alpha', title: 'Alpha', path: '/alpha' }
  const sessions = [
    { sessionId: 's1', ws: alpha, title: 'Alpha task' },
    { sessionId: 's2', ws: alpha, title: 'Alpha pending' },
    { sessionId: 's3', cwd: '/nowhere', title: 'Loose cwd' },
    { sessionId: 's4', title: 'No cwd at all' },
  ]
  const context = vm.createContext({
    state: {
      approvals: [{ sessionId: 's2' }],
      questions: [{ sessionId: 's4' }],
      homeGroupOpen: {},
    },
    WORKSPACE_UNGROUPED: '__ungrouped__',
    workspaceForSession: session => session?.ws || null,
    sessionWorkspaceName: session => session?.ws?.title || 'No workspace',
    sessionWorkspaceLabel: session => session?.ws?.path || session?.cwd || 'No workspace',
    sessionLabelOf: session => session?.title || session?.sessionId,
    goalOf: () => null,
    t: key => ({ 'workspace.ungrouped': 'Ungrouped sessions', 'home.needsInput': 'Needs input' })[key] || key,
    esc: value => String(value),
  })
  vm.runInContext(
    `${slice(app, 'function sessionNeedsInput(', 'function sortedSessions()')}\n` +
    'this.sessionNeedsInput = sessionNeedsInput; this.needsInputSessions = needsInputSessions;' +
    ' this.sessionHomeGroups = sessionHomeGroups; this.renderNeedsInputSection = renderNeedsInputSection',
    context)
  return { context, sessions }
}

test('HOME: default sort is workspace, and the sort switcher stays one tap away', () => {
  assert.match(app, /sessionSort: LS\.get\('sessionSort', 'workspace'\) === 'time' \? 'time' : 'workspace'/)
  assert.doesNotMatch(app, /LS\.get\('sessionSort', 'time'\)/)
  assert.match(html, /<option value="time"[^>]*>按时间<\/option>|<option value="time"[^>]*data-i18n="sessions\.sortTime">/)
  assert.match(html, /<option value="workspace"[^>]*data-i18n="sessions\.sortWorkspace">/)
})

test('HOME: §5 the labeled New session button already exists once on home — never duplicated', () => {
  const buttons = html.match(/id="btn-new-session"/g) || []
  assert.equal(buttons.length, 1)
  assert.match(html, /<button id="btn-new-session"[^>]*data-i18n="home\.newSession">/)
  assert.match(app, /\$\('btn-new-session'\)\.addEventListener\('click', newSession\)/)
})

test('HOME: grouping fixtures put workspace-less sessions in an explicit Ungrouped group', () => {
  const { context, sessions } = homeContext()
  const groups = context.sessionHomeGroups(sessions)
  const ids = items => Array.from(items, s => s.sessionId)
  assert.deepEqual(Array.from(groups, group => group.key), ['ws-alpha', '__ungrouped__'])
  assert.deepEqual(ids(groups[0].items), ['s1', 's2'])
  assert.equal(groups[0].workspaceId, 'ws-alpha')
  assert.deepEqual(ids(groups[1].items), ['s3', 's4'],
    'cwd outside every registry workspace (and cwd-less) sessions land in Ungrouped, not in a path pseudo-group')
  assert.equal(groups[1].label, 'Ungrouped sessions')
  assert.equal(groups[1].workspaceId, null)
})

test('HOME: Needs input section contains exactly the pending approval/question sessions', () => {
  const { context, sessions } = homeContext()
  assert.equal(context.sessionNeedsInput(sessions[1]), true)
  assert.equal(context.sessionNeedsInput(sessions[3]), true)
  assert.equal(context.sessionNeedsInput(sessions[0]), false)
  assert.deepEqual(Array.from(context.needsInputSessions(sessions), s => s.sessionId), ['s2', 's4'])

  const htmlOut = context.renderNeedsInputSection(sessions)
  assert.match(htmlOut, /data-needs-input-section/)
  assert.match(htmlOut, /Needs input/)
  assert.match(htmlOut, /data-needs-input-session="s2"/)
  assert.match(htmlOut, /data-needs-input-session="s4"/)
  assert.match(htmlOut, /Alpha/, 'compact row carries its workspace label')
  assert.doesNotMatch(htmlOut, /data-needs-input-session="s1"/)
  assert.doesNotMatch(htmlOut, /data-needs-input-session="s3"/)

  context.state.approvals = []
  context.state.questions = []
  assert.equal(context.renderNeedsInputSection(sessions), '', 'empty section is omitted entirely')
})

test('HOME: render shows Needs input first (duplicate-show shortcut; ready/working/done live only in state sections per C2-03) and groups collapse', () => {
  const renderStart = app.indexOf('function renderSessions()')
  const body = app.slice(renderStart, app.indexOf('\n/* ---------------- 会话详情', renderStart))
  const needsAt = body.indexOf('renderNeedsInputSection(main)')
  const groupsAt = body.indexOf('renderItems(homeMembershipSessions(main))')
  assert.notEqual(needsAt, -1)
  assert.notEqual(groupsAt, -1)
  assert.ok(needsAt < groupsAt, 'Needs input renders above the workspace groups')
  assert.match(body, /data-home-group-toggle=/)
  assert.match(body, /homeGroupOpen/)
  assert.match(app, /state\.homeGroupOpen\[key\]/, 'group header click toggles the home group like the wb panel')
})

test('HOME: New button in a workspace group header opens the create modal prefilled with that workspace', async () => {
  assert.match(app, /group\.workspaceId \? `<button[^>]*data-home-new-workspace="\$\{esc\(group\.workspaceId\)\}"/,
    'only real workspace groups get a New button (never Ungrouped)')
  assert.match(app, /e\.target\.closest\('\[data-home-new-workspace\]'\)/)
  assert.match(app, /newSession\(groupNew\.dataset\.homeNewWorkspace\)/)

  const preferred = []
  let modalShown = false
  const context = vm.createContext({
    state: { token: 'fixture-token' },
    captureConnection: () => ({ valid: () => true }),
    showView: () => {},
    prepareNewSessionForm: async (workspaceId) => { preferred.push(workspaceId); return true },
    trapModalFocus: () => {}, // C1-10: focus trap engages on modal open
    $: () => ({ classList: { remove: () => { modalShown = true } } }),
  })
  vm.runInContext(
    `${slice(app, 'async function newSession(', 'async function prepareNewSessionForm(')}\nthis.newSession = newSession`,
    context)
  await context.newSession('ws-alpha')
  assert.deepEqual(preferred, ['ws-alpha'])
  assert.equal(modalShown, true)
})

test('HOME: Files page Register button sends the browsed folder to the existing workspace.create registrar', async () => {
  const calls = []
  const toasts = []
  const existing = { workspaceId: 'ws-old', title: 'Old', path: '/old' }
  const created = { workspaceId: 'ws-new', title: 'Thing', path: '/proj/thing' }
  const context = vm.createContext({
    state: { fs: { path: '/proj/thing' }, wbProjects: [existing] },
    captureConnection: () => ({ valid: () => true }),
    rpc: async (method, payload) => { calls.push([method, JSON.parse(JSON.stringify(payload))]); return { workspace: created } },
    t: key => key,
    toast: (message, kind) => toasts.push([message, kind]),
    renderWorkspaceNavigation: () => {},
    renderWorkbench: () => {},
    renderSessions: () => {},
  })
  vm.runInContext(
    `${slice(app, 'async function registerCurrentFolderAsWorkspace(', 'async function newSession(')}\n` +
    'this.registerCurrentFolderAsWorkspace = registerCurrentFolderAsWorkspace',
    context)

  const workspace = await context.registerCurrentFolderAsWorkspace()
  assert.deepEqual(calls, [['workspace.create', { path: '/proj/thing' }]])
  assert.equal(workspace.workspaceId, 'ws-new')
  assert.deepEqual(Array.from(context.state.wbProjects, w => w.workspaceId), ['ws-old', 'ws-new'])

  context.state.fs.path = ''
  calls.length = 0
  assert.equal(await context.registerCurrentFolderAsWorkspace(), null)
  assert.deepEqual(calls, [], 'no browsed folder -> no registrar call')
  assert.deepEqual(toasts, [['fs.registerNoFolder', 'err']])
})

test('HOME: Files register button sits by the current path and ships bilingual labels', () => {
  const head = html.slice(html.indexOf('class="fs-head"'), html.indexOf('id="fs-list"'))
  assert.notEqual(head.indexOf('id="fs-path"'), -1)
  assert.match(head, /id="fs-register-workspace"[^>]*data-i18n="fs\.registerWorkspace"/)
  assert.ok(head.indexOf('id="fs-path"') < head.indexOf('id="fs-register-workspace"'))
  assert.match(app, /\$\('fs-register-workspace'\)\.addEventListener\('click',/)
  assert.match(app, /registerCurrentFolderAsWorkspace\(\)/)
  assert.match(html, /'fs\.registerWorkspace': '将此文件夹登记为工作区'/)
  assert.match(html, /'fs\.registerWorkspace': 'Register this folder as workspace'/)
  assert.match(html, /'fs\.registerNoFolder': '请先选择主机目录'/)
  assert.match(html, /'fs\.registerNoFolder': 'Choose a host folder first'/)
  assert.match(html, /'home\.needsInput': '需要你处理'/)
  assert.match(html, /'home\.needsInput': 'Needs input'/)
})
