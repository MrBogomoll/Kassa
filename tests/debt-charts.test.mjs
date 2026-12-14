import assert from "node:assert/strict";
import test from "node:test";
import { change, ledger } from "../web/model.mjs";
import { debtReport } from "../web/debt-charts.mjs";

const now = new Date(2026, 1, 14, 12);
const record = (type, key, value = {}) => change(ledger([]), type, key, value);
const month = key => record("month", key);
const person = (id, name, terms = [{ role: "senior", from: "2025-12", to: null }]) =>
  record("person", id, { name, terms });
const pay = (person, month, paid, waived = false) =>
  record("payment", person + "@" + month, { person, month, paid, waived });
const stats = report => Object.fromEntries(report.people.map(p => [p.id, [p.amount, p.months]]));

test("Debt uses open charges after cross-year credit, counts a partial month only once and keeps zeroes", () => {
  const state = ledger([
    ...["2025-12", "2026-01", "2026-02", "2026-03"].map(month),
    person("p", "Тёзка"), person("q", "Тёзка"), person("r", "Освобождён"),
    pay("p", "2026-01", 150025), // 500.25 pays down December.
    pay("q", "2026-01", 350000), // Fully covered, surplus does not transfer to p.
    pay("r", "2026-01", 0, true), pay("r", "2026-02", 99999)
  ]);
  const all = debtReport(state, "all", now);
  assert.equal(all.people.length, 3);
  assert.equal(all.period, "За всё время");
  assert.equal(all.asOf, "14.02.2026");
  assert.deepEqual(stats(all), { p: [149975, 2], q: [0, 0], r: [100001, 2] });
  assert.deepEqual(stats(debtReport(state, "2025", now)), { p: [49975, 1], q: [0, 0], r: [100000, 1] });
  const year = debtReport(state, "2026", now);
  assert.match(year.period, /2026/);
  assert.deepEqual(stats(year), { p: [100000, 1], q: [0, 0], r: [1, 1] });
  for (const p of year.people) {
    assert.match(p.color, /^#[0-9a-f]{6}$/i);
    assert.equal(p.color, all.people.find(other => other.id === p.id).color);
  }
});

test("A change of category and a gap in the open months do not reprice old charges", () => {
  const state = ledger([
    month("2025-12"), month("2026-02"),
    person("p", "Степанова", [
      { role: "junior", from: "2025-12", to: "2026-01" },
      { role: "senior", from: "2026-01", to: null }
    ]),
    record("rate", "2026-01", { junior: 75000, senior: 150000 }),
    pay("p", "2025-12", 20000), pay("p", "2026-02", 149999)
  ]);
  assert.deepEqual(stats(debtReport(state, "all", now)), { p: [30001, 2] });
  assert.deepEqual(stats(debtReport(state, "2026", now)), { p: [1, 1] });
});

test("Membership is checked on the actual day even when the last month is chargeable", () => {
  const state = ledger([
    month("2025-12"), month("2026-02"),
    person("gone", "Вышел", [{ role: "senior", from: "2025-12", to: "2026-03", leftOn: "2026-02-14" }]),
    person("new", "Вступил", [{ role: "junior", from: "2026-02", to: null, joinedOn: "2026-02-14" }]),
    person("later", "Позже", [{ role: "senior", from: "2026-02", to: null, joinedOn: "2026-02-15" }])
  ]);
  assert.deepEqual(stats(debtReport(state, "all", new Date(2026, 1, 13, 12))), { gone: [200000, 2] });
  assert.deepEqual(stats(debtReport(state, "all", now)), { new: [50000, 1] });
  assert.deepEqual(stats(debtReport(state, "2025", now)), { new: [0, 0] });
});

test("Write-offs survive a return and a new charge starts on the configured collection day", () => {
  const state = ledger([
    month("2025-12"), month("2026-02"), record("setting", "collectionStartDay", { day: 15 }),
    person("p", "Вернулся", [
      { role: "senior", from: "2025-12", to: "2026-01", leftOn: "2026-01-03" },
      { role: "junior", from: "2026-02", to: null }
    ]),
    record("debtRelief", "p@2026-01-03", {
      person: "p", date: "2026-01-03", months: [{ month: "2025-12", amount: 100000 }]
    })
  ]);
  assert.deepEqual(stats(debtReport(state, "all", now)), { p: [0, 0] });
  assert.deepEqual(stats(debtReport(state, "all", new Date(2026, 1, 15, 12))), { p: [50000, 1] });
  assert.deepEqual(debtReport(ledger([month("2026-02")]), "all", now).people, []);
});
