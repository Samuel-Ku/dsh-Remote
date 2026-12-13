package com.dshremote.app;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

/**
 * Seam: the pure status/error/locale mapping behind the NativeDictation
 * bridge (exploration.md §A). These values are the exact wire contract the
 * WebUI polls via getDictationStatus(), so expectations are literals taken
 * from that contract, not recomputed the way the implementation builds them.
 */
public class DictationStatusTest {

    // --- status JSON shape: {phase, requestId, text?, final?, error?} ---

    @Test
    public void idleStatusHasOnlyPhaseAndRequestId() {
        assertEquals("{\"phase\":\"idle\",\"requestId\":0}", DictationStatus.idle(0));
        assertEquals("{\"phase\":\"idle\",\"requestId\":7}", DictationStatus.idle(7));
    }

    @Test
    public void listeningStatusWithoutPartialOmitsText() {
        assertEquals("{\"phase\":\"listening\",\"requestId\":3,\"final\":false}",
                DictationStatus.listening(3, null));
    }

    @Test
    public void listeningStatusWithPartialCarriesTextAndFinalFalse() {
        assertEquals("{\"phase\":\"listening\",\"requestId\":3,\"text\":\"hello wor\",\"final\":false}",
                DictationStatus.listening(3, "hello wor"));
    }

    @Test
    public void processingStatusKeepsLastPartial() {
        assertEquals("{\"phase\":\"processing\",\"requestId\":4,\"text\":\"hello world\",\"final\":false}",
                DictationStatus.processing(4, "hello world"));
        assertEquals("{\"phase\":\"processing\",\"requestId\":4,\"final\":false}",
                DictationStatus.processing(4, null));
    }

    @Test
    public void doneStatusCarriesFinalText() {
        assertEquals("{\"phase\":\"done\",\"requestId\":5,\"text\":\"hello world\",\"final\":true}",
                DictationStatus.done(5, "hello world"));
    }

    @Test
    public void errorStatusCarriesTypedCodeAndKeepsPartial() {
        assertEquals("{\"phase\":\"error\",\"requestId\":6,\"text\":\"hel\",\"error\":\"no_match\"}",
                DictationStatus.error(6, "no_match", "hel"));
        assertEquals("{\"phase\":\"error\",\"requestId\":6,\"error\":\"network\"}",
                DictationStatus.error(6, "network", null));
    }

    @Test
    public void statusTextIsJsonEscaped() {
        assertEquals("{\"phase\":\"done\",\"requestId\":1,\"text\":\"say \\\"hi\\\"\\\\\\n\\ttab\",\"final\":true}",
                DictationStatus.done(1, "say \"hi\"\\\n\ttab"));
        assertEquals("{\"phase\":\"done\",\"requestId\":1,\"text\":\"a\\u0001b\",\"final\":true}",
                DictationStatus.done(1, "a\u0001b"));
    }

    // --- recognizer error int -> typed code ---

    @Test
    public void recognizerErrorsMapToTypedCodes() {
        // android.speech.SpeechRecognizer.ERROR_* values (framework constants).
        assertEquals("network_timeout", DictationStatus.errorCode(1));
        assertEquals("network", DictationStatus.errorCode(2));
        assertEquals("audio", DictationStatus.errorCode(3));
        assertEquals("server", DictationStatus.errorCode(4));
        assertEquals("client", DictationStatus.errorCode(5));
        assertEquals("speech_timeout", DictationStatus.errorCode(6));
        assertEquals("no_match", DictationStatus.errorCode(7));
        assertEquals("recognizer_busy", DictationStatus.errorCode(8));
        assertEquals("insufficient_permissions", DictationStatus.errorCode(9));
    }

    @Test
    public void unknownRecognizerErrorsMapToUnknown() {
        assertEquals("unknown", DictationStatus.errorCode(0));
        assertEquals("unknown", DictationStatus.errorCode(-1));
        assertEquals("unknown", DictationStatus.errorCode(99));
    }

    // --- locale resolution: requested tag wins when valid, else device ---

    @Test
    public void validRequestedLocaleIsNormalized() {
        assertEquals("en-US", DictationStatus.resolveLocaleTag("en-US", "zh-CN"));
        assertEquals("en-US", DictationStatus.resolveLocaleTag("EN_us", "zh-CN"));
        assertEquals("zh-Hans-CN", DictationStatus.resolveLocaleTag("zh_hans_cn", "en-US"));
        assertEquals("uk", DictationStatus.resolveLocaleTag("uk", "en-US"));
        assertEquals("pt-BR", DictationStatus.resolveLocaleTag("  pt_BR  ", "en-US"));
    }

    @Test
    public void missingRequestedLocaleFallsBackToDevice() {
        assertEquals("zh-CN", DictationStatus.resolveLocaleTag(null, "zh_CN"));
        assertEquals("zh-CN", DictationStatus.resolveLocaleTag("", "zh-CN"));
        assertEquals("zh-CN", DictationStatus.resolveLocaleTag("   ", "zh-CN"));
    }

    @Test
    public void invalidRequestedLocaleFallsBackToDevice() {
        assertEquals("en-US", DictationStatus.resolveLocaleTag("e", "en-US"));
        assertEquals("en-US", DictationStatus.resolveLocaleTag("en US!", "en-US"));
        assertEquals("en-US", DictationStatus.resolveLocaleTag("123", "en-US"));
        assertEquals("en-US", DictationStatus.resolveLocaleTag("en-\u4e2d\u6587", "en-US"));
    }

    @Test
    public void invalidDeviceLocaleFallsBackToEnUs() {
        assertEquals("en-US", DictationStatus.resolveLocaleTag(null, null));
        assertEquals("en-US", DictationStatus.resolveLocaleTag("", ""));
        assertEquals("en-US", DictationStatus.resolveLocaleTag("???", "???"));
    }

    // --- best-result picking: first non-blank recognition result ---

    @Test
    public void picksFirstNonBlankResultTrimmed() {
        assertEquals("hello world",
                DictationStatus.pickBestResult(Arrays.asList("  hello world  ", "ignored")));
        assertEquals("second",
                DictationStatus.pickBestResult(Arrays.asList("   ", "second", "third")));
        assertEquals("second",
                DictationStatus.pickBestResult(Arrays.asList(null, "second")));
    }

    @Test
    public void noUsableResultPicksNull() {
        assertNull(DictationStatus.pickBestResult(null));
        assertNull(DictationStatus.pickBestResult(Collections.<String>emptyList()));
        assertNull(DictationStatus.pickBestResult(Arrays.asList("  ", null, "")));
    }
}
