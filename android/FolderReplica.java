package com.mrbogomoll.kassaledger;

import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

final class FolderReplica {
    interface Documents {
        String find(String name) throws Exception;
        String create(String name) throws Exception;
        byte[] read(String ref) throws Exception;
        void write(String ref, byte[] bytes) throws Exception;
        void removeNew(String ref) throws Exception;
    }

    static String hash(byte[] bytes) throws Exception {
        return StableRelease.hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    static JSONObject save(Documents documents, String writer, String id, byte[] next, String expected) throws Exception {
        String scope = SyncListScope.fromId(id);
        if (!writer.matches("[a-f0-9]{32}") || !scope.equals(scopeOf(next)))
            throw new IOException("Данные не соответствуют выбранному списку.");
        if (expected != null && !expected.matches("[a-f0-9]{64}")) throw new IOException("Неверная версия файла.");
        String name = "Kassa-" + id + "-" + writer + ".json";
        String ref = documents.find(name);
        boolean create = ref == null;
        if (create && expected != null) return new JSONObject().put("changed", true);
        if (create) ref = documents.create(name);
        byte[] previous = documents.read(ref);
        String nextHash = hash(next);
        if (Arrays.equals(previous, next)) return new JSONObject().put("hash", nextHash);
        if (create ? previous.length != 0 : expected == null || !expected.equals(hash(previous)))
            return new JSONObject().put("changed", true);
        if (!create && !scope.equals(scopeOf(previous)))
            throw new IOException("Имя файла занято другим списком. Исходный файл сохранён.");
        try {
            documents.write(ref, next);
            if (!Arrays.equals(next, documents.read(ref))) throw new IOException("Хранилище не подтвердило полную запись списка.");
        } catch (Exception failure) {
            // SAF does not guarantee an atomic replace. Roll back only our identifiable
            // partial write; a different, complete writer's data must be left alone.
            try {
                byte[] after = documents.read(ref);
                if (Arrays.equals(after, next)) return new JSONObject().put("hash", nextHash);
                if (isPartial(next, after)) {
                    if (create) documents.removeNew(ref);
                    else documents.write(ref, previous);
                }
            } catch (Exception recovery) { failure.addSuppressed(recovery); }
            throw failure;
        }
        return new JSONObject().put("hash", nextHash);
    }

    private static String scopeOf(byte[] bytes) throws Exception {
        return CloudFileSelection.scopeOf(new String(bytes, StandardCharsets.UTF_8));
    }

    private static boolean isPartial(byte[] complete, byte[] observed) {
        if (observed.length >= complete.length) return false;
        for (int i = 0; i < observed.length; i++) if (observed[i] != complete[i]) return false;
        return true;
    }
}
