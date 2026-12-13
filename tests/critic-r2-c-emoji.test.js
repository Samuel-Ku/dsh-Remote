'use strict'

/* Critic round-2 branch C: C2-10..C2-19 emoji purge (no emoji in the design)
 * + C2-21 settings-search 16px + C2-22 composer-image-menu wrap/max-width.
 * Seams: the rendered UI strings in public top-level UI files (source
 * assertions) and the pure renderers sliced out of app.js / chat-files.js
 * (vm / UMD require, mirroring critic-fix-c-ui patterns). Dingbats
 * (✓ ✕ × ‹ › ⌄ ● ○ ✎ …) are typography, not emoji, and stay untouched. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\?dsr-build=[a-f0-9]{64}/g, '')
const app = read('public/app.js')
const html = read('public/index.html')
const admin = read('public/admin.html')
const chatFiles = read('public/chat-files.js')
const approvalRecords = read('public/approval-records.js')
const deck = read('public/session-deck.js')
const css = read('public/styles.css')

/* Ticket glyphs C2-10..C2-19 (codepoints, so this file stays greppable). */
const GLYPHS = {
  'C2-10 pin': '📌',
  'C2-11 folder': '📁',
  'C2-12 wrench': '🔧',
  'C2-12 package': '📦',
  'C2-13 lock': '🔐',
  'C2-14 paperclip': '📎',
  'C2-15 brain': '🧠',
  'C2-16 question': '❓',
  'C2-17 warning': '⚠',
  'C2-18 coffee': '☕',
  'C2-19 bolt': '⚡',
}

/* Every public UI file (top level, desktop/ and skins/ included): the
 * ticket glyphs must be gone from the whole design surface. Minified
 * bundles excluded (build output, not source). */
function publicUiFiles() {
  const files = []
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(js|html|css)$/.test(entry.name) && !/\.min\.js$/.test(entry.name)) files.push(path.relative(ROOT, full))
    }
  }
  walk(path.join(ROOT, 'public'))
  return files.sort()
}

function ruleBodies(source, selector) {
  const bodies = []
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(^|[^\\w-])${escaped}\\s*\\{([^}]*)\\}`, 'g')
  for (const match of source.matchAll(pattern)) bodies.push(match[2])
  return bodies
}

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `marker missing: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `end marker missing: ${endMarker}`)
  return source.slice(start, end)
}

/* ---------- the purge itself ---------- */

test('C2-10..C2-19: no ticket emoji glyph remains in any public UI file (top level, desktop/, skins/)', () => {
  for (const relative of publicUiFiles()) {
    const source = read(relative)
    for (const [ticket, glyph] of Object.entries(GLYPHS)) {
      assert.ok(!source.includes(glyph), `${ticket}: ${glyph} still present in ${relative}`)
    }
  }
})

test('broad pictograph scan: in-scope files carry no emoji-range chars outside allowlisted dingbats and code comments', () => {
  /* ✓ ✕ ✎ are text dingbats (round-2: typography, not emoji). The one 📊 in
   * app.js lives in a code comment, which is not a UI surface. */
  const allowed = new Set(['✓', '✕', '✎'])
  const inEmojiRange = char => {
    const code = char.codePointAt(0)
    return (code >= 0x1f000 && code <= 0x1faff) || (code >= 0x2600 && code <= 0x26ff) || (code >= 0x2700 && code <= 0x27bf)
  }
  const files = ['public/app.js', 'public/index.html', 'public/admin.html', 'public/chat-files.js', 'public/approval-records.js', 'public/session-deck.js', 'public/styles.css']
  for (const relative of files) {
    read(relative).split('\n').forEach((line, index) => {
      const trimmed = line.trim()
      if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) return
      for (const char of line) {
        if (inEmojiRange(char) && !allowed.has(char)) {
          assert.fail(`${relative}:${index + 1}: emoji-range char ${char} (U+${char.codePointAt(0).toString(16)}) in UI line: ${trimmed.slice(0, 120)}`)
        }
      }
    })
  }
})

/* ---------- per-surface replacements ---------- */

