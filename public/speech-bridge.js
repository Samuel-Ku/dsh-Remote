/* DSH Remote 听写原生桥胶水层（spec #1 / T2）
 * 薄封装 window.NativeDictation（Android @JavascriptInterface，见
 * android/.../SpeechBridge.java）。没有原生桥（桌面浏览器）时全部 API
 * 安全降级：isAvailable()=false、start()=false、getStatus() 返回 idle。
 *
 * 契约（供 T1 dictation.js 消费）：
 * - 状态经 getStatus() 取得：{phase, requestId, text?, final?, error?}
 *   phase: 'idle' | 'listening' | 'processing' | 'done' | 'error'
 *   listening 时 text 为 partial 结果（只增改写，final=false）；
 *   done 时 text 为最终结果（final=true）；error 时 error 为类型代码：
 *   network_timeout|network|audio|server|client|speech_timeout|no_match|
 *   recognizer_busy|insufficient_permissions|recognizer_unavailable|unknown，
 *   text 保留最后一个 partial（如有）。
 * - 状态变化同时派发 window 事件 'dsh-dictation-status'；subscribe() 订阅它，
 *   watch() 再加 ~300ms 轮询兜底（与原生 getDownloadStatus 的轮询模式一致），
 *   直到 done/error。两者都会在状态无变化时去重（watch）。
 * - 首次 start 若无 RECORD_AUDIO 权限，原生侧弹系统授权；授权前状态为
 *   listening，拒绝后变为 error/insufficient_permissions。
 * - start(lang)：lang 为 BCP-47 标签（如 navigator.language），空字符串
 *   表示用设备语言；非法标签由原生侧回退设备语言，最终回退 en-US。
 * - 配置：saveConfig({enabled, lang}) / getConfig() →
 *   {enabled, lang, recognitionAvailable, audioPermission}（原生 prefs
 *   dsh_remote_dictation；AI 清理的 endpoint/key 不走这里，留在前端）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.DshSpeechBridge = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  var EVENT_NAME = 'dsh-dictation-status'
  var PHASES = ['idle', 'listening', 'processing', 'done', 'error']
  var IDLE = { phase: 'idle', requestId: 0 }

  function nativeBridge() {
    try { return globalThis.NativeDictation || null } catch { return null }
  }

  function isAvailable() {
    return !!nativeBridge()
  }

  function isRecognitionAvailable() {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.isRecognitionAvailable !== 'function') return false
    try { return bridge.isRecognitionAvailable() === true } catch { return false }
  }

  function getStatus() {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.getDictationStatus !== 'function') return { ...IDLE }
    try {
      var parsed = JSON.parse(bridge.getDictationStatus())
      return parsed && typeof parsed === 'object' ? parsed : { ...IDLE }
    } catch { return { ...IDLE } }
  }

  function start(optionsOrLang) {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.startListening !== 'function') return false
    var lang = ''
    if (typeof optionsOrLang === 'string') lang = optionsOrLang
    else if (optionsOrLang && typeof optionsOrLang.lang === 'string') lang = optionsOrLang.lang
    try { return bridge.startListening(lang) === true } catch { return false }
  }

  function stop() {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.stopListening !== 'function') return
    try { bridge.stopListening() } catch { /* 状态机由 getStatus 收敛 */ }
  }

  function cancel() {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.cancelListening !== 'function') return
    try { bridge.cancelListening() } catch { /* 状态机由 getStatus 收敛 */ }
  }

  function getConfig() {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.getDictationConfig !== 'function') return null
    try {
      var parsed = JSON.parse(bridge.getDictationConfig())
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch { return null }
  }

  function saveConfig(config) {
    var bridge = nativeBridge()
    if (!bridge || typeof bridge.saveDictationConfig !== 'function') return false
    try { return bridge.saveDictationConfig(JSON.stringify(config || {})) === true } catch { return false }
  }

  function subscribe(onStatus) {
    if (typeof onStatus !== 'function') return function () {}
    if (typeof globalThis.addEventListener !== 'function') return function () {}
    var handler = function () {
      try { onStatus(getStatus()) } catch { /* 监听器错误不打断分发 */ }
    }
    globalThis.addEventListener(EVENT_NAME, handler)
    return function () {
      try { globalThis.removeEventListener(EVENT_NAME, handler) } catch { /* 已注销 */ }
    }
  }

  function watch(onStatus, options) {
    var pollMs = options && options.pollMs > 0 ? options.pollMs : 300
    var stopped = false
    var timer = null
    var last = ''
    var unsubscribe = subscribe(function (status) { emit(status) })

    function emit(status) {
      if (stopped) return
      var key = ''
      try { key = JSON.stringify(status) } catch { key = String(status && status.phase) }
      if (key === last) return
      last = key
      try { onStatus(status) } catch { /* 监听器错误不打断轮询 */ }
      if (status && (status.phase === 'done' || status.phase === 'error')) stop()
    }

    function tick() {
      if (stopped) return
      var status = getStatus()
      emit(status)
      if (!stopped) timer = setTimeout(tick, pollMs)
    }

    function stop() {
      if (stopped) return
      stopped = true
      if (timer !== null) clearTimeout(timer)
      timer = null
      unsubscribe()
    }

    tick()
    return stop
  }

  return {
    EVENT_NAME,
    PHASES,
    isAvailable,
    isRecognitionAvailable,
    start,
    stop,
    cancel,
    getStatus,
    getConfig,
    saveConfig,
    subscribe,
    watch
  }
})
