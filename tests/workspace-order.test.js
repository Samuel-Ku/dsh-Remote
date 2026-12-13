'use strict'

/* WS1 seams (ui-03): public behavior only —
 * 1. manual order commits write host RPCs (workspace.insertBefore /
 *    workspace.insertSessionBefore) with DOM-insertBefore payloads; the
 *    localStorage order is only a pre-response / on-error fallback cache.
 * 2. session<->workspace membership is registry-only (workspaceId /
 *    sessionIds). cwd never grants membership; among several registry
 *    claimants the longest registered ancestor path wins (never first-find).
 * 3. sort=workspace groups follow host workspaceItems() order.
 */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const managementSource = fs.readFileSync(path.join(ROOT, 'public', 'session-management.js'), 'utf8')
const searchSource = fs.readFileSync(path.join(ROOT, 'public', 'session-search.js'), 'utf8')
const management = require('../public/session-management.js')
const search = require('../public/session-search.js')

function between(source, start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  assert.notEqual(from, -1, `missing ${start}`)
  assert.notEqual(to, -1, `missing ${end}`)
  return source.slice(from, to)
}

const appSlice = [
  between(app, 'function wbPathKey(', 'function wbBaseName('),
  between(app, 'function workspaceItems(', 'function workspaceName('),
  between(app, 'function commitWorkspaceGroupOrder(', 'function sortedSessions('),
  between(app, 'function sessionSortTime(', 'function noteSessionTurnTime('),
  between(app, 'function sortedSessions(', 'function renderSessions('),
  between(app, 'function sessionCwd(', 'function sessionWorkspaceLabel('),
].join('\n')

function deepCopy(value) { return JSON.parse(JSON.stringify(value)) }

function applyMove(list, id, beforeId) {
  const from = list.indexOf(id)
  if (from !== -1) list.splice(from, 1)
  const at = beforeId ? list.indexOf(beforeId) : -1
  if (at !== -1) list.splice(at, 0, id)
  else list.push(id)
}

function loadApp({ workspaces = [], pinned = [], failRpc = false, lieAboutOrder = false } = {}) {
  const wsById = new Map(deepCopy(workspaces).map(w => [w.workspaceId, { sessionIds: [], ...w }]))
  const hostOrder = workspaces.map(w => w.workspaceId)
  const calls = []
  const store = {}
  const renders = { workbench: 0, sessions: 0 }
  const toasts = []
  const context = {
    navigator: { platform: 'Linux', userAgent: 'Linux' },
    console,
    location: { origin: 'http://test' },
    state: {
      server: 'test-server',
      wbProjects: deepCopy(workspaces),
      wbPinned: pinned.slice(),
      sessionSort: 'time',
      sessionTurnTimes: {},
      byId: new Map(),
    },
    cacheRead: (key, d = null) => (key in store ? deepCopy(store[key]) : d),
    cacheWrite: (key, value) => { store[key] = deepCopy(value) },
    t: key => key,
    toast: (message, kind) => toasts.push({ message, kind }),
    renderWorkbench: () => { renders.workbench++ },
    renderSessions: () => { renders.sessions++ },
    refreshWorkbench: async () => {
      context.state.wbProjects = hostOrder.map(id => {
        const w = wsById.get(id)
        return { workspaceId: w.workspaceId, path: w.path, title: w.title, sessionIds: w.sessionIds.slice() }
      })
    },
    rpc: async (method, payload) => {
      calls.push({ method, payload: deepCopy(payload) })
      if (failRpc) throw Object.assign(new Error('host unavailable'), { code: 'gateway/internal' })
      if (method === 'workspace.insertBefore') {
        if (lieAboutOrder) return { workspaceIds: hostOrder.slice().reverse() }
        applyMove(hostOrder, payload.workspaceId, payload.beforeWorkspaceId)
        return { workspaceIds: hostOrder.slice() }
      }
      if (method === 'workspace.insertSessionBefore') {
        const ws = wsById.get(payload.workspaceId)
        applyMove(ws.sessionIds, payload.sessionId, payload.beforeSessionId)
        return { workspace: { workspaceId: ws.workspaceId, path: ws.path, title: ws.title, sessionIds: ws.sessionIds.slice() } }
      }
      throw new Error('unexpected method ' + method)
    },
  }
  vm.createContext(context)
  vm.runInContext(appSlice, context)
  const cachedOrder = () => store.workbenchOrderV1?.scopes?.['test-server']
  return { context, calls, store, renders, toasts, hostOrder, wsById, cachedOrder }
}

