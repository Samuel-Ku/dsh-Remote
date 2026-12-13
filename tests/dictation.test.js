'use strict'

/* Dictation state machine: pure WebUI logic driven through public seams
 * (fake input, fake NativeDictation bridge, fake SpeechRecognition,
 * fake cleanup fetch). No jsdom, no device. */

const { test } = require('node:test')
const assert = require('node:assert/strict')
const DshDictation = require('../public/dictation.js')
const TranscribeCore = require('../public/transcribe-core.js')
const DshComposerTools = require('../public/composer-tools.js')

class FakeInput {
  constructor(value = '', selectionStart, selectionEnd) {
    this.value = value
    this.selectionStart = selectionStart == null ? value.length : selectionStart
    this.selectionEnd = selectionEnd == null ? this.selectionStart : selectionEnd
    this.events = []
    this.focused = false
  }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
  focus() { this.focused = true }
  dispatchEvent(event) { this.events.push(event); return true }
}

function fakeTimers() {
  const timers = new Map()
  let nextId = 1
  return {
    setInterval(fn, ms) { const id = nextId++; timers.set(id, { fn, ms }); return id },
    clearInterval(id) { timers.delete(id) },
    tick() { for (const { fn } of [...timers.values()]) fn() },
    intervals() { return [...timers.values()].map(t => t.ms) },
    size() { return timers.size }
  }
}

function fakeEventTarget() {
  const listeners = new Map()
  return {
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) },
    fire(type) { listeners.get(type)?.({ type }) },
    has(type) { return listeners.has(type) }
  }
}

function fakeNativeBridge() {
  return {
    calls: [],
    status: JSON.stringify({ phase: 'idle', requestId: 0 }),
    startListening(lang) { this.calls.push(['start', lang]); return true },
    stopListening() { this.calls.push(['stop']) },
    cancelListening() { this.calls.push(['cancel']) },
    getDictationStatus() { return this.status }
  }
}

function makeController(overrides = {}) {
  const input = overrides.input || new FakeInput('Hello ')
  const bridge = overrides.bridge === undefined ? fakeNativeBridge() : overrides.bridge
  const timers = fakeTimers()
  const target = fakeEventTarget()
  const errors = []
  const inserted = []
  const states = []
  const controller = DshDictation.createController({
    getInput: () => input,
    getBridge: () => bridge,
    getRecognitionCtor: () => overrides.recognitionCtor || null,
    getLang: () => 'uk-UA',
    getCleanupConfig: overrides.getCleanupConfig || (() => ({ enabled: false, apiBase: '', model: '', apiKey: '' })),
    transcribeCore: TranscribeCore,
    fetchFn: overrides.fetchFn,
    insertAt: overrides.insertAt,
    eventTarget: target,
    setIntervalFn: timers.setInterval,
    clearIntervalFn: timers.clearInterval,
    isSending: overrides.isSending || (() => false),
    onError: detail => errors.push(detail),
    onInserted: text => inserted.push(text),
    onState: state => states.push(state)
  })
  return { controller, input, bridge, timers, target, errors, inserted, states }
}

test('pure range helpers: interim range replaces [start, start+len) with clamping', () => {
  assert.deepEqual(DshDictation.replaceRange('abXYcd', 2, 2, 'hello'), { value: 'abhellocd', caret: 7 })
  assert.deepEqual(DshDictation.replaceRange('ab', 99, 5, 'x'), { value: 'abx', caret: 3 })
  assert.deepEqual(DshDictation.replaceRange('ab', -1, -2, 'x'), { value: 'xab', caret: 1 })
  assert.deepEqual(DshDictation.caretRange({ value: 'abc', selectionStart: 1, selectionEnd: 3 }), { start: 1, end: 3 })
  assert.deepEqual(DshDictation.caretRange({ value: 'abc' }), { start: 3, end: 3 })
})

