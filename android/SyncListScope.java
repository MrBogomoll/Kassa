package com.mrbogomoll.kassaledger;

import org.json.JSONObject;
import java.io.IOException;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

final class SyncListScope {
    private static final Pattern LIST_ID = Pattern.compile("list-[0-9a-f]{32}");

    static String from(JSONObject request) throws IOException {
        return fromId(request.has("listId") ? request.opt("listId") : "default");
    }

    static String fromId(Object id) throws IOException {
        if ("default".equals(id)) return "";
        if (!(id instanceof String) || !LIST_ID.matcher((String) id).matches())
            throw new IOException("Неизвестный список.");
        return id + ":";
    }

    static Set<String> all(Map<String, ?> settings) {
        Set<String> scopes = new HashSet<>();
        scopes.add(""); // The original list keeps its stored selections and grants.
        for (String key : settings.keySet()) {
            int split = key.indexOf(':');
            if (split < 0) continue;
            String field = key.substring(split + 1);
            if (!("sync-history".equals(field) || "sync-uri".equals(field))) continue;
            String id = key.substring(0, split);
            if (LIST_ID.matcher(id).matches()) scopes.add(id + ":");
        }
        return scopes;
    }

    static void requireAvailable(String scope, String target, Map<String, ?> settings) throws IOException {
        for (String other : all(settings))
            if (!scope.equals(other) && target.equals(settings.get(other + "sync-uri")))
                throw new IOException("Этот файл уже выбран для другого списка. Выбери отдельный файл.");
    }
}
