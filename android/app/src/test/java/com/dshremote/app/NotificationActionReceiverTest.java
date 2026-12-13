package com.dshremote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/**
 * Pure seams of {@link NotificationActionReceiver}: notification-action extras
 * mapped to the exact /api/respond body the WebUI sends, the stored-identity
 * guard, and the definitive-response decision (clear vs keep the notification).
 * Expected bodies are written out literally from the gateway contract, not
 * recomputed the way the implementation builds them.
 */
public class NotificationActionReceiverTest {

    @Test
    public void allowBody_matchesGatewayRespondShape() {
        String body = NotificationActionReceiver.buildRespondBody(
                "rpc-1", "sess-1", "appr-1",
                NotificationActionReceiver.outcomeForAction(NotificationActionReceiver.ACTION_ALLOW));
        assertEquals("{\"type\":\"client-response\",\"rpcId\":\"rpc-1\","
                + "\"result\":{\"ok\":true,\"value\":{\"sessionId\":\"sess-1\","
                + "\"approvalId\":\"appr-1\",\"outcome\":\"allowed-once\"}}}",
                body);
    }

    @Test
    public void denyBody_matchesGatewayRespondShape() {
        String body = NotificationActionReceiver.buildRespondBody(
                "rpc-2", "sess-2", "appr-2",
                NotificationActionReceiver.outcomeForAction(NotificationActionReceiver.ACTION_DENY));
        assertEquals("{\"type\":\"client-response\",\"rpcId\":\"rpc-2\","
                + "\"result\":{\"ok\":true,\"value\":{\"sessionId\":\"sess-2\","
                + "\"approvalId\":\"appr-2\",\"outcome\":\"rejected\"}}}",
                body);
    }

    @Test
    public void body_escapesQuotesBackslashesAndControls() {
        String body = NotificationActionReceiver.buildRespondBody(
                "r\"1", "s\\2", "a\n3", "rejected");
        assertEquals("{\"type\":\"client-response\",\"rpcId\":\"r\\\"1\","
                + "\"result\":{\"ok\":true,\"value\":{\"sessionId\":\"s\\\\2\","
                + "\"approvalId\":\"a\\n3\",\"outcome\":\"rejected\"}}}",
                body);
    }

    @Test
    public void outcomeForAction_mapsOnlyKnownActions() {
        assertEquals("allowed-once",
                NotificationActionReceiver.outcomeForAction(NotificationActionReceiver.ACTION_ALLOW));
        assertEquals("rejected",
                NotificationActionReceiver.outcomeForAction(NotificationActionReceiver.ACTION_DENY));
        assertNull(NotificationActionReceiver.outcomeForAction("com.dshremote.app.OPEN_PENDING"));
        assertNull(NotificationActionReceiver.outcomeForAction(null));
        assertNull(NotificationActionReceiver.outcomeForAction(""));
    }

    @Test
    public void identityMatches_acceptsOnlyTheStoredPair() {
        String pending = PendingNotifications.identity("http://host", "token");
        assertTrue(NotificationActionReceiver.identityMatches("http://host/", "token", pending));
        assertFalse(NotificationActionReceiver.identityMatches("http://host", "other-token", pending));
        assertFalse(NotificationActionReceiver.identityMatches("http://other", "token", pending));
        assertFalse(NotificationActionReceiver.identityMatches("", "token", pending));
        assertFalse(NotificationActionReceiver.identityMatches("http://host", "", pending));
        assertFalse(NotificationActionReceiver.identityMatches("http://host", "token", null));
        assertFalse(NotificationActionReceiver.identityMatches("http://host", "token", ""));
    }

    @Test
    public void parseAccepted_readsOnlyBooleanAccepted() {
        assertEquals(Boolean.TRUE, NotificationActionReceiver.parseAccepted("{\"accepted\":true}"));
        assertEquals(Boolean.FALSE, NotificationActionReceiver.parseAccepted("{\"accepted\":false}"));
        assertEquals(Boolean.FALSE,
                NotificationActionReceiver.parseAccepted("{ \"accepted\" : false, \"error\": \"stale\" }"));
        assertNull(NotificationActionReceiver.parseAccepted("{}"));
        assertNull(NotificationActionReceiver.parseAccepted("{\"accepted\":\"true\"}"));
        assertNull(NotificationActionReceiver.parseAccepted("not json"));
        assertNull(NotificationActionReceiver.parseAccepted(null));
        assertNull(NotificationActionReceiver.parseAccepted(""));
    }

    @Test
    public void shouldClearNotificationOnDefinitiveResponseOnly() {
        // accepted true or false both mean the host answered: clear + tombstone.
        assertTrue(NotificationActionReceiver.shouldClearNotification(Boolean.TRUE));
        assertTrue(NotificationActionReceiver.shouldClearNotification(Boolean.FALSE));
        // No definitive answer (network failure / unauthorized / junk): keep.
        assertFalse(NotificationActionReceiver.shouldClearNotification(null));
    }
}
