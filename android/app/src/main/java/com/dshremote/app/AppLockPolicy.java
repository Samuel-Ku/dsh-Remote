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
        /**
         * No authenticator currently usable. Caller stays blocked
         * (fail-closed) and retries: the authenticator can be restored
         * outside the app, and a later prompt attempt then succeeds.
         */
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
     * Whether backgrounding (onPause) expires the session authentication
     * right away. Only the immediate timeout does: for grace timeouts the
     * authenticated flag survives the pause as the "authenticated in this
     * foreground session" marker, and {@link #shouldLockOnResume} decides
     * from the elapsed background time alone.
     */
    public static boolean shouldExpireAuthenticationOnPause(long timeoutMs) {
        return normalizeTimeoutMs(timeoutMs) == TIMEOUT_IMMEDIATE_MS;
    }

    /**
     * Warm-return decision. {@code authenticated} is the foreground-session
     * marker: it is cleared on cold start, by lockNow, by a timeout lock,
     * and by an immediate-timeout pause — never by a grace-timeout pause.
     * So: never authenticated in this session locks regardless of any
     * measured window; an authenticated session locks only once the
     * configured timeout has elapsed since {@code backgroundedAtMs}.
     * {@code backgroundedAtMs <= 0} means the activity was not backgrounded
     * through onPause (cold start, lockNow, or a grace restore already
     * cleared it).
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
