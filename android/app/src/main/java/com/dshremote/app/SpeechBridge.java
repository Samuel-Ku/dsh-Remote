package com.dshremote.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleEventObserver;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicLong;

/**
 * NativeDictation bridge (exploration.md §A): framework SpeechRecognizer
 * behind the existing synchronous {@code @JavascriptInterface} pattern.
 * Results flow back two ways, like downloads do: {@link #getDictationStatus()}
 * returns a volatile JSON snapshot for ~300 ms polling, and every status
 * change also dispatches a 'dsh-dictation-status' event into the WebView.
 * All recognizer work is confined to the main thread; bridge calls arrive on
 * the JavaBridge thread and only post to it. Status/error/locale mapping
 * lives in {@link DictationStatus} (unit-tested on the JVM).
 */
public class SpeechBridge {
  static final String PREFS = "dsh_remote_dictation";
  private static final String STATUS_EVENT = "window.dispatchEvent(new Event('dsh-dictation-status'))";

  private final Activity activity;
  private final WebView webView;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final AtomicLong requestSeq = new AtomicLong(0);

  private volatile String status = DictationStatus.idle(0);
  private volatile boolean sessionActive;
  private volatile boolean destroyed;

  private final ActivityResultLauncher<String> audioPermissionLauncher;

  // Main-thread confined below.
  private SpeechRecognizer recognizer;
  private boolean listeningActive;
  private long currentRequestId;
  private String lastPartial;
  private String pendingLang;
  private long pendingRequestId;

  public SpeechBridge(Activity activity, WebView webView) {
    this.activity = activity;
    this.webView = webView;
    ActivityResultLauncher<String> launcher = null;
    if (activity instanceof ComponentActivity) {
      ComponentActivity component = (ComponentActivity) activity;
      launcher = component.registerForActivityResult(
          new ActivityResultContracts.RequestPermission(), granted -> {
            // Result callbacks run on the main thread.
            String lang = pendingLang;
            long requestId = pendingRequestId;
            if (destroyed || lang == null || requestId != pendingRequestId) return;
            pendingLang = null;
            pendingRequestId = -1;
            if (Boolean.TRUE.equals(granted)) {
              if (lang != null) beginRecognition(lang, requestId);
            } else {
              sessionActive = false;
              setStatus(DictationStatus.error(requestId,
                  DictationStatus.ERROR_INSUFFICIENT_PERMISSIONS, null));
            }
          });
      component.getLifecycle().addObserver((LifecycleEventObserver) (source, event) -> {
        if (event == Lifecycle.Event.ON_DESTROY) destroy();
      });
    }
    audioPermissionLauncher = launcher;
  }

  /**
   * @return true when the request was accepted (recognition starting, or the
   * RECORD_AUDIO prompt shown first); the outcome lands in the status.
   * False only when a session is already active or the bridge is destroyed.
   */
  @JavascriptInterface
  public boolean startListening(String langTag) {
    if (destroyed || sessionActive) return false;
    final String lang = langTag == null ? "" : langTag;
    main.post(() -> handleStart(lang));
    return true;
  }

  @JavascriptInterface
  public void stopListening() {
    main.post(() -> {
      if (recognizer != null && listeningActive) {
        setStatus(DictationStatus.processing(currentRequestId, lastPartial));
        try { recognizer.stopListening(); } catch (RuntimeException ignored) {}
      }
    });
  }

  /** Tears down the active session and returns the status to idle; a no-op when idle. */
  @JavascriptInterface
  public void cancelListening() {
    main.post(() -> {
      boolean wasActive = listeningActive || pendingLang != null;
      long requestId = pendingLang != null ? pendingRequestId : currentRequestId;
      pendingLang = null;
      pendingRequestId = -1;
      listeningActive = false;
      sessionActive = false;
      destroyRecognizer();
      if (wasActive) setStatus(DictationStatus.idle(requestId));
    });
  }

  @JavascriptInterface
  public String getDictationStatus() { return status; }

  @JavascriptInterface
  public boolean isRecognitionAvailable() {
    try { return SpeechRecognizer.isRecognitionAvailable(activity); }
    catch (RuntimeException ignored) { return false; }
  }

  @JavascriptInterface
  public boolean saveDictationConfig(String json) {
    try {
      JSONObject value = new JSONObject(json == null ? "{}" : json);
      boolean enabled = value.optBoolean("enabled", false);
      synchronized (SpeechBridge.class) {
        SharedPreferences.Editor editor = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean("enabled", enabled);
        if (value.has("lang")) {
          editor.putString("lang", DictationStatus.resolveLocaleTag(value.optString("lang", ""), deviceTag()));
        }
        editor.apply();
      }
      return true;
    } catch (Throwable ignored) {
      return false;
    }
  }

  @JavascriptInterface
  public String getDictationConfig() {
    try {
      SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
      JSONObject value = new JSONObject();
      value.put("enabled", prefs.getBoolean("enabled", false));
      value.put("lang", DictationStatus.resolveLocaleTag(prefs.getString("lang", ""), deviceTag()));
      value.put("recognitionAvailable", isRecognitionAvailable());
      value.put("audioPermission", hasAudioPermission());
      return value.toString();
    } catch (Throwable ignored) {
      return "{\"enabled\":false}";
    }
  }

