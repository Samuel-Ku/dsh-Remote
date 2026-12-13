package com.dshremote.app;

/**
 * Pure lock-gating decisions for the biometric app lock (no Android APIs, so
 * the rules are unit-testable on the host JVM).
 *
 * Spec contract: cold start always locks when enabled; warm return re-locks
 * once the configured background timeout (immediate / 1 min / 5 min) has
 * elapsed; framework BiometricPrompt on API 28+, device-credential
 * confirmation below that or when no biometric is enrolled.
 */
public final class AppLockPolicy {

    public static final long TIMEOUT_IMMEDIATE_MS = 0L;
    public static final long TIMEOUT_1_MIN_MS = 60000L;
    public static final long TIMEOUT_5_MIN_MS = 300000L;

    public enum AuthPath {
        /** Framework BiometricPrompt (API 28+). */
        BIOMETRIC_PROMPT,
        /** KeyguardManager device-credential confirmation. */
        KEYGUARD_CREDENTIAL,
        /** No authenticator currently usable; caller must not trap the user. */
        NONE
    }

    private AppLockPolicy() {}

    /** Only the spec values are valid; anything else means "immediately". */
    public static long normalizeTimeoutMs(long timeoutMs) {
        if (timeoutMs == TIMEOUT_1_MIN_MS || timeoutMs == TIMEOUT_5_MIN_MS) return timeoutMs;
        return TIMEOUT_IMMEDIATE_MS;
    }

    public static boolean isTimeoutElapsed(long backgroundedAtMs, long nowMs, long timeoutMs) {
        return nowMs - backgroundedAtMs >= normalizeTimeoutMs(timeoutMs);
    }

    public static boolean shouldLockOnColdStart(boolean enabled) {
        return enabled;
    }

    /**
     * Warm-return decision. {@code backgroundedAtMs <= 0} means the activity
     * was not backgrounded through onPause (cold start, lockNow, or a grace
     * restore already cleared it).
     */
    public static boolean shouldLockOnResume(boolean enabled, boolean authenticated,
            long backgroundedAtMs, long nowMs, long timeoutMs) {
        if (!enabled) return false;
        if (!authenticated) return true;
        if (backgroundedAtMs <= 0L) return false;
        return isTimeoutElapsed(backgroundedAtMs, nowMs, timeoutMs);
    }

    public static AuthPath selectAuthPath(int sdkInt, boolean biometricAvailable, boolean hasDeviceCredential) {
        if (sdkInt >= 28 && biometricAvailable) return AuthPath.BIOMETRIC_PROMPT;
        if (hasDeviceCredential) return AuthPath.KEYGUARD_CREDENTIAL;
        return AuthPath.NONE;
    }

    /** API 30+ configures authenticators via setAllowedAuthenticators; 28-29 use setDeviceCredentialAllowed. */
    public static boolean useAllowedAuthenticators(int sdkInt) {
        return sdkInt >= 30;
    }
}