const threeWorkspaces = () => ([
  { workspaceId: 'ws-a', path: '/work/a', title: 'A', sessionIds: ['s-1', 's-2', 's-3'] },
  { workspaceId: 'ws-b', path: '/work/b', title: 'B', sessionIds: [] },
  { workspaceId: 'ws-c', path: '/work/c', title: 'C', sessionIds: [] },
])

test('workspace order commit writes insertBefore payload to host and drops cache after host answers', async () => {
  const ctx = loadApp({ workspaces: threeWorkspaces() })
  await ctx.context.commitWorkspaceOrder(['ws-b', 'ws-a', 'ws-c'])
  assert.deepEqual(ctx.calls, [
    { method: 'workspace.insertBefore', payload: { workspaceId: 'ws-b', beforeWorkspaceId: 'ws-a' } },
  ])
  assert.deepEqual(ctx.hostOrder, ['ws-b', 'ws-a', 'ws-c'])
  assert.equal(ctx.cachedOrder()?.workspaceIds, undefined, 'host is source of truth after successful response; local cache dropped')
  assert.deepEqual(ctx.context.state.wbProjects.map(w => w.workspaceId), ['ws-b', 'ws-a', 'ws-c'])
})

test('workspace group order commit also writes insertBefore to host', async () => {
  const ctx = loadApp({ workspaces: threeWorkspaces() })
  await ctx.context.commitWorkspaceGroupOrder(['ws-c', 'ws-a', 'ws-b'])
  assert.deepEqual(ctx.calls, [
    { method: 'workspace.insertBefore', payload: { workspaceId: 'ws-c', beforeWorkspaceId: 'ws-a' } },
  ])
  assert.equal(ctx.cachedOrder()?.workspaceIds, undefined)
})

test('host failure keeps the local order cache as fallback and does not throw', async () => {
  const ctx = loadApp({ workspaces: threeWorkspaces(), failRpc: true })
  await ctx.context.commitWorkspaceOrder(['ws-b', 'ws-a', 'ws-c'])
  assert.deepEqual(ctx.calls, [
    { method: 'workspace.insertBefore', payload: { workspaceId: 'ws-b', beforeWorkspaceId: 'ws-a' } },
  ])
  assert.deepEqual(ctx.cachedOrder()?.workspaceIds, ['ws-b', 'ws-a', 'ws-c'], 'cache remains as honest local fallback on error')
})

test('host answering with a different order keeps the local cache (read-back verification)', async () => {
  const ctx = loadApp({ workspaces: threeWorkspaces(), lieAboutOrder: true })
  await ctx.context.commitWorkspaceOrder(['ws-b', 'ws-a', 'ws-c'])
  assert.equal(ctx.calls.length, 1)
  assert.deepEqual(ctx.cachedOrder()?.workspaceIds, ['ws-b', 'ws-a', 'ws-c'], 'unverified host order must not drop the fallback cache')
})

