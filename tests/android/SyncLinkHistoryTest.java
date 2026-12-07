package com.mrbogomoll.kassaledger;

import java.io.IOException;
import java.util.Objects;

/** Run on a JVM with org.json available or as part of an Android test harness. */
public final class SyncLinkHistoryTest {
    private static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }

    private static SyncLinkHistory.Link file(String name) {
        return new SyncLinkHistory.Link("content://cloud/document/" + name, name);
    }

    private static void active(SyncLinkHistory h, String name) {
        check(Objects.equals(name, h.current() == null ? null : h.current().label));
    }

    public static void main(String[] args) throws Exception {
        SyncLinkHistory history = SyncLinkHistory.load(null, null, null);
        check(!history.canUndo() && !history.canRedo());
        history.select(file("A"));
        history.select(file("B"));
        history.select(null);
        history.step(false); active(history, "B");
        history.step(false); active(history, "A");
        history = SyncLinkHistory.load(history.encode(), file("A").uri, "A");
        check(history.canRedo() && history.canUndo());
        history.select(file("A"));
        check(history.canRedo());
        history.select(file("C"));
        active(history, "C");
        check(!history.canRedo() && !history.retainedUris().contains(file("B").uri));
        history.step(false);
        history.step(false);
        active(history, null);
        check(!history.canUndo());
        try { history.step(false); throw new AssertionError(); } catch (IOException expected) { }
        history.step(true); active(history, "A");
        history.step(true); active(history, "C");
        history = SyncLinkHistory.load(null, file("legacy").uri, "legacy");
        active(history, "legacy");
        history.select(null);
        history.step(false); active(history, "legacy");
        for (int i = 0; i < 50; i++) history.select(file(String.valueOf(i)));
        check(history.retainedUris().size() == 21 && !history.retainedUris().contains(file("28").uri));
        int steps = 0;
        while (history.canUndo()) { history.step(false); steps++; }
        check(steps == 20);
        active(history, "29");
        check(!history.canUndo() && history.canRedo());
        active(SyncLinkHistory.load("{}", file("legacy").uri, "legacy"), "legacy");
        active(SyncLinkHistory.load(history.encode(), file("actual").uri, "actual"), "actual");
        System.out.println("Sync file selection, clearing, branch, relaunch, migration and grant retention passed");
    }
}
