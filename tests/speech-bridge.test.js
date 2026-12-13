'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const Bridge = require('../public/speech-bridge.js')

function clearNative() {
  delete globalThis.NativeDictation
}

test('speech-bridge: 无原生桥时安全降级', () => {
  clearNative()
  assert.equal(Bridge.isAvailable(), false)
  assert.equal(Bridge.isRecognitionAvailable(), false)
  assert.equal(Bridge.start('en-US'), false)
  assert.equal(Bridge.start({ lang: 'en-US' }), false)
  assert.deepEqual(Bridge.getStatus(), { phase: 'idle', requestId: 0 })
  assert.equal(Bridge.getConfig(), null)
  assert.equal(Bridge.saveConfig({ enabled: true, lang: 'en-US' }), false)
  assert.doesNotThrow(() => { Bridge.stop(); Bridge.cancel() })
  assert.deepEqual(Bridge.PHASES, ['idle', 'listening', 'processing', 'done', 'error'])
})

test('speech-bridge: 假原生桥 config roundtrip 与 start 参数', () => {
  const seen = { startLang: null, saved: null }
  let config = { enabled: false, lang: '', recognitionAvailable: true, audioPermission: false }
  globalThis.NativeDictation = {
    isRecognitionAvailable: () => true,
    startListening: (lang) => { seen.startLang = lang; return true },
    stopListening: () => {},
    cancelListening: () => {},
    getDictationStatus: () => JSON.stringify({ phase: 'idle', requestId: 0 }),
    getDictationConfig: () => JSON.stringify(config),
    saveDictationConfig: (json) => { seen.saved = JSON.parse(json); config = { ...config, ...seen.saved }; return true }
  }
  try {
    assert.equal(Bridge.isAvailable(), true)
    assert.equal(Bridge.isRecognitionAvailable(), true)
    assert.equal(Bridge.start('zh-CN'), true)
    assert.equal(seen.startLang, 'zh-CN')
    assert.equal(Bridge.start({ lang: 'en-US' }), true)
    assert.equal(seen.startLang, 'en-US')
    assert.equal(Bridge.saveConfig({ enabled: true, lang: 'zh-CN' }), true)
    assert.deepEqual(seen.saved, { enabled: true, lang: 'zh-CN' })
    assert.deepEqual(Bridge.getConfig(), { enabled: true, lang: 'zh-CN', recognitionAvailable: true, audioPermission: false })
  } finally {
    clearNative()
  }
})

test('speech-bridge: subscribe 跟随 dsh-dictation-status 事件并可退订', () => {
  let status = { phase: 'listening', requestId: 1, text: 'he', final: false }
  globalThis.NativeDictation = {
    getDictationStatus: () => JSON.stringify(status)
  }
  // Node 全局缺少 dispatchEvent, 打一个最小事件总线垫片(仅本用例)
  const listeners = new Set()
  const origAdd = globalThis.addEventListener
  const origRemove = globalThis.removeEventListener
  globalThis.addEventListener = (name, fn) => { if (name === Bridge.EVENT_NAME) listeners.add(fn) }
  globalThis.removeEventListener = (name, fn) => { listeners.delete(fn) }
  const dispatch = () => { for (const fn of [...listeners]) fn() }
  try {
    const received = []
    const unsubscribe = Bridge.subscribe((s) => received.push(s))
    dispatch()
    status = { phase: 'done', requestId: 1, text: 'hello', final: true }
    dispatch()
    unsubscribe()
    dispatch()
    assert.equal(received.length, 2)
    assert.equal(received[0].text, 'he')
    assert.deepEqual(received[1], { phase: 'done', requestId: 1, text: 'hello', final: true })
  } finally {
    globalThis.addEventListener = origAdd
    globalThis.removeEventListener = origRemove
    clearNative()
  }
})

test('speech-bridge: watch 轮询 partial→done 后停止且去重', async () => {
  let status = { phase: 'listening', requestId: 7, text: 'he', final: false }
  globalThis.NativeDictation = {
    getDictationStatus: () => JSON.stringify(status)
  }
  try {
    const phases = []
    const done = new Promise((resolve) => {
      Bridge.watch((s) => {
        phases.push(s.phase + ':' + (s.text || ''))
        if (s.text === 'he') status = { phase: 'listening', requestId: 7, text: 'hello', final: false }
        else if (s.text === 'hello') status = { phase: 'done', requestId: 7, text: 'hello world', final: true }
        if (s.phase === 'done') resolve()
      }, { pollMs: 5 })
    })
    await done
    // 给已停止的轮询一次多余 tick 的机会,确认不再回调
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.deepEqual(phases, ['listening:he', 'listening:hello', 'done:hello world'])
  } finally {
    clearNative()
  }
})
