package com.mrbogomoll.kassaledger;

import android.content.ContentResolver;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;

final class AndroidFolderPreference {
    // Cannot collide with a list scope (default or list-<32 hex>:).
    static final String SCOPE = "folder:";
    private final ContentResolver resolver;
    private final SharedPreferences settings;
    private final AndroidSyncPreferences files;

    AndroidFolderPreference(KassaActivity activity, SharedPreferences settings, AndroidSyncPreferences files) {
        resolver = activity.getContentResolver();
        this.settings = settings;
        this.files = files;
    }

    String writer() throws IOException {
        synchronized (AndroidSyncPreferences.LOCK) {
            String value = settings.getString("folder-writer", null);
            if (value != null && value.matches("[0-9a-f]{32}")) return value;
            String id = UUID.randomUUID().toString().replace("-", "");
            if (!settings.edit().putString("folder-writer", id).commit())
                throw new IOException("Не удалось сохранить идентификатор устройства.");
            return id;
        }
    }

    private static String key(Uri tree) throws Exception {
        byte[] bytes = tree.toString().getBytes(StandardCharsets.UTF_8);
        return StableRelease.hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    Uri currentTree() {
        String tree = files.uri(SCOPE);
        return tree == null ? null : Uri.parse(tree);
    }

    JSONObject info() throws Exception {
        synchronized (AndroidSyncPreferences.LOCK) {
            Uri tree = currentTree();
            if (tree == null) return null;
            return new JSONObject().put("label", settings.getString(SCOPE + "sync-label", "Папка списков"))
                    .put("key", key(tree)).put("writer", writer());
        }
    }

    JSONObject history() throws Exception {
        synchronized (AndroidSyncPreferences.LOCK) {
            SyncLinkHistory history = files.load(SCOPE);
            return new JSONObject().put("undo", history.canUndo()).put("redo", history.canRedo());
        }
    }

    Uri requireTree(String selectedKey) throws Exception {
        synchronized (AndroidSyncPreferences.LOCK) {
            Uri tree = currentTree();
            if (tree == null || !key(tree).equals(selectedKey))
                throw new IOException("Выбрана другая папка. Повтори синхронизацию.");
            requireGrant(tree);
            return tree;
        }
    }

    JSONObject choose(Uri tree, int flags) throws Exception {
        synchronized (AndroidSyncPreferences.LOCK) {
            if (tree == null || !ContentResolver.SCHEME_CONTENT.equals(tree.getScheme())
                    || !DocumentsContract.isTreeUri(tree))
                throw new IOException("Выбери папку в системном проводнике.");
            if ((flags & KassaActivity.READ_WRITE) != KassaActivity.READ_WRITE)
                throw new IOException("Для папки нужен доступ на чтение и запись.");
            try {
                resolver.takePersistableUriPermission(tree, KassaActivity.READ_WRITE);
                String label = validateFolder(tree);
                writer();
                SyncLinkHistory history = files.load(SCOPE);
                history.select(new SyncLinkHistory.Link(tree.toString(), label));
                files.save(SCOPE, history);
                return info();
            } finally { files.pruneGrants(); }
        }
    }

    JSONObject unlink() throws Exception {
        files.unlink(SCOPE);
        return null;
    }

    JSONObject step(boolean redo) throws Exception {
        synchronized (AndroidSyncPreferences.LOCK) {
            SyncLinkHistory history = files.load(SCOPE);
            SyncLinkHistory.Link target = history.target(redo);
            if (target != null) validateFolder(Uri.parse(target.uri));
            history.step(redo);
            files.save(SCOPE, history);
            return info();
        }
    }

    private void requireGrant(Uri tree) throws IOException {
        if (!files.hasGrant(tree)) throw new IOException("Доступ к папке утрачен. Выбери её ещё раз.");
    }

    private String validateFolder(Uri tree) throws IOException {
        requireGrant(tree);
        String rootId = DocumentsContract.getTreeDocumentId(tree);
        Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, rootId);
        String[] fields = {Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_FLAGS};
        String label;
        try (Cursor row = resolver.query(root, fields, null, null, null)) {
            if (row == null || !row.moveToFirst() || !Document.MIME_TYPE_DIR.equals(row.getString(1)))
                throw new IOException("Выбранная папка недоступна.");
            if ((row.getInt(2) & Document.FLAG_DIR_SUPPORTS_CREATE) == 0)
                throw new IOException("Выбери папку, в которой можно создавать файлы.");
            label = row.getString(0);
        }
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, rootId);
        try (Cursor entries = resolver.query(children, new String[]{Document.COLUMN_DOCUMENT_ID}, null, null, null)) {
            if (entries == null || entries.getExtras().getString(DocumentsContract.EXTRA_ERROR) != null)
                throw new IOException("Не удалось прочитать содержимое папки.");
            entries.moveToFirst(); // Exercise providers that defer the query until the first cursor access.
        }
        return label == null || label.isEmpty() ? "Папка списков" : label;
    }
}
