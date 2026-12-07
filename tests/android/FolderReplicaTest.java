package com.mrbogomoll.kassaledger;

import org.json.JSONObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

public final class FolderReplicaTest {
    private static final String ID = "list-11111111111111111111111111111111";
    private static final String WRITER = "22222222222222222222222222222222";
    private static final String NAME = "Kassa-" + ID + "-" + WRITER + ".json";

    private static final class MemoryFiles implements FolderReplica.Documents {
        final Map<String, byte[]> files = new HashMap<>();
        boolean failNextWrite;
        int writes;
        public String find(String name) { return files.containsKey(name) ? name : null; }
        public String create(String name) {
            if (files.putIfAbsent(name, new byte[0]) != null) throw new AssertionError("replaced existing");
            return name;
        }
        public byte[] read(String ref) { return files.get(ref); }
        public void write(String ref, byte[] data) throws IOException {
            writes++;
            if (failNextWrite) {
                failNextWrite = false;
                files.put(ref, Arrays.copyOf(data, 12));
                throw new IOException("short upload");
            }
            files.put(ref, data);
        }
        public void removeNew(String ref) { files.remove(ref); }
    }

    public static void main(String[] args) throws Exception {
        MemoryFiles store = new MemoryFiles();
        byte[] first = backup(ID, "Первый"), next = backup(ID, "Обновление");
        String firstHash = FolderReplica.hash(first);
        check(FolderReplica.save(store, WRITER, ID, first, null).getString("hash").equals(firstHash));
        check(store.files.containsKey(NAME));
        check(FolderReplica.save(store, WRITER, ID, next, null).getBoolean("changed"));
        check(FolderReplica.save(store, WRITER, ID, next, FolderReplica.hash(next)).getBoolean("changed"));
        check(store.writes == 1 && Arrays.equals(store.read(NAME), first));
        store.failNextWrite = true;
        rejected(() -> FolderReplica.save(store, WRITER, ID, next, firstHash));
        check(Arrays.equals(store.read(NAME), first));
        FolderReplica.save(store, WRITER, ID, next, firstHash);
        check(Arrays.equals(store.read(NAME), next));
        int writes = store.writes;
        FolderReplica.save(store, WRITER, ID, next, FolderReplica.hash(next));
        check(writes == store.writes);
        byte[] other = backup("list-33333333333333333333333333333333", "Другой");
        store.files.put(NAME, other);
        rejected(() -> FolderReplica.save(store, WRITER, ID, first, FolderReplica.hash(other)));
        check(Arrays.equals(store.read(NAME), other));
        byte[] corrupt = "{".getBytes(StandardCharsets.UTF_8);
        store.files.put(NAME, corrupt);
        rejected(() -> FolderReplica.save(store, WRITER, ID, first, FolderReplica.hash(corrupt)));
        check(Arrays.equals(store.read(NAME), corrupt));
        rejected(() -> FolderReplica.save(store, WRITER, "../other", first, null));
        store.files.clear();
        store.failNextWrite = true;
        rejected(() -> FolderReplica.save(store, WRITER, ID, first, null));
        check(store.files.isEmpty());
    }

    private static byte[] backup(String id, String name) throws Exception {
        return new JSONObject().put("format", "kassa-ledger").put("schema", 4)
                .put("list", new JSONObject().put("id", id).put("name", name)).put("events", new org.json.JSONArray())
                .toString().getBytes(StandardCharsets.UTF_8);
    }
    private static void check(boolean value) { if (!value) throw new AssertionError(); }
    private interface Operation { void run() throws Exception; }
    private static void rejected(Operation op) throws Exception {
        try { op.run(); } catch (Exception expected) { return; }
        throw new AssertionError("expected rejection");
    }
}
