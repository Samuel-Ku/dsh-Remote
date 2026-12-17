package com.dshremote.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

import java.util.ArrayList;

/**
 * System speech recognition for the composer.
 *
 * Only transcribed text crosses the bridge. Audio stays inside the platform
 * recognizer, and transcripts are deliberately never logged.
 */
public class SpeechBridge {
  static final int REQUEST_RECORD_AUDIO = 0x5350;

  private final Activity activity;
  private final WebView web;
  private final Handler main = new Handler(Looper.getMainLooper());

  private SpeechRecognizer recognizer;
  private String language = "en-US";
  private boolean listening;
  private boolean awaitingPermission;
  private boolean cancelled;
  private long lastLevelAt;

  SpeechBridge(Activity activity, WebView web) {
    this.activity = activity;
    this.web = web;
  }

  @JavascriptInterface
  public boolean available() {
    try {
      return SpeechRecognizer.isRecognitionAvailable(activity);
    } catch (Throwable ignored) {
      return false;
    }
  }

  @JavascriptInterface
  public String status() {
    JSONObject value = new JSONObject();
    try {
      value.put("available", available());
      value.put("listening", listening);
      value.put("awaitingPermission", awaitingPermission);
    } catch (Exception ignored) {}
    return value.toString();
  }

  @JavascriptInterface
  public boolean start(String lang) {
    final String next = normalizeLanguage(lang);
    main.post(() -> begin(next));
    return true;
  }

  @JavascriptInterface
  public void stop() {
    main.post(() -> {
      if (recognizer == null || !listening) return;
      try {
        recognizer.stopListening();
      } catch (Throwable ignored) {}
    });
  }

  @JavascriptInterface
  public void cancel() {
    main.post(() -> cancelInternal());
  }

  private static String normalizeLanguage(String value) {
    if (value == null) return "en-US";
    String lang = value.trim().replace('_', '-');
    return lang.matches("[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*") ? lang : "en-US";
  }

  private void begin(String lang) {
    if (awaitingPermission || listening) return;
    language = lang;
    if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      awaitingPermission = true;
      ActivityCompat.requestPermissions(activity, new String[]{Manifest.permission.RECORD_AUDIO}, REQUEST_RECORD_AUDIO);
      return;
    }
    startRecognizer();
  }

  /** Returns true when the result belonged to the microphone request. */
  boolean onRequestPermissionsResult(int requestCode, int[] grantResults) {
    if (requestCode != REQUEST_RECORD_AUDIO) return false;
    awaitingPermission = false;
    boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
    try {
      emit(event("permission").put("granted", granted));
    } catch (Exception ignored) {}
    if (granted) startRecognizer();
    else emit(event("end"));
    return true;
  }

  private void startRecognizer() {
    if (!available()) {
      emitError("unavailable");
      return;
    }
    cancelled = false;
    if (recognizer == null) recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
    recognizer.setRecognitionListener(listener);
    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
    intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
    intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
    try {
      recognizer.startListening(intent);
      listening = true;
      emit(event("listening"));
    } catch (Throwable error) {
      release();
      emitError("client");
    }
  }

  private final RecognitionListener listener = new RecognitionListener() {
    @Override public void onReadyForSpeech(Bundle params) { emit(event("ready")); }

    @Override public void onBeginningOfSpeech() { emit(event("speech")); }

    @Override public void onRmsChanged(float rms) {
      long now = System.currentTimeMillis();
      if (now - lastLevelAt < 120) return;
      lastLevelAt = now;
      try {
        emit(event("level").put("value", Math.max(0, Math.min(10, Math.round(rms)))));
      } catch (Exception ignored) {}
    }

    @Override public void onBufferReceived(byte[] buffer) {}

    @Override public void onEndOfSpeech() { emit(event("processing")); }

    @Override public void onError(int code) {
      boolean wasCancelled = cancelled;
      release();
      if (!wasCancelled) emitError(reason(code));
      emit(event("end"));
    }

    @Override public void onResults(Bundle results) {
      boolean wasCancelled = cancelled;
      String text = best(results);
      release();
      if (!wasCancelled && !text.isEmpty()) {
        try {
          emit(event("result").put("text", text));
        } catch (Exception ignored) {}
      }
      emit(event("end"));
    }

    @Override public void onPartialResults(Bundle partialResults) {
      if (cancelled) return;
      String text = best(partialResults);
      if (text.isEmpty()) return;
      try {
        emit(event("partial").put("text", text));
      } catch (Exception ignored) {}
    }

    @Override public void onEvent(int eventType, Bundle params) {}
  };

  private static String best(Bundle bundle) {
    if (bundle == null) return "";
    ArrayList<String> values = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
    if (values == null || values.isEmpty() || values.get(0) == null) return "";
    return values.get(0).trim();
  }

  private static String reason(int code) {
    switch (code) {
      case SpeechRecognizer.ERROR_AUDIO: return "audio";
      case SpeechRecognizer.ERROR_CLIENT: return "client";
      case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "permission";
      case SpeechRecognizer.ERROR_NETWORK:
      case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "network";
      case SpeechRecognizer.ERROR_NO_MATCH: return "no-match";
      case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "busy";
      case SpeechRecognizer.ERROR_SERVER: return "server";
      case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "timeout";
      default: return "unknown";
    }
  }

  private void emitError(String reason) {
    try {
      emit(event("error").put("reason", reason));
    } catch (Exception ignored) {}
  }

  private static JSONObject event(String type) {
    JSONObject value = new JSONObject();
    try {
      value.put("type", type);
    } catch (Exception ignored) {}
    return value;
  }

  private void emit(JSONObject value) {
    final String script = "window.NativeSpeech&&window.NativeSpeech.onEvent(" + JSONObject.quote(value.toString()) + ")";
    web.post(() -> {
      try {
        web.evaluateJavascript(script, null);
      } catch (Throwable ignored) {}
    });
  }

  private void release() {
    listening = false;
    if (recognizer == null) return;
    try {
      recognizer.destroy();
    } catch (Throwable ignored) {}
    recognizer = null;
  }

  private void cancelInternal() {
    cancelled = true;
    awaitingPermission = false;
    boolean active = listening || recognizer != null;
    if (recognizer != null) {
      try {
        recognizer.cancel();
      } catch (Throwable ignored) {}
    }
    release();
    if (active) emit(event("end"));
  }

  void onPause() {
    main.post(() -> {
      if (!awaitingPermission && (listening || recognizer != null)) cancelInternal();
    });
  }

  void destroy() {
    main.post(this::cancelInternal);
  }
}
