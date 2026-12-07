package com.mrbogomoll.kassaledger;

import org.json.JSONArray;
import org.json.JSONObject;

public final class CloudFileSelectionTest {
    private static final String NAMED = "list-aaaa0000bbbb1111cccc2222dddd3333";
    private interface Checked { void run() throws Exception; }

    private static void rejected(Checked action) throws Exception {
        try { action.run(); }
        catch (Exception expected) { return; }
        throw new AssertionError("Expected the selection to be rejected");
    }

    private static JSONObject backup(int schema, String id) throws Exception {
        JSONObject data = new JSONObject().put("format", "kassa-ledger").put("schema", schema)
                .put("events", new JSONArray());
        if (id != null) data.put("list", new JSONObject().put("id", id).put("name", "Test"));
        return data;
    }

    private static void expectScope(JSONObject data, String expected) throws Exception {
        String scope = CloudFileSelection.scopeOf(data.toString());
        if (!expected.equals(scope)) throw new AssertionError("Unexpected backup scope: " + scope);
    }

    public static void main(String[] args) throws Exception {
        for (int version = 1; version <= 3; version++) {
            expectScope(backup(version, null), "");
            expectScope(backup(version, "default"), "");
            final int legacy = version;
            rejected(() -> CloudFileSelection.scopeOf(backup(legacy, NAMED).toString()));
        }
        expectScope(backup(4, NAMED), NAMED + ":");
        for (JSONObject data : new JSONObject[] {
                backup(4, null), backup(4, "default"), backup(4, "not-an-id"),
                backup(2, null).put("list", JSONObject.NULL), backup(0, null), backup(5, NAMED),
                backup(4, NAMED).put("format", "another-app"), backup(4, NAMED).put("events", "[]")
        }) rejected(() -> CloudFileSelection.scopeOf(data.toString()));
        rejected(() -> CloudFileSelection.scopeOf("{invalid"));

        String scope = NAMED + ":";
        long opened = 1000000L;
        CloudFileSelection first = new CloudFileSelection("content://test/list", "google", scope, "first-hash", opened);
        CloudFileSelection other = new CloudFileSelection("content://test/list", "google", scope, "first-hash", opened);
        first.require(first.ticket, scope, opened + 1000);
        first.checkHash("first-hash");
        rejected(() -> first.require(other.ticket, scope, opened + 1000));
        rejected(() -> first.require(first.ticket, "", opened + 1000));
        rejected(() -> first.require(first.ticket, scope, opened + 10 * 60 * 1000 + 1));
        rejected(() -> first.checkHash("modified-hash"));
        System.out.println("Cloud selection verifies backup identity, ticket ownership, expiry and file revisions");
    }
}