test('support detection: native bridge, web speech, or neither (no throw without bridge)', () => {
  assert.equal(DshDictation.isSupported({}), false)
  assert.equal(DshDictation.isSupported({ NativeDictation: { startListening() {}, getDictationStatus() { return '{}' } } }), true)
  assert.equal(DshDictation.isSupported({ NativeDictation: { startListening() {} } }), false)
  assert.equal(DshDictation.isSupported({ webkitSpeechRecognition: function () {} }), true)
  assert.equal(DshDictation.isSupported({ SpeechRecognition: function () {} }), true)
  assert.equal(DshDictation.isSupported(null), false)
})

test('native flow: first interim fixes the range, later interims replace it, final inserts at cursor without sending', async () => {
  const { controller, input, bridge, timers, inserted } = makeController()
  input.selectionStart = 6; input.selectionEnd = 6
  assert.equal(controller.supported(), true)
  assert.equal(await controller.start(), true)
  assert.deepEqual(bridge.calls[0], ['start', 'uk-UA'])
  assert.equal(controller.state().phase, 'listening')
  assert.deepEqual(timers.intervals(), [300])

  bridge.status = JSON.stringify({ phase: 'listening', requestId: 7, text: 'wor' })
  timers.tick()
  assert.equal(input.value, 'Hello wor')

  bridge.status = JSON.stringify({ phase: 'listening', requestId: 7, text: 'world' })
  timers.tick()
  assert.equal(input.value, 'Hello world')

  controller.stop()
  assert.deepEqual(bridge.calls.at(-1), ['stop'])
  assert.equal(controller.state().phase, 'processing')

  bridge.status = JSON.stringify({ phase: 'done', requestId: 7, text: 'world!', final: true })
  timers.tick()
  assert.equal(input.value, 'Hello world!')
  assert.deepEqual(inserted, ['world!'])
  assert.equal(controller.state().phase, 'idle')
  assert.equal(timers.size(), 0)
  assert.ok(input.events.every(e => e.type === 'input'))
})

test('native flow: dictation replaces an existing selection and keeps text after the caret', async () => {
  const input = new FakeInput('say OLD now', 4, 7)
  const { controller, bridge, timers } = makeController({ input })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 1, text: 'new' })
  timers.tick()
  assert.equal(input.value, 'say new now')
  bridge.status = JSON.stringify({ phase: 'done', requestId: 1, text: 'new text' })
  timers.tick()
  assert.equal(input.value, 'say new text now')
})

test('cancel restores the exact pre-dictation draft and selection, and late polls are ignored', async () => {
  const input = new FakeInput('draft ', 6, 6)
  const { controller, bridge, timers } = makeController({ input })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 3, text: 'garbage' })
  timers.tick()
  assert.equal(input.value, 'draft garbage')
  controller.cancel()
  assert.deepEqual(bridge.calls.at(-1), ['cancel'])
  assert.equal(input.value, 'draft ')
  assert.equal(input.selectionStart, 6)
  assert.equal(controller.state().phase, 'idle')
  bridge.status = JSON.stringify({ phase: 'done', requestId: 3, text: 'late' })
  timers.tick()
  assert.equal(input.value, 'draft ')
})

test('native error restores the draft, exposes error phase and reports the detail', async () => {
  const input = new FakeInput('keep me')
  const { controller, bridge, timers, errors } = makeController({ input })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 4, text: 'partial' })
  timers.tick()
  bridge.status = JSON.stringify({ phase: 'error', requestId: 4, error: 'no-audio' })
  timers.tick()
  assert.equal(input.value, 'keep me')
  assert.equal(controller.state().phase, 'error')
  assert.deepEqual(errors, ['no-audio'])
})

test('stale native requestId results never touch the draft', async () => {
  const { controller, input, bridge, timers } = makeController()
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 9, text: 'fresh' })
  timers.tick()
  assert.match(input.value, /fresh/)
  bridge.status = JSON.stringify({ phase: 'done', requestId: 8, text: 'STALE' })
  timers.tick()
  assert.doesNotMatch(input.value, /STALE/)
})

