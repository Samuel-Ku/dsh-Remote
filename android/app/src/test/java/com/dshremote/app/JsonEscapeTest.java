package com.dshremote.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/**
 * The shared escaper behind DictationStatus and NotificationActionReceiver:
 * expectations are the literal wire bytes both callers always produced.
 */
public class JsonEscapeTest {

    @Test
    public void escapeMatchesFormerDictationStatusBytes() {
        assertEquals("say \\\"hi\\\"\\\\\\n\\ttab", JsonEscape.escape("say \"hi\"\\\n\ttab"));
        assertEquals("a\\u0001b", JsonEscape.escape("a\u0001b"));
        assertEquals("", JsonEscape.escape(""));
        assertEquals("", JsonEscape.escape(null));
    }

    @Test
    public void quoteWrapsEscapedContentIncludingNull() {
        assertEquals("\"r\\\"1\"", JsonEscape.quote("r\"1"));
        assertEquals("\"\"", JsonEscape.quote(null));
        assertEquals("\"a\\n3\"", JsonEscape.quote("a\n3"));
    }
}
