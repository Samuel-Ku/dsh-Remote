package com.dshremote.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import com.dshremote.app.AppLockPolicy.AuthPath;

import org.junit.Test;

/**
 * Lock gating decisions (spec: cold start always locks when enabled; re-lock
 * after immediate / 1 min / 5 min in background; framework biometric on
 * API 28+, device-credential fallback below that or without enrolled
 * biometrics). Expected values are the spec literals, not recomputed
 * through the code under test.
 */
public class AppLockPolicyTest {

    // ---- timeout normalization: only immediate / 1 min / 5 min are valid ----

    @Test
    public void normalizeTimeoutKeepsSpecValues() {
        assertEquals(0L, AppLockPolicy.normalizeTimeoutMs(0L));
        assertEquals(60000L, AppLockPolicy.normalizeTimeoutMs(60000L));
        assertEquals(300000L, AppLockPolicy.normalizeTimeoutMs(300000L));
    }

    @Test
    public void normalizeTimeoutFallsBackToImmediateForUnknownValues() {
        assertEquals(0L, AppLockPolicy.normalizeTimeoutMs(12345L));
        assertEquals(0L, AppLockPolicy.normalizeTimeoutMs(-5L));
        assertEquals(0L, AppLockPolicy.normalizeTimeoutMs(1000L));
    }

    // ---- background elapsed vs timeout ----

    @Test
    public void timeoutElapsedAtAndBeyondBoundary() {
        assertTrue(AppLockPolicy.isTimeoutElapsed(1000L, 61000L, 60000L));
        assertTrue(AppLockPolicy.isTimeoutElapsed(1000L, 301000L, 60000L));
        assertFalse(AppLockPolicy.isTimeoutElapsed(1000L, 60999L, 60000L));
        assertFalse(AppLockPolicy.isTimeoutElapsed(1000L, 31000L, 60000L));
    }

    @Test
    public void immediateTimeoutIsElapsedEvenAtZeroElapsed() {
        assertTrue(AppLockPolicy.isTimeoutElapsed(5000L, 5000L, 0L));
        assertTrue(AppLockPolicy.isTimeoutElapsed(5000L, 5001L, 0L));
    }

    // ---- cold start ----

    @Test
    public void coldStartLocksOnlyWhenEnabled() {
        assertTrue(AppLockPolicy.shouldLockOnColdStart(true));
        assertFalse(AppLockPolicy.shouldLockOnColdStart(false));
    }

    // ---- resume (warm return) ----

    @Test
    public void resumeNeverLocksWhenDisabled() {
        assertFalse(AppLockPolicy.shouldLockOnResume(false, false, 0L, 999999L, 0L));
        assertFalse(AppLockPolicy.shouldLockOnResume(false, true, 1000L, 999999L, 0L));
    }

    @Test
    public void resumeLocksWhenUnauthenticatedRegardlessOfGrace() {
        // backgroundedAt = 0 means "not a grace return" (cold / lockNow).
        assertTrue(AppLockPolicy.shouldLockOnResume(true, false, 0L, 1000L, 300000L));
        // Never authenticated in this foreground session (or lockNow cleared
        // the flag): locks even inside the measured grace window.
        assertTrue(AppLockPolicy.shouldLockOnResume(true, false, 1000L, 2000L, 300000L));
    }

    @Test
    public void pauseExpiresAuthenticationOnlyForImmediateTimeout() {
        // onPause preserves session authentication for grace timeouts; only
        // the immediate timeout expires it at backgrounding time.
        assertTrue(AppLockPolicy.shouldExpireAuthenticationOnPause(0L));
        assertFalse(AppLockPolicy.shouldExpireAuthenticationOnPause(60000L));
        assertFalse(AppLockPolicy.shouldExpireAuthenticationOnPause(300000L));
        // Unknown values normalize to immediate, so they expire too.
        assertTrue(AppLockPolicy.shouldExpireAuthenticationOnPause(12345L));
    }

    @Test
    public void resumeJustBeforeTimeoutStaysUnlockedAtBoundary() {
        // Authenticated session preserved across pause: 1 ms before the
        // 1 min boundary stays unlocked, at the boundary it locks.
        assertFalse(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 60999L, 60000L));
        assertTrue(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 61000L, 60000L));
        assertFalse(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 300999L, 300000L));
        assertTrue(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 301000L, 300000L));
    }

    @Test
    public void resumeWithinGraceStaysUnlocked() {
        // Authenticated, went to background 30 s ago, 1 min timeout.
        assertFalse(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 31000L, 60000L));
        // Authenticated and never backgrounded (foreground churn).
        assertFalse(AppLockPolicy.shouldLockOnResume(true, true, 0L, 31000L, 60000L));
    }

    @Test
    public void resumeAtOrPastTimeoutLocks() {
        assertTrue(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 61000L, 60000L));
        assertTrue(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 301000L, 300000L));
        // Immediate timeout: any backgrounding re-locks.
        assertTrue(AppLockPolicy.shouldLockOnResume(true, true, 1000L, 1001L, 0L));
    }

    // ---- auth path selection ----

    @Test
    public void biometricPromptOnApi28PlusWhenBiometricAvailable() {
        assertEquals(AuthPath.BIOMETRIC_PROMPT, AppLockPolicy.selectAuthPath(28, true, false));
        assertEquals(AuthPath.BIOMETRIC_PROMPT, AppLockPolicy.selectAuthPath(30, true, true));
        assertEquals(AuthPath.BIOMETRIC_PROMPT, AppLockPolicy.selectAuthPath(36, true, false));
    }

    @Test
    public void keyguardFallbackBelowApi28OrWithoutBiometrics() {
        assertEquals(AuthPath.KEYGUARD_CREDENTIAL, AppLockPolicy.selectAuthPath(24, false, true));
        assertEquals(AuthPath.KEYGUARD_CREDENTIAL, AppLockPolicy.selectAuthPath(27, true, true));
        assertEquals(AuthPath.KEYGUARD_CREDENTIAL, AppLockPolicy.selectAuthPath(29, false, true));
        assertEquals(AuthPath.KEYGUARD_CREDENTIAL, AppLockPolicy.selectAuthPath(36, false, true));
    }

    @Test
    public void noPathWhenNoAuthenticatorAvailable() {
        assertEquals(AuthPath.NONE, AppLockPolicy.selectAuthPath(24, false, false));
        assertEquals(AuthPath.NONE, AppLockPolicy.selectAuthPath(28, false, false));
        assertEquals(AuthPath.NONE, AppLockPolicy.selectAuthPath(36, false, false));
        // Below API 28 a "biometric available" flag must not invent a prompt.
        assertEquals(AuthPath.NONE, AppLockPolicy.selectAuthPath(26, true, false));
    }

    @Test
    public void authenticatorsApiOnlyFromApi30() {
        assertFalse(AppLockPolicy.useAllowedAuthenticators(24));
        assertFalse(AppLockPolicy.useAllowedAuthenticators(28));
        assertFalse(AppLockPolicy.useAllowedAuthenticators(29));
        assertTrue(AppLockPolicy.useAllowedAuthenticators(30));
        assertTrue(AppLockPolicy.useAllowedAuthenticators(36));
    }
}
