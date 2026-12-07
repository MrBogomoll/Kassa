package com.mrbogomoll.kassaledger;

import org.json.JSONObject;

import java.io.IOException;
import java.util.UUID;

// The web UI receives only the ticket. The URI remains bound to the document
// chosen by the user and may be used only with the list read from that file.
final class CloudFileSelection {
    final String ticket = UUID.randomUUID().toString();
    final String uri, provider, scope, hash;
    private final long openedAt;

    CloudFileSelection(String uri, String provider, String scope, String hash, long openedAt) {
        this.uri = uri;
        this.provider = provider;
        this.scope = scope;
        this.hash = hash;
        this.openedAt = openedAt;
    }

    void require(String candidate, String requestedScope, long now) throws IOException {
        if (!ticket.equals(candidate) || now < openedAt || now - openedAt > 10 * 60_000L)
            throw new IOException("Срок выбора файла истёк. Выбери его ещё раз.");
        if (!scope.equals(requestedScope)) throw new IOException("Выбран файл другого списка.");
    }

    void checkHash(String current) throws IOException {
        if (!hash.equals(current)) throw new IOException("Облачный файл изменился. Открой его ещё раз.");
    }

    static String provider(String value) throws IOException {
        if ("yandex".equals(value) || "google".equals(value) || "onedrive".equals(value)) return value;
        throw new IOException("Выбери поддерживаемое облако.");
    }

    static String scopeOf(String text) throws Exception {
        JSONObject data = new JSONObject(text.startsWith("\uFEFF") ? text.substring(1) : text);
        Object version = data.opt("schema");
        if (!"kassa-ledger".equals(data.opt("format")) || !(version instanceof Number)
                || data.optJSONArray("events") == null) throw new IOException("Выбери файл списка «Кассы».");
        double schema = ((Number) version).doubleValue();
        if (schema != 1 && schema != 2 && schema != 3 && schema != 4) throw new IOException("Неизвестная версия файла кассы.");
        if (schema < 4 && !data.has("list")) return "";
        JSONObject list = data.optJSONObject("list");
        if (list == null) throw new IOException("В файле отсутствует идентификатор списка.");
        String scope = SyncListScope.fromId(list.opt("id"));
        if ((schema == 4) == scope.isEmpty()) throw new IOException("Версия файла не соответствует его списку.");
        return scope;
    }
}
