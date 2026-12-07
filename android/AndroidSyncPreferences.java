package com.mrbogomoll.kassaledger;

import android.content.ContentResolver;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;

import org.json.JSONObject;

import java.io.IOException;
import java.util.Set;

final class AndroidSyncPreferences {
    private static final Object LOCK = new Object();
    private final KassaActivity activity;
    private final ContentResolver resolver;
    private final SharedPreferences settings;

    AndroidSyncPreferences(KassaActivity activity, SharedPreferences settings) {
        this.activity = activity;
        this.resolver = activity.getContentResolver();
        this.settings = settings;
    }

    private SyncLinkHistory load() {
        return SyncLinkHistory.load(settings.getString("sync-history", null),
                settings.getString("sync-uri", null), settings.getString("sync-label", null));
    }

    JSONObject flags() throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load();
            return new JSONObject().put("sync", new JSONObject().put("undo", history.canUndo()).put("redo", history.canRedo()));
        }
    }

    void unlink() throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load();
            history.select(null);
            save(history);
            releaseUnused(history.retainedUris());
        }
    }

    void selected(Uri uri, int flags, String expected, boolean redo) throws Exception {
        synchronized (LOCK) {
            if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) throw new IOException("Хранилище вернуло неизвестный адрес файла.");
            SyncLinkHistory history = load();
            if (expected != null) {
                SyncLinkHistory.Link target = history.target(redo);
                if (!expected.equals(uri.toString()) || target == null || !expected.equals(target.uri))
                    throw new IOException("Выбран другой файл. Привязка осталась прежней.");
            }
            if ((flags & KassaActivity.READ_WRITE) != KassaActivity.READ_WRITE)
                throw new IOException("Хранилище не дало доступ к чтению и записи.");
            try {
                resolver.takePersistableUriPermission(uri, KassaActivity.READ_WRITE);
                if (!hasGrant(uri)) throw new IOException("Хранилище не сохранило доступ к файлу.");
                verifyDocument(uri);
                if (expected == null) history.select(new SyncLinkHistory.Link(uri.toString(), activity.displayName(uri)));
                else history.step(redo);
                save(history);
            } finally { pruneGrants(); }
        }
    }

    // A non-null return asks the system picker to restore access before the cursor moves.
    SyncLinkHistory.Link step(boolean redo) throws Exception {
        synchronized (LOCK) {
            SyncLinkHistory history = load();
            SyncLinkHistory.Link target = history.target(redo);
            if (target != null) {
                Uri uri = Uri.parse(target.uri);
                if (!hasGrant(uri)) return target;
                try { verifyDocument(uri); }
                catch (SecurityException denied) { return target; }
            }
            history.step(redo);
            save(history);
            return null;
        }
    }

    private boolean hasGrant(Uri uri) {
        for (UriPermission grant : resolver.getPersistedUriPermissions())
            if (uri.equals(grant.getUri()) && grant.isReadPermission() && grant.isWritePermission()) return true;
        return false;
    }

    private void verifyDocument(Uri uri) throws IOException {
        activity.verifyReadable(uri);
        if (!DocumentsContract.isDocumentUri(activity, uri)) return;
        String flags = DocumentsContract.Document.COLUMN_FLAGS;
        try (Cursor cursor = resolver.query(uri, new String[]{flags}, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) return;
            int column = cursor.getColumnIndex(flags);
            if (column >= 0 && !cursor.isNull(column)
                    && (cursor.getInt(column) & DocumentsContract.Document.FLAG_SUPPORTS_WRITE) == 0)
                throw new IOException("Хранилище разрешает только чтение. Привязка осталась прежней.");
        } catch (IllegalArgumentException unsupportedColumn) {
            // Some document providers expose only the required OpenableColumns.
        }
    }

    private void save(SyncLinkHistory history) throws Exception {
        SyncLinkHistory.Link current = history.current();
        SharedPreferences.Editor edit = settings.edit().putString("sync-history", history.encode());
        if (current == null) edit.remove("sync-uri").remove("sync-label");
        else edit.putString("sync-uri", current.uri).putString("sync-label", current.label);
        if (!edit.commit()) throw new IOException("Не удалось сохранить настройку общего файла.");
    }

    void pruneGrants() {
        synchronized (LOCK) { releaseUnused(load().retainedUris()); }
    }

    private void releaseUnused(Set<String> keep) {
        // Sync links are the only feature that takes persistent SAF grants in this application.
        for (UriPermission grant : resolver.getPersistedUriPermissions()) {
            if (keep.contains(grant.getUri().toString())) continue;
            int flags = (grant.isReadPermission() ? android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION : 0)
                    | (grant.isWritePermission() ? android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION : 0);
            if (flags != 0) try { resolver.releasePersistableUriPermission(grant.getUri(), flags); }
            catch (SecurityException ignored) { /* The provider has already revoked the grant. */ }
        }
    }
}
