package com.mrbogomoll.kassaledger;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class KassaActivity extends Activity {
    private static final String ORIGIN = "https://kassa.local/index.html";
    private static final int EXPORT = 10;
    private static final int LINK = 11;
    private static final int FILE = 12;
    private static final int RESTORE_LINK = 13;
    private static final int MAX_BYTES = 16 * 1024 * 1024;
    static final int READ_WRITE = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView web;
    private SharedPreferences settings;
    private AndroidUpdates updates;
    private AndroidSyncPreferences syncPreferences;
    private ValueCallback<Uri[]> chooser;
    private String pendingId;
    private byte[] pendingExport;
    private String restoreUri;
    private boolean restoreRedo;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        settings = getSharedPreferences("kassa", MODE_PRIVATE);
        syncPreferences = new AndroidSyncPreferences(this, settings);
        updates = new AndroidUpdates(this);
        io.execute(() -> { syncPreferences.pruneGrants(); updates.pruneCache(); });
        getWindow().setStatusBarColor(Color.rgb(16, 30, 37));
        getWindow().setNavigationBarColor(Color.rgb(16, 30, 37));
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.getSettings().setJavaScriptCanOpenWindowsAutomatically(false);
        web.addJavascriptInterface(new Host(), "AndroidKassa");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !ORIGIN.equals(request.getUrl().toString());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame() && "GET".equals(request.getMethod())
                        && updates.allowsCheck(request.getUrl().toString())) return null;
                if (!ORIGIN.equals(request.getUrl().toString())) return new WebResourceResponse("text/plain", "utf-8", null);
                try {
                    return new WebResourceResponse("text/html", "utf-8", getAssets().open("index.html"));
                } catch (IOException error) {
                    return new WebResourceResponse("text/plain", "utf-8", null);
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> value, FileChooserParams params) {
                if (chooser != null || pendingId != null) {
                    value.onReceiveValue(null);
                    return true;
                }
                chooser = value;
                try {
                    Intent picker = documentPicker(Intent.ACTION_OPEN_DOCUMENT, "*/*");
                    picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/json", "text/plain", "application/octet-stream",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    });
                    startActivityForResult(picker, FILE);
                } catch (RuntimeException error) {
                    chooser = null;
                    value.onReceiveValue(null);
                    Toast.makeText(KassaActivity.this, "Системный выбор файла недоступен.", Toast.LENGTH_LONG).show();
                }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(ORIGIN);
    }

    public final class Host {
        @JavascriptInterface public void post(String message) {
            if (message == null || message.length() > MAX_BYTES * 3 || isDestroyed()) return;
            try {
                JSONObject request = new JSONObject(message);
                String id = request.getString("id");
                if (!id.matches("request-[a-f0-9]{32}")) return;
                runOnUiThread(() -> handle(id, request));
            } catch (Exception ignored) {
                // Invalid bridge messages have no reply destination.
            }
        }
    }

    private void handle(String id, JSONObject request) {
        if (web == null || isDestroyed() || isFinishing() || !ORIGIN.equals(web.getUrl())) return;
        try {
            switch (request.getString("action")) {
                case "installStableUpdate":
                    updates.start(id, request.getString("tag"));
                    break;
                case "export": {
                    ensurePickerFree();
                    pendingExport = request.getString("text").getBytes(StandardCharsets.UTF_8);
                    if (pendingExport.length > MAX_BYTES) {
                        pendingExport = null;
                        throw new IOException("Копия превышает 16 МБ.");
                    }
                    Intent picker = documentPicker(Intent.ACTION_CREATE_DOCUMENT, "application/json");
                    picker.putExtra(Intent.EXTRA_TITLE, request.optString("filename", "Список Ниггадяев.json")
                            .replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_"));
                    pendingId = id;
                    startActivityForResult(picker, EXPORT);
                    break;
                }
                case "linkSync": {
                    ensurePickerFree();
                    pendingId = id;
                    startActivityForResult(syncPicker(), LINK);
                    break;
                }
                case "preferenceHistory":
                    io.execute(() -> {
                        try { send(id, syncPreferences.flags(), null); }
                        catch (Exception error) { send(id, null, nice(error)); }
                    });
                    break;
                case "stepPreference": {
                    if (!"sync".equals(request.getString("setting"))) throw new IOException("Неизвестная настройка.");
                    String direction = request.getString("direction");
                    if (!("undo".equals(direction) || "redo".equals(direction))) throw new IOException("Неизвестное действие с историей.");
                    ensurePickerFree();
                    pendingId = id;
                    io.execute(() -> stepSyncLink(id, "redo".equals(direction)));
                    break;
                }
                case "syncInfo":
                    send(id, storedLink(), null);
                    break;
                case "unlinkSync":
                    ensurePickerFree();
                    io.execute(() -> {
                        try { syncPreferences.unlink(); send(id, JSONObject.NULL, null); }
                        catch (Exception error) { send(id, null, nice(error)); }
                    });
                    break;
                case "readSync":
                case "writeSync":
                    io.execute(() -> sync(id, request));
                    break;
                default:
                    send(id, null, "Неизвестное действие.");
            }
        } catch (Exception error) {
            if (id.equals(pendingId)) {
                pendingId = null;
                pendingExport = null;
            }
            send(id, null, nice(error));
        }
    }

    private void sync(String id, JSONObject request) {
        try {
            String selected = settings.getString("sync-uri", null);
            if (selected == null) throw new IOException("Выбери общий файл.");
            Uri uri = Uri.parse(selected);
            boolean reading = "readSync".equals(request.getString("action"));
            ByteArrayOutputStream existing = reading ? new ByteArrayOutputStream() : null;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            readDocument(uri, existing, digest);
            String currentHash = StableRelease.hex(digest.digest());
            JSONObject result = new JSONObject();
            if (reading) {
                result.put("hash", currentHash);
                if (currentHash.equals(request.optString("ifHash", ""))) result.put("unchanged", true);
                else result.put("text", existing.toString("UTF-8"));
            } else {
                boolean changed = !currentHash.equals(request.getString("hash"));
                if (!changed) {
                    byte[] data = request.getString("text").getBytes(StandardCharsets.UTF_8);
                    write(uri, data);
                    result.put("hash", StableRelease.hex(digest.digest(data)));
                }
                result.put("changed", changed);
            }
            send(id, result, null);
        } catch (Exception error) {
            send(id, null, nice(error));
        }
    }

    private void ensurePickerFree() throws IOException {
        if (pendingId != null || chooser != null) throw new IOException("Системный выбор файла уже открыт.");
    }

    private static Intent documentPicker(String action, String type) {
        return new Intent(action).addCategory(Intent.CATEGORY_OPENABLE).setType(type);
    }

    private static Intent syncPicker() {
        return documentPicker(Intent.ACTION_OPEN_DOCUMENT, "*/*").addFlags(READ_WRITE | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
    }

    private void stepSyncLink(String id, boolean redo) {
        try {
            SyncLinkHistory.Link target = syncPreferences.step(redo);
            runOnUiThread(() -> {
                if (isDestroyed() || !id.equals(pendingId)) return;
                if (target == null) {
                    pendingId = null;
                    send(id, true, null);
                    return;
                }
                try {
                    Intent picker = syncPicker();
                    if (android.os.Build.VERSION.SDK_INT >= 26)
                        picker.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, Uri.parse(target.uri));
                    restoreUri = target.uri;
                    restoreRedo = redo;
                    Toast.makeText(this, "Подтверди доступ к файлу «" + target.label + "».", Toast.LENGTH_LONG).show();
                    startActivityForResult(picker, RESTORE_LINK);
                } catch (RuntimeException error) {
                    pendingId = null; restoreUri = null;
                    send(id, null, "Не удалось открыть повторный выбор общего файла.");
                }
            });
        } catch (Exception error) {
            runOnUiThread(() -> { if (id.equals(pendingId)) pendingId = null; send(id, null, nice(error)); });
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        updates.activityResult(requestCode);
        if (requestCode == FILE) {
            ValueCallback<Uri[]> callback = chooser;
            chooser = null;
            if (callback != null) callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, result));
            return;
        }
        if (requestCode != LINK && requestCode != EXPORT && requestCode != RESTORE_LINK) return;
        String id = pendingId;
        byte[] export = pendingExport;
        String expected = restoreUri;
        boolean redo = restoreRedo;
        restoreUri = null;
        pendingId = null;
        pendingExport = null;
        if (id == null) return;
        Uri uri = resultCode == RESULT_OK && result != null ? result.getData() : null;
        if (uri == null) {
            if (requestCode == RESTORE_LINK) send(id, null, "Выбор файла отменён. Привязка осталась прежней.");
            else send(id, requestCode == EXPORT ? false : JSONObject.NULL, null);
            return;
        }
        int flags = result.getFlags();
        io.execute(() -> {
            try {
                if (requestCode == EXPORT) {
                    if (export == null) throw new IOException("Открой сохранение копии ещё раз.");
                    write(uri, export);
                    send(id, true, null);
                    return;
                }
                if (requestCode == RESTORE_LINK && expected == null) throw new IOException("Повтори действие с историей общего файла.");
                syncPreferences.selected(uri, flags, requestCode == RESTORE_LINK ? expected : null, redo);
                send(id, requestCode == RESTORE_LINK ? true : storedLink(), null);
            } catch (Exception error) {
                send(id, null, nice(error));
            }
        });
    }

    private Object storedLink() throws Exception {
        String label = settings.getString("sync-label", null);
        return label == null ? JSONObject.NULL : new JSONObject().put("label", label);
    }

    String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        }
        return "Общий файл";
    }

    void verifyReadable(Uri uri) throws IOException { readDocument(uri, null, null); }

    private void readDocument(Uri uri, OutputStream output, MessageDigest digest) throws IOException {
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException("Файл пока недоступен.");
            byte[] block = new byte[8192];
            int count, total = 0;
            while ((count = input.read(block)) != -1) {
                total += count;
                if (total > MAX_BYTES) throw new IOException("Копия превышает 16 МБ.");
                if (output != null) output.write(block, 0, count);
                if (digest != null) digest.update(block, 0, count);
            }
        }
    }

    private void write(Uri uri, byte[] bytes) throws IOException {
        if (bytes.length > MAX_BYTES) throw new IOException("Копия превышает 16 МБ.");
        try (OutputStream output = getContentResolver().openOutputStream(uri, "wt")) {
            if (output == null) throw new IOException("Хранилище не разрешило запись.");
            output.write(bytes);
            output.flush();
        }
    }

    private static String nice(Exception error) {
        if (error instanceof SecurityException) return "Нет доступа к файлу. Проверь разрешения облака.";
        return error.getMessage() == null ? "Не удалось выполнить действие." : error.getMessage();
    }

    void send(String id, Object data, String error) {
        if (isDestroyed() || isFinishing()) return;
        try {
            JSONObject reply = new JSONObject().put("id", id).put("ok", error == null);
            if (error == null) reply.put("data", data == null ? JSONObject.NULL : data);
            else reply.put("error", error);
            String payload = JSONObject.quote(reply.toString());
            runOnUiThread(() -> {
                if (web != null && !isDestroyed() && ORIGIN.equals(web.getUrl())) web.evaluateJavascript("window.kassaNativeReceive(" + payload + ")", null);
            });
        } catch (Exception ignored) {
            // Losing the WebView does not remove local data.
        }
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("(() => { const dialog = document.querySelector('dialog[open]'); if (!dialog) return false; dialog.close(); return true; })()",
            value -> { if (!"true".equals(value)) super.onBackPressed(); });
    }

    @Override protected void onResume() {
        super.onResume();
        web.onResume();
        updates.resumePermission();
    }

    @Override protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        updates.close();
        io.shutdown();
        if (chooser != null) { chooser.onReceiveValue(null); chooser = null; }
        pendingId = null;
        pendingExport = null;
        if (web != null) {
            web.stopLoading();
            web.removeJavascriptInterface("AndroidKassa");
            web.setWebChromeClient(null);
            if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