test('session order commit writes insertSessionBefore payload and drops cache after host answers', async () => {
  const ctx = loadApp({ workspaces: threeWorkspaces() })
  await ctx.context.commitWorkspaceSessionOrder('ws-a', ['s-2', 's-1', 's-3'])
  assert.deepEqual(ctx.calls, [
    { method: 'workspace.insertSessionBefore', payload: { workspaceId: 'ws-a', sessionId: 's-2', beforeSessionId: 's-1' } },
  ])
  assert.deepEqual(ctx.wsById.get('ws-a').sessionIds, ['s-2', 's-1', 's-3'])
  assert.equal(ctx.cachedOrder()?.sessionIds?.['ws-a'], undefined, 'host session order is truth after success')
  assert.deepEqual(ctx.context.state.wbProjects[0].sessionIds, ['s-2', 's-1', 's-3'])
})

test('session order commit for an ungrouped path group writes nothing to host and keeps cache', async () => {
  const ctx = loadApp({ workspaces: threeWorkspaces() })
  await ctx.context.commitWorkspaceSessionOrder('path:/elsewhere', ['s-2', 's-1'])
  assert.deepEqual(ctx.calls, [])
  assert.deepEqual(ctx.cachedOrder()?.sessionIds?.['path:/elsewhere'], ['s-2', 's-1'])
})

test('membership is registry-only in app.js; nested duplicate claims resolve to longest registered ancestor', () => {
  const outer = { workspaceId: 'ws-outer', path: '/work', title: 'Outer', sessionIds: ['s-outer', 's-dupe'] }
  const inner = { workspaceId: 'ws-inner', path: '/work/alpha', title: 'Inner', sessionIds: ['s-inner', 's-dupe'] }
  const ctx = loadApp({ workspaces: [outer, inner] })
  const owns = ctx.context.workspaceOwnsSession
  const forSession = ctx.context.workspaceForSession
  // registry membership, regardless of cwd
  assert.equal(owns(inner, { sessionId: 's-inner', cwd: '/elsewhere' }), true)
  assert.equal(owns(outer, { sessionId: 's-explicit', workspaceId: 'ws-outer', cwd: '/work/alpha' }), true)
  // cwd alone never grants membership (nested cwd, sibling prefix, cwd-less)
  assert.equal(owns(inner, { sessionId: 's-cwdonly', cwd: '/work/alpha/packages/mobile' }), false)
  assert.equal(owns(inner, { sessionId: 's-cwdonly', cwd: '/work/alpha' }), false)
  assert.equal(owns({ workspaceId: 'ws-copy', path: '/work/alpha-copy', sessionIds: [] }, { sessionId: 's-x', cwd: '/work/alpha-copy2' }), false)
  assert.equal(forSession({ sessionId: 's-cwdonly', cwd: '/work/alpha/packages/mobile' }), null)
  assert.equal(forSession({ sessionId: 's-nocwd' }), null, 'cwd-less unregistered session is ungrouped')
  // explicit id wins; duplicate registry claim -> longest registered ancestor, not first in list
  assert.equal(forSession({ sessionId: 's-explicit', workspaceId: 'ws-outer', cwd: '/work/alpha' }).workspaceId, 'ws-outer')
  assert.equal(forSession({ sessionId: 's-dupe', cwd: '/work/alpha/packages/mobile' }).workspaceId, 'ws-inner')
  assert.equal(forSession({ sessionId: 's-inner', cwd: '/nowhere' }).workspaceId, 'ws-inner')
})

test('sort=workspace orders groups by host workspace order, ungrouped last', () => {
  const ctx = loadApp({
    workspaces: [
      { workspaceId: 'ws-b', path: '/work/b', title: 'B', sessionIds: ['s-b'] },
      { workspaceId: 'ws-a', path: '/work/a', title: 'A', sessionIds: ['s-a'] },
    ],
  })
  ctx.context.state.sessionSort = 'workspace'
  const sessions = [
    { sessionId: 's-a', cwd: '/work/a', updatedAt: 100 },
    { sessionId: 's-free', cwd: '/zzz', updatedAt: 9999 },
    { sessionId: 's-b', cwd: '/work/b', updatedAt: 200 },
  ]
  ctx.context.topLevelSessions = () => sessions.slice()
  assert.deepEqual(ctx.context.sortedSessions().map(s => s.sessionId), ['s-b', 's-a', 's-free'])
})

