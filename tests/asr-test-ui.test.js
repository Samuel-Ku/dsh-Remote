'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

test('功能测试保留导航与返回，ASR 测试页与专用测试桥仍不存在', () => {
  const html = read('public/index.html')
  assert.match(html, /data-settings-group="tests"/)
  const page = html.split('id="settings-page-tests"')[1].split('id="settings-page-servers"')[0]
  assert.match(page, /data-settings-back/)
  assert.doesNotMatch(html + read('public/app.js'), /NativeAsrTest|asr-test|settings\.asrTest/)
})

test('composer has a mic button between the input wrap and the context ring', () => {
  const html = read('public/index.html')
  const wrapAt = html.indexOf('id="composer-input-wrap"')
  const micAt = html.indexOf('id="btn-mic"')
  const ringAt = html.indexOf('id="context-ring"')
  assert.ok(wrapAt > 0 && micAt > wrapAt && ringAt > micAt, 'btn-mic must sit between #composer-input-wrap and #context-ring')
  assert.match(html.slice(micAt, ringAt), /data-i18n-title="composer\.dictate"/)
})

test('transcribe-core and dictation load before app.js, i18n keys exist in zh and en', () => {
  const html = read('public/index.html')
  const order = ['transcribe-core.js', 'speech-bridge.js', 'dictation.js', 'app.js'].map(name => html.indexOf(`src="${name}?`))
  assert.ok(order.every(at => at > 0) && order[0] < order[1] && order[1] < order[2] && order[2] < order[3])
  for (const key of ['composer.dictate', 'composer.dictateStop', 'composer.dictationUnsupported', 'composer.dictationError']) {
    assert.equal((html.match(new RegExp(`'${key.replace('.', '\\.')}'`, 'g')) || []).length, 2, `${key} needs zh+en`)
  }
})

test('app wires the mic button (disabled while sending, hidden when unsupported) and never auto-sends', () => {
  const app = read('public/app.js')
  assert.match(app, /\$\('btn-mic'\)/)
  assert.match(app, /initComposerDictation\(\)/)
  assert.match(app, /button\.disabled = !supported \|\| composerSending/)
  assert.match(app, /readDictationEnabled\(LS\)/)
  assert.match(app, /readCleanupConfig\(LS\)/)
  assert.match(app, /insertAt: window\.DshComposerTools\?\.insertAt/)
  const dictation = read('public/dictation.js')
  assert.match(dictation, /getDictationStatus/)
  assert.match(dictation, /dsh-dictation-status/)
  assert.match(dictation, /NativeDictation/)
  assert.match(dictation, /DshSpeechBridge/)
  assert.match(dictation, /webkitSpeechRecognition/)
  assert.match(dictation, /chat\/completions/)
  assert.doesNotMatch(dictation, /sendMessage|session\.prompt|btn-send/)
})

test('dictation cleanup config is consumed from the canonical T5 LS keys', () => {
  const dictation = read('public/dictation.js')
  for (const key of ['dictationEnabled', 'dictationCleanupEnabled', 'dictationCleanupApiBase', 'dictationCleanupModel', 'dictationCleanupKey']) {
    assert.ok(dictation.includes(`'${key}'`), `${key} must be consumed by dictation.js`)
  }
})
