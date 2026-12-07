package com.mrbogomoll.kassaledger;

import org.json.JSONObject;
import java.io.IOException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;

public final class SyncListScopeTest {
    private interface Checked { void run() throws Exception; }
    private static void rejected(Checked action) throws Exception {
        try { action.run(); } catch (IOException expected) { return; }
        throw new AssertionError("Expected the operation to be rejected");
    }

    public static void main(String[] args) throws Exception {
        String id = "list-aaaa0000bbbb1111cccc2222dddd3333";
        String another = "list-11110000222211113333222244443333";
        String a = SyncListScope.from(new JSONObject().put("listId", id));
        String b = SyncListScope.from(new JSONObject().put("listId", another));
        if (!SyncListScope.from(new JSONObject()).isEmpty()
                || !SyncListScope.from(new JSONObject().put("listId", "default")).isEmpty()
                || !a.equals(id + ":") || !b.equals(another + ":")) throw new AssertionError("Wrong scope");
        for (Object bad : new Object[] {JSONObject.NULL, "", 3, "default:", id.toUpperCase(java.util.Locale.ROOT), id + ":sync-uri"})
            rejected(() -> SyncListScope.from(new JSONObject().put("listId", bad)));

        Map<String, String> settings = new HashMap<>();
        settings.put("sync-uri", "content://cloud/old");
        settings.put(a + "sync-history", "history");
        settings.put(a + "sync-uri", "content://cloud/team");
        settings.put(b + "sync-history", "older selections");
        settings.put("unknown:sync-uri", "ignored");
        if (!SyncListScope.all(settings).equals(new HashSet<>(Arrays.asList("", a, b)))) throw new AssertionError("Lost a history");
        rejected(() -> SyncListScope.requireAvailable(b, "content://cloud/old", settings));
        rejected(() -> SyncListScope.requireAvailable("", "content://cloud/team", settings));
        SyncListScope.requireAvailable(a, "content://cloud/team", settings);
        SyncListScope.requireAvailable(b, "content://cloud/new", settings);
        settings.remove(a + "sync-uri");
        SyncListScope.requireAvailable(b, "content://cloud/team", settings);
        System.out.println("Default list compatibility and per-list native sync namespace checks passed");
    }
}
