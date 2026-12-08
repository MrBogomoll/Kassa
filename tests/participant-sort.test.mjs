import assert from "node:assert/strict";
import test from "node:test";
import { contributionRank, defaultParticipantSort, prioritizeParticipantSort, readParticipantSort, reversePrimaryParticipantSort, sortParticipants } from "../web/participant-sort.mjs";

const participants = [
  { name: "Петров", membership: 0, rate: 1000, payment: contributionRank(1000, 0) },
  { name: "Белов", membership: 1, rate: 500, payment: contributionRank(500, 300) },
  { name: "Яковлев", membership: 1, rate: 0, payment: contributionRank(0, 0) },
  { name: "Андреев", membership: 0, rate: 500, payment: contributionRank(500, 500) },
  { name: "Сидоров", membership: 0, rate: 1000, payment: contributionRank(1000, 1000) }
];
const ordered = rules => sortParticipants(participants, rules, row => row).map(row => row.name);

test("reversing membership moves the groups without reversing names inside them", () => {
  const membership = prioritizeParticipantSort(defaultParticipantSort, "membership");
  assert.deepEqual(ordered(membership), ["Андреев", "Петров", "Сидоров", "Белов", "Яковлев"]);
  const reversed = reversePrimaryParticipantSort(membership);
  assert.deepEqual(ordered(reversed), ["Белов", "Яковлев", "Андреев", "Петров", "Сидоров"]);
  assert.deepEqual(reversePrimaryParticipantSort(reversed), membership);
  assert.equal(participants[0].name, "Петров");
});

test("multiple priorities retain their directions when a criterion is promoted again", () => {
  const reversedNames = reversePrimaryParticipantSort(defaultParticipantSort);
  const membership = prioritizeParticipantSort(reversedNames, "membership");
  const rates = prioritizeParticipantSort(membership, "rate");
  assert.deepEqual(ordered(rates), ["Сидоров", "Петров", "Андреев", "Белов", "Яковлев"]);
  const promoted = prioritizeParticipantSort(rates, "name");
  assert.deepEqual(promoted.map(rule => rule.field), ["name", "rate", "membership"]);
  assert.equal(promoted[0].reverse, true);
  assert.deepEqual(readParticipantSort(JSON.stringify(promoted)), promoted);
  assert.equal(readParticipantSort('[{"field":"payment","reverse":false},{"field":"payment","reverse":true}]'), defaultParticipantSort);
});

test("payment puts fully settled, partial and unpaid first in the requested direction", () => {
  const payment = prioritizeParticipantSort(defaultParticipantSort, "payment");
  assert.deepEqual(ordered(payment), ["Андреев", "Сидоров", "Белов", "Петров", "Яковлев"]);
  assert.deepEqual(ordered(reversePrimaryParticipantSort(payment)), ["Петров", "Белов", "Андреев", "Сидоров", "Яковлев"]);
});
