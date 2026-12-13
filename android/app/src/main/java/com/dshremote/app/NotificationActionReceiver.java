package com.dshremote.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONObject;

/**
 * Resolves an approval straight from the notification shade (Allow/Deny),
 * without opening the app. Works with the process dead: the PendingIntent
 * wakes the app, the stored connection in {@code dsh_remote_bg} is checked
 * against the identity the notification was posted for, and the same
 * {@code POST /api/respond} the WebUI sends is replayed in a background
 * thread. A definitive gateway answer ({@code accepted} true or false) clears
 * the notification through the synthetic resolved frame — the existing
 * tombstone path in {@link PendingNotifications}. An unauthorized (401)
 * answer opens the app like an identity mismatch so the user can
 * re-authenticate there, with no tombstone. A network failure with no
 * definitive answer leaves the notification in place with no tombstone, so
 * it can be retried or tapped to open the app.
 */
public final class NotificationActionReceiver extends BroadcastReceiver {
  static final String ACTION_ALLOW = "com.dshremote.app.APPROVAL_ALLOW";
  static final String ACTION_DENY = "com.dshremote.app.APPROVAL_DENY";
  private static final String BG_PREFS = "dsh_remote_bg";

  /**
   * Tags with an unfinished respond POST. A second tap on the same
   * notification action while its POST is in flight is ignored (double-tap
   * guard); the tag is released when the attempt completes, any result.
   */
  private static final Set<String> IN_PROGRESS =
      Collections.synchronizedSet(new HashSet<String>());

  /** Classification of one /api/respond attempt. */
  enum RespondOutcome {
    /** Gateway answered definitively (accepted true or false): clear + tombstone. */
    DEFINITIVE,
    /** HTTP 401: expired credential — open the app, never tombstone here. */
    UNAUTHORIZED,
    /** No definitive answer (network failure, junk): keep the notification. */
    UNKNOWN
  }

  @Override
  public void onReceive(Context context, Intent intent) {
    if (context == null || intent == null) return;
    String outcome = outcomeForAction(intent.getAction());
    if (outcome == null) return;
    final Context app = context.getApplicationContext() != null ? context.getApplicationContext() : context;
    final String pendingBase = extra(intent, "pending_base");
    final String pendingIdentity = extra(intent, "pending_identity");
    final String approvalId = extra(intent, "approval_id");
    final String sessionId = extra(intent, "pending_session");
    String rpcId = extra(intent, "pending_rpc_id");
    if (approvalId.isEmpty() || pendingIdentity.isEmpty()) return;
    if (rpcId.isEmpty()) {
      // Notifications posted before the action extras existed (or written by
      // an older build) fall back to the rpcId kept in prefs at post time.
      rpcId = app.getSharedPreferences(PendingNotifications.PREFS, Context.MODE_PRIVATE)
          .getString("rpc:" + pendingIdentity + ":a:" + approvalId, "");
    }
    final String rpc = rpcId;
    final String tag = actionTag(pendingIdentity, approvalId);
    if (!tryBeginAction(tag)) return; // double tap while its POST is in flight
    final PendingResult pending = goAsync();
    try {
      new Thread(() -> {
        try {
          resolve(app, pendingBase, pendingIdentity, rpc, approvalId, sessionId, outcome);
        } finally {
          endAction(tag);
          pending.finish();
        }
      }, "DSH-notification-action").start();
    } catch (RuntimeException error) {
      endAction(tag);
      pending.finish();
    }
  }

