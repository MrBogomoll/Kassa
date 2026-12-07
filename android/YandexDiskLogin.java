package com.mrbogomoll.kassaledger;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.yandex.authsdk.YandexAuthLoginOptions;
import com.yandex.authsdk.YandexAuthOptions;
import com.yandex.authsdk.YandexAuthResult;
import com.yandex.authsdk.YandexAuthSdk;
import com.yandex.authsdk.YandexAuthSdkContract;
import com.yandex.authsdk.YandexAuthToken;

import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.concurrent.Executor;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class YandexDiskLogin {
    private static final int LOGIN = 43;
    private static final String ALIAS = "kassa.yandex-disk.v1";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final String RECONNECT = "Войди в Яндекс Диск ещё раз.";
    private final KassaActivity activity;
    private final Executor io;
    private final SharedPreferences preferences;
    private final String clientId;
    private final YandexAuthSdkContract contract;
    private String pending;

    YandexDiskLogin(KassaActivity activity, Executor io) {
        this.activity = activity;
        this.io = io;
        preferences = activity.getSharedPreferences("yandex-disk", Activity.MODE_PRIVATE);
        YandexAuthOptions configured = null;
        // Source-only builds may omit the public registration ID.
        try {
            YandexAuthOptions options = new YandexAuthOptions(activity);
            if (options.getClientId().matches("[0-9a-f]{32}")) configured = options;
        } catch (IllegalStateException ignored) { }
        clientId = configured == null ? "" : configured.getClientId();
        contract = configured == null ? null : YandexAuthSdk.create(configured).getContract();
    }

    boolean busy() { return pending != null; }

    void run(String id, JSONObject request) throws Exception {
        String action = request.getString("action");
        if ("yandexStatus".equals(action)) {
            if (request.optBoolean("resolveAccount") && connected() && !preferences.contains("account")) {
                resolveAccount(id);
            } else {
                activity.send(id, status(), null);
            }
            return;
        }
        if (busy()) throw new IOException("Дождись завершения входа в Яндекс.");
        if ("yandexSignOut".equals(action)) {
            forget();
            activity.send(id, status(), null);
            return;
        }
        if (contract == null) throw new IOException("Яндекс ID не настроен в этой сборке «Кассы».");
        if ("yandexSignIn".equals(action)) {
            Intent intent = contract.createIntent(activity, new YandexAuthLoginOptions());
            activity.startActivityForResult(intent, LOGIN);
            pending = id;
            return;
        }
        if (request.optBoolean("refresh") || !connected()) {
            forget();
            throw new IOException(RECONNECT);
        }
        io.execute(() -> {
            try {
                activity.send(id, new JSONObject().put("accessToken", readToken()), null);
            } catch (Exception error) {
                forget();
                activity.send(id, null, RECONNECT);
            }
        });
    }

    boolean result(int requestCode, int resultCode, Intent data) {
        if (requestCode != LOGIN) return false;
        if (contract == null) return true;
        final String id = pending;
        YandexAuthResult result = contract.parseResult(resultCode, data);
        if (!(result instanceof YandexAuthResult.Success)) {
            pending = null;
            if (id != null) activity.send(id, null, result instanceof YandexAuthResult.Failure ?
                    "Яндекс не подтвердил вход. Проверь интернет и повтори попытку." : "Вход в Яндекс отменён.");
            return true;
        }
        YandexAuthToken token = ((YandexAuthResult.Success) result).getToken();
        io.execute(() -> {
            String failure = null;
            try { saveToken(token); }
            catch (Exception error) { failure = "Не удалось защитить данные входа в хранилище Android. Повтори вход."; }
            String message = failure;
            activity.runOnUiThread(() -> {
                pending = null;
                if (id != null) {
                    try { activity.send(id, status(), message); }
                    catch (JSONException ignored) { activity.send(id, null, RECONNECT); }
                }
            });
        });
        return true;
    }

    private JSONObject status() throws JSONException {
        boolean connected = connected();
        return new JSONObject().put("configured", contract != null).put("connected", connected)
                .put("account", connected ? preferences.getString("account", null) : null)
                .put("reason", contract == null ? "Яндекс ID не настроен в этой сборке «Кассы»." : JSONObject.NULL);
    }

    private void resolveAccount(String id) {
        // Every sign-in generates a new IV, even when the same account is chosen again.
        final String session = preferences.getString("iv", "");
        io.execute(() -> {
            String login = null;
            try { login = profileLogin(readToken()); }
            catch (IOException | GeneralSecurityException | JSONException | IllegalArgumentException ignored) {
                // A profile lookup can be retried without signing out or interrupting sync.
            }
            final String name = login;
            activity.runOnUiThread(() -> {
                synchronized (preferences) {
                    if (name != null && connected() && session.equals(preferences.getString("iv", ""))) {
                        preferences.edit().putString("account", name).apply();
                    }
                }
                try { activity.send(id, status(), null); }
                catch (JSONException e) { activity.send(id, null, "Не удалось прочитать имя аккаунта."); }
            });
        });
    }

    private String profileLogin(String token) throws IOException, JSONException {
        HttpURLConnection connection = (HttpURLConnection) new URL("https://login.yandex.ru/info?format=json").openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(6000);
            connection.setReadTimeout(8000);
            connection.setRequestProperty("Authorization", "OAuth " + token);
            connection.setRequestProperty("Accept", "application/json");
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
            try (InputStream input = connection.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                for (int length; (length = input.read(buffer)) != -1; ) {
                    if (out.size() + length > 65536) throw new IOException("Слишком большой ответ Яндекса.");
                    out.write(buffer, 0, length);
                }
                JSONObject profile = new JSONObject(out.toString("UTF-8"));
                if (profile.has("client_id") && !clientId.equals(profile.optString("client_id"))) return null;
                for (String field : new String[]{"login", "display_name"}) {
                    Object value = profile.opt(field);
                    if (value instanceof String && !((String) value).trim().isEmpty()) return ((String) value).trim();
                }
                return null;
            }
        } finally { connection.disconnect(); }
    }

    private boolean connected() {
        return contract != null && clientId.equals(preferences.getString("client", ""))
                && preferences.contains("sealed") && preferences.getLong("expires", 0L) > System.currentTimeMillis();
    }

    private void forget() { synchronized (preferences) { preferences.edit().clear().apply(); } }

    private SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null) return existing;
        if (!create) throw new GeneralSecurityException("Missing key");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private void saveToken(YandexAuthToken token) throws GeneralSecurityException, IOException {
        if (token.getValue().isEmpty()) throw new IOException("Empty token");
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        cipher.updateAAD(clientId.getBytes(StandardCharsets.UTF_8));
        byte[] bytes = cipher.doFinal(token.getValue().getBytes(StandardCharsets.UTF_8));
        long now = System.currentTimeMillis(), seconds = token.getExpiresIn();
        long expires = seconds <= 0 || seconds >= (Long.MAX_VALUE - now) / 1000 ? Long.MAX_VALUE : now + seconds * 1000;
        synchronized (preferences) {
            if (!preferences.edit().remove("account").putString("client", clientId).putLong("expires", expires)
                    .putString("sealed", Base64.encodeToString(bytes, Base64.NO_WRAP))
                    .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)).commit()) {
                throw new IOException("Saving the account failed");
            }
        }
    }

    private String readToken() throws GeneralSecurityException, IOException {
        byte[] sealed = Base64.decode(preferences.getString("sealed", ""), Base64.NO_WRAP);
        byte[] iv = Base64.decode(preferences.getString("iv", ""), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, iv));
        cipher.updateAAD(clientId.getBytes(StandardCharsets.UTF_8));
        return new String(cipher.doFinal(sealed), StandardCharsets.UTF_8);
    }
}
