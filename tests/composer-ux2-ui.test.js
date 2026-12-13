'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const diff = require('../public/turn-diff.js')

const ROOT = path.join(__dirname, '..')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')

const NEW_I18N_KEYS = [
  'composer.diffstatLabel',
  'settings.notifyConsequence',
  'settings.bgConsequence',
  'settings.pastePairLink',
  'settings.pastePairFailed',
  'settings.computerCommandDesc',
]

function dictValues(key) {
  const pattern = new RegExp(`'${key.replace('.', '\\.')}'\\s*:\\s*'([^']*)'`, 'g')
  return [...html.matchAll(pattern)].map(match => match[1])
}

function keyOccurrences(key) {
  return html.split(`'${key}':`).length - 1
}

test('composer placeholder teaches @files and /commands syntax in zh and en', () => {
  const values = dictValues('composer.placeholder')
  assert.equal(values.length, 2, 'composer.placeholder must exist in both zh and en dictionaries')
  const [zh, en] = values
  assert.match(en, /@files/, 'English placeholder must show the @files mention syntax')
  assert.match(en, /\/commands/, 'English placeholder must show the /commands syntax')
  assert.match(zh, /@/, 'Chinese placeholder must show the @ mention syntax')
  assert.match(zh, /\//, 'Chinese placeholder must show the slash-command syntax')
  assert.match(html, /id="composer-input"[^>]*data-i18n-placeholder="composer\.placeholder"/)
})

test('new UX2 copy keys exist in zh and en dictionaries (parity)', () => {
  for (const key of NEW_I18N_KEYS) {
    assert.ok(keyOccurrences(key) >= 2, `${key} should exist in both zh and en dictionaries`)
  }
})

test('diffstat derivation sums ready turn summaries and points at the latest turn with changes', () => {
  const ready = (turn, added, deleted) => ({ turn, summary: { status: 'ready', model: { added, deleted, total: 1, files: [{}] } } })
  assert.deepEqual(diff.sessionDiffstat([ready(1, 2, 1), ready(2, 70, 10)]), { added: 72, deleted: 11, turn: 2 })
  // A later binary-only turn (0/0 lines) must not steal the tap target from the last turn with line changes.
  assert.deepEqual(diff.sessionDiffstat([ready(1, 5, 0), ready(3, 0, 0)]), { added: 5, deleted: 0, turn: 1 })
})

test('diffstat derivation hides the chip when there is no usable change data', () => {
  assert.equal(diff.sessionDiffstat([]), null)
  assert.equal(diff.sessionDiffstat(null), null)
  assert.equal(diff.sessionDiffstat(undefined), null)
  const ready = (turn, added, deleted) => ({ turn, summary: { status: 'ready', model: { added, deleted, total: 1, files: [{}] } } })
  assert.equal(diff.sessionDiffstat([ready(1, 0, 0)]), null, 'no line changes -> no chip')
  for (const status of ['none', 'idle', 'loading', 'missing', 'error', 'empty']) {
    assert.equal(diff.sessionDiffstat([{ turn: 1, summary: { status, model: { added: 9, deleted: 9 } } }]), null, `summary status ${status} must not produce a chip`)
  }
  assert.equal(diff.sessionDiffstat([null, {}, { turn: 1 }, { turn: 2, summary: { status: 'ready' } }, { turn: 3, summary: { status: 'ready', model: { added: -1, deleted: 'x' } } }]), null, 'malformed rows are ignored, never invented into counts')
})

test('turn-diff controller reports its view through onView after summaries load (chip data flow)', async () => {
  const views = []
  const summary = { turn: 1, files: [{ path: 'a.md', display: 'a.md', added: 4, deleted: 2 }], total: 1, added: 4, deleted: 2 }
  const controller = diff.create({
    enabled: true,
    layout: 'mobile',
    state: {
      sessionId: () => 's1',
      entries: () => [{ seq: 11, event: { type: 'workspace/changes', data: { turn: 1 } } }],
    },
    fetchJson: async requestPath => requestPath === diff.SUMMARY_PATH
      ? { ok: true, status: 200, data: summary }
      : { ok: false, status: 404 },
    dom: { root: { innerHTML: '', dataset: {}, addEventListener() {}, removeEventListener() {} } },
    onView: view => views.push(view),
  })
  const view = await controller.refresh()
  assert.equal(view.turns[0].summary.status, 'ready')
  assert.ok(views.length > 0, 'onView must fire so the composer chip can refresh')
  assert.equal(views.at(-1).turns[0].summary.status, 'ready')
  assert.deepEqual(diff.sessionDiffstat(views.at(-1).turns), { added: 4, deleted: 2, turn: 1 })
})

test('diffstat chip sits above the composer as a theme pill and is wired in app.js', () => {
  const wrapAt = html.indexOf('id="composer-wrap"')
  const chipAt = html.indexOf('id="composer-diffstat"')
  const composerAt = html.indexOf('<div class="composer">')
  assert.ok(wrapAt > 0 && chipAt > wrapAt && composerAt > chipAt, 'chip must sit inside #composer-wrap above .composer')
  const chipTag = html.slice(chipAt, html.indexOf('>', chipAt))
  assert.match(chipTag, /class="[^"]*\bmenu-chip\b/, 'chip reuses the existing theme pill style')
  assert.match(chipTag, /data-i18n-aria="composer\.diffstatLabel"/)
  assert.match(app, /function updateComposerDiffstat\(/)
  assert.match(app, /sessionDiffstat/)
  assert.match(app, /onView:/)
  const openStart = app.indexOf('function openLatestTurnDiff')
  assert.ok(openStart >= 0, 'tap handler openLatestTurnDiff must exist')
  const openSlice = app.slice(openStart, app.indexOf('\nfunction ', openStart))
  assert.match(openSlice, /toggleTurn\(/, 'tap expands the existing turn-diff card')
  assert.match(openSlice, /scrollIntoView/, 'tap scrolls the existing diff card into view')
  assert.match(openSlice, /dr-diff-turn-slot/, 'tap targets the existing inline diff slot')
})

test('updateComposerDiffstat shows +A −D only when enabled turn-diff data exists', () => {
  const start = app.indexOf('function updateComposerDiffstat(')
  assert.ok(start >= 0)
  const slice = app.slice(start, app.indexOf('\nfunction ', start))
  assert.ok(slice.length > 0)
  const run = ({ enabled, turns }) => {
    const chip = {
      dataset: {},
      classes: new Set(['hidden']),
      addSpan: { textContent: '' },
      delSpan: { textContent: '' },
      classList: { toggle: (name, force) => { if (force) chip.classes.add(name); else chip.classes.delete(name) } },
      querySelector: selector => selector.includes('add') ? chip.addSpan : chip.delSpan,
    }
    const context = vm.createContext({
      window: { DshTurnDiff: diff },
      turnDiffController: { isEnabled: () => enabled, view: () => ({ turns }) },
      state: { current: null },
      persistSessionDiffstat: () => {},
      $: id => id === 'composer-diffstat' ? chip : null,
    })
    vm.runInContext(slice, context)
    const stats = context.updateComposerDiffstat({ turns })
    return { chip, stats }
  }
  const ready = turn => ({ turn, summary: { status: 'ready', model: { added: 3, deleted: 1, total: 1, files: [{}] } } })

  const shown = run({ enabled: true, turns: [ready(2)] })
  assert.deepEqual(shown.stats, { added: 3, deleted: 1, turn: 2 })
  assert.equal(shown.chip.classes.has('hidden'), false, 'chip visible with data')
  assert.equal(shown.chip.addSpan.textContent, '+3')
  assert.equal(shown.chip.delSpan.textContent, '−1')
  assert.equal(shown.chip.dataset.turn, '2')

  const idle = run({ enabled: true, turns: [{ turn: 1, summary: { status: 'idle' } }] })
  assert.equal(idle.stats, null)
  assert.equal(idle.chip.classes.has('hidden'), true, 'chip hidden without data')

  const off = run({ enabled: false, turns: [ready(2)] })
  assert.equal(off.stats, null)
  assert.equal(off.chip.classes.has('hidden'), true, 'chip hidden while turn-diff is off (no diff data is requested)')
})

test('pairing presentation: primary Scan QR, secondary Paste link, computer command chip on the servers page', () => {
  const servers = html.split('id="settings-page-servers"')[1].split('id="settings-page-notify"')[0]
  const scanTag = servers.slice(servers.indexOf('id="btn-scan-camera"'))
  assert.match(scanTag.slice(0, scanTag.indexOf('>')), /class="[^"]*\bprimary\b/, 'Scan QR is the primary action')
  assert.match(servers, /id="btn-paste-pair"[^>]*data-i18n="settings\.pastePairLink"|data-i18n="settings\.pastePairLink"[^>]*id="btn-paste-pair"/, 'secondary Paste link action exists')
  assert.match(servers, /<code class="[^"]*pairing-computer-command[^"]*"[^>]*>dsh plugin --profile web add dsh-remote-plugin@latest<\/code>/, 'exact computer-side install command shown as a mono chip')
  assert.match(servers, /data-i18n="settings\.computerCommandDesc"/)
  assert.match(app, /\$\('btn-paste-pair'\)/, 'paste button is wired in app.js')
  assert.match(app, /applyPairUrl\([^)]*confirmExisting:\s*true/, 'paste reuses the existing pairing logic verbatim (no new route/logic)')
})

test('settings honesty: notify and background rows explain their consequences in zh/en', () => {
  const rows = html.split('<div class="setting-row">')
  const notifyRow = rows.find(row => row.includes('id="opt-notify"'))
  const bgRow = rows.find(row => row.includes('id="opt-bg-poll"'))
  assert.ok(notifyRow && bgRow, 'notify and background rows must exist')
  assert.match(notifyRow, /data-i18n="settings\.notifyConsequence"/, 'human consequence line under the notify toggle')
  assert.match(bgRow, /data-i18n="settings\.bgConsequence"/, 'human consequence line (battery/delay tradeoff) under the background toggle')
})
