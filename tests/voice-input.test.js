'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const voice = require('../public/voice-input.js')

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

function fakeInput(value = '') {
  return {
    value,
    selectionStart: value.length,
    selectionEnd: value.length,
    dispatched: 0,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end },
    dispatchEvent() { this.dispatched += 1 },
  }
}

function fakeButton() {
  return {
    dataset: {},
    attrs: {},
    handlers: {},
    classList: {
      values: new Set(['hidden']),
      add(value) { this.values.add(value) },
      remove(value) { this.values.delete(value) },
      toggle(value, on) { if (on) this.values.add(value); else this.values.delete(value) },
    },
    setAttribute(key, value) { this.attrs[key] = value },
    addEventListener(type, handler) { this.handlers[type] = handler },
  }
}

function fakeEnv(bridge) {
  const document = {
    hidden: false,
    handlers: {},
    addEventListener(type, handler) { this.handlers[type] = handler },
    removeEventListener(type) { delete this.handlers[type] },
  }
  return {
    NativeSpeech: bridge,
    document,
    Event: class { constructor(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles) } },
    I18N: { t: key => key },
  }
}

function fakeBridge() {
  const calls = []
  return {
    calls,
    available: () => true,
    start: lang => { calls.push(['start', lang]); return true },
    stop: () => calls.push(['stop']),
    cancel: () => calls.push(['cancel']),
    onEvent: null,
  }
}

test('insertAt replaces exactly the requested span and clamps out-of-range anchors', () => {
  assert.deepEqual(voice.insertAt('hello world', 6, 11, 'there'), { value: 'hello there', start: 6, end: 11 })
  assert.deepEqual(voice.insertAt('abc', 99, 99, '!'), { value: 'abc!', start: 3, end: 4 })
  assert.deepEqual(voice.insertAt('abc', -5, 1, 'X'), { value: 'Xbc', start: 0, end: 1 })
})

test('normalizeLanguage maps UI locales to recognizer tags', () => {
  assert.equal(voice.normalizeLanguage('zh'), 'zh-CN')
  assert.equal(voice.normalizeLanguage('en'), 'en-US')
  assert.equal(voice.normalizeLanguage('zh_CN'), 'zh-CN')
  assert.equal(voice.normalizeLanguage('en_gb'), 'en-GB')
  assert.equal(voice.normalizeLanguage('fr'), 'fr')
  assert.equal(voice.normalizeLanguage('not a language'), 'en-US')
  assert.equal(voice.normalizeLanguage(''), 'en-US')
})

test('errorKey never returns an unknown i18n key', () => {
  assert.equal(voice.errorKey('permission'), 'voice.permission')
  assert.equal(voice.errorKey('no-match'), 'voice.noMatch')
  assert.equal(voice.errorKey('something-else'), 'voice.error')
  assert.equal(voice.errorKey(''), 'voice.error')
})

test('native partials replace the live transcript and the final result settles idle', () => {
  const bridge = fakeBridge()
  const input = fakeInput('note: ')
  const button = fakeButton()
  const controller = voice.create({ root: fakeEnv(bridge), button, input, lang: 'zh' }).mount()

  assert.equal(button.classList.values.has('hidden'), false)
  button.handlers.click()
  assert.deepEqual(bridge.calls[0], ['start', 'zh-CN'])
  assert.equal(controller.state(), 'listening')

  bridge.onEvent(JSON.stringify({ type: 'partial', text: 'привіт' }))
  assert.equal(input.value, 'note: привіт')
  bridge.onEvent(JSON.stringify({ type: 'partial', text: 'привіт світ' }))
  assert.equal(input.value, 'note: привіт світ')
  bridge.onEvent(JSON.stringify({ type: 'result', text: 'привіт світ.' }))
  assert.equal(input.value, 'note: привіт світ.')
  assert.equal(controller.state(), 'idle')
  assert.ok(input.dispatched >= 3)
})

test('a transcript still replaces correctly after the user edits before it', () => {
  const bridge = fakeBridge()
  const input = fakeInput('')
  const controller = voice.create({ root: fakeEnv(bridge), button: fakeButton(), input, lang: 'en' }).mount()
  controller.start()
  bridge.onEvent(JSON.stringify({ type: 'partial', text: 'abc' }))
  assert.equal(input.value, 'abc')

  input.value = 'prefix ' + input.value
  input.selectionStart = input.selectionEnd = input.value.length
  bridge.onEvent(JSON.stringify({ type: 'partial', text: 'abcd' }))
  assert.equal(input.value, 'prefix abcd')
})

test('hiding the page cancels an active recognition', () => {
  const bridge = fakeBridge()
  const env = fakeEnv(bridge)
  const controller = voice.create({ root: env, button: fakeButton(), input: fakeInput(''), lang: 'en' }).mount()
  controller.start()
  assert.equal(controller.state(), 'listening')
  env.document.hidden = true
  env.document.handlers.visibilitychange()
  assert.deepEqual(bridge.calls.at(-1), ['cancel'])
  assert.equal(controller.state(), 'idle')
})

test('unsupported platforms keep the microphone button hidden', () => {
  const button = fakeButton()
  const controller = voice.create({ root: fakeEnv(null), button, input: fakeInput('') })
  controller.mount()
  assert.equal(controller.supported(), false)
  assert.equal(button.classList.values.has('hidden'), true)
})

test('browser fallback uses SpeechRecognition when the native bridge is absent', () => {
  class FakeRecognition {
    start() { this.started = true }
    stop() { this.stopped = true }
    abort() { this.aborted = true }
  }
  const env = fakeEnv(null)
  env.SpeechRecognition = FakeRecognition
  const button = fakeButton()
  const controller = voice.create({ root: env, button, input: fakeInput(''), lang: 'en' }).mount()
  assert.equal(controller.mode(), 'web')
  button.handlers.click()
  assert.equal(controller.state(), 'listening')
  controller.cancel()
  assert.equal(controller.state(), 'idle')
})

test('Android speech bridge is wired without logging transcripts', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/)
  const activity = read('android/app/src/main/java/com/dshremote/app/MainActivity.java')
  assert.match(activity, /addJavascriptInterface\(speechBridge, "NativeSpeech"\)/)
  assert.match(activity, /speechBridge\.onRequestPermissionsResult/)
  assert.match(activity, /speechBridge\.onPause\(\)/)
  assert.match(activity, /speechBridge\.destroy\(\)/)
  const bridge = read('android/app/src/main/java/com/dshremote/app/SpeechBridge.java')
  assert.match(bridge, /@JavascriptInterface\s+public boolean start\(String lang\)/)
  assert.match(bridge, /JSONObject\.quote/)
  assert.doesNotMatch(bridge, /Log\./)
})

test('WebUI mounts voice input and cancels it on send and session change', () => {
  const html = read('public/index.html')
  const app = read('public/app.js')
  assert.match(html, /id="btn-voice"/)
  assert.match(html, /voice-input\.js/)
  assert.ok(app.includes('DshVoiceInput?.create'))
  const send = app.slice(app.indexOf('async function sendMessage'))
  assert.ok(send.slice(0, 300).includes('DshVoiceInput?.cancelAll'))
  const open = app.slice(app.indexOf('async function openSession'))
  assert.ok(open.slice(0, 300).includes('DshVoiceInput?.cancelAll'))
})
