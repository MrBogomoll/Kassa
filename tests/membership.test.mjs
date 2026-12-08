import assert from "node:assert/strict";
import test from "node:test";
import { activeTerm, backupText, change, ledger, monthDetails, readBackup, status, totals } from "../web/model.mjs";
import { leaveMembership, localRosterDate, membershipAtDate, planMembershipExit, returnMembership, rosterDayInMonth } from "../web/membership.mjs";
import { appendLedgerAction, newActionHistory, replayLedgerAction } from "../web/undo.mjs";

const start = { from: "2025-11", to: null, role: "junior" };
const person = { name: "Участник", terms: [start] };
const active = (p, date) => membershipAtDate(p, date).active?.role;

test("the day of exit is outside the roster with either last-month charge option", () => {
  for (const charge of [true, false]) {
    const updated = leaveMembership(person, start, "2026-02-04", charge);
    assert.equal(active(updated, "2026-02-03"), "junior");
    assert.equal(active(updated, "2026-02-04"), undefined);
    assert.equal(activeTerm(updated, "2026-02")?.role, charge ? "junior" : undefined);
    assert.equal(activeTerm(updated, "2026-01").role, "junior");
    assert.equal(activeTerm(updated, "2026-03"), undefined);
  }
  assert.equal(person.terms[0].to, null);
});

test("a same-month return bills once at the new rate and preserves recorded contributions", () => {
  let updated = leaveMembership(person, start, "2026-02-04", true);
  updated = returnMembership(updated, "2026-02-10", "senior");
  assert.equal(active(updated, "2026-02-03"), "junior");
  assert.equal(active(updated, "2026-02-09"), undefined);
  assert.equal(active(updated, "2026-02-10"), "senior");
  assert.equal(activeTerm(updated, "2026-02").role, "senior");
  const books = [];
  for (const args of [
    ["person", "p", person], ["month", "2026-02", {}],
    ["payment", "p@2026-02", { person: "p", month: "2026-02", paid: 25000, waived: false, note: "Заранее" }],
    ["person", "p", updated]
  ]) books.push(change(ledger(books), ...args));
  const result = monthDetails(ledger(readBackup(backupText(books))), "2026-02", new Date(2026, 2, 1));
  assert.equal(result.people.length, 1);
  assert.equal(result.expected, 100000);
  assert.equal(result.received, 25000);
  assert.equal(result.people[0].note, "Заранее");
});

test("several brief visits in one month can all be recorded and preserve chronological status", () => {
  let updated = { name: "Участник", terms: [{ from: "2026-04", joinedOn: "2026-04-04", role: "junior", to: null }] };
  updated = leaveMembership(updated, updated.terms[0], "2026-04-07", false);
  assert.equal(activeTerm(updated, "2026-04"), undefined);
  updated = returnMembership(updated, "2026-04-12", "senior");
  updated = leaveMembership(updated, updated.terms[1], "2026-04-16", true);
  updated = returnMembership(updated, "2026-04-18", "junior");
  assert.equal(updated.terms.length, 3);
  for (const [day, role] of [[3, undefined], [4, "junior"], [7, undefined], [12, "senior"], [16, undefined], [18, "junior"]]) {
    assert.equal(active(updated, "2026-04-" + String(day).padStart(2, "0")), role);
  }
  assert.equal(activeTerm(updated, "2026-04").role, "junior");
});

test("returning before a scheduled later term preserves history and honors the later rate", () => {
  const previous = { ...start, to: "2025-12" };
  const next = { from: "2026-06", joinedOn: "2026-06-15", to: null, role: "senior" };
  const saved = { ...person, terms: [previous, next] };
  assert.equal(active(saved, "2025-11-30"), "junior");
  assert.equal(active(saved, "2025-12-01"), undefined);
  assert.equal(previous.leftOn, undefined);
  for (const joined of ["2026-02-02", "2026-06-01"]) {
    const updated = returnMembership(saved, joined, "junior");
    assert.deepEqual(updated.terms[0], previous);
    assert.deepEqual(updated.terms.at(-1), next);
    assert.equal(active(updated, joined), "junior");
    assert.equal(active(updated, "2026-06-14"), "junior");
    assert.equal(active(updated, "2026-06-15"), "senior");
    assert.equal(activeTerm(updated, "2026-06").role, "senior");
  }
});

