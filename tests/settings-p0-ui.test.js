'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')

const DICTATION_KEYS = [
  'dictationEnabled',
  'dictationCleanupEnabled',
  'dictationCleanupApiBase',
  'dictationCleanupModel',
  'dictationCleanupKey',
]
const NEW_I18N_KEYS = [
  'settings.dictationTitle', 'settings.dictationDesc',
  'settings.dictationCleanupTitle', 'settings.dictationCleanupDesc',
  'settings.dictationCleanupApiBasePlaceholder', 'settings.dictationCleanupModelPlaceholder',
  'settings.dictationCleanupKeySaved', 'settings.dictationCleanupKeyNotSet',
  'settings.dictationCleanupKeyPlaceholder',
  'settings.dictationCleanupSaved', 'settings.dictationCleanupSaveFailed',
  'settings.appLockTimeoutTitle', 'settings.appLockTimeoutDesc',
  'settings.appLockTimeoutImmediate',
]

test('通用设置提供听写开关与 AI 整理字段，保存后密钥只显示掩码', () => {
  const general = html.split('id="settings-page-general"')[1].split('id="settings-page-model"')[0]
  assert.match(general, /id="opt-dictation"/)
  assert.match(general, /id="opt-dictation-cleanup"/)
  assert.match(general, /id="dictation-cleanup-base"/)
  assert.match(general, /id="dictation-cleanup-model"/)
  assert.match(general, /id="dictation-cleanup-key"[^>]*type="password"|type="password"[^>]*id="dictation-cleanup-key"/)
  assert.match(general, /id="btn-dictation-cleanup-save"/)

  // AI-cleanup 默认关闭，值写入 WebUI localStorage（非原生 prefs），见 .spec1-notes/exploration.md §A
  assert.match(app, /LS\.get\('dictationCleanupEnabled', '0'\)/)
  assert.match(app, /LS\.get\('dictationEnabled', '1'\)/)
  for (const key of DICTATION_KEYS) assert.match(app, new RegExp(`LS\\.(?:get|set)\\('${key}'`))

  // 保存的密钥永不回填到输入框明文：只用 TranscribeCore.maskApiKey 显示掩码，字段清空
  assert.match(app, /TranscribeCore/)
  assert.match(app, /maskApiKey/)
  assert.match(app, /\$\('dictation-cleanup-key'\)\.value = ''/)
  assert.doesNotMatch(app, /\$\('dictation-cleanup-key'\)\.value = LS\.get\('dictationCleanupKey'/)
})

test('通知设置提供应用锁超时选择，并以 {enabled, timeoutMs} 同步 NativeLock', () => {
  const notify = html.split('id="settings-page-notify"')[1].split('id="settings-page-theme"')[0]
  assert.match(notify, /id="app-lock-timeout"/)
  for (const value of ['0', '60000', '300000']) {
    assert.match(notify, new RegExp(`<option value="${value}"`))
  }

  // bridge 不存在时超时写入 LS（appLockTimeoutMs），T4 init 时再同步原生
  assert.match(app, /LS\.set\('appLockTimeoutMs',/)
  assert.match(app, /LS\.get\('appLockTimeoutMs', '0'\)/)
  assert.match(app, /NativeLock\?\.saveLockConfig\?\.\(/)
  assert.match(app, /timeoutMs/)
})

test('dictationLangTag uses app/navigator language and never hardcodes zh-CN', () => {
  const start = app.indexOf('function dictationLangTag()')
  const slice = app.slice(start, app.indexOf('\nfunction ', start))
  assert.ok(start >= 0 && slice.length > 0)
  assert.doesNotMatch(slice, /zh-CN/)
  const run = (navigator, i18nLang, docLang) => {
    const c = vm.createContext({
      navigator, window: { I18N: { lang: i18nLang } },
      document: { documentElement: { lang: docLang } }
    })
    vm.runInContext(slice, c)
    return c.dictationLangTag()
  }
  assert.equal(run({ languages: ['uk-UA'], language: 'uk' }, 'en', 'en'), 'uk-UA')
  assert.equal(run({ languages: [], language: 'en-GB' }, 'zh', 'zh-CN'), 'en-GB')
  assert.equal(run({ languages: [], language: '' }, 'en', 'en'), 'en')
  assert.equal(run({ languages: [], language: '' }, '', ''), '')
})

test('cleanup key mask delegates to DshDictation.maskApiKey (fallback only when module unavailable)', () => {
  const start = app.indexOf('const maskDictationCleanupKey')
  const slice = app.slice(start, app.indexOf('const renderDictationCleanupKeyStatus', start))
  assert.ok(start >= 0 && slice.length > 0)
  assert.match(slice, /DshDictation\.maskApiKey\(/)
  assert.doesNotMatch(slice, /TranscribeCore/)
  const run = window => {
    const c = vm.createContext({ window })
    vm.runInContext(slice + '\n;globalThis.__maskDictationCleanupKey = maskDictationCleanupKey', c)
    return c.__maskDictationCleanupKey('secret1234')
  }
  // Module present: its maskApiKey wins even over a TranscribeCore stub.
  assert.equal(run({ DshDictation: { maskApiKey: k => 'mod:' + k }, TranscribeCore: { maskApiKey: () => 'core' } }), 'mod:secret1234')
  // Module unavailable: inline fallback keeps the established masking shape.
  assert.equal(run({}), 'secr****1234')
  assert.equal(run({ TranscribeCore: { maskApiKey: () => 'core' } }), 'secr****1234')
})

test('app-lock timeout whitelist is one shared constant consumed by normalize and picker-sync', () => {
  assert.equal(app.split(/const APP_LOCK_TIMEOUT_VALUES_MS = \[0, 60000, 300000\]/).length - 1, 1, 'exactly one canonical whitelist definition')
  const normalizeStart = app.indexOf('function normalizeAppLockTimeoutMs(value)')
  const normalizeSlice = app.slice(normalizeStart, app.indexOf('\nfunction ', normalizeStart))
  assert.match(normalizeSlice, /APP_LOCK_TIMEOUT_VALUES_MS\.includes/)
  assert.doesNotMatch(normalizeSlice, /60000|300000/, 'normalize must not hardcode the values')
  assert.doesNotMatch(app, /'300000'|"300000"/, 'no string-literal copy of the whitelist remains in app.js')
  const syncStart = app.indexOf('const syncAppLockConfig')
  const syncSlice = app.slice(syncStart, app.indexOf("if ($('app-lock-timeout'))", syncStart))
  assert.match(syncSlice, /normalizeAppLockTimeoutMs\(/)
  // Behavioral: whitelist members pass, everything else normalizes to immediate.
  const c = vm.createContext({})
  vm.runInContext(app.slice(app.indexOf('const APP_LOCK_TIMEOUT_VALUES_MS'), app.indexOf('\nfunction readLockConfig', normalizeStart)), c)
  assert.equal(c.normalizeAppLockTimeoutMs('60000'), 60000)
  assert.equal(c.normalizeAppLockTimeoutMs('300000'), 300000)
  assert.equal(c.normalizeAppLockTimeoutMs('0'), 0)
  assert.equal(c.normalizeAppLockTimeoutMs('12345'), 0)
  assert.equal(c.normalizeAppLockTimeoutMs('abc'), 0)
})

test('cleanup key input carries data-i18n-placeholder like its neighbours', () => {
  const general = html.split('id="settings-page-general"')[1].split('id="settings-page-model"')[0]
  const inputLine = general.split('\n').find(line => line.includes('id="dictation-cleanup-key"'))
  assert.ok(inputLine)
  assert.match(inputLine, /data-i18n-placeholder="settings\.dictationCleanupKeyPlaceholder"/)
})

test('通知动作不新增独立开关，仅在既有通知文案中提示', () => {
  assert.doesNotMatch(html, /id="opt-notify-actions"/)
  assert.doesNotMatch(app, /notificationActions/)
})

test('新增设置文案在 zh/en 词典中成对存在', () => {
  for (const key of NEW_I18N_KEYS) {
    const occurrences = html.split(`'${key}':`).length - 1
    assert.ok(occurrences >= 2, `${key} should exist in both zh and en dictionaries`)
  }
})