test('status event listener polls immediately (dsh-dictation-status) without waiting for the interval', async () => {
  const { controller, input, bridge, target } = makeController()
  await controller.start()
  assert.equal(target.has('dsh-dictation-status'), true)
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 2, text: 'via event' })
  target.fire('dsh-dictation-status')
  assert.match(input.value, /via event/)
  controller.destroy()
  assert.equal(target.has('dsh-dictation-status'), false)
})

test('empty final restores the original draft instead of deleting the selection', async () => {
  const input = new FakeInput('abc', 1, 2)
  const { controller, bridge, timers, inserted } = makeController({ input })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'done', requestId: 5, text: '   ' })
  timers.tick()
  assert.equal(input.value, 'abc')
  assert.deepEqual(inserted, [])
  assert.equal(controller.state().phase, 'idle')
})

test('no recognizer anywhere: toggle reports unsupported and never throws', async () => {
  const { controller, errors } = makeController({ bridge: null })
  assert.equal(controller.supported(), false)
  const result = await controller.toggle()
  assert.equal(result, false)
  assert.deepEqual(errors, ['unsupported'])
  assert.equal(controller.state().phase, 'idle')
})

test('start is refused while the composer is sending (no recognizer call)', async () => {
  const { controller, bridge } = makeController({ isSending: () => true })
  assert.equal(await controller.start(), false)
  assert.deepEqual(bridge.calls, [])
})

test('toggle: idle starts, listening stops', async () => {
  const { controller, bridge } = makeController()
  assert.equal(await controller.toggle(), true)
  assert.equal(controller.state().phase, 'listening')
  await controller.toggle()
  assert.deepEqual(bridge.calls.at(-1), ['stop'])
  assert.equal(controller.state().phase, 'processing')
})

class FakeRecognition {
  constructor() { FakeRecognition.last = this; this.continuous = false; this.interimResults = false; this.lang = '' }
  start() { this.started = true }
  stop() { this.stopped = true }
  abort() { this.aborted = true }
}

test('web fallback: SpeechRecognition interim/final drive the same range, stop finalizes on end', async () => {
  const input = new FakeInput('> ')
  const { controller } = makeController({ input, bridge: null, recognitionCtor: FakeRecognition })
  assert.equal(controller.supported(), true)
  assert.equal(await controller.start(), true)
  const rec = FakeRecognition.last
  assert.equal(rec.continuous, false)
  assert.equal(rec.interimResults, true)
  assert.equal(rec.lang, 'uk-UA')

  rec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'hel' }, length: 1 }] })
  assert.equal(input.value, '> hel')
  rec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'hello' }, length: 1 }] })
  assert.equal(input.value, '> hello')
  rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'hello world' }, length: 1 }] })
  controller.stop()
  rec.onend()
  assert.equal(input.value, '> hello world')
  assert.equal(controller.state().phase, 'idle')
})

test('web fallback cancel aborts recognition and restores the draft', async () => {
  const input = new FakeInput('orig')
  const { controller } = makeController({ input, bridge: null, recognitionCtor: FakeRecognition })
  await controller.start()
  const rec = FakeRecognition.last
  rec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'junk' }, length: 1 }] })
  controller.cancel()
  assert.equal(rec.aborted, true)
  assert.equal(input.value, 'orig')
  rec.onend()
  assert.equal(input.value, 'orig')
})

