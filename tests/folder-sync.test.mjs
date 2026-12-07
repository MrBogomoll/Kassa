import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createFolderSync } from "../web/folder-sync.mjs";
import { removedListState, selectVisibleList, setListState } from "../web/list-lifecycle.mjs";
import { backupText, change, collectEvents, DEFAULT_LIST, ledger, readListBackup } from "../web/model.mjs";

const alpha = { id: "list-" + "1".repeat(32), name: "Альфа" };
const beta = { id: "list-" + "2".repeat(32), name: "Бета" };
const writerA = "a".repeat(32), writerB = "b".repeat(32);
const march = change(ledger([]), "month", "2026-03", {});
const april = change(ledger([]), "month", "2026-04", {});
const may = change(ledger([]), "month", "2026-05", {});
const sha = text => createHash("sha256").update(text).digest("hex");
const replica = (id, writer) => "Kassa-" + id + "-" + writer + ".json";

function device(files, writer) {
  const catalog = new Map([[DEFAULT_LIST.id, { ...DEFAULT_LIST }]]);
  const journals = new Map();
  const calls = { reads: 0, appends: 0, writes: 0 };
  const errors = new Set();
  let beforeWrite;
  const native = async (action, args) => {
    if (action === "folderScan") return { files: [...files.keys()].map(name => ({ name, ref: name })) };
    if (action === "folderRead") {
      if (errors.has(args.ref)) throw new Error("Нет доступа");
      const text = files.get(args.ref);
      const hash = sha(text);
      return args.ifHash === hash ? { unchanged: true, hash } : { text, hash };
    }
    assert.equal(action, "folderWrite");
    const name = replica(args.listId, writer);
    if (beforeWrite) { const callback = beforeWrite; beforeWrite = null; callback(name); }
    const old = files.get(name);
    if ((old === undefined ? null : sha(old)) !== args.expectedHash) return { changed: true };
    calls.writes++;
    files.set(name, args.text);
    return { hash: sha(args.text) };
  };
  const engine = createFolderSync({
    hostCall: native,
    catalog: {
      syncEntries: async () => [...catalog.values()],
      mergeLifecycle: async (list, rev) => {
        const entry = { ...list, ...catalog.get(list.id) };
        entry.listLifecycle = Math.max(entry.listLifecycle || 0, rev);
        catalog.set(list.id, entry);
        return entry;
      },
      ensure: async list => { if (!catalog.has(list.id)) catalog.set(list.id, list); }
    },
    connectDatabase: async id => ({
      count: async () => journals.get(id)?.length || 0,
      read: async () => { calls.reads++; return journals.get(id) || []; },
      append: async rows => {
        calls.appends++;
        const merged = collectEvents(journals.get(id) || [], rows);
        journals.set(id, merged);
        return merged;
      },
      close() {}
    })
  });
  return {
    catalog, journals, calls, errors,
    writeDuringSave: callback => { beforeWrite = callback; },
    run: (key = "tree") => engine.run({ key, writer, label: "Общее" })
  };
}

test("two devices discover inactive and empty lists, merge changes both ways and keep separate writer files", async () => {
  const files = new Map();
  const pc = device(files, writerA), phone = device(files, writerB);
  pc.catalog.set(alpha.id, alpha);
  pc.catalog.set(beta.id, beta);
  pc.journals.set(alpha.id, [march]);
  assert.equal((await pc.run()).lists, 3);
  assert.equal(files.size, 3);
  assert.deepEqual((await phone.run()).warnings, []);
  assert.equal(phone.catalog.size, 3);
  assert.equal(phone.calls.writes, 0);
  const reads = phone.calls.reads, appends = phone.calls.appends;
  assert.equal((await phone.run()).lists, 3);
  assert.equal(phone.calls.reads, reads);
  assert.equal(phone.calls.appends, appends);
  pc.journals.set(alpha.id, [march, april]);
  phone.journals.set(alpha.id, [march, may]);
  await pc.run();
  await phone.run();
  const result = await pc.run();
  assert.ok(result.changedIds.includes(alpha.id));
  assert.equal(files.size, 4);
  assert.deepEqual(pc.journals.get(alpha.id), collectEvents([march, april, may]));
  assert.deepEqual(phone.journals.get(alpha.id), pc.journals.get(alpha.id));
});

test("a stale backup cannot resurrect a trashed list and a later restore survives old tombstones", async () => {
  const files = new Map(), pc = device(files, writerA), phone = device(files, writerB);
  pc.journals.set(DEFAULT_LIST.id, [march]);
  await pc.run();
  await phone.run();
  setListState(pc.catalog.get(DEFAULT_LIST.id), "trash");
  await pc.run();
  const trashed = files.get(replica(DEFAULT_LIST.id, writerA));
  assert.equal(readListBackup(trashed).listLifecycle, 1);
  files.set("старая копия.json", backupText([april]));
  assert.ok((await phone.run()).changedIds.includes(DEFAULT_LIST.id));
  assert.equal(removedListState(phone.catalog.get(DEFAULT_LIST.id)), "trashed");
  assert.deepEqual(phone.journals.get(DEFAULT_LIST.id), collectEvents([march, april]));
  const writes = phone.calls.writes;
  await phone.run();
  assert.equal(phone.calls.writes, writes);
  // A fresh installation assigned its usual default list must receive the deletion, too.
  const fresh = device(files, "c".repeat(32));
  await fresh.run();
  assert.equal(removedListState(fresh.catalog.get(DEFAULT_LIST.id)), "trashed");
  setListState(phone.catalog.get(DEFAULT_LIST.id), "restore");
  await phone.run();
  files.set("старая отметка.json", trashed);
  await fresh.run();
  await pc.run();
  assert.equal(pc.catalog.get(DEFAULT_LIST.id).listLifecycle, 2);
  assert.equal(removedListState(fresh.catalog.get(DEFAULT_LIST.id)), null);
  assert.deepEqual(pc.journals.get(DEFAULT_LIST.id), phone.journals.get(DEFAULT_LIST.id));
});

