import assert from "node:assert/strict";
import test from "node:test";
import { backupText, change, DEFAULT_LIST, FORMAT, ledger, listIdentity, MAX_LIST_NAME, readBackup, readListBackup } from "../web/model.mjs";

const named = { id: "list-" + "a1".repeat(16), name: "Совместные расходы" };
const journal = [change(ledger([]), "month", "2026-03", {})];

test("backups from an earlier version always identify the historical list", () => {
  for (const schema of [1, 2, 3]) {
    const legacy = JSON.stringify({ format: FORMAT, schema, events: journal });
    assert.deepEqual(readListBackup(legacy), { list: DEFAULT_LIST, events: journal });
    assert.deepEqual(readBackup(legacy), journal);
  }
});

test("the historical list includes its identity and retains a schema that stable 0.1.0 can read", () => {
  const text = backupText(journal);
  assert.deepEqual(JSON.parse(text), { format: FORMAT, schema: 1, list: DEFAULT_LIST, events: journal });
  assert.deepEqual(readListBackup(text), { list: DEFAULT_LIST, events: journal });
  assert.deepEqual(readBackup(text), journal);
});

test("named lists require a new schema even when they have no events", () => {
  for (const records of [[], journal]) {
    const copy = backupText(records, named);
    assert.equal(JSON.parse(copy).schema, 4);
    assert.deepEqual(readListBackup(copy), { list: named, events: records });
    assert.throws(() => readBackup(copy), /другому списку/);
  }
});

test("absent or malformed identity cannot replace a named list or a legacy import destination", () => {
  for (const [schema, list] of [[4, undefined], [4, DEFAULT_LIST], [4, {}], [4, { ...named, id: "bad" }],
    [4, { ...named, name: " " }], [1, named], [2, null], [3, { ...named, name: 18 }]]) {
    assert.throws(() => readListBackup(JSON.stringify({ format: FORMAT, schema, list, events: [] })));
  }
});

test("list names normalize whitespace and equivalent Unicode spellings", () => {
  const withSpaces = { id: named.id, name: " Приход   за  маи\u0306 " };
  assert.equal(listIdentity(withSpaces).name, "Приход за май");
  assert.equal(readListBackup(backupText([], withSpaces)).list.name, "Приход за май");
  for (const name of ["", "  ", 8, "a".repeat(MAX_LIST_NAME + 1), "ab\u0000c"]) {
    assert.throws(() => listIdentity({ id: named.id, name }));
  }
});
