package com.mrbogomoll.kassaledger;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Objects;
import java.util.Set;

final class SyncLinkHistory {
    private static final int LIMIT = 20;
    static final class Link {
        final String uri, label;
        Link(String uri, String label) { this.uri = uri; this.label = label; }
    }

    private final ArrayList<Link> links = new ArrayList<>();
    private int index;

    static SyncLinkHistory load(String json, String uri, String label) {
        SyncLinkHistory history = new SyncLinkHistory();
        if (json != null) {
            try {
                JSONObject stored = new JSONObject(json);
                JSONArray items = stored.getJSONArray("links");
                int index = stored.getInt("index");
                if (items.length() <= LIMIT + 1 && index >= 0 && index < items.length()) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject item = items.isNull(i) ? null : items.getJSONObject(i);
                        history.links.add(item == null ? null : new Link(item.getString("uri"), item.getString("label")));
                    }
                    history.index = index;
                    if (Objects.equals(address(history.current()), uri)) return history;
                }
            } catch (JSONException ignored) { /* Preserve the active link if older local history is unreadable. */ }
        }
        history.links.clear();
        history.links.add(uri == null ? null : new Link(uri, label == null ? "Общий файл" : label));
        history.index = 0;
        return history;
    }

    private static String address(Link link) { return link == null ? null : link.uri; }
    Link current() { return links.get(index); }
    boolean canUndo() { return index > 0; }
    boolean canRedo() { return index + 1 < links.size(); }
    Link target(boolean redo) throws IOException {
        if (redo ? !canRedo() : !canUndo()) throw new IOException("Для общего файла больше нет таких изменений.");
        return links.get(index + (redo ? 1 : -1));
    }
    void step(boolean redo) throws IOException { target(redo); index += redo ? 1 : -1; }

    void select(Link next) {
        if (Objects.equals(address(current()), address(next))) {
            links.set(index, next);
            return;
        }
        links.subList(index + 1, links.size()).clear();
        links.add(next);
        if (links.size() > LIMIT + 1) links.remove(0);
        index = links.size() - 1;
    }

    Set<String> retainedUris() {
        Set<String> retained = new HashSet<>();
        for (Link link : links) if (link != null) retained.add(link.uri);
        return retained;
    }

    String encode() throws JSONException {
        JSONArray items = new JSONArray();
        for (Link link : links) items.put(link == null ? JSONObject.NULL : new JSONObject().put("uri", link.uri).put("label", link.label));
        return new JSONObject().put("links", items).put("index", index).toString();
    }
}
