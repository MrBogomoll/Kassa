package com.mrbogomoll.kassaledger;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

final class AndroidFolderDocuments {
    private final KassaActivity activity;
    private final ContentResolver resolver;
    private final AndroidFolderPreference preference;
    private Map<String, Child> lastScan = new HashMap<>();
    private String lastKey;

    AndroidFolderDocuments(KassaActivity activity, AndroidFolderPreference preference) {
        this.activity = activity;
        this.resolver = activity.getContentResolver();
        this.preference = preference;
    }

    Object run(JSONObject request) throws Exception {
        // Also serializes two Activity instances during lifecycle changes.
        synchronized (AndroidSyncPreferences.LOCK) {
            String action = request.getString("action");
            switch (action) {
                case "folderInfo": return preference.info();
                case "folderHistory": return preference.history();
                case "folderUnlink": return preference.unlink();
                case "folderStep": {
                    String direction = request.getString("direction");
                    if (!"undo".equals(direction) && !"redo".equals(direction)) throw new IOException("Неизвестное действие с историей.");
                    return preference.step("redo".equals(direction));
                }
            }
            String key = request.getString("key");
            Uri tree = preference.requireTree(key);
            if ("folderScan".equals(action)) {
                lastScan = children(tree, key);
                lastKey = key;
                JSONArray files = new JSONArray();
                for (Child item : lastScan.values()) files.put(new JSONObject().put("name", item.name).put("ref", item.ref));
                return new JSONObject().put("files", files);
            }
            if ("folderRead".equals(action)) {
                String ref = request.getString("ref");
                Child item = key.equals(lastKey) ? lastScan.get(ref) : null;
                if (item == null || !stillDirect(tree, item)) {
                    lastScan = children(tree, key);
                    lastKey = key;
                    item = lastScan.get(ref);
                }
                if (item == null) throw new IOException("Файл перемещён или удалён. Обнови папку ещё раз.");
                byte[] bytes = readBytes(item.uri(tree));
                String hash = FolderReplica.hash(bytes);
                JSONObject result = new JSONObject().put("hash", hash);
                if (hash.equals(request.optString("ifHash"))) return result.put("unchanged", true);
                return result.put("text", new String(bytes, StandardCharsets.UTF_8));
            }
            if ("folderWrite".equals(action)) {
                if (!request.has("expectedHash")) throw new IOException("Не указана исходная версия списка.");
                String expected = request.isNull("expectedHash") ? null : request.getString("expectedHash");
                return FolderReplica.save(new WritableTree(tree, key), preference.writer(), request.getString("listId"),
                        KassaActivity.exportBytes(request), expected);
            }
            throw new IOException("Неизвестное действие с папкой.");
        }
    }

    private static final class Child {
        final String id, name, ref;
        Child(String id, String name, String ref) { this.id = id; this.name = name; this.ref = ref; }
        Uri uri(Uri tree) { return DocumentsContract.buildDocumentUriUsingTree(tree, id); }
    }

    private Map<String, Child> children(Uri tree, String key) throws Exception {
        Map<String, Child> result = new HashMap<>();
        String root = DocumentsContract.getTreeDocumentId(tree);
        Uri listing = DocumentsContract.buildChildDocumentsUriUsingTree(tree, root);
        String[] fields = {Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE};
        try (Cursor rows = resolver.query(listing, fields, null, null, null)) {
            if (rows == null) throw new IOException("Не удалось прочитать папку.");
            while (rows.moveToNext()) {
                String id = rows.getString(0), name = rows.getString(1);
                if (id == null || id.equals(root) || name == null || !name.toLowerCase(Locale.ROOT).endsWith(".json")
                        || Document.MIME_TYPE_DIR.equals(rows.getString(2))) continue;
                String ref = FolderReplica.hash((key + "\u0000" + id).getBytes(StandardCharsets.UTF_8));
                result.put(ref, new Child(id, name, ref));
            }
            if (rows.getExtras().getBoolean(DocumentsContract.EXTRA_LOADING)
                    || rows.getExtras().getString(DocumentsContract.EXTRA_ERROR) != null)
                throw new IOException("Облако ещё не вернуло полное содержимое папки. Попробуй снова.");
        }
        return result;
    }

    private boolean stillDirect(Uri tree, Child item) {
        if (Build.VERSION.SDK_INT < 26) return false;
        try {
            DocumentsContract.Path path = DocumentsContract.findDocumentPath(resolver, item.uri(tree));
            if (path == null) return false;
            List<String> ids = path.getPath();
            return ids.size() == 2 && DocumentsContract.getTreeDocumentId(tree).equals(ids.get(0)) && item.id.equals(ids.get(1));
        } catch (IOException | UnsupportedOperationException | IllegalArgumentException unsupported) {
            // Older and some cloud providers implement enumeration but not findDocumentPath.
            return false;
        }
    }

    private byte[] readBytes(Uri document) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        activity.readDocument(document, output, null);
        return output.toByteArray();
    }

    private final class WritableTree implements FolderReplica.Documents {
        private final Uri tree;
        private final String key;
        private Map<String, Child> entries;

        WritableTree(Uri tree, String key) throws Exception {
            this.tree = tree;
            this.key = key;
            entries = children(tree, key);
        }

        @Override public String find(String name) throws IOException {
            String found = null;
            for (Child child : entries.values()) {
                if (!child.name.equalsIgnoreCase(name)) continue;
                if (found != null || !child.name.equals(name)) throw new IOException("В папке несколько вариантов имени файла списка.");
                found = child.ref;
            }
            return found;
        }

        @Override public String create(String name) throws Exception {
            Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
            Uri made = DocumentsContract.createDocument(resolver, root, "application/json", name);
            if (made == null || !tree.getAuthority().equals(made.getAuthority())) throw new IOException("Облако не создало файл списка.");
            String id = DocumentsContract.getDocumentId(made);
            String ref = FolderReplica.hash((key + "\u0000" + id).getBytes(StandardCharsets.UTF_8));
            if (entries.containsKey(ref)) throw new IOException("Имя уже занято. Обнови папку ещё раз.");
            entries = children(tree, key);
            Child created = entries.get(ref);
            if (created == null) throw new IOException("Созданный файл пока не появился в папке. Обнови её ещё раз.");
            if (!created.name.equals(name) || !ref.equals(find(name))) {
                if (read(ref).length == 0) removeNew(ref);
                throw new IOException("Имя файла занято. Обнови папку ещё раз.");
            }
            return ref;
        }

        @Override public byte[] read(String ref) throws IOException { return readBytes(entries.get(ref).uri(tree)); }
        @Override public void write(String ref, byte[] bytes) throws IOException { activity.write(entries.get(ref).uri(tree), bytes); }
        @Override public void removeNew(String ref) throws IOException {
            if (!DocumentsContract.deleteDocument(resolver, entries.get(ref).uri(tree))) throw new IOException("Не удалось убрать пустой файл.");
        }
    }
}