  private static void resolve(Context context, String pendingBase, String pendingIdentity,
      String rpcId, String approvalId, String sessionId, String outcome) {
    String base = "", token = "", clientId = "";
    synchronized (PendingNotifications.class) {
      SharedPreferences bg = context.getSharedPreferences(BG_PREFS, Context.MODE_PRIVATE);
      base = bg.getString("base", "");
      token = bg.getString("token", "");
      clientId = bg.getString("client_id", "");
    }
    if (!identityMatches(base, token, pendingIdentity) || rpcId.isEmpty()) {
      // Missing/expired/switched connection: never resolve against a stale
      // identity. Degrade to opening the app like a body tap does, and leave
      // the request pending there.
      openApp(context, pendingBase.isEmpty() ? base : pendingBase, pendingIdentity, sessionId, approvalId);
      return;
    }
    RespondOutcome result = postRespond(context, base, token, clientId, rpcId, sessionId, approvalId, outcome);
    if (shouldOpenAppOnOutcome(result)) {
      // 401: the credential needs the user in the app. Open it exactly like
      // the identity-mismatch branch above; do NOT tombstone — the user
      // decides on the pending request once inside.
      openApp(context, pendingBase.isEmpty() ? base : pendingBase, pendingIdentity, sessionId, approvalId);
      return;
    }
    if (shouldClearForOutcome(result)) clearNotification(context, base, token, sessionId, approvalId);
    // Otherwise the delivery is unknown (network failure): keep the
    // notification, no tombstone, no forced app open.
  }

  /** POST /api/respond exactly like the WebUI respond(): bearer token, client headers, client-response body. Classifies the attempt as definitive / unauthorized / unknown. */
  private static RespondOutcome postRespond(Context context, String base, String token, String clientId,
      String rpcId, String sessionId, String approvalId, String outcome) {
    HttpURLConnection conn = null;
    try {
      String url = base.replaceAll("/+$", "") + "/api/respond";
      conn = E2eeBridge.open(context, url);
      conn.setRequestMethod("POST");
      conn.setInstanceFollowRedirects(false);
      conn.setDoOutput(true);
      conn.setConnectTimeout(10000);
      conn.setReadTimeout(15000);
      conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
      conn.setRequestProperty("Authorization", "Bearer " + token);
      conn.setRequestProperty("X-Dsh-Remote-Client", "app");
      if (clientId != null && !clientId.isEmpty()) conn.setRequestProperty("X-Dsh-Remote-Client-Id", clientId);
      byte[] body = buildRespondBody(rpcId, sessionId, approvalId, outcome).getBytes(StandardCharsets.UTF_8);
      conn.setFixedLengthStreamingMode(body.length);
      OutputStream out = conn.getOutputStream();
      out.write(body);
      out.close();
      int code = conn.getResponseCode();
      if (code == 401) return RespondOutcome.UNAUTHORIZED;
      InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
      String text = in == null ? "" : readAll(in);
      return outcomeForHttp(code, text);
    } catch (Exception e) {
      return RespondOutcome.UNKNOWN;
    } finally {
      if (conn != null) { E2eeBridge.release(conn); conn.disconnect(); }
    }
  }

  private static void clearNotification(Context context, String base, String token, String sessionId, String approvalId) {
    try {
      JSONObject payload = new JSONObject()
          .put("type", "approval/resolved")
          .put("approvalId", approvalId)
          .put("sessionId", sessionId);
      JSONObject frame = new JSONObject().put("payload", payload);
      synchronized (PendingNotifications.class) {
        PendingNotifications.handle(context, base, token, frame, true);
      }
    } catch (Exception ignored) {}
  }

  private static void openApp(Context context, String base, String pendingIdentity, String sessionId, String approvalId) {
    try {
      String tag = pendingIdentity + ":a:" + approvalId;
      Intent open = new Intent(context, MainActivity.class).setAction(PendingNotifications.ACTION_OPEN)
          .setData(Uri.parse("dshremote://attention/" + PendingNotifications.identity(tag, "")))
          .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
          .putExtra("pending_base", base == null ? "" : base)
          .putExtra("pending_identity", pendingIdentity)
          .putExtra("pending_session", sessionId == null ? "" : sessionId);
      context.startActivity(open);
    } catch (Exception ignored) {}
  }

  private static String extra(Intent intent, String key) {
    String value = intent.getStringExtra(key);
    return value == null ? "" : value;
  }

  private static String readAll(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buffer = new byte[8192];
    int read;
    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
    return out.toString("UTF-8");
  }

  static String outcomeForAction(String action) {
    if (ACTION_ALLOW.equals(action)) return "allowed-once";
    if (ACTION_DENY.equals(action)) return "rejected";
    return null;
  }

