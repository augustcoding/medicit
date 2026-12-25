package com.medicit.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Stores the user's Gemini API key encrypted with an AES-256-GCM key that is
 * generated inside Android Keystore and never leaves it. The key is entered in
 * a native dialog and is never exposed to the WebView's JavaScript.
 */
final class SecureKeyStore {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "medicit_gemini_api_key_v1";
    private static final String PREFS_NAME = "medicit_secure";
    private static final String PREF_KEY = "gemini_api_key";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int MAX_IV_LENGTH = 32;

    private final SharedPreferences prefs;

    SecureKeyStore(Context context) {
        this.prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    synchronized boolean hasKey() {
        return !loadKey().isEmpty();
    }

    /** Decrypt and return the saved key, or an empty string if none/invalid. */
    synchronized String loadKey() {
        String stored = prefs.getString(PREF_KEY, null);
        if (stored == null || stored.isEmpty()) return "";
        try {
            byte[] blob = Base64.decode(stored, Base64.NO_WRAP);
            if (blob.length < 3) throw new IllegalArgumentException("Stored key is truncated");
            int ivLength = blob[0] & 0xFF;
            if (ivLength < 12 || ivLength > MAX_IV_LENGTH || blob.length <= 1 + ivLength) {
                throw new IllegalArgumentException("Stored key has an invalid header");
            }
            byte[] iv = new byte[ivLength];
            System.arraycopy(blob, 1, iv, 0, ivLength);
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plain = cipher.doFinal(blob, 1 + ivLength, blob.length - 1 - ivLength);
            return new String(plain, StandardCharsets.UTF_8);
        } catch (Exception error) {
            // Keystore entries can be invalidated after a lock-screen change or restore.
            // Treat an unreadable blob as missing rather than crashing the app.
            prefs.edit().remove(PREF_KEY).commit();
            return "";
        }
    }

    /** Encrypt and persist a key. Returns false if it could not be saved. */
    synchronized boolean saveKey(String key) {
        if (key == null || key.isEmpty()) return false;
        try {
            SecretKey secretKey = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey);
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length < 12 || iv.length > MAX_IV_LENGTH) {
                throw new IllegalStateException("Unexpected IV length");
            }
            byte[] ciphertext = cipher.doFinal(key.getBytes(StandardCharsets.UTF_8));
            byte[] blob = new byte[1 + iv.length + ciphertext.length];
            blob[0] = (byte) iv.length;
            System.arraycopy(iv, 0, blob, 1, iv.length);
            System.arraycopy(ciphertext, 0, blob, 1 + iv.length, ciphertext.length);
            return prefs.edit()
                    .putString(PREF_KEY, Base64.encodeToString(blob, Base64.NO_WRAP))
                    .commit();
        } catch (Exception error) {
            return false;
        }
    }

    synchronized void clearKey() {
        prefs.edit().remove(PREF_KEY).commit();
        try {
            KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
            keyStore.load(null);
            if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
            // The encrypted blob is already gone; a leftover Keystore entry is harmless.
        }
    }

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
            keyStore.deleteEntry(KEY_ALIAS);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }
}