function sseResponse(pieces) {
  const stream = new ReadableStream({
    start(c) {
      for (const piece of pieces) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`))
      c.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
      c.close()
    }
  })
  return { ok: true, status: 200, body: stream }
}

test('AI cleanup: streams cleaned deltas into the same range via chat/completions contract', async () => {
  const seen = []
  const fetchFn = async (url, options) => { seen.push([url, options]); return sseResponse(['1. Cleaned', ' prompt']) }
  const input = new FakeInput('')
  const { controller, bridge, timers, inserted } = makeController({
    input, fetchFn,
    getCleanupConfig: () => ({ enabled: true, apiBase: 'https://api.example.test/v1/', model: 'test-model', apiKey: 'sk-secret-key-1234' })
  })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'done', requestId: 11, text: 'raw words' })
  timers.tick()
  // cleanup is async; let the SSE stream drain
  for (let i = 0; i < 20 && controller.state().phase !== 'idle'; i++) await new Promise(r => setImmediate(r))
  assert.equal(seen.length, 1)
  const [url, options] = seen[0]
  assert.equal(url, 'https://api.example.test/v1/chat/completions')
  assert.equal(options.headers.Authorization, 'Bearer sk-secret-key-1234')
  const body = JSON.parse(options.body)
  assert.equal(body.model, 'test-model')
  assert.equal(body.stream, true)
  assert.equal(body.messages[0].role, 'system')
  assert.equal(body.messages[0].content, TranscribeCore.TRANSCRIBE_SYSTEM_PROMPT)
  assert.deepEqual(body.messages[1], { role: 'user', content: 'raw words' })
  assert.equal(input.value, '1. Cleaned prompt')
  assert.deepEqual(inserted, ['1. Cleaned prompt'])
  assert.equal(controller.state().phase, 'idle')
})

test('AI cleanup failure (HTTP 401) keeps the raw dictation and surfaces statusMessage', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, body: null })
  const input = new FakeInput('pre ')
  const { controller, bridge, timers, errors } = makeController({
    input, fetchFn,
    getCleanupConfig: () => ({ enabled: true, apiBase: 'https://x.test/v1', model: 'm', apiKey: 'bad' })
  })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'done', requestId: 12, text: 'raw dictation' })
  timers.tick()
  for (let i = 0; i < 20 && controller.state().phase !== 'idle'; i++) await new Promise(r => setImmediate(r))
  assert.equal(input.value, 'pre raw dictation')
  assert.equal(controller.state().phase, 'idle')
  assert.equal(errors.length, 1)
  assert.match(errors[0], /401/)
})

test('AI cleanup is off by default: disabled config never fetches', async () => {
  let fetched = 0
  const fetchFn = async () => { fetched++; return sseResponse(['nope']) }
  const { controller, bridge, timers } = makeController({ fetchFn })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'done', requestId: 13, text: 'plain' })
  timers.tick()
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r))
  assert.equal(fetched, 0)
  assert.match(controller.state().phase === 'idle' ? 'x' : '', /x/)
})

test('readCleanupConfig reads canonical WebUI LS keys (T5 contract), defaults disabled', () => {
  const store = new Map([['dictationCleanupEnabled', '1'], ['dictationCleanupApiBase', 'https://a.test/v1'], ['dictationCleanupModel', 'mm'], ['dictationCleanupKey', 'kk']])
  const ls = { get: (k, d) => store.has(k) ? store.get(k) : d }
  assert.deepEqual(DshDictation.readCleanupConfig(ls), { enabled: true, apiBase: 'https://a.test/v1', model: 'mm', apiKey: 'kk' })
  const off = DshDictation.readCleanupConfig({ get: (k, d) => d })
  assert.deepEqual(off, { enabled: false, apiBase: '', model: '', apiKey: '' })
  assert.deepEqual(DshDictation.CLEANUP_KEYS, {
    enabled: 'dictationCleanupEnabled',
    apiBase: 'dictationCleanupApiBase',
    model: 'dictationCleanupModel',
    apiKey: 'dictationCleanupKey'
  })
})

test('readDictationEnabled: absent means ON, only explicit 0 disables (T5 contract)', () => {
  assert.equal(DshDictation.readDictationEnabled({ get: (k, d) => d }), true)
  assert.equal(DshDictation.readDictationEnabled({ get: () => '1' }), true)
  assert.equal(DshDictation.readDictationEnabled({ get: () => '0' }), false)
  assert.equal(DshDictation.ENABLED_KEY, 'dictationEnabled')
})

test('maskApiKey delegates to TranscribeCore.maskApiKey', () => {
  assert.equal(DshDictation.maskApiKey('0123456789', TranscribeCore), '0123****6789')
  assert.equal(DshDictation.maskApiKey('', TranscribeCore), '')
})

test('native error carrying a last partial restores the pre-dictation draft, error via onError', async () => {
  const input = new FakeInput('keep ')
  const { controller, bridge, timers, errors, inserted } = makeController({ input })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 31, text: 'spoken words', final: false })
  timers.tick()
  assert.equal(input.value, 'keep spoken words')
  bridge.status = JSON.stringify({ phase: 'error', requestId: 31, error: 'network', text: 'spoken words' })
  timers.tick()
  // No final result: the partial in the range is replaced by the original
  // draft (like cancel); the failure surfaces only via onError (toast in app.js).
  assert.equal(input.value, 'keep ')
  assert.equal(controller.state().phase, 'error')
  assert.deepEqual(errors, ['network'])
  assert.deepEqual(inserted, [])
})

test('native error over a selection restores the original draft and selection', async () => {
  const input = new FakeInput('say OLD now', 4, 7)
  const { controller, bridge, timers } = makeController({ input })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'listening', requestId: 32, text: 'new', final: false })
  timers.tick()
  assert.equal(input.value, 'say new now')
  bridge.status = JSON.stringify({ phase: 'error', requestId: 32, error: 'audio', text: 'new' })
  timers.tick()
  assert.equal(input.value, 'say OLD now')
  assert.equal(input.selectionStart, 4)
  assert.equal(input.selectionEnd, 7)
})

test('web recognition error restores the pre-dictation draft instead of keeping the partial', async () => {
  const input = new FakeInput('orig ')
  const { controller, errors, inserted } = makeController({ input, bridge: null, recognitionCtor: FakeRecognition })
  await controller.start()
  const rec = FakeRecognition.last
  rec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'junk' }, length: 1 }] })
  assert.equal(input.value, 'orig junk')
  rec.onerror({ error: 'no-speech' })
  assert.equal(input.value, 'orig ')
  assert.deepEqual(errors, ['no-speech'])
  assert.deepEqual(inserted, [])
})

test('DshSpeechBridge (T2 glue) is consumed through the adapter: start({lang}), getStatus polling, stop', async () => {
  const calls = []
  let status = { phase: 'idle', requestId: 0 }
  const sb = {
    isAvailable: () => true,
    start: opts => { calls.push(['start', opts]); return true },
    stop: () => calls.push(['stop']),
    cancel: () => calls.push(['cancel']),
    getStatus: () => status
  }
  const previous = globalThis.DshSpeechBridge
  globalThis.DshSpeechBridge = sb
  try {
    const input = new FakeInput('> ')
    const timers = fakeTimers()
    const errors = []
    const controller = DshDictation.createController({
      getInput: () => input,
      getLang: () => 'uk-UA',
      getRecognitionCtor: () => null,
      eventTarget: fakeEventTarget(),
      setIntervalFn: timers.setInterval,
      clearIntervalFn: timers.clearInterval,
      onError: d => errors.push(d)
    })
    assert.equal(controller.supported(), true)
    assert.equal(await controller.start(), true)
    assert.deepEqual(calls[0], ['start', { lang: 'uk-UA' }])
    status = { phase: 'listening', requestId: 41, text: 'hel', final: false }
    timers.tick()
    assert.equal(input.value, '> hel')
    controller.stop()
    assert.deepEqual(calls.at(-1), ['stop'])
    status = { phase: 'done', requestId: 41, text: 'hello', final: true }
    timers.tick()
    assert.equal(input.value, '> hello')
    assert.equal(controller.state().phase, 'idle')
    assert.deepEqual(errors, [])
  } finally {
    if (previous === undefined) delete globalThis.DshSpeechBridge
    else globalThis.DshSpeechBridge = previous
  }
})

test('recognition unavailable on the native bridge is not support, even when the bridge object exists', async () => {
  // Raw NativeDictation (@JavascriptInterface) shape.
  assert.equal(DshDictation.isSupported({ NativeDictation: { startListening() {}, getDictationStatus() { return '{}' }, isRecognitionAvailable: () => false } }), false)
  assert.equal(DshDictation.isSupported({ NativeDictation: { startListening() {}, getDictationStatus() { return '{}' }, isRecognitionAvailable: () => true } }), true)
  assert.equal(DshDictation.isSupported({ NativeDictation: { startListening() {}, getDictationStatus() { return '{}' }, isRecognitionAvailable() { throw new Error('boom') } } }), false)
  // DshSpeechBridge glue shape (isAvailable true but no recognizer on device).
  assert.equal(DshDictation.isSupported({ DshSpeechBridge: { isAvailable: () => true, isRecognitionAvailable: () => false, start() {}, getStatus() {} } }), false)
  assert.equal(DshDictation.isSupported({ DshSpeechBridge: { isAvailable: () => true, isRecognitionAvailable: () => true, start() {}, getStatus() {} } }), true)

  // Controller: unsupported without a recognizer, and start() never calls the bridge.
  const bridge = fakeNativeBridge()
  bridge.isRecognitionAvailable = () => false
  const { controller, errors } = makeController({ bridge })
  assert.equal(controller.supported(), false)
  assert.equal(await controller.start(), false)
  assert.deepEqual(bridge.calls, [])
  assert.deepEqual(errors, ['unsupported'])

  // Unavailable native still falls through to a web recognizer when present.
  const web = makeController({ bridge, recognitionCtor: FakeRecognition })
  assert.equal(web.controller.supported(), true)
})

test('default lang comes from navigator.language, never a hardcoded zh-CN; empty leaves recognizer default', async () => {
  const previousDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const timers = fakeTimers()
  const makeDefault = input => DshDictation.createController({
    getInput: () => input,
    getBridge: () => null,
    getRecognitionCtor: () => FakeRecognition,
    eventTarget: fakeEventTarget(),
    setIntervalFn: timers.setInterval,
    clearIntervalFn: timers.clearInterval
  })
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'uk-UA' }, configurable: true })
    const first = makeDefault(new FakeInput(''))
    assert.equal(await first.start(), true)
    assert.equal(FakeRecognition.last.lang, 'uk-UA')
    first.cancel()

    Object.defineProperty(globalThis, 'navigator', { value: { language: '' }, configurable: true })
    const second = makeDefault(new FakeInput(''))
    assert.equal(await second.start(), true)
    assert.equal(FakeRecognition.last.lang, '')
    second.cancel()
  } finally {
    if (previousDescriptor) Object.defineProperty(globalThis, 'navigator', previousDescriptor)
    else delete globalThis.navigator
  }
})

test('DshSpeechBridge with isAvailable()=false is not native support (web fallback still detected separately)', () => {
  assert.equal(DshDictation.isSupported({ DshSpeechBridge: { isAvailable: () => false, start() {}, getStatus() {} } }), false)
  assert.equal(DshDictation.isSupported({ DshSpeechBridge: { isAvailable: () => true, start() {}, getStatus() {} } }), true)
  assert.equal(DshDictation.isSupported({ DshSpeechBridge: { start() {}, getStatus() {} } }), true)
})

test('insertion uses the real composer-tools insertAt when provided', async () => {
  const input = new FakeInput('ab')
  input.selectionStart = 1; input.selectionEnd = 1
  const { controller, bridge, timers } = makeController({ input, insertAt: DshComposerTools.insertAt })
  await controller.start()
  bridge.status = JSON.stringify({ phase: 'done', requestId: 21, text: 'X' })
  timers.tick()
  assert.equal(input.value, 'aXb')
})
