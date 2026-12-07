package com.mrbogomoll.kassaledger;

import android.content.ContentResolver;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;

import org.json.JSONObject;

import java.io.IOException;
import java.util.HashSet;
import java.util.Set;

final class AndroidSyncPreferences {
    static final Object LOCK = new Object();
    private final KassaActivity activity;
    private final ContentResolver resolver;
    private final SharedPreferences settings;

    AndroidSyncPreferences(KassaActivity activity, SharedPreferences settings) {
        this.activity = activity;
        this.resolver = activity.getContentResolver();
        this.settings = settings;
    }

    String uri(String scope) { return settings.getString(scope + "sync-uri", null); }

    Object info(String scope) throws Exception {
        String label = settings.getString(scope + "sync-label", null);
        return label == null ? JSONObject.NULL : new JSONObject().put("label", label);
    }

    Uri lastCloudDocument(String provider) {
        String last = settings.getString("cloud-last-" + provider, null);
        if (last == null) return null;
        Uri uri = Uri.parse(last);
        return hasGrant(uri) ? uri : null;
    }

    void rememberCloudDocument(String provider, Uri uri) {
        settings.edit().putString("cloud-last-" + provider, uri.toString()).apply();
    }

    SyncLinkHistory load(String scope) {
        return SyncLinkHistory.load(settings.getString(scope + "sync-history", null), uri(scope),
                settings.getString(scope + "sync-label", null));
    }

    JSONObject flags(String scope) throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load(scope);
            return new JSONObject().put("sync", new JSONObject().put("undo", history.canUndo()).put("redo", history.canRedo()));
        }
    }

    void unlink(String scope) throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load(scope);
            history.select(null);
            save(scope, history);
            pruneGrants();
        }
    }

    void selected(String scope, Uri uri, int flags, String expected, boolean redo) throws Exception {
        selected(scope, uri, flags, expected, redo, activity::verifyReadable);
    }

    interface DocumentCheck {
        void check(Uri uri) throws Exception;
    }

    void selected(String scope, Uri uri, int flags, String expected, boolean redo, DocumentCheck beforeCommit) throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load(scope);
            if (expected != null) {
                SyncLinkHistory.Link target = history.target(redo);
                if (!expected.equals(uri.toString()) || target == null || !expected.equals(target.uri))
                    throw new IOException("Выбран другой файл. Привязка осталась прежней.");
            }
            requireWritableSelection(uri, flags);
            SyncListScope.requireAvailable(scope, uri.toString(), settings.getAll());
            try {
                resolver.takePersistableUriPermission(uri, KassaActivity.READ_WRITE);
                if (!hasGrant(uri)) throw new IOException("Хранилище не сохранило доступ к файлу.");
                beforeCommit.check(uri);
                if (expected == null) history.select(new SyncLinkHistory.Link(uri.toString(), activity.displayName(uri)));
                else history.step(redo);
                save(scope, history);
            } finally { pruneGrants(); }
        }
    }

    // A non-null return asks the system picker to restore access before the cursor moves.
    SyncLinkHistory.Link step(String scope, boolean redo) throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load(scope);
            SyncLinkHistory.Link target = history.target(redo);
            if (target != null) {
                SyncListScope.requireAvailable(scope, target.uri, settings.getAll());
                Uri uri = Uri.parse(target.uri);
                if (!hasGrant(uri)) return target;
                try {
                    requireWritableSelection(uri, KassaActivity.READ_WRITE);
                    activity.verifyReadable(uri);
                }
                catch (SecurityException denied) { return target; }
            }
            history.step(redo);
            save(scope, history);
            return null;
        }
    }

    boolean hasGrant(Uri uri) {
        for (UriPermission grant : resolver.getPersistedUriPermissions())
            if (uri.equals(grant.getUri()) && grant.isReadPermission() && grant.isWritePermission()) return true;
        return false;
    }

    void requireWritableSelection(Uri uri, int flags) throws IOException {
        if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) throw new IOException("Хранилище вернуло неизвестный адрес файла.");
        if ((flags & KassaActivity.READ_WRITE) != KassaActivity.READ_WRITE)
            throw new IOException("Хранилище не дало доступ к чтению и записи.");
        if (!DocumentsContract.isDocumentUri(activity, uri)) return;
        String flagColumn = DocumentsContract.Document.COLUMN_FLAGS;
        try (Cursor cursor = resolver.query(uri, new String[]{flagColumn}, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) return;
            int column = cursor.getColumnIndex(flagColumn);
            if (column >= 0 && !cursor.isNull(column)
                    && (cursor.getInt(column) & DocumentsContract.Document.FLAG_SUPPORTS_WRITE) == 0)
                throw new IOException("Хранилище разрешает только чтение. Привязка осталась прежней.");
        } catch (IllegalArgumentException unsupportedColumn) {
            // Some document providers expose only the required OpenableColumns.
        }
    }

    void save(String scope, SyncLinkHistory history) throws Exception {
        SyncLinkHistory.Link current = history.current();
        SharedPreferences.Editor edit = settings.edit().putString(scope + "sync-history", history.encode());
        if (current == null) edit.remove(scope + "sync-uri").remove(scope + "sync-label");
        else edit.putString(scope + "sync-uri", current.uri).putString(scope + "sync-label", current.label);
        if (!edit.commit()) throw new IOException("Не удалось сохранить настройку общего файла.");
    }

    void pruneGrants() {
        synchronized (LOCK) {
            Set<String> keep = new HashSet<>();
            for (String scope : SyncListScope.all(settings.getAll())) keep.addAll(load(scope).retainedUris());
            keep.addAll(load(AndroidFolderPreference.SCOPE).retainedUris());
            releaseUnused(keep);
        }
    }

    private void releaseUnused(Set<String> keep) {
        // Grants retained by either sync mode and its undo history must survive pruning.
        for (UriPermission grant : resolver.getPersistedUriPermissions()) {
            if (keep.contains(grant.getUri().toString())) continue;
            int flags = (grant.isReadPermission() ? android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION : 0)
                    | (grant.isWritePermission() ? android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION : 0);
            if (flags != 0) try { resolver.releasePersistableUriPermission(grant.getUri(), flags); }
            catch (SecurityException ignored) { /* The provider has already revoked the grant. */ }
        }
    }
}