test('session-search membership is registry-only with longest-ancestor tie-break', () => {
  const workspaces = [
    search.normalizeWorkspace({ workspaceId: 'ws-outer', path: '/work', title: 'Outer', sessionIds: ['s-outer', 's-dupe'] }),
    search.normalizeWorkspace({ workspaceId: 'ws-inner', path: '/work/alpha', title: 'Inner', sessionIds: ['s-inner', 's-dupe'] }),
  ]
  assert.equal(search.workspaceForSession({ sessionId: 's-dupe', cwd: '/work/alpha/packages/mobile' }, workspaces).workspaceId, 'ws-inner')
  assert.equal(search.workspaceForSession({ sessionId: 's-cwdonly', cwd: '/work/alpha/packages/mobile' }, workspaces), null)
  assert.equal(search.workspaceForSession({ sessionId: 's-nocwd' }, workspaces), null)
  assert.equal(search.workspaceForSession({ sessionId: 's-explicit', workspaceId: 'ws-outer', cwd: '/work/alpha' }, workspaces).workspaceId, 'ws-outer')

  const catalog = search.normalizeCatalog({
    workspaces,
    sessions: [
      { sessionId: 's-dupe', cwd: '/work/alpha/packages/mobile' },
      { sessionId: 's-cwdonly', cwd: '/work/alpha/packages/mobile' },
      { sessionId: 's-nocwd' },
    ],
  })
  assert.equal(catalog.byId.get('s-dupe').workspaceId, 'ws-inner')
  assert.equal(catalog.byId.get('s-cwdonly').workspaceId, '')
  assert.equal(catalog.byId.get('s-nocwd').workspaceId, '')
})

test('session-management membership is registry-only (impact counts registered sessions only)', () => {
  const inner = management.normalizeWorkspace({ workspaceId: 'ws-inner', path: '/work/alpha', title: 'Inner', sessionIds: ['s-inner'] })
  assert.equal(management.sessionBelongsToWorkspace(inner, { sessionId: 's-inner', cwd: '/elsewhere' }), true)
  assert.equal(management.sessionBelongsToWorkspace(inner, { sessionId: 's-explicit', workspaceId: 'ws-inner', cwd: '/elsewhere' }), true)
  assert.equal(management.sessionBelongsToWorkspace(inner, { sessionId: 's-cwdonly', cwd: '/work/alpha/packages/mobile' }), false)
  assert.equal(management.sessionBelongsToWorkspace(inner, { sessionId: 's-nocwd' }), false)

  const impact = management.workspaceImpact(inner, [
    { sessionId: 's-inner', cwd: '/work/alpha' },
    { sessionId: 's-cwdonly', cwd: '/work/alpha/packages/mobile' },
  ])
  assert.equal(impact.total, 1)
  assert.deepEqual(impact.sessions.map(row => row.sessionId), ['s-inner'])
})

test('source: cwd-prefix membership heuristic is gone from all three sites', () => {
  const appBoolean = between(app, 'function workspaceOwnsSession(', 'function workspaceForSession(')
  assert.doesNotMatch(appBoolean, /cwd|wbPathKey|startsWith/, 'app.js workspaceOwnsSession must be registry-only')
  assert.doesNotMatch(managementSource, /cwdKey/, 'session-management.js must not use the cwd-prefix heuristic')
  assert.doesNotMatch(searchSource, /cwdKey/, 'session-search.js must not use the cwd-prefix heuristic')
  assert.doesNotMatch(app, /cwdKey === workspaceKey \|\| cwdKey\.startsWith\(workspaceKey/, 'app.js grant idiom removed')
  assert.match(app, /workspace\.insertBefore/, 'app.js writes workspace order to host')
  assert.match(app, /workspace\.insertSessionBefore/, 'app.js writes session order to host')
})
