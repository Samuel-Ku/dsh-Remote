package com.dshremote.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.fingerprint.FingerprintManager;
import android.os.Build;

import org.json.JSONObject;

/**
 * Android side of the app-lock setting: SharedPreferences storage and
 * authenticator availability. Stores only booleans/numbers — never secrets.
 * Gating decisions live in {@link AppLockPolicy}; prompt UI lives in
 * MainActivity.
 */
public final class AppLock {

    public static final String PREFS = "dsh_remote_lock";
    private static final String KEY_ENABLED = "lock_enabled";
    private static final String KEY_TIMEOUT_MS = "lock_timeout_ms";

    private AppLock() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static boolean isEnabled(Context context) {
        try {
            return prefs(context).getBoolean(KEY_ENABLED, false);
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static long timeoutMs(Context context) {
        try {
            return AppLockPolicy.normalizeTimeoutMs(prefs(context).getLong(KEY_TIMEOUT_MS, 0L));
        } catch (Throwable ignored) {
            return 0L;
        }
    }

    /**
     * Persists {enabled, timeoutMs}. Enabling is refused (returns false,
     * nothing written) when neither a biometric nor a device credential is
     * available, so the user can never lock themselves out of the app.
     */
    public static boolean saveConfig(Context context, boolean enabled, long timeoutMs, boolean hasTimeout) {
        if (enabled && !biometricAvailable(context) && !hasDeviceCredential(context)) return false;
        synchronized (AppLock.class) {
            SharedPreferences.Editor edit = prefs(context).edit().putBoolean(KEY_ENABLED, enabled);
            if (hasTimeout) edit.putLong(KEY_TIMEOUT_MS, AppLockPolicy.normalizeTimeoutMs(timeoutMs));
            edit.apply();
        }
        return true;
    }

    /** Bridge payload: {enabled, timeoutMs, available, hasDeviceCredential}. */
    public static String configJson(Context context) {
        try {
            JSONObject value = new JSONObject();
            value.put("enabled", isEnabled(context));
            value.put("timeoutMs", timeoutMs(context));
            value.put("available", biometricAvailable(context));
            value.put("hasDeviceCredential", hasDeviceCredential(context));
            return value.toString();
        } catch (Throwable ignored) {
            return "{\"enabled\":false,\"timeoutMs\":0,\"available\":false,\"hasDeviceCredential\":false}";
        }
    }

    /**
     * Framework biometric usable right now. API 29+ asks BiometricManager;
     * API 28 has BiometricPrompt but no BiometricManager, so the legacy
     * FingerprintManager enrollment check is used as the availability probe
     * (the prompt itself still comes from the framework BiometricPrompt,
     * with a Keyguard fallback if the prompt reports no enrolled biometrics).
     */
    public static boolean biometricAvailable(Context context) {
        try {
            int sdk = Build.VERSION.SDK_INT;
            if (sdk >= 29) {
                Object manager = context.getSystemService("biometric");
                if (!(manager instanceof android.hardware.biometrics.BiometricManager)) return false;
                android.hardware.biometrics.BiometricManager biometric =
                    (android.hardware.biometrics.BiometricManager) manager;
                int result = sdk >= 30
                    ? biometric.canAuthenticate(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_WEAK)
                    : biometric.canAuthenticate();
                return result == android.hardware.biometrics.BiometricManager.BIOMETRIC_SUCCESS;
            }
            if (sdk == 28) {
                FingerprintManager fingerprint =
                    (FingerprintManager) context.getSystemService(Context.FINGERPRINT_SERVICE);
                return fingerprint != null && fingerprint.isHardwareDetected()
                    && fingerprint.hasEnrolledFingerprints();
            }
            return false;
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** True when a PIN/pattern/password secures the device (KeyguardManager, API 23+). */
    public static boolean hasDeviceCredential(Context context) {
        try {
            KeyguardManager keyguard =
                (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            return keyguard != null && keyguard.isDeviceSecure();
        } catch (Throwable ignored) {
            return false;
        }
    }
}