test("legacy exit can be corrected; corrections cannot swallow another term", () => {
  const old = { ...start, to: "2026-03" }, later = { from: "2026-05", to: null, role: "senior" };
  const saved = { ...person, terms: [old, later] };
  const edited = leaveMembership(saved, old, "2026-03-08", false);
  assert.equal(active(edited, "2026-03-07"), "junior");
  assert.equal(active(edited, "2026-03-08"), undefined);
  assert.deepEqual(edited.terms[1], later);
  assert.throws(() => leaveMembership(saved, old, "2025-10-31", true));
  assert.throws(() => leaveMembership(saved, old, "2026-05-02", false));
  assert.throws(() => returnMembership(saved, "2026-01-15", "junior"));
  assert.throws(() => leaveMembership(saved, old, "2026-02-29", true));
});

test("roster dates follow local calendar days and clamp short months", () => {
  assert.equal(localRosterDate(new Date(2026, 11, 4, 0, 0, 1)), "2026-12-04");
  assert.equal(rosterDayInMonth("2024-02", 31), "2024-02-29");
  assert.equal(rosterDayInMonth("2026-02", 31), "2026-02-28");
});

const exitDate = "2026-03-20";
const exitNow = new Date(2026, 3, 20);
const payment = (month, paid) => ["payment", "p@" + month, { person: "p", month, paid, waived: false, note: "Взнос" }];
function exitFixture() {
  const events = [];
  for (const row of [
    ["person", "p", { name: "Участник", terms: [{ ...start, from: "2026-01", role: "senior" }] }],
    ["month", "2026-01", {}], ["month", "2026-02", {}], ["month", "2026-03", {}],
    payment("2026-01", 100000), payment("2026-02", 25000)
  ]) events.push(change(ledger(events), ...row));
  return events;
}

function exitPlan(events, charge, writeOff, date = exitDate) {
  const state = ledger(events);
  return planMembershipExit(state, events, "p", state.items.person.get("p").terms[0], date, charge, writeOff, exitNow);
}

test("exit keeps debt by default and optionally writes off only the unpaid amount", () => {
  const events = exitFixture();
  const preserved = exitPlan(events, true, false);
  assert.equal(preserved.amount, 175000);
  assert.equal(totals(ledger([...events, ...preserved.additions]), undefined, exitNow).remaining, 175000);
  const plan = exitPlan(events, true, true);
  assert.equal(plan.amount, 175000);
  const after = ledger(readBackup(backupText([...events, ...plan.additions])));
  const result = totals(after, undefined, exitNow);
  assert.equal(result.remaining, 0);
  assert.equal(result.balance, 125000);
  assert.equal(result.byPerson.get("p").credit, 0);
  const [february] = monthDetails(after, "2026-02", exitNow).people;
  assert.deepEqual([february.paid, february.writtenOff, february.remaining, february.note], [25000, 75000, 0, "Взнос"]);
  assert.equal(status(february)[0], "Долг списан");
  assert.equal(exitPlan(events, false, true).amount, 75000);
});

test("an exit write-off can be undone atomically or removed in the exit form", () => {
  const events = exitFixture();
  const plan = exitPlan(events, true, true);
  const saved = appendLedgerAction(events, plan.additions, newActionHistory(), "дата выхода");
  const undone = replayLedgerAction(saved.records, saved.history, "undo");
  assert.equal(totals(ledger(undone.records), undefined, exitNow).remaining, 175000);
  assert.equal(ledger(undone.records).items.person.get("p").terms[0].to, null);
  const redone = replayLedgerAction(undone.records, undone.history, "redo");
  assert.equal(totals(ledger(redone.records), undefined, exitNow).remaining, 0);
  const edit = exitPlan(saved.records, true, false);
  assert.equal(totals(ledger([...saved.records, ...edit.additions]), undefined, exitNow).remaining, 175000);
});

test("a later return and overpayment do not reopen or use up a written-off debt", () => {
  const base = exitFixture();
  const events = [...base, ...exitPlan(base, true, true).additions];
  const returned = returnMembership(ledger(events).items.person.get("p"), "2026-04-04", "senior");
  for (const row of [["person", "p", returned], ["month", "2026-04", {}], payment("2026-04", 130000)]) {
    events.push(change(ledger(events), ...row));
  }
  const result = totals(ledger(events), undefined, exitNow);
  assert.equal(result.balance, 255000);
  assert.equal(result.remaining, 0);
  assert.equal(result.byPerson.get("p").credit, 30000);
});
