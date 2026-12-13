/* DSH Remote 语音输入状态机（spec1 dictation)
 * Pure WebUI logic, zero dependencies. Browser: window.DshDictation;
 * Node tests: CommonJS. All platform access is injected / feature-detected:
 *  - Native bridge `NativeDictation` (@JavascriptInterface, spec §A):
 *    startListening(langTag)/stopListening()/cancelListening()/getDictationStatus()
 *    polled (~300ms) and accelerated by the 'dsh-dictation-status' event.
 *    The bridge may not exist yet (parallel ticket) — absence never throws.
 *  - Browser fallback: SpeechRecognition / webkitSpeechRecognition.
 *  - Optional AI cleanup via TranscribeCore (off by default, BYO endpoint/key
 *    in WebUI localStorage — never native prefs). Any cleanup failure keeps
 *    the raw dictation. Final text is inserted at the cursor only; this
 *    module never triggers a send.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root)
  else root.DshDictation = factory(root)
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict'

  // Canonical WebUI LS keys (shared with the settings UI ticket T5).
  // Note: the key field is intentionally named dictationCleanupKey.
  const CLEANUP_KEYS = {
    enabled: 'dictationCleanupEnabled',
    apiBase: 'dictationCleanupApiBase',
    model: 'dictationCleanupModel',
    apiKey: 'dictationCleanupKey'
  }
  const ENABLED_KEY = 'dictationEnabled'
  const STATUS_EVENT = 'dsh-dictation-status'
  const DEFAULT_POLL_MS = 300

  /* ---------------- pure helpers ---------------- */

  function asText(value) { return value == null ? '' : String(value) }

  // Clamped caret/selection of a textarea-like object (composer-tools caretOf semantics).
  function caretRange(input) {
    const value = asText(input && input.value)
    const start = input && Number.isInteger(input.selectionStart) ? input.selectionStart : value.length
    const rawEnd = input && Number.isInteger(input.selectionEnd) ? input.selectionEnd : start
    const from = Math.max(0, Math.min(start, value.length))
    const to = Math.max(from, Math.min(rawEnd, value.length))
    return { start: from, end: to }
  }

  // Replace [start, start+len) with text — the interim-range primitive.
  // Mirrors DshComposerTools.insertAt(value, start, start+len, text).
  function replaceRange(value, start, len, text) {
    const current = asText(value)
    const from = Math.max(0, Math.min(Number.isInteger(start) ? start : 0, current.length))
    const size = Math.max(0, Number.isInteger(len) ? len : 0)
    const to = Math.min(current.length, from + size)
    const addition = asText(text)
    return { value: current.slice(0, from) + addition + current.slice(to), caret: from + addition.length }
  }

  function nativeBridgeOf(env) {
    const scope = env || {}
    // Prefer the T2 JS glue (window.DshSpeechBridge) over the raw
    // @JavascriptInterface object; both are feature-detected.
    return scope.DshSpeechBridge || scope.NativeDictation || scope.SpeechBridge || null
  }

  // A bridge object merely existing is not recognition support: when the
  // bridge can answer isRecognitionAvailable() (DshSpeechBridge glue or the
  // raw NativeDictation @JavascriptInterface), a false/throwing answer means
  // no recognizer is usable on this device, so the bridge is not adopted
  // (callers then fall back to web speech or report unsupported). Bridges
  // without the probe keep the legacy presence-is-support behavior.
  function recognitionAvailable(candidate) {
    if (!candidate || typeof candidate.isRecognitionAvailable !== 'function') return true
    try { return candidate.isRecognitionAvailable() === true } catch { return false }
  }

  // Normalize either bridge shape to the internal native interface
  // {startListening(lang), stopListening, cancelListening, getDictationStatus}.
  function adoptBridge(candidate) {
    if (!candidate || typeof candidate !== 'object') return null
    if (typeof candidate.startListening === 'function' && typeof candidate.getDictationStatus === 'function') {
      return recognitionAvailable(candidate) ? candidate : null
    }
    if (typeof candidate.start === 'function' && typeof candidate.getStatus === 'function') {
      if (typeof candidate.isAvailable === 'function') {
        try { if (!candidate.isAvailable()) return null } catch { return null }
      }
      if (!recognitionAvailable(candidate)) return null
      return {
        startListening(lang) {
          try { return candidate.start({ lang }) !== false } catch { return false }
        },
        stopListening() { try { candidate.stop?.() } catch {} },
        cancelListening() { try { candidate.cancel?.() } catch {} },
        getDictationStatus() {
          try {
            const status = candidate.getStatus()
            return typeof status === 'string' ? status : JSON.stringify(status || { phase: 'idle', requestId: 0 })
          } catch { return JSON.stringify({ phase: 'idle', requestId: 0 }) }
        }
      }
    }
    return null
  }

  function recognitionCtorOf(env) {
    const scope = env || {}
    return scope.SpeechRecognition || scope.webkitSpeechRecognition || null
  }

  function detectSupport(env) {
    const scope = env || root
    const bridge = adoptBridge(nativeBridgeOf(scope))
    const native = !!bridge
    const ctor = recognitionCtorOf(scope)
    return { supported: native || typeof ctor === 'function', native, web: typeof ctor === 'function', bridge, RecognitionCtor: ctor }
  }

  function isSupported(env) { return detectSupport(env).supported }

  function storageGet(storage, key, fallback) {
    try {
      if (storage && typeof storage.get === 'function') { const v = storage.get(key, fallback); return v == null ? fallback : v }
      if (storage && typeof storage.getItem === 'function') { const v = storage.getItem(key); return v == null ? fallback : v }
    } catch {}
    return fallback
  }

  // Master dictation toggle (settings UI): absent means ON.
  function readDictationEnabled(storage) {
    return storageGet(storage, ENABLED_KEY, '1') !== '0'
  }

  function readCleanupConfig(storage) {
    const enabledRaw = storageGet(storage, CLEANUP_KEYS.enabled, '0')
    return {
      enabled: enabledRaw === '1' || enabledRaw === true || enabledRaw === 'true',
      apiBase: asText(storageGet(storage, CLEANUP_KEYS.apiBase, '')).trim(),
      model: asText(storageGet(storage, CLEANUP_KEYS.model, '')).trim(),
      apiKey: asText(storageGet(storage, CLEANUP_KEYS.apiKey, '')).trim()
    }
  }

  function maskApiKey(key, core) {
    const impl = core && typeof core.maskApiKey === 'function' ? core
      : (root && root.TranscribeCore && typeof root.TranscribeCore.maskApiKey === 'function' ? root.TranscribeCore : null)
    if (impl) return impl.maskApiKey(key)
    const value = asText(key)
    if (!value) return ''
    if (value.length <= 8) return '****' + value.slice(-4)
    return value.slice(0, 4) + '****' + value.slice(-4)
  }

  /* ---------------- controller ---------------- */

  function createController(options = {}) {
    const getInput = typeof options.getInput === 'function' ? options.getInput : () => null
    const rawBridge = typeof options.getBridge === 'function' ? options.getBridge
      : () => nativeBridgeOf(root)
    const getBridge = () => adoptBridge(rawBridge())
    const getRecognitionCtor = typeof options.getRecognitionCtor === 'function' ? options.getRecognitionCtor
      : () => recognitionCtorOf(root)
    const getLang = typeof options.getLang === 'function' ? options.getLang
      // No hardcoded language: empty means "let the recognizer use its
      // default" (web path leaves rec.lang unset; native resolves device).
      : () => (root && root.navigator && (root.navigator.language || '')) || ''
    const getCleanupConfig = typeof options.getCleanupConfig === 'function' ? options.getCleanupConfig
      : () => ({ enabled: false, apiBase: '', model: '', apiKey: '' })
    const transcribeCore = () => options.transcribeCore || (root && root.TranscribeCore) || null
    const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn
      : (...args) => root.fetch(...args)
    const insertAt = typeof options.insertAt === 'function' ? options.insertAt : null
    const isSending = typeof options.isSending === 'function' ? options.isSending : () => false
    const onState = typeof options.onState === 'function' ? options.onState : () => {}
    const onError = typeof options.onError === 'function' ? options.onError : () => {}
    const onInserted = typeof options.onInserted === 'function' ? options.onInserted : () => {}
    const eventTarget = options.eventTarget || root
    const setIntervalFn = typeof options.setIntervalFn === 'function' ? options.setIntervalFn
      : (...args) => setInterval(...args)
    const clearIntervalFn = typeof options.clearIntervalFn === 'function' ? options.clearIntervalFn
      : id => clearInterval(id)
    const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : DEFAULT_POLL_MS

    let phase = 'idle' // idle | listening | processing | error
    let session = null

    function supported() {
      const bridge = getBridge()
      if (bridge && typeof bridge.startListening === 'function') return true
      return typeof getRecognitionCtor() === 'function'
    }

    function state() {
      return {
        phase,
        supported: supported(),
        active: phase === 'listening' || phase === 'processing',
        mode: session ? session.mode : null
      }
    }

    function setPhase(next) {
      if (phase === next) return
      phase = next
      try { onState(state()) } catch {}
    }

    function stopPolling(s) {
      if (s && s.pollTimer != null) { try { clearIntervalFn(s.pollTimer) } catch {} s.pollTimer = null }
    }

    function dispatchInput(input) {
      try {
        const EventCtor = root && root.Event
        input.dispatchEvent?.(new EventCtor('input', { bubbles: true }))
      } catch {
        try { input.dispatchEvent?.({ type: 'input', bubbles: true }) } catch {}
      }
    }

    function writeRange(s, text) {
      const input = getInput()
      if (!input) return
      if (s.startIndex == null) s.startIndex = s.origStart
      const value = asText(input.value)
      const result = insertAt
        ? insertAt(value, s.startIndex, s.startIndex + s.prevLen, text)
        : replaceRange(value, s.startIndex, s.prevLen, text)
      input.value = result.value
      try { input.setSelectionRange?.(result.caret, result.caret) } catch {}
      try { input.focus?.() } catch {}
      dispatchInput(input)
      s.prevLen = asText(text).length
      s.lastShown = asText(text)
    }

    function restoreOriginal(s) {
      const input = getInput()
      if (!input) return
      input.value = s.originalValue
      try { input.setSelectionRange?.(s.origStart, s.origEnd) } catch {}
      dispatchInput(input)
    }

    function clearSession(s) {
      stopPolling(s)
      if (session === s) session = null
    }

    function fail(s, detail) {
      if (session !== s) return
      stopPolling(s)
      try { s.abortController?.abort() } catch {}
      restoreOriginal(s)
      session = null
      try { onError(asText(detail) || 'dictation-error') } catch {}
      setPhase('error')
    }

    // Recognition failed without a final result: a carried partial is
    // incomplete/unreliable, so discard it — restore the exact
    // pre-dictation draft (partial text already shown in the range is
    // replaced by the original, like cancel) and surface the error via
    // onError only. Same restore path as fail().
    function failWithPartial(s, detail, partial) {
      void partial
      fail(s, detail)
    }

    function isCurrent(s) { return session === s }

    async function finalize(s, rawText) {
      if (!isCurrent(s) || s.settled) return
      s.settled = true
      stopPolling(s)
      const input = getInput()
      const raw = asText(rawText)
      if (!input || !raw.trim()) {
        if (input) restoreOriginal(s)
        session = null
        setPhase('idle')
        return
      }
      writeRange(s, raw)
      let insertedText = raw
      const config = (() => { try { return getCleanupConfig() || {} } catch { return {} } })()
      const core = transcribeCore()
      const cleanupReady = config.enabled && config.apiBase && config.model && config.apiKey && core && typeof core.consumeSse === 'function'
      if (cleanupReady) {
        setPhase('processing')
        let accumulated = ''
        try {
          const abortController = typeof AbortController === 'function' ? new AbortController() : null
          s.abortController = abortController
          const response = await fetchFn(config.apiBase.replace(/\/+$/, '') + '/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
            body: JSON.stringify({
              model: config.model,
              stream: true,
              messages: [
                { role: 'system', content: core.TRANSCRIBE_SYSTEM_PROMPT },
                { role: 'user', content: raw }
              ]
            }),
            ...(abortController ? { signal: abortController.signal } : {})
          })
          if (!isCurrent(s)) return
          if (!response || response.ok !== true) {
            const status = response && response.status ? Number(response.status) : 0
            throw new Error(typeof core.statusMessage === 'function' ? core.statusMessage(status) : 'HTTP ' + status)
          }
          if (!response.body || typeof response.body.getReader !== 'function') throw new Error('empty-response')
          const Decoder = options.TextDecoderCtor || (root && root.TextDecoder)
          const cleaned = await core.consumeSse(response.body.getReader(), new Decoder(), delta => {
            if (!isCurrent(s)) return
            accumulated += asText(delta)
            writeRange(s, accumulated)
          })
          if (!isCurrent(s)) return
          const finalText = typeof cleaned === 'string' && cleaned.trim() ? cleaned : accumulated
          if (finalText.trim()) { writeRange(s, finalText); insertedText = finalText }
        } catch (error) {
          if (!isCurrent(s)) return
          writeRange(s, raw)
          insertedText = raw
          try { onError(error && error.message ? error.message : String(error)) } catch {}
        }
      }
      if (!isCurrent(s)) return
      session = null
      setPhase('idle')
      try { onInserted(insertedText) } catch {}
    }

    function pollNow() {
      const s = session
      if (!s || s.mode !== 'native' || s.settled) return
      const bridge = getBridge()
      if (!bridge || typeof bridge.getDictationStatus !== 'function') return
      let status
      try {
        const rawStatus = bridge.getDictationStatus()
        status = typeof rawStatus === 'string' ? JSON.parse(rawStatus) : rawStatus
      } catch { return }
      if (!status || typeof status !== 'object') return
      const statusPhase = typeof status.phase === 'string' ? status.phase : ''
      if (statusPhase === 'idle') {
        if (s.stopped) void finalize(s, s.lastShown || '')
        return
      }
      if (status.requestId != null) {
        if (s.requestId == null) s.requestId = status.requestId
        else if (status.requestId !== s.requestId) return
      }
      if (statusPhase === 'listening') {
        if (s.stopped) { setPhase('processing'); return }
        const text = asText(status.text)
        if (text || s.startIndex != null) writeRange(s, text)
        setPhase('listening')
      } else if (statusPhase === 'processing') {
        setPhase('processing')
      } else if (statusPhase === 'done') {
        const finalText = typeof status.final === 'string' ? status.final : asText(status.text)
        void finalize(s, finalText)
      } else if (statusPhase === 'error') {
        const partial = typeof status.text === 'string' && status.text.trim() ? status.text
          : typeof status.partial === 'string' && status.partial.trim() ? status.partial : ''
        if (partial) failWithPartial(s, status.error || 'dictation-error', partial)
        else fail(s, status.error || 'dictation-error')
      }
    }

    function onStatusEvent() { pollNow() }
    try { eventTarget?.addEventListener?.(STATUS_EVENT, onStatusEvent) } catch {}

    function newSession(mode) {
      const input = getInput()
      const range = caretRange(input)
      return {
        mode,
        originalValue: asText(input && input.value),
        origStart: range.start,
        origEnd: range.end,
        startIndex: null,
        prevLen: range.end - range.start,
        lastShown: '',
        requestId: null,
        stopped: false,
        settled: false,
        recognition: null,
        finalIndices: new Set(),
        webFinal: '',
        pollTimer: null,
        abortController: null
      }
    }

    function startWeb(s, Ctor) {
      let rec
      try { rec = new Ctor() } catch (error) { fail(s, error && error.message ? error.message : 'recognition-unavailable'); return false }
      s.recognition = rec
      try { rec.continuous = false } catch {}
      try { rec.interimResults = true } catch {}
      try { const lang = getLang(); if (lang) rec.lang = lang } catch {}
      rec.onresult = event => {
        if (!isCurrent(s) || s.settled) return
        const results = (event && event.results) || []
        const from = Number.isInteger(event && event.resultIndex) ? event.resultIndex : 0
        let interim = ''
        for (let i = from; i < results.length; i++) {
          const result = results[i]
          const transcript = asText(result && result[0] && result[0].transcript != null ? result[0].transcript : (result && result.transcript))
          if (result && result.isFinal) {
            if (!s.finalIndices.has(i)) { s.finalIndices.add(i); s.webFinal += transcript }
          } else {
            interim = transcript
          }
        }
        const shown = s.webFinal + interim
        if (shown) writeRange(s, shown)
        setPhase(s.stopped ? 'processing' : 'listening')
      }
      rec.onend = () => {
        if (!isCurrent(s) || s.settled) return
        void finalize(s, s.webFinal || s.lastShown || '')
      }
      rec.onerror = event => {
        if (!isCurrent(s) || s.settled) return
        const detail = event && event.error ? String(event.error) : 'recognition-error'
        const partial = s.webFinal || s.lastShown || ''
        if (partial.trim()) failWithPartial(s, detail, partial)
        else fail(s, detail)
      }
      try { rec.start() } catch (error) { fail(s, error && error.message ? error.message : 'recognition-start-failed'); return false }
      return true
    }

    async function start() {
      if (session || phase === 'listening' || phase === 'processing') return false
      if (!getInput()) return false
      const bridge = getBridge()
      const hasNative = !!(bridge && typeof bridge.startListening === 'function')
      const Ctor = typeof getRecognitionCtor() === 'function' ? getRecognitionCtor() : null
      if (!hasNative && !Ctor) {
        try { onError('unsupported') } catch {}
        return false
      }
      if (isSending()) {
        try { onError('busy') } catch {}
        return false
      }
      const s = newSession(hasNative ? 'native' : 'web')
      session = s
      if (hasNative) {
        let accepted
        try { accepted = bridge.startListening(getLang()) } catch (error) {
          fail(s, error && error.message ? error.message : 'dictation-start-failed')
          return false
        }
        if (accepted === false) {
          fail(s, 'dictation-start-failed')
          return false
        }
        setPhase('listening')
        s.pollTimer = setIntervalFn(pollNow, pollMs)
        pollNow()
        return true
      }
      setPhase('listening')
      return startWeb(s, Ctor)
    }

    function stop() {
      const s = session
      if (!s || phase !== 'listening') return false
      s.stopped = true
      if (s.mode === 'native') {
        try { getBridge()?.stopListening?.() } catch {}
        setPhase('processing')
        // No immediate poll here: the volatile bridge status may still hold
        // the pre-stop snapshot. The next scheduled poll observes the
        // processing -> done/error transition.
      } else {
        try { s.recognition?.stop?.() } catch {}
        setPhase('processing')
      }
      return true
    }

    function cancel() {
      const s = session
      if (!s) return false
      session = null
      stopPolling(s)
      try { s.abortController?.abort() } catch {}
      if (s.mode === 'native') {
        try { getBridge()?.cancelListening?.() } catch {}
      } else {
        try { s.recognition?.abort?.() } catch {}
      }
      restoreOriginal(s)
      setPhase('idle')
      return true
    }

    async function toggle() {
      if (phase === 'listening') return stop()
      if (phase === 'processing') return false
      return start()
    }

    function destroy() {
      try { eventTarget?.removeEventListener?.(STATUS_EVENT, onStatusEvent) } catch {}
      if (session) cancel()
    }

    return { start, stop, cancel, toggle, destroy, state, supported }
  }

  return {
    createController,
    caretRange,
    replaceRange,
    insertAtCaret: replaceRange,
    detectSupport,
    isSupported,
    adoptBridge,
    readCleanupConfig,
    readDictationEnabled,
    maskApiKey,
    CLEANUP_KEYS,
    ENABLED_KEY,
    STATUS_EVENT,
    DEFAULT_POLL_MS
  }
})
