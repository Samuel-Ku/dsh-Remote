package com.dshremote.app;

import java.util.List;
import java.util.Locale;

/**
 * Pure status/error/locale mapping behind the NativeDictation bridge
 * (exploration.md §A). No Android types on purpose, so plain JVM unit tests
 * exercise the exact wire format the WebUI polls (PeakReminderPolicy
 * precedent). SpeechBridge owns the recognizer; this class owns the shapes:
 * {phase, requestId, text?, final?, error?}.
 */
public final class DictationStatus {
  private DictationStatus() {}

  public static final String PHASE_IDLE = "idle";
  public static final String PHASE_LISTENING = "listening";
  public static final String PHASE_PROCESSING = "processing";
  public static final String PHASE_DONE = "done";
  public static final String PHASE_ERROR = "error";

  public static final String ERROR_INSUFFICIENT_PERMISSIONS = "insufficient_permissions";
  public static final String ERROR_NO_MATCH = "no_match";
  public static final String ERROR_UNAVAILABLE = "recognizer_unavailable";

  public static String idle(long requestId) {
    return build(requestId, PHASE_IDLE, null, null, null);
  }

  public static String listening(long requestId, String partial) {
    return build(requestId, PHASE_LISTENING, partial, Boolean.FALSE, null);
  }

  public static String processing(long requestId, String partial) {
    return build(requestId, PHASE_PROCESSING, partial, Boolean.FALSE, null);
  }

  public static String done(long requestId, String text) {
    return build(requestId, PHASE_DONE, text, Boolean.TRUE, null);
  }

  public static String error(long requestId, String code, String partial) {
    return build(requestId, PHASE_ERROR, partial, null, code);
  }

  private static String build(long requestId, String phase, String text, Boolean finalFlag, String error) {
    StringBuilder out = new StringBuilder(64);
    out.append('{');
    out.append("\"phase\":\"").append(phase).append('"');
    out.append(",\"requestId\":").append(requestId);
    if (text != null && !text.isEmpty()) out.append(",\"text\":\"").append(escape(text)).append('"');
    if (finalFlag != null) out.append(",\"final\":").append(finalFlag.booleanValue() ? "true" : "false");
    if (error != null) out.append(",\"error\":\"").append(escape(error)).append('"');
    out.append('}');
    return out.toString();
  }

  /** Typed code for a SpeechRecognizer.ERROR_* int. Literal values are the framework constants. */
  public static String errorCode(int recognizerError) {
    switch (recognizerError) {
      case 1: return "network_timeout";            // ERROR_NETWORK_TIMEOUT
      case 2: return "network";                    // ERROR_NETWORK
      case 3: return "audio";                      // ERROR_AUDIO
      case 4: return "server";                     // ERROR_SERVER
      case 5: return "client";                     // ERROR_CLIENT
      case 6: return "speech_timeout";             // ERROR_SPEECH_TIMEOUT
      case 7: return "no_match";                   // ERROR_NO_MATCH
      case 8: return "recognizer_busy";            // ERROR_RECOGNIZER_BUSY
      case 9: return "insufficient_permissions";   // ERROR_INSUFFICIENT_PERMISSIONS
      default: return "unknown";
    }
  }

  /**
   * Requested BCP-47-ish tag wins when well-formed (underscores and case are
   * normalized); otherwise the device tag; otherwise en-US, so an exotic
   * device still reaches the recognizer's own default handling.
   */
  public static String resolveLocaleTag(String requestedTag, String deviceTag) {
    String resolved = normalizeLocaleTag(requestedTag);
    if (resolved != null) return resolved;
    resolved = normalizeLocaleTag(deviceTag);
    if (resolved != null) return resolved;
    return "en-US";
  }

  private static String normalizeLocaleTag(String raw) {
    if (raw == null) return null;
    String tag = raw.trim().replace('_', '-');
    if (tag.isEmpty() || tag.length() > 35) return null;
    String[] parts = tag.split("-", -1);
    if (!isAlpha(parts[0], 2, 3)) return null;
    StringBuilder out = new StringBuilder(parts[0].toLowerCase(Locale.ROOT));
    for (int i = 1; i < parts.length; i++) {
      String part = parts[i];
      if (!isAlphaNumeric(part, 2, 8)) return null;
      out.append('-');
      if (part.length() == 4 && isAlpha(part, 4, 4)) {
        // Script subtag: Hans, Latn, Cyrl.
        out.append(Character.toUpperCase(part.charAt(0)));
        out.append(part.substring(1).toLowerCase(Locale.ROOT));
      } else if (part.length() == 2 && isAlpha(part, 2, 2)) {
        // Region subtag: US, CN, GB.
        out.append(part.toUpperCase(Locale.ROOT));
      } else {
        out.append(part.toLowerCase(Locale.ROOT));
      }
    }
    return out.toString();
  }

  private static boolean isAlpha(String value, int min, int max) {
    if (value.length() < min || value.length() > max) return false;
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))) return false;
    }
    return true;
  }

  private static boolean isAlphaNumeric(String value, int min, int max) {
    if (value.length() < min || value.length() > max) return false;
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
      if (!ok) return false;
    }
    return true;
  }

  /** Recognition results are best-first; blank entries carry no text. */
  public static String pickBestResult(List<String> results) {
    if (results == null) return null;
    for (String result : results) {
      if (result == null) continue;
      String trimmed = result.trim();
      if (!trimmed.isEmpty()) return trimmed;
    }
    return null;
  }

  static String escape(String value) {
    StringBuilder out = new StringBuilder(value.length() + 8);
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      switch (c) {
        case '"': out.append("\\\""); break;
        case '\\': out.append("\\\\"); break;
        case '\n': out.append("\\n"); break;
        case '\r': out.append("\\r"); break;
        case '\t': out.append("\\t"); break;
        case '\b': out.append("\\b"); break;
        case '\f': out.append("\\f"); break;
        default:
          if (c < 0x20) out.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
          else out.append(c);
      }
    }
    return out.toString();
  }
}
