'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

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