test("local hiding survives discovery and never affects another device", async () => {
  const files = new Map(), pc = device(files, writerA), phone = device(files, writerB);
  pc.catalog.set(alpha.id, { ...alpha });
  pc.journals.set(alpha.id, [march]);
  await pc.run();
  await phone.run();
  setListState(phone.catalog.get(alpha.id), "hide");
  pc.journals.set(alpha.id, [march, april]);
  await pc.run();
  await phone.run();
  assert.equal(removedListState(phone.catalog.get(alpha.id)), "hidden");
  assert.equal(removedListState(pc.catalog.get(alpha.id)), null);
  assert.deepEqual(phone.journals.get(alpha.id), [march]);
  setListState(phone.catalog.get(alpha.id), "restore");
  await phone.run();
  assert.deepEqual(phone.journals.get(alpha.id), collectEvents([march, april]));
  assert.equal(phone.catalog.get(alpha.id).listLifecycle, undefined);
});

test("removing the last list leaves an empty selection and restoration selects it again", () => {
  const entry = { ...DEFAULT_LIST }, catalog = { lists: [entry], selected: entry.id };
  setListState(entry, "trash");
  setListState(entry, "trash");
  selectVisibleList(catalog);
  assert.equal(catalog.selected, null);
  assert.equal(entry.listLifecycle, 1);
  setListState(entry, "restore");
  setListState(entry, "restore");
  selectVisibleList(catalog);
  assert.equal(catalog.selected, entry.id);
  assert.equal(entry.listLifecycle, 2);
});

test("b4 exports and old default backups are imported, foreign JSON is ignored and original files stay unmodified", async () => {
  const legacy = JSON.stringify({ format: "kassa-ledger", schema: 1, events: [march] });
  const files = new Map([["old.json", legacy], ["проект.json", backupText([april], alpha)], ["Kassa-tools.json", '{"setting":1}']]);
  const peer = device(files, writerA);
  assert.deepEqual((await peer.run()).warnings, []);
  assert.equal(peer.calls.writes, 0);
  assert.ok(peer.catalog.has(alpha.id));
  assert.deepEqual(peer.journals.get(DEFAULT_LIST.id), [march]);
  files.delete("проект.json");
  await peer.run();
  assert.equal(files.get("old.json"), legacy);
  assert.deepEqual(readListBackup(files.get(replica(alpha.id, writerA))).events, [april]);
  files.clear();
  await peer.run("different-tree");
  assert.equal(files.size, 2);
});

test("corrupt or unreadable replicas never get overwritten and do not block an independent list", async () => {
  const name = replica(alpha.id, writerA), untouched = "{broken";
  const files = new Map([[name, untouched], ["Kassa-Бета.json", backupText([may], beta)]]);
  const peer = device(files, writerA);
  peer.catalog.set(alpha.id, alpha);
  peer.journals.set(alpha.id, [march]);
  assert.equal((await peer.run()).warnings.length, 1);
  assert.equal(files.get(name), untouched);
  assert.deepEqual(peer.journals.get(beta.id), [may]);
  peer.errors.add(name);
  assert.equal((await peer.run()).warnings.length, 1);
  assert.equal(files.get(name), untouched);
  files.set(name, backupText([], beta));
  peer.errors.clear();
  assert.equal((await peer.run()).warnings.length, 1);
  assert.equal(readListBackup(files.get(name)).list.id, beta.id);
});

test("conflicting event payloads with the same identity do not create a new catalog entry or mutate its journal", async () => {
  const collision = { ...march, key: "2026-02" };
  const files = new Map([["a.json", backupText([march], alpha)], ["b.json", backupText([collision], alpha)]]);
  const peer = device(files, writerA);
  assert.equal((await peer.run()).warnings.length, 1);
  assert.ok(!peer.catalog.has(alpha.id));
  assert.ok(!peer.journals.has(alpha.id));
});

test("a write collision re-reads the new remote snapshot before retrying", async () => {
  const files = new Map();
  const peer = device(files, writerA);
  peer.journals.set(DEFAULT_LIST.id, [march]);
  peer.writeDuringSave(name => files.set(name, backupText([april])));
  assert.deepEqual((await peer.run()).warnings, []);
  assert.deepEqual(readListBackup(files.get(replica(DEFAULT_LIST.id, writerA))).events, collectEvents([march, april]));
});
