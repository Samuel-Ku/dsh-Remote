/* Voice input for the composer · zero dependency.
 *
 * Native path: window.NativeSpeech (Android SpeechBridge).
 * Web path: SpeechRecognition / webkitSpeechRecognition where the browser has it.
 * No audio is captured, stored or sent by this module: the platform recognizer does it.
 *
 * Browser: root.DshVoiceInput.create({ button, input, lang, notify }).mount()
 * Node tests: module.exports exposes create plus pure helpers.
 */
'use strict'
;(function (root) {
  const ERROR_KEYS = {
    permission: 'voice.permission',
    network: 'voice.network',
    busy: 'voice.busy',
    timeout: 'voice.timeout',
    'no-match': 'voice.noMatch',
    audio: 'voice.audio',
    server: 'voice.server',
    language: 'voice.language',
    unavailable: 'voice.unavailable',
    client: 'voice.error',
    unknown: 'voice.error'
  }
  const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

  /* Normalize a UI locale into a recognizer language tag. */
  function normalizeLanguage(value) {
    const raw = String(value || '').trim().replace(/_/g, '-')
    if (!LANGUAGE.test(raw)) return 'en-US'
    const parts = raw.split('-')
    const language = parts[0].toLowerCase()
    if (parts.length === 1 && language === 'zh') return 'zh-CN'
    if (parts.length === 1 && language === 'en') return 'en-US'
    return parts.length > 1 ? language + '-' + parts[1].toUpperCase() : language
  }

  /* Replace [start,end) with text and report where the new text landed. */
  function insertAt(value, start, end, text) {
    const source = String(value == null ? '' : value)
    const from = Math.max(0, Math.min(Number(start) || 0, source.length))
    const to = Math.max(from, Math.min(Number(end) || 0, source.length))
    const next = String(text == null ? '' : text)
    return { value: source.slice(0, from) + next + source.slice(to), start: from, end: from + next.length }
  }

  function errorKey(reason) { return ERROR_KEYS[String(reason || '')] || ERROR_KEYS.unknown }

  const instances = new Set()

  function create(options) {
    const opt = options || {}
    const env = opt.root || root
    const button = opt.button
    const input = opt.input
    const t = opt.t || (key => env.I18N && env.I18N.t ? env.I18N.t(key) : key)
    const notify = typeof opt.notify === 'function' ? opt.notify : () => {}
    const lang = () => normalizeLanguage(typeof opt.lang === 'function' ? opt.lang() : opt.lang)
    const native = env.NativeSpeech
    const webCtor = env.SpeechRecognition || env.webkitSpeechRecognition
    const nativeAvailable = () => !!(native && typeof native.start === 'function' && (!native.available || native.available()))
    const mode = nativeAvailable() ? 'native' : webCtor ? 'web' : ''
    let state = 'idle'
    let anchor = null
    let web = null
    let destroyed = false
    let onHide = null

    function setState(next) {
      state = next
      if (!button) return
      button.dataset.voiceState = next
      button.setAttribute('aria-pressed', next === 'listening' ? 'true' : 'false')
      const key = next === 'listening' ? 'voice.stop' : next === 'processing' ? 'voice.processing' : 'voice.start'
      button.setAttribute('aria-label', t(key))
      button.setAttribute('title', t(key))
      button.classList.toggle('listening', next === 'listening')
      button.classList.toggle('processing', next === 'processing')
    }

    /* Insert or replace the live transcript without clobbering edits made outside it. */
    function write(text) {
      const value = input && typeof input.value === 'string' ? input.value : ''
      const nextText = String(text || '')
      if (!input || !nextText) return
      let start, end, previous
      if (anchor) {
        start = anchor.start
        end = start + anchor.text.length
        previous = anchor.text
        if (value.slice(start, end) !== previous) {
          const found = previous ? value.indexOf(previous, start) : -1
          if (found >= 0 && found - start <= 500) { start = found; end = found + previous.length }
          else {
            start = Number.isFinite(input.selectionStart) ? input.selectionStart : value.length
            end = start
          }
        }
      } else {
        start = Number.isFinite(input.selectionStart) ? input.selectionStart : value.length
        end = Number.isFinite(input.selectionEnd) ? input.selectionEnd : start
      }
      const inserted = insertAt(value, start, end, nextText)
      input.value = inserted.value
      try { input.setSelectionRange(inserted.end, inserted.end) } catch {}
      anchor = { start: inserted.start, text: nextText }
      try { input.dispatchEvent(new env.Event('input', { bubbles: true })) } catch {}
    }

    function fail(reason) {
      notify(t(errorKey(reason)))
      anchor = null
      setState('idle')
    }

    function start() {
      if (destroyed || state === 'listening' || !mode) return
      anchor = { start: input && Number.isFinite(input.selectionStart) ? input.selectionStart : (input && input.value ? input.value.length : 0), text: '' }
      if (mode === 'native') {
        try {
          if (native.start(lang()) === false) { fail('busy'); return }
          setState('listening')
        } catch { fail('unknown') }
        return
      }
      try {
        web = new webCtor()
        web.lang = lang()
        web.interimResults = true
        web.continuous = false
        web.onresult = event => {
          let text = ''
          for (let i = 0; i < event.results.length; i++) text += (event.results[i][0] && event.results[i][0].transcript) || ''
          if (text.trim()) write(text.trim())
        }
        web.onerror = event => fail(event && event.error ? event.error : 'unknown')
        web.onend = () => {
          web = null
          if (state !== 'idle') { anchor = null; setState('idle') }
        }
        web.start()
        setState('listening')
      } catch { web = null; fail('busy') }
    }

    function stop() {
      if (state !== 'listening') return
      setState('processing')
      try { if (mode === 'native') native.stop && native.stop(); else web && web.stop() } catch {}
    }

    function cancel() {
      try { if (mode === 'native') native.cancel && native.cancel(); else web && web.abort() } catch {}
      web = null
      anchor = null
      setState('idle')
    }

    function mount() {
      if (!button || !input || !mode) return api
      button.classList.remove('hidden')
      button.addEventListener('click', () => {
        if (state === 'listening') stop()
        else if (state !== 'processing') start()
      })
      if (mode === 'native' && native) {
        native.onEvent = payload => {
          let event = payload
          try { if (typeof payload === 'string') event = JSON.parse(payload) } catch { return }
          if (!event || typeof event !== 'object') return
          if (event.type === 'listening' || event.type === 'ready' || event.type === 'speech') setState('listening')
          else if (event.type === 'processing') setState('processing')
          else if (event.type === 'partial') write(event.text)
          else if (event.type === 'result') { write(event.text); anchor = null; setState('idle') }
          else if (event.type === 'error') fail(event.reason || 'unknown')
          else if (event.type === 'permission' && event.granted === false) fail('permission')
          else if (event.type === 'end' && state !== 'idle') { anchor = null; setState('idle') }
        }
      }
      onHide = () => { if (env.document && env.document.hidden) cancel() }
      env.document && env.document.addEventListener && env.document.addEventListener('visibilitychange', onHide)
      env.addEventListener && env.addEventListener('pagehide', cancel)
      setState('idle')
      return api
    }

    function destroy() {
      destroyed = true
      cancel()
      instances.delete(api)
      if (mode === 'native' && native) native.onEvent = null
      env.document && env.document.removeEventListener && env.document.removeEventListener('visibilitychange', onHide)
      env.removeEventListener && env.removeEventListener('pagehide', cancel)
      if (button && button.classList) button.classList.add('hidden')
    }

    const api = {
      mount, destroy, start, stop, cancel,
      state: () => state,
      mode: () => mode,
      supported: () => !!mode,
      insert: write
    }
    instances.add(api)
    return api
  }

  function cancelAll() { for (const item of instances) item.cancel() }

  const api = { create, normalizeLanguage, insertAt, errorKey, cancelAll }
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.DshVoiceInput = api
})(typeof window === 'undefined' ? globalThis : window)