test('C2-10: pinned marker is a text badge and the SR row label speaks Pinned as status text', () => {
  const row = sliceBetween(app, 'const renderSession = s => {', 'const renderItems')
  assert.doesNotMatch(row, /sc-pin/, 'emoji pin span (aria-label on a bare span) is gone')
  assert.match(row, /pinnedBadge/, 'pinned renders through the badge row like pending/error')
  assert.match(row, /t\('sessions\.pinned'\)/, 'badge text comes from sessions.pinned')
  assert.match(row, /errorBadge \|\| pinnedBadge/, 'status row renders for a pinned-only session')

  const context = vm.createContext({
    state: { wbPinned: ['s1'], queues: {}, runtimeErrors: new Map() },
    sessionNeedsInput: () => false,
    goalOf: () => null,
    sessionLabelOf: s => s.title,
    t: key => (key === 'sessions.pinned' ? 'Pinned' : key),
  })
  vm.runInContext(sliceBetween(app, 'function sessionStatusParts(', 'function sortedSessions()'), context)
  assert.equal(context.sessionRowLabel({ sessionId: 's1', title: 'Work' }), 'Work, Pinned')
  assert.equal(context.sessionRowLabel({ sessionId: 's2', title: 'Work' }), 'Work', 'unpinned row gains no suffix noise')
})

test('C2-11: chat header path drops the folder glyph and keeps the short path + chevron', () => {
  const sub = sliceBetween(app, 'function renderSessionSub()', '\nfunction updateSessionStatus()')
  assert.match(sub, /textContent = \(shown \|\| t\('session\.noWorkspace'\)\) \+ '  ›'/)
  assert.match(sub, /workspaceShortPath\(workspace\)/)
})

test('C2-12: tool rows carry name/result text only (separated events, blocks, approvalTitle, settings desc)', () => {
  const separated = sliceBetween(app, "} else if (type === 'tool/call') {", "\n  } else if (type === 'agent/status')")
  assert.match(separated, /<summary>\$\{esc\(name\)\}/)
  assert.match(separated, /<summary>\$\{esc\(name\)\}<span class="tool-meta-inline">\$\{t\('tool\.result'\)\}<\/span>/)
  const blocks = sliceBetween(app, "case 'tool-call':", "\n    default:")
  assert.match(blocks, /<summary>\$\{esc\(b\.name \|\| b\.toolName \|\| t\('block\.toolCall'\)\)\}<\/summary>/)
  assert.match(blocks, /<summary>\$\{esc\(b\.name \|\| b\.toolName \|\| t\('block\.toolResult'\)\)\}<\/summary>/)
  for (const [zh, en] of [
    ["'pending.approvalTitle': '{tool} 请求批准'", "'pending.approvalTitle': '{tool} requests approval'"],
    ["'settings.toolsDesc': '关闭后隐藏工具调用与结果'", "'settings.toolsDesc': 'Hide tool calls and results when off'"],
  ]) {
    assert.ok(html.includes(zh), `zh string missing: ${zh}`)
    assert.ok(html.includes(en), `en string missing: ${en}`)
  }
  assert.match(html, /data-i18n="settings\.toolsDesc">关闭后隐藏工具调用与结果<\/div>/, 'inline DOM default text matches the zh dictionary')
})

