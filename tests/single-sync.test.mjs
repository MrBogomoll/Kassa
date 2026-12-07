import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { backupText, change, collectEvents, DEFAULT_LIST, ledger, readListBackup } from "../web/model.mjs";
import { createSingleFileSync } from "../web/single-sync.mjs";

const jan = change(ledger([]), "month", "2026-01", {});
const feb = change(ledger([]), "month", "2026-02", {});
const hash = text => createHash("sha256").update(text).digest("hex");

function device(file) {
  const entry = { ...DEFAULT_LIST };
  const local = { records: [], writes: 0, downloads: 0 };
  const engine = createSingleFileSync({
    catalog: {
      syncEntries: async () => [entry],
      mergeLifecycle: async (_, revision) => {
        entry.listLifecycle = Math.max(entry.listLifecycle || 0, revision);
        return entry;
      }
    },
    connectDatabase: async () => ({
      count: async () => local.records.length,
      append: async events => (local.records = collectEvents(local.records, events)),
      close() {}
    }),
    hostCall: async (action, args) => {
      if (action === "syncInfo") return { label: "Список.json" };
      if (action === "readSync") {
        const currentHash = hash(file.text);
        if (args.ifHash === currentHash) return { unchanged: true, hash: currentHash };
        local.downloads++;
        return { text: file.text, hash: currentHash };
      }
      assert.equal(action, "writeSync");
      file.beforeWrite?.();
      if (hash(file.text) !== args.hash) return { changed: true };
      file.text = args.text;
      local.writes++;
      return { hash: hash(file.text) };
    }
  });
  return { local, entry, engine };
}

test("an individual file propagates trash and restore, including when there is no selected list", async () => {
  const file = { text: backupText([jan], DEFAULT_LIST) };
  const pc = device(file), phone = device(file);
  pc.entry.listLifecycle = 1;
  assert.deepEqual((await pc.engine.run()).warnings, []);
  assert.equal(readListBackup(file.text).listLifecycle, 1);
  assert.deepEqual((await phone.engine.run("default")).changedIds, ["default"]);
  assert.equal(phone.entry.listLifecycle, 1);
  phone.entry.listLifecycle = 2;
  await phone.engine.run();
  await pc.engine.run();
  assert.equal(pc.entry.listLifecycle, 2);
  assert.deepEqual(pc.local.records, [jan]);
  const n = pc.local.downloads;
  await pc.engine.run();
  assert.equal(pc.local.downloads, n);
});

test("hiding a list is local, a conflicting file write is retried without losing records", async () => {
  const file = { text: backupText([], DEFAULT_LIST) };
  const pc = device(file);
  pc.entry.hidden = true;
  await pc.engine.run("default");
  assert.equal(pc.local.downloads, 0);
  delete pc.entry.hidden;
  pc.local.records = [jan];
  file.beforeWrite = () => {
    file.text = backupText([feb], DEFAULT_LIST, 1);
    delete file.beforeWrite;
  };
  assert.deepEqual((await pc.engine.run("default")).warnings, []);
  const backup = readListBackup(file.text);
  assert.equal(backup.listLifecycle, 1);
  assert.deepEqual(backup.events, collectEvents([jan, feb]));
  assert.equal(pc.local.writes, 1);
});

test("a link to another list cannot import or overwrite its contents", async () => {
  const file = { text: backupText([feb], { id: "list-" + "a".repeat(32), name: "Другая касса" }) };
  const pc = device(file);
  pc.entry.listLifecycle = 1;
  assert.match((await pc.engine.run()).warnings.join(" "), /Другая касса/);
  assert.equal(pc.local.writes, 0);
  assert.deepEqual(pc.local.records, []);
});