  /** Same identity check as BackgroundBridge.matchesPendingNavigation. */
  static boolean identityMatches(String base, String token, String pendingIdentity) {
    if (base == null || base.isEmpty() || token == null || token.isEmpty()
        || pendingIdentity == null || pendingIdentity.isEmpty()) return false;
    return PendingNotifications.identity(base, token).equals(pendingIdentity);
  }

  /** The exact client-response body the WebUI sends to POST /api/respond for an approval. */
  static String buildRespondBody(String rpcId, String sessionId, String approvalId, String outcome) {
    return "{\"type\":\"client-response\",\"rpcId\":" + jsonQuote(rpcId)
        + ",\"result\":{\"ok\":true,\"value\":{\"sessionId\":" + jsonQuote(sessionId)
        + ",\"approvalId\":" + jsonQuote(approvalId)
        + ",\"outcome\":" + jsonQuote(outcome) + "}}}";
  }

  private static String jsonQuote(String value) {
    StringBuilder out = new StringBuilder("\"");
    String text = value == null ? "" : value;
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
          if (c < 0x20) out.append(String.format(java.util.Locale.ROOT, "\\u%04x", (int) c));
          else out.append(c);
      }
    }
    return out.append('"').toString();
  }

  /**
   * Reads the boolean {@code accepted} flag of a flat gateway respond body.
   * Returns null when the body carries no definitive boolean answer.
   */
  static Boolean parseAccepted(String body) {
    if (body == null || body.isEmpty()) return null;
    int i = 0;
    while (i < body.length()) {
      if (body.charAt(i) != '"') { i++; continue; }
      StringBuilder key = new StringBuilder();
      i++;
      boolean closed = false;
      while (i < body.length()) {
        char c = body.charAt(i++);
        if (c == '\\' && i < body.length()) { key.append(body.charAt(i++)); continue; }
        if (c == '"') { closed = true; break; }
        key.append(c);
      }
      if (!closed) return null;
      int j = i;
      while (j < body.length() && Character.isWhitespace(body.charAt(j))) j++;
      if (j >= body.length() || body.charAt(j) != ':') { i = j; continue; }
      if (!"accepted".contentEquals(key)) { i = j + 1; continue; }
      int k = j + 1;
      while (k < body.length() && Character.isWhitespace(body.charAt(k))) k++;
      if (body.startsWith("true", k)) return Boolean.TRUE;
      if (body.startsWith("false", k)) return Boolean.FALSE;
      return null;
    }
    return null;
  }

  /** accepted true or false both mean the host answered: clear the notification (tombstone). No definitive answer: keep it. */
  static boolean shouldClearNotification(Boolean accepted) {
    return accepted != null;
  }

  /** Pure HTTP-outcome classification: 401 wins over any body; otherwise a parsed accepted flag is definitive. */
  static RespondOutcome outcomeForHttp(int code, String body) {
    if (code == 401) return RespondOutcome.UNAUTHORIZED;
    return shouldClearNotification(parseAccepted(body))
        ? RespondOutcome.DEFINITIVE : RespondOutcome.UNKNOWN;
  }

  /** 401 opens the app (re-authentication is the user's call there); every other outcome stays in the shade. */
  static boolean shouldOpenAppOnOutcome(RespondOutcome outcome) {
    return outcome == RespondOutcome.UNAUTHORIZED;
  }

  /** Only a definitive gateway answer clears/tombstones the notification. */
  static boolean shouldClearForOutcome(RespondOutcome outcome) {
    return outcome == RespondOutcome.DEFINITIVE;
  }

  /** Notification tag for one approval under one identity (same composition openApp uses for its deep link). */
  static String actionTag(String pendingIdentity, String approvalId) {
    return pendingIdentity + ":a:" + approvalId;
  }

  /** Claims a tag for the double-tap guard; false when the same tag is already in flight. */
  static synchronized boolean tryBeginAction(String tag) {
    if (tag == null || tag.isEmpty()) return false;
    return IN_PROGRESS.add(tag);
  }

  /** Releases a tag claimed by tryBeginAction (called on every completion path). */
  static synchronized void endAction(String tag) {
    if (tag == null) return;
    IN_PROGRESS.remove(tag);
  }
}