test('C2-13: approval records and fallback events keep title + outcome badge without the lock glyph', () => {
  assert.match(approvalRecords, /approval-record-title">\$\{esc\(record\.toolName/)
  assert.match(approvalRecords, /approval-record-badge/)
  assert.match(approvalRecords, /<summary>\$\{esc\(record\.toolName \|\| t\('tool\.default'\)\)\}<span class="approval-event-badge/)
  const separated = sliceBetween(app, "} else if (type === 'approval/asked') {", "\n  } else if (type === 'agent/status')")
  assert.match(separated, /<div class="approval-event">\$\{esc\(data\.toolName \|\| t\('tool\.default'\)\)\}<\/div>/)
})

test('C2-14: chat file cards use an inline SVG paperclip (chat-files renderer and app fallback)', () => {
  const render = require('../public/chat-files.js').render
  const out = render({ attachment: { name: 'notes.txt', bytes: 42, path: 'notes.txt' } })
  assert.match(out, /<svg[^>]*aria-hidden="true"/, 'paperclip is inline SVG, not an emoji glyph')
  assert.match(out, /chat-file-name">.*notes\.txt/)
  const fallback = sliceBetween(app, "case 'file':", "\n    case 'image':")
  assert.match(fallback, /DshChatFiles\.render\(b\)/)
  assert.match(fallback, /<svg[^>]*aria-hidden="true"/, 'fallback (no DshChatFiles) also renders the SVG clip')
  assert.match(fallback, /esc\(b\.attachment\?\.name \|\| b\.name \|\| 'file'\)/)
})

test('C2-15: thinking labels are plain text in both locales', () => {
  assert.ok(html.includes("'block.thinking': '思考过程', 'block.thinkingLive': '思考中…'"), 'zh thinking strings')
  assert.ok(html.includes("'block.thinking': 'Thinking', 'block.thinkingLive': 'Thinking…'"), 'en thinking strings')
})

test('C2-16: question cards and pending.question carry the question text without the glyph', () => {
  assert.ok(html.includes("'pending.question': '{question}'"), 'pending.question is bare {question} in both locales (x2)')
  assert.equal(html.split("'pending.question': '{question}'").length - 1, 2)
  const pending = sliceBetween(app, 'function renderPending()', '\nfunction renderSessionPending(')
  assert.match(pending, /pc-title">\$\{esc\(q\.questions\?\.\[0\]\?\.question/)
  const solo = sliceBetween(app, 'function renderSessionPending(', '\nfunction ' + 'questionSummary')
  assert.ok(solo.includes('question-card-head'), 'session-pending renderer present')
  assert.match(solo, /pc-title">\$\{esc\(item\.questions\?\.\[0\]\?\.header/)
})

test('C2-17: warn banners keep class, role and text in app.js (x2) and session-deck.js, minus the glyph prefix', () => {
  const appWarns = app.match(/class="deck-review-warn" role="alert">\$\{esc\(t\('pending\.dangerWarn'\)\)\}/g) || []
  assert.equal(appWarns.length, 2, 'inbox card + session-pending fallback banners')
  assert.match(deck, /class="deck-review-warn" role="alert">\$\{esc\(text\('高风险操作：请先核对完整预览，再点击允许。', 'High risk: check the full preview before allowing\.'\)\)\}/)
})

test('C2-18: donate copy is glyph-free in index (DOM + zh/en) and admin (DOM + zh/en)', () => {
  for (const [zh, en] of [
    ["'settings.donateDesc': '如果 dsh-remote 帮到了你，欢迎赞赏支持开发'", "'settings.donateDesc': 'If dsh-remote has been helpful to you, feel free to support development with a coffee'"],
    ["'settings.donateThanks': '感谢你的支持'", "'settings.donateThanks': 'Thanks for your support'"],
  ]) {
    assert.ok(html.includes(zh), `index zh missing: ${zh}`)
    assert.ok(html.includes(en), `index en missing: ${en}`)
  }
  assert.match(html, /data-i18n="settings\.donateDesc">如果 dsh-remote 帮到了你，欢迎赞赏支持开发<\/div>/)
  assert.match(html, /data-i18n="settings\.donateThanks"[^>]*>感谢你的支持<\/p>/)
  assert.ok(admin.includes("'donateThanks': '感谢你的支持'"), 'admin zh donateThanks')
  assert.ok(admin.includes("'donateThanks': 'Thanks for your support'"), 'admin en donateThanks')
  assert.match(admin, /data-i18n="donateThanks"[^>]*>感谢你的支持<\/p>/)
})

test('C2-19: server-group speed button is a labelled SVG bolt (readable without title hover), sized in styles.css', () => {
  const head = sliceBetween(app, 'srv-group-head', 'srv-group-body')
  const button = head.slice(head.indexOf('srv-group-speed'))
  const buttonTag = button.slice(0, button.indexOf('</button>'))
  assert.match(buttonTag, /aria-label="\$\{esc\(t\('groups\.speedTest'\)\)\}"/, 'accessible name comes from groups.speedTest')
  assert.match(buttonTag, /<svg[^>]*aria-hidden="true"/, 'bolt is inline SVG')
  assert.match(buttonTag, /title="\$\{t\('groups\.speedTest'\)\}"/, 'title tooltip kept')
  const svgRule = ruleBodies(css, '.srv-group-speed svg')[0] || ''
  assert.match(svgRule, /width:\s*14px/)
  assert.match(svgRule, /height:\s*14px/)
})

/* ---------- C2-21 / C2-22 polish ---------- */

test('C2-21: settings-search input is 16px (no iOS focus zoom)', () => {
  const body = ruleBodies(css, '.settings-search input')[0] || ''
  assert.match(body, /font-size:\s*16px/)
})

test('C2-22: composer image menu wraps within the viewport (flex-wrap + max-width)', () => {
  const bodies = ruleBodies(css, '.composer-image-menu')
  assert.ok(bodies.length, '.composer-image-menu rule missing')
  assert.ok(bodies.some(body => /flex-wrap:\s*wrap/.test(body)), 'menu wraps instead of overflowing a 320px viewport')
  assert.ok(bodies.some(body => /max-width:\s*calc\(100vw - 24px\)/.test(body)), 'menu never exceeds the viewport minus gutters')
})