  private void handleStart(String langTag) {
    if (destroyed || listeningActive || pendingLang != null) return;
    long requestId = requestSeq.incrementAndGet();
    if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
      setStatus(DictationStatus.error(requestId, DictationStatus.ERROR_UNAVAILABLE, null));
      return;
    }
    if (!hasAudioPermission()) {
      // First start: prompt once here, then begin recognition from the result
      // callback. Status already reports listening so the WebUI can show it.
      pendingLang = langTag;
      pendingRequestId = requestId;
      currentRequestId = requestId;
      sessionActive = true;
      setStatus(DictationStatus.listening(requestId, null));
      if (audioPermissionLauncher != null) {
        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO);
      } else {
        pendingLang = null;
        sessionActive = false;
        setStatus(DictationStatus.error(requestId,
            DictationStatus.ERROR_INSUFFICIENT_PERMISSIONS, null));
      }
      return;
    }
    beginRecognition(langTag, requestId);
  }

  private void beginRecognition(String langTag, long requestId) {
    if (destroyed) { sessionActive = false; return; }
    if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
      sessionActive = false;
      setStatus(DictationStatus.error(requestId, DictationStatus.ERROR_UNAVAILABLE, null));
      return;
    }
    destroyRecognizer();
    sessionActive = true;
    listeningActive = true;
    currentRequestId = requestId;
    lastPartial = null;
    try {
      recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
      recognizer.setRecognitionListener(recognitionListener);
      Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
      intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
      intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE,
          DictationStatus.resolveLocaleTag(langTag, deviceTag()));
      intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
      intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
      setStatus(DictationStatus.listening(requestId, null));
      recognizer.startListening(intent);
    } catch (RuntimeException ignored) {
      listeningActive = false;
      sessionActive = false;
      destroyRecognizer();
      setStatus(DictationStatus.error(requestId,
          DictationStatus.errorCode(SpeechRecognizer.ERROR_CLIENT), null));
    }
  }

  private final RecognitionListener recognitionListener = new RecognitionListener() {
    @Override public void onReadyForSpeech(Bundle params) { onSpeechBegan(); }
    @Override public void onBeginningOfSpeech() { onSpeechBegan(); }
    @Override public void onRmsChanged(float rmsdB) {}
    @Override public void onBufferReceived(byte[] buffer) {}
    @Override public void onEndOfSpeech() {
      main.post(() -> {
        if (listeningActive) setStatus(DictationStatus.processing(currentRequestId, lastPartial));
      });
    }
    @Override public void onPartialResults(Bundle results) {
      main.post(() -> {
        if (!listeningActive) return;
        String picked = DictationStatus.pickBestResult(resultList(results));
        if (picked != null) {
          lastPartial = picked;
          setStatus(DictationStatus.listening(currentRequestId, picked));
        }
      });
    }
    @Override public void onResults(Bundle results) {
      main.post(() -> {
        if (!listeningActive) return;
        String picked = DictationStatus.pickBestResult(resultList(results));
        String next = picked != null
            ? DictationStatus.done(currentRequestId, picked)
            : DictationStatus.error(currentRequestId, DictationStatus.ERROR_NO_MATCH, lastPartial);
        finishSession();
        setStatus(next);
      });
    }
    @Override public void onError(int error) {
      main.post(() -> {
        if (!listeningActive) return;
        String next = DictationStatus.error(currentRequestId,
            DictationStatus.errorCode(error), lastPartial);
        finishSession();
        setStatus(next);
      });
    }
    @Override public void onEvent(int eventType, Bundle params) {}
  };

  private void onSpeechBegan() {
    main.post(() -> {
      if (listeningActive) setStatus(DictationStatus.listening(currentRequestId, lastPartial));
    });
  }

  private static ArrayList<String> resultList(Bundle results) {
    return results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
  }

  /** Terminal transition: the recognizer is one-shot per session. */
  private void finishSession() {
    listeningActive = false;
    sessionActive = false;
    destroyRecognizer();
  }

  private void destroyRecognizer() {
    if (recognizer != null) {
      try { recognizer.destroy(); } catch (RuntimeException ignored) {}
      recognizer = null;
    }
  }

  private void destroy() {
    destroyed = true;
    listeningActive = false;
    sessionActive = false;
    pendingLang = null;
    main.removeCallbacksAndMessages(null);
    destroyRecognizer();
  }

  /** Main thread only: publish the snapshot, then nudge the WebUI. */
  private void setStatus(String next) {
    status = next;
    if (webView != null) {
      try { webView.evaluateJavascript(STATUS_EVENT, null); } catch (RuntimeException ignored) {}
    }
  }

  private boolean hasAudioPermission() {
    try {
      return activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)
          == PackageManager.PERMISSION_GRANTED;
    } catch (RuntimeException ignored) {
      return false;
    }
  }

  private static String deviceTag() {
    try { return Locale.getDefault().toLanguageTag(); }
    catch (RuntimeException ignored) { return ""; }
  }
}
