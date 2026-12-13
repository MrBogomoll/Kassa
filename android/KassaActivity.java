package com.mrbogomoll.kassaledger;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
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
    private static final int CLOUD_CREATE = 14;
    private static final int CLOUD_PICK = 15;
    private static final int SYNC_TREE = 16;
    private static final int MAX_BYTES = 16 * 1024 * 1024;
    private static final String XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    static final int READ_WRITE = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private WebView web;
    private AndroidUpdates updates;
    private AndroidSyncPreferences syncPreferences;
    private AndroidFolderPreference folderPreference;
    private AndroidFolderDocuments folderDocuments;
    private GoogleDriveLogin googleDrive;
    private YandexDiskLogin yandexDisk;
    private ValueCallback<Uri[]> chooser;
    private String pendingId;
    private String pendingSyncScope;
    private String pendingProvider;
    private byte[] pendingExport;
    private String restoreUri;
    private boolean restoreRedo;
    // Accessed only by the single I/O executor.
    private CloudFileSelection cloudSelection;

    @Override protected void attachBaseContext(Context base) {
        super.attachBaseContext(base);
        // Older WebView pickers use night-qualified Android resources independently of CSS.
        Configuration lightResources = new Configuration();
        lightResources.uiMode = Configuration.UI_MODE_NIGHT_NO;
        applyOverrideConfiguration(lightResources);
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        syncPreferences = new AndroidSyncPreferences(this, getSharedPreferences("kassa", MODE_PRIVATE));
        folderPreference = new AndroidFolderPreference(this, getSharedPreferences("kassa", MODE_PRIVATE), syncPreferences);
        folderDocuments = new AndroidFolderDocuments(this, folderPreference);
        googleDrive = new GoogleDriveLogin(this);
        yandexDisk = new YandexDiskLogin(this, io);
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
            @Override public void onPageFinished(WebView view, String url) {
                if (ORIGIN.equals(url)) updates.replayProgress();
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !ORIGIN.equals(request.getUrl().toString());
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame() && GoogleDriveLogin.allowsDriveRequest(request.getUrl())) return null;
                if (!request.isForMainFrame() && YandexDiskRequests.allows(request.getUrl().toString(),
                        request.getMethod(), request.getRequestHeaders())) return null;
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
                if (chooser != null || pendingId != null || googleDrive.busy() || yandexDisk.busy()) {
                    value.onReceiveValue(null);
                    return true;
                }
                chooser = value;
                try {
                    Intent picker = documentPicker(Intent.ACTION_OPEN_DOCUMENT, "*/*");
                    picker.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                        "application/json", "text/plain", "application/octet-stream", XLSX_MIME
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
                // Decode large workbooks on the WebView bridge thread, before opening the picker.
                if ("exportXlsx".equals(request.optString("action"))) {
                    try {
                        byte[] bytes = workbookBytes(request);
                        request.remove("base64");
                        runOnUiThread(() -> handle(id, request, bytes));
                    } catch (Exception error) { send(id, null, nice(error)); }
                } else runOnUiThread(() -> handle(id, request, null));
            } catch (Exception ignored) {
                // Invalid bridge messages have no reply destination.
            }
        }
    }

    private void handle(String id, JSONObject request, byte[] workbook) {
        if (web == null || isDestroyed() || isFinishing() || !ORIGIN.equals(web.getUrl())) return;
        try {
            switch (request.getString("action")) {
                case "googleStatus":
                case "googleSignOut":
                case "googleAccess":
                case "googleSignIn":
                    if (pendingId != null || chooser != null || yandexDisk.busy()) throw new IOException("Заверши открытый системный диалог.");
                    googleDrive.run(id, request);
                    break;
                case "yandexStatus":
                case "yandexSignOut":
                case "yandexAccess":
                case "yandexSignIn":
                    if (pendingId != null || chooser != null || googleDrive.busy()) throw new IOException("Заверши открытый системный диалог.");
                    yandexDisk.run(id, request);
                    break;
                case "folderChoose": {
                    ensurePickerFree();
                    CloudFileSelection.provider(request.getString("provider"));
                    Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                            .addFlags(READ_WRITE | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                    if (android.os.Build.VERSION.SDK_INT >= 26) {
                        Uri previous = folderPreference.currentTree();
                        if (previous != null) picker.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, previous);
                    }
                    pendingId = id;
                    startActivityForResult(picker, SYNC_TREE);
                    break;
                }
                case "folderInfo":
                case "folderHistory":
                case "folderStep":
                case "folderUnlink":
                case "folderScan":
                case "folderRead":
                case "folderWrite":
                    io.execute(() -> {
                        try { send(id, folderDocuments.run(request), null); }
                        catch (Exception error) { send(id, null, nice(error)); }
                    });
                    break;
                case "installStableUpdate":
                    updates.start(id, request.getString("tag"));
                    break;
                case "export":
                case "exportXlsx": {
                    ensurePickerFree();
                    pendingExport = workbook != null ? workbook : exportBytes(request);
                    pendingId = id;
                    startActivityForResult(savePicker(request), EXPORT);
                    break;
                }
                case "cloudCreate":
                case "cloudPick": {
                    ensurePickerFree();
                    String provider = CloudFileSelection.provider(request.getString("provider"));
                    boolean create = "cloudCreate".equals(request.getString("action"));
                    pendingId = id;
                    pendingProvider = provider;
                    Intent picker = create ? savePicker(request) : syncPicker();
                    if (create) {
                        pendingSyncScope = SyncListScope.from(request);
                        pendingExport = exportBytes(request);
                    }
                    io.execute(() -> cloudSelection = null);
                    picker.addFlags(READ_WRITE | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    if (android.os.Build.VERSION.SDK_INT >= 26) {
                        Uri last = syncPreferences.lastCloudDocument(provider);
                        if (last != null) picker.putExtra(android.provider.DocumentsContract.EXTRA_INITIAL_URI, last);
                    }
                    startActivityForResult(picker, create ? CLOUD_CREATE : CLOUD_PICK);
                    break;
                }
                case "cloudBind":
                case "cloudCancel": {
                    ensurePickerFree();
                    String ticket = request.getString("ticket");
                    boolean cancel = "cloudCancel".equals(request.getString("action"));
                    String scope = cancel ? null : SyncListScope.from(request);
                    io.execute(() -> finishCloudSelection(id, ticket, scope));
                    break;
                }
                case "linkSync": {
                    ensurePickerFree();
                    pendingSyncScope = SyncListScope.from(request);
                    pendingId = id;
                    startActivityForResult(syncPicker(), LINK);
                    break;
                }
                case "preferenceHistory": {
                    String scope = SyncListScope.from(request);
                    io.execute(() -> {
                        try { send(id, syncPreferences.flags(scope), null); }
                        catch (Exception error) { send(id, null, nice(error)); }
                    });
                    break;
                }
                case "stepPreference": {
                    if (!"sync".equals(request.getString("setting"))) throw new IOException("Неизвестная настройка.");
                    String direction = request.getString("direction");
                    if (!("undo".equals(direction) || "redo".equals(direction))) throw new IOException("Неизвестное действие с историей.");
                    ensurePickerFree();
                    String scope = SyncListScope.from(request);
                    pendingSyncScope = scope;
                    pendingId = id;
                    io.execute(() -> stepSyncLink(id, scope, "redo".equals(direction)));
                    break;
                }
                case "syncInfo":
                    send(id, syncPreferences.info(SyncListScope.from(request)), null);
                    break;
                case "unlinkSync": {
                    ensurePickerFree();
                    String scope = SyncListScope.from(request);
                    io.execute(() -> {
                        try { syncPreferences.unlink(scope); send(id, JSONObject.NULL, null); }
                        catch (Exception error) { send(id, null, nice(error)); }
                    });
                    break;
                }
                case "readSync":
                case "writeSync": {
                    String scope = SyncListScope.from(request);
                    io.execute(() -> sync(id, scope, request));
                    break;
                }
                default:
                    send(id, null, "Неизвестное действие.");
            }
        } catch (Exception error) {
            if (id.equals(pendingId)) {
                pendingId = null;
                pendingSyncScope = null;
                pendingProvider = null;
                pendingExport = null;
            }
            send(id, null, nice(error));
        }
    }

    private void sync(String id, String scope, JSONObject request) {
        try {
            String selected = syncPreferences.uri(scope);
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
        if (pendingId != null || chooser != null || googleDrive.busy() || yandexDisk.busy()) throw new IOException("Заверши открытый системный диалог.");
    }

    private static Intent documentPicker(String action, String type) {
        return new Intent(action).addCategory(Intent.CATEGORY_OPENABLE).setType(type);
    }

    static byte[] exportBytes(JSONObject request) throws Exception {
        byte[] bytes = request.getString("text").getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES) throw new IOException("Копия превышает 16 МБ.");
        return bytes;
    }

    static byte[] workbookBytes(JSONObject request) throws Exception {
        String filename = request.getString("filename");
        if (filename.length() <= 5 || !filename.regionMatches(true, filename.length() - 5, ".xlsx", 0, 5))
            throw new IOException("Для книги Excel нужно расширение .xlsx.");
        String encoded = request.getString("base64");
        if (encoded.length() > ((MAX_BYTES + 2) / 3) * 4) throw new IOException("Книга Excel превышает 16 МБ.");
        byte[] bytes;
        try {
            bytes = Base64.decode(encoded, Base64.NO_WRAP);
        } catch (IllegalArgumentException error) {
            throw new IOException("Не удалось прочитать данные книги Excel.", error);
        }
        if (bytes.length > MAX_BYTES) throw new IOException("Книга Excel превышает 16 МБ.");
        if (bytes.length < 30 || bytes[0] != 'P' || bytes[1] != 'K' || bytes[2] != 3 || bytes[3] != 4)
            throw new IOException("Некорректный файл Excel.");
        return bytes;
    }

    private static Intent savePicker(JSONObject request) {
        boolean workbook = "exportXlsx".equals(request.optString("action"));
        return documentPicker(Intent.ACTION_CREATE_DOCUMENT, workbook ? XLSX_MIME : "application/json")
                .putExtra(Intent.EXTRA_TITLE, request.optString("filename", "Касса.json")
                        .replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_"));
    }

    private void finishCloudSelection(String id, String ticket, String scope) {
        try {
            CloudFileSelection selected = cloudSelection;
            if (scope == null) {
                if (selected != null && selected.ticket.equals(ticket)) cloudSelection = null;
                send(id, true, null);
                return;
            }
            if (selected == null) throw new IOException("Выбери облачный файл ещё раз.");
            selected.require(ticket, scope, android.os.SystemClock.elapsedRealtime());
            cloudSelection = null;
            Uri uri = Uri.parse(selected.uri);
            syncPreferences.selected(scope, uri, READ_WRITE, null, false, doc -> selected.checkHash(documentHash(doc)));
            syncPreferences.rememberCloudDocument(selected.provider, uri);
            send(id, syncPreferences.info(scope), null);
        } catch (Exception error) { send(id, null, nice(error)); }
    }

    private static Intent syncPicker() {
        return documentPicker(Intent.ACTION_OPEN_DOCUMENT, "*/*").addFlags(READ_WRITE | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
    }

    private void stepSyncLink(String id, String scope, boolean redo) {
        try {
            SyncLinkHistory.Link target = syncPreferences.step(scope, redo);
            runOnUiThread(() -> {
                if (isDestroyed() || !id.equals(pendingId)) return;
                if (target == null) {
                    pendingId = null;
                    pendingSyncScope = null;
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
                    pendingId = null; pendingSyncScope = null; restoreUri = null;
                    send(id, null, "Не удалось открыть повторный выбор общего файла.");
                }
            });
        } catch (Exception error) {
            runOnUiThread(() -> {
                if (id.equals(pendingId)) { pendingId = null; pendingSyncScope = null; }
                send(id, null, nice(error));
            });
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if (googleDrive.result(requestCode, resultCode, result)) return;
        if (yandexDisk.result(requestCode, resultCode, result)) return;
        updates.activityResult(requestCode);
        if (requestCode == FILE) {
            ValueCallback<Uri[]> callback = chooser;
            chooser = null;
            if (callback != null) callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, result));
            return;
        }
        if (requestCode != LINK && requestCode != EXPORT && requestCode != RESTORE_LINK
                && requestCode != CLOUD_PICK && requestCode != CLOUD_CREATE && requestCode != SYNC_TREE) return;
        String id = pendingId;
        String scope = pendingSyncScope;
        String provider = pendingProvider;
        byte[] export = pendingExport;
        String expected = restoreUri;
        boolean redo = restoreRedo;
        restoreUri = null;
        pendingId = null;
        pendingSyncScope = null;
        pendingProvider = null;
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
                if (requestCode == SYNC_TREE) {
                    send(id, folderPreference.choose(uri, flags), null);
                    return;
                }
                if (requestCode == CLOUD_PICK) {
                    syncPreferences.requireWritableSelection(uri, flags);
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    MessageDigest digest = MessageDigest.getInstance("SHA-256");
                    readDocument(uri, bytes, digest);
                    String text = bytes.toString("UTF-8");
                    String fileScope = CloudFileSelection.scopeOf(text);
                    cloudSelection = new CloudFileSelection(uri.toString(), provider, fileScope, StableRelease.hex(digest.digest()),
                            android.os.SystemClock.elapsedRealtime());
                    send(id, new JSONObject().put("ticket", cloudSelection.ticket).put("label", displayName(uri))
                            .put("text", text), null);
                    return;
                }
                if (requestCode == CLOUD_CREATE) {
                    if (export == null || scope == null || !scope.equals(CloudFileSelection.scopeOf(new String(export, StandardCharsets.UTF_8))))
                        throw new IOException("Повтори создание файла в выбранном списке.");
                    syncPreferences.selected(scope, uri, flags, null, false, doc -> {
                        if (doc.toString().equals(syncPreferences.uri(scope))) throw new IOException("Этот файл уже подключён. Создай новый файл.");
                        try (InputStream input = getContentResolver().openInputStream(doc)) {
                            if (input == null || input.read() != -1) throw new IOException("Выбери новое имя файла. В выбранном файле уже есть данные или он недоступен.");
                        }
                        write(doc, export);
                        String expectedHash = StableRelease.hex(MessageDigest.getInstance("SHA-256").digest(export));
                        if (!expectedHash.equals(documentHash(doc))) throw new IOException("Хранилище ещё не подтвердило сохранение. Проверь файл в облаке.");
                    });
                    syncPreferences.rememberCloudDocument(provider, uri);
                    send(id, syncPreferences.info(scope), null);
                    return;
                }
                if (requestCode == EXPORT) {
                    if (export == null) throw new IOException("Открой сохранение файла ещё раз.");
                    write(uri, export);
                    send(id, true, null);
                    return;
                }
                if (requestCode == RESTORE_LINK && expected == null) throw new IOException("Повтори действие с историей общего файла.");
                if (scope == null) throw new IOException("Повтори выбор общего файла в нужном списке.");
                syncPreferences.selected(scope, uri, flags, requestCode == RESTORE_LINK ? expected : null, redo);
                send(id, requestCode == RESTORE_LINK ? true : syncPreferences.info(scope), null);
            } catch (Exception error) {
                send(id, null, nice(error));
            }
        });
    }

    String displayName(Uri uri) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        }
        return "Общий файл";
    }

    void verifyReadable(Uri uri) throws IOException { readDocument(uri, null, null); }

    private String documentHash(Uri uri) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        readDocument(uri, null, digest);
        return StableRelease.hex(digest.digest());
    }

    void readDocument(Uri uri, OutputStream output, MessageDigest digest) throws IOException {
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

    void write(Uri uri, byte[] bytes) throws IOException {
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
            postToWeb(reply);
        } catch (org.json.JSONException ignored) { }
    }

    void postToWeb(JSONObject reply) {
        try {
            String payload = JSONObject.quote(reply.toString());
            runOnUiThread(() -> {
                if (web != null && !isDestroyed() && ORIGIN.equals(web.getUrl())) web.evaluateJavascript("window.kassaNativeReceive?.(" + payload + ")", null);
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
        pendingSyncScope = null;
        pendingProvider = null;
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
