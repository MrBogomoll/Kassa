import assert from "node:assert/strict";
import test from "node:test";
import { backupText, change, collectEvents, ledger, readBackup } from "../web/model.mjs";
import { actionAvailability, appendLedgerAction, newActionHistory, replayLedgerAction } from "../web/undo.mjs";

const month = "2026-09";
const person = { name: "Alex", terms: [{ from: month, to: null, role: "junior" }] };
const payment = { person: "alex", month, paid: 50000, waived: false, note: "" };
const initial = () => ({ records: [], history: newActionHistory() });
const step = (s, rows, label, mode) => appendLedgerAction(s.records, rows, s.history, label, mode);
const replay = (s, direction) => replayLedgerAction(s.records, s.history, direction);
const available = s => actionAvailability(s.records, s.history);
const view = s => ledger(s.records);
const setting = (s, day) => change(view(s), "setting", "collectionStartDay", { day });

test("a series of edits to one setting can be undone and redone repeatedly, including its creation", () => {
  let s = initial();
  for (const day of [4, 10, 15]) s = step(s, [setting(s, day)], "set " + day);
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const day of [10, 4, undefined]) {
      s = replay(s, "undo");
      assert.equal(view(s).items.setting.get("collectionStartDay")?.day, day);
    }
    assert.equal(available(s).undo, "");
    for (const day of [4, 10, 15]) {
      s = replay(s, "redo");
      assert.equal(view(s).items.setting.get("collectionStartDay").day, day);
    }
  }
  s = replay(s, "undo");
  const priorLength = s.records.length;
  s = step(s, [setting(s, 10)], "unchanged");
  assert.equal(s.records.length, priorLength);
  assert.equal(available(s).redo, "set 15");
  s = step(s, [setting(s, 9)], "new edit");
  assert.equal(available(s).redo, "");
});

test("newer remote heads and dependent payments survive attempts to undo their parent", () => {
  let s = initial();
  s = step(s, [setting(s, 8)], "setting");
  s = step(s, [change(view(s), "person", "alex", person), change(view(s), "month", month, {})], "roster");
  s = step(s, [change(view(s), "payment", "alex@" + month, payment)]);
  assert.equal(available(s).undoBlocked, "roster");
  assert.equal(available(s).undo, "setting");
  s = replay(s, "undo");
  assert.ok(view(s).items.person.has("alex"));
  assert.ok(view(s).items.payment.has("alex@" + month));
  assert.throws(() => replay(s, "undo"));
  s = step(s, [setting(s, 9)]);
  assert.equal(available(s).redo, "");
});

test("undoing a conflict resolution restores both alternatives and their original winning value", () => {
  let s = initial();
  s = step(s, [setting(s, 5)], "initial setting");
  const local = setting(s, 7);
  const remote = setting(s, 14);
  s = step(s, [local], "local update");
  s = step(s, [remote], "merge", "merge");
  const order = view(s).conflicts[0].versions.map(event => event.value.day);
  s = step(s, [setting(s, 14)], "resolution");
  assert.equal(view(s).conflicts.length, 0);
  s = replay(s, "undo");
  assert.deepEqual(view(s).conflicts[0].versions.map(event => event.value.day), order);
  s = replay(s, "undo");
  assert.equal(view(s).items.setting.get("collectionStartDay").day, 7);
  s = replay(s, "redo");
  assert.deepEqual(view(s).conflicts[0].versions.map(event => event.value.day), order);
  s = replay(s, "redo");
  assert.equal(view(s).conflicts.length, 0);
});

test("a workbook with waived contributions undoes atomically and can be reimported with either source", () => {
  const workbook = marker => {
    const empty = ledger([]);
    return [change(empty, "source", "excel", { digest: marker.repeat(64) }), change(empty, "month", month, {}),
      change(empty, "person", "alex", person), change(empty, "payment", "alex@" + month, { ...payment, waived: true })];
  };
  const first = workbook("a");
  let s = step(initial(), first, "xlsx", "workbook");
  const undoFirst = replay(s, "undo");
  assert.equal(view(undoFirst).items.payment.size, 0);
  for (const rows of [first, workbook("b")]) {
    s = step(undoFirst, rows, "reimport", "workbook");
    assert.equal(view(s).items.payment.get("alex@" + month).waived, true);
    assert.equal(view(s).items.source.get("excel").digest, rows[0].value.digest);
    s = replay(s, "undo");
    assert.equal(view(s).people.length, 0);
    assert.equal(view(s).orderedMonths.length, 0);
    s = replay(s, "redo");
    assert.equal(view(s).items.source.get("excel").digest, rows[0].value.digest);
  }
  const baseline = step(initial(), first);
  const merged = step(baseline, readBackup(backupText(s.records)), "json", "merge");
  assert.equal(view(merged).items.source.get("excel").digest, "b".repeat(64));
  const restored = replay(merged, "undo");
  assert.equal(view(restored).items.source.get("excel").digest, "a".repeat(64));
  assert.equal(view(replay(restored, "redo")).items.source.get("excel").digest, "b".repeat(64));
  assert.deepEqual(collectEvents(s.records, restored.records).length >= s.records.length, true);
});

test("reimporting already shared JSON is idempotent and keeps redo available", () => {
  const s = step(initial(), [setting(initial(), 21)], "merge", "merge");
  const reverted = replay(s, "undo");
  const imported = step(reverted, s.records, "merge again", "merge");
  assert.equal(imported.records.length, reverted.records.length);
  assert.equal(available(imported).redo, "merge");
});
