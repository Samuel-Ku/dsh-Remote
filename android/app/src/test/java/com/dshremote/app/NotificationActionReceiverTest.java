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
    public void unauthorizedOpensAppWithoutTombstone() {
        // HTTP 401 (expired credential): open the app like the
        // identity-mismatch branch so the user re-authenticates there;
        // never tombstone/clear from the receiver on a 401.
        assertEquals(NotificationActionReceiver.RespondOutcome.UNAUTHORIZED,
                NotificationActionReceiver.outcomeForHttp(401, ""));
        assertEquals(NotificationActionReceiver.RespondOutcome.UNAUTHORIZED,
                NotificationActionReceiver.outcomeForHttp(401, "{\"accepted\":false}"));
        assertTrue(NotificationActionReceiver.shouldOpenAppOnOutcome(
                NotificationActionReceiver.RespondOutcome.UNAUTHORIZED));
        assertFalse(NotificationActionReceiver.shouldClearForOutcome(
                NotificationActionReceiver.RespondOutcome.UNAUTHORIZED));
    }

    @Test
    public void definitiveAndUnknownOutcomesStayDistinctFrom401() {
        // A definitive gateway answer (accepted true or false) clears.
        assertEquals(NotificationActionReceiver.RespondOutcome.DEFINITIVE,
                NotificationActionReceiver.outcomeForHttp(200, "{\"accepted\":true}"));
        assertEquals(NotificationActionReceiver.RespondOutcome.DEFINITIVE,
                NotificationActionReceiver.outcomeForHttp(200, "{\"accepted\":false}"));
        assertTrue(NotificationActionReceiver.shouldClearForOutcome(
                NotificationActionReceiver.RespondOutcome.DEFINITIVE));
        assertFalse(NotificationActionReceiver.shouldOpenAppOnOutcome(
                NotificationActionReceiver.RespondOutcome.DEFINITIVE));
        // No definitive answer (network failure, junk, other HTTP errors):
        // keep the notification, do not open the app, no tombstone.
        assertEquals(NotificationActionReceiver.RespondOutcome.UNKNOWN,
                NotificationActionReceiver.outcomeForHttp(200, "{}"));
        assertEquals(NotificationActionReceiver.RespondOutcome.UNKNOWN,
                NotificationActionReceiver.outcomeForHttp(500, "boom"));
        assertFalse(NotificationActionReceiver.shouldClearForOutcome(
                NotificationActionReceiver.RespondOutcome.UNKNOWN));
        assertFalse(NotificationActionReceiver.shouldOpenAppOnOutcome(
                NotificationActionReceiver.RespondOutcome.UNKNOWN));
    }

    @Test
    public void doubleTapGuardBlocksSameTagUntilCompletion() {
        String tag = NotificationActionReceiver.actionTag("identity-1", "appr-1");
        assertEquals("identity-1:a:appr-1", tag);
        // First tap begins; a repeat tap on the same tag while the POST is
        // in flight is ignored; a different approval is independent.
        assertTrue(NotificationActionReceiver.tryBeginAction(tag));
        try {
            assertFalse(NotificationActionReceiver.tryBeginAction(tag));
            assertTrue(NotificationActionReceiver.tryBeginAction(
                    NotificationActionReceiver.actionTag("identity-1", "appr-2")));
        } finally {
            NotificationActionReceiver.endAction(
                    NotificationActionReceiver.actionTag("identity-1", "appr-2"));
            NotificationActionReceiver.endAction(tag);
        }
        // Guard cleared on completion (any result): the tag can begin again.
        assertTrue(NotificationActionReceiver.tryBeginAction(tag));
        NotificationActionReceiver.endAction(tag);
        assertFalse(NotificationActionReceiver.tryBeginAction(""));
        assertFalse(NotificationActionReceiver.tryBeginAction(null));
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
