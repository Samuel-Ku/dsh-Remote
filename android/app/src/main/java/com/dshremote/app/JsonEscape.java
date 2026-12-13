package com.dshremote.app;

import java.util.Locale;

/**
 * The single JSON string escaper shared by {@link DictationStatus} (status
 * wire format) and {@link NotificationActionReceiver} (respond body).
 * Byte-identical to both former private copies: quotes, backslash and the
 * named control escapes, other C0 controls as \\u00XX.
 */
final class JsonEscape {
  private JsonEscape() {}

  /** Escaped string content, without surrounding quotes. Null becomes "". */
  static String escape(String value) {
    String text = value == null ? "" : value;
    StringBuilder out = new StringBuilder(text.length() + 8);
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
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

  /** The escaped content wrapped in double quotes. */
  static String quote(String value) {
    return '"' + escape(value) + '"';
  }
}
