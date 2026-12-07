package com.mrbogomoll.kassaledger;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Scope;

import org.json.JSONException;
import org.json.JSONObject;
import java.io.IOException;
import java.util.Collections;

/** The account name is device-local. Play services owns the grant and issues access tokens. */
final class GoogleDriveLogin {
    private static final int ACCOUNT_PICKER = 41;
    private static final int CONSENT = 42;
    private static final String GOOGLE = "com.google";
    private static final String FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
    private final KassaActivity activity;
    private final SharedPreferences preferences;
    private String pending, account, lastToken;
    private boolean signingIn;

    GoogleDriveLogin(KassaActivity activity) {
        this.activity = activity;
        preferences = activity.getSharedPreferences("google-drive", Activity.MODE_PRIVATE);
    }

    static boolean allowsDriveRequest(Uri uri) {
        if (!"https".equals(uri.getScheme()) || !"www.googleapis.com".equals(uri.getHost())
                || uri.getUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) return false;
        String path = uri.getEncodedPath();
        return path != null && (path.startsWith("/drive/v3/") || path.startsWith("/upload/drive/v3/"));
    }

    private String unavailable() {
        int code = GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(activity);
        if (code == ConnectionResult.SUCCESS) return null;
        return code == ConnectionResult.SERVICE_VERSION_UPDATE_REQUIRED
                ? "Для входа обнови Сервисы Google Play."
                : "Для входа нужны Сервисы Google Play. Проверь, что они установлены и включены.";
    }

    private JSONObject status() throws JSONException {
        String name = preferences.getString("account", null);
        String reason = unavailable();
        return new JSONObject().put("configured", reason == null).put("connected", name != null && reason == null)
                .put("account", name).put("reason", reason);
    }

    boolean busy() { return pending != null; }

    void run(String id, JSONObject request) throws Exception {
        String action = request.getString("action");
        if ("googleStatus".equals(action)) { activity.send(id, status(), null); return; }
        if (busy()) throw new IOException("Дождись окончания входа в Google.");
        if ("googleSignOut".equals(action)) {
            preferences.edit().remove("account").apply();
            lastToken = null;
            activity.send(id, status(), null);
            return;
        }

        String reason = unavailable();
        if (reason != null) throw new IOException(reason);
        signingIn = "googleSignIn".equals(action);
        account = preferences.getString("account", null);
        if (!signingIn && account == null) throw new IOException("Войди в Google Диск.");
        pending = id;
        try {
            if (signingIn) {
                Intent chooser = AccountManager.newChooseAccountIntent(null, null, new String[]{GOOGLE}, null, null, null, null);
                activity.startActivityForResult(chooser, ACCOUNT_PICKER);
            } else if (request.optBoolean("refresh") && lastToken != null) {
                ClearTokenRequest invalid = ClearTokenRequest.builder().setToken(lastToken).build();
                client().clearToken(invalid).addOnSuccessListener(ignored -> authorize()).addOnFailureListener(this::failure);
            } else {
                authorize();
            }
        } catch (RuntimeException error) { failure(error); }
    }

    private AuthorizationClient client() { return Identity.getAuthorizationClient(activity); }

    private void authorize() {
        if (activity.isDestroyed() || pending == null) return;
        try {
            AuthorizationRequest request = AuthorizationRequest.builder().setAccount(new Account(account, GOOGLE))
                    .setRequestedScopes(Collections.singletonList(new Scope(FILE_SCOPE))).build();
            client().authorize(request).addOnSuccessListener(result -> {
                if (activity.isDestroyed() || pending == null) return;
                try {
                    if (result.hasResolution() && result.getPendingIntent() != null) {
                        activity.startIntentSenderForResult(result.getPendingIntent().getIntentSender(), CONSENT, null, 0, 0, 0);
                    } else {
                        completeAuthorization(result);
                    }
                } catch (Exception error) { failure(error); }
            }).addOnFailureListener(this::failure);
        } catch (RuntimeException error) { failure(error); }
    }

    boolean result(int code, int resultCode, Intent data) {
        if (code != ACCOUNT_PICKER && code != CONSENT) return false;
        if (pending == null) return true;
        if (resultCode != Activity.RESULT_OK || data == null) {
            finish(null, "Вход в Google отменён.");
            return true;
        }
        try {
            if (code == ACCOUNT_PICKER) {
                account = data.getStringExtra(AccountManager.KEY_ACCOUNT_NAME);
                if (account == null || account.isEmpty() || !GOOGLE.equals(data.getStringExtra(AccountManager.KEY_ACCOUNT_TYPE))) {
                    finish(null, "Выбери аккаунт Google.");
                } else authorize();
            } else {
                completeAuthorization(client().getAuthorizationResultFromIntent(data));
            }
        } catch (Exception error) { failure(error); }
        return true;
    }

    private void completeAuthorization(AuthorizationResult authorization) throws JSONException {
        String token = authorization.getAccessToken();
        if (token == null || token.isEmpty() || !authorization.getGrantedScopes().contains(FILE_SCOPE)) {
            finish(null, "Дай «Кассе» доступ к её файлам Google Диска.");
            return;
        }
        lastToken = token;
        if (signingIn) preferences.edit().putString("account", account).apply();
        finish(signingIn ? status() : new JSONObject().put("accessToken", token), null);
    }

    private void failure(Exception error) {
        String message = "Не удалось получить доступ к Google Диску. Проверь интернет и повтори вход.";
        if (error instanceof ApiException) {
            int code = ((ApiException) error).getStatusCode();
            if (code == CommonStatusCodes.DEVELOPER_ERROR) {
                message = "Google не распознал эту сборку «Кассы». Проверь регистрацию Android-клиента и SHA-1 подписи в Google Cloud.";
            } else if (code == CommonStatusCodes.CANCELED) {
                message = "Вход в Google отменён.";
            } else if (code == CommonStatusCodes.NETWORK_ERROR) {
                message = "Нет соединения с Google. Проверь интернет.";
            } else {
                message += " Код Google " + code + ".";
            }
        }
        finish(null, message);
    }

    private void finish(JSONObject value, String error) {
        String id = pending;
        pending = null;
        account = null;
        if (id != null) activity.send(id, value, error);
    }
}
