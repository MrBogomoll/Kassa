import assert from "node:assert/strict";
import test from "node:test";
import { inflateRawSync } from "node:zlib";
import { change, ledger, moveMonth } from "../web/model.mjs";
import { planMembershipExit } from "../web/membership.mjs";
import { exportWorkbook } from "../web/report-xlsx.mjs";

const now = new Date(2026, 11, 14, 12);
const add = (type, key, value = {}) => change(ledger([]), type, key, value);
const person = (id, name) => add("person", id, { name, terms: [{ role: "senior", from: "2026-01", to: null }] });

// Read local ZIP entries independently of the application's import and export code.
async function report(state, options = {}) {
  const zip = Buffer.from(await exportWorkbook(state, "Команда", { now, ...options }));
  const files = new Map();
  let i = 0;
  while (zip.readUInt32LE(i) === 0x04034b50) {
    const method = zip.readUInt16LE(i + 8);
    const nameEnd = i + 30 + zip.readUInt16LE(i + 26);
    const name = zip.toString("utf8", i + 30, nameEnd);
    const start = nameEnd + zip.readUInt16LE(i + 28);
    const end = start + zip.readUInt32LE(i + 18);
    const bytes = zip.subarray(start, end);
    const xml = method === 8 ? inflateRawSync(bytes) : bytes;
    assert.equal(xml.length, zip.readUInt32LE(i + 22));
    files.set(name, xml.toString("utf8"));
    i = end;
  }
  assert.equal(zip.readUInt32LE(i), 0x02014b50);
  return [1, 2, 3, 4].map(n => files.get("xl/worksheets/sheet" + n + ".xml"));
}

test("Excel report handles empty lists and zero months without self-referencing totals", async () => {
  for (const events of [[], [person("p", "Участник")]]) {
    const [overview, matrix, details, expenses] = await report(ledger(events));
    assert.match(overview, /Пока нет открытых месяцев/);
    assert.doesNotMatch(matrix, /SUM\(G|SUM\([A-F]9:[A-F]8/);
    if (!events.length) assert.doesNotMatch(matrix, /SUM\(/);
    assert.match(details, /Пока нет начислений/);
    assert.match(expenses, /Расходов пока нет/);
    assert.doesNotMatch(expenses, /autoFilter/);
  }
});

test("Excel credits, write-offs and exemptions are separate from receipts, even with matching names", async () => {
  const rows = [add("month", "2026-01"), add("month", "2026-02"), add("month", "2026-03"),
    person("p", "Тёзка"), person("q", "Тёзка"),
    add("payment", "p@2026-01", { person: "p", month: "2026-01", paid: 250025, waived: false, note: "=1+2" }),
    add("payment", "p@2026-03", { person: "p", month: "2026-03", paid: 0, waived: true, note: "" })];
  const state = ledger(rows);
  const exit = planMembershipExit(state, rows, "q", state.items.person.get("q").terms[0], "2026-03-01", false, true, now);
  const final = ledger([...rows, ...exit.additions]);
  const [overview, matrix, details] = await report(final);
  assert.match(overview, /<c r="B6"[^>]*><f>C6-D6<\/f><v>2500\.25<\/v>/);
  assert.match(overview, /<c r="G6"[^>]*><f>[^<]+<\/f><v>500\.25<\/v>/);
  assert.match(matrix, /Тёзка \(1\)/);
  assert.match(matrix, /Тёзка \(2\)/);
  assert.match(matrix, />Зачёт</);
  assert.match(matrix, />Освобождён</);
  assert.equal((details.match(/>Долг списан</g) || []).length, 2);
  assert.match(details, /<f>SUM\(I7:I11\)<\/f><v>2000<\/v>/);
  assert.match(details, /<f>SUM\(H7:H11\)<\/f><v>1000<\/v>/);
  assert.doesNotMatch(details, /=1\+2/);
  const withNotes = (await report(final, { notes: true }))[2];
  assert.match(withNotes, /<t xml:space="preserve">=1\+2<\/t>/);
  assert.doesNotMatch(withNotes, /<f>=?1\+2/);
});

test("Excel handles wide histories, pending months and text beginning with a formula sign", async () => {
  const rows = [person("p", "=1+2 <&>")];
  for (let i = 0; i < 36; i++) rows.push(add("month", moveMonth("2025-01", i)));
  const [, matrix, details] = await report(ledger(rows));
  assert.match(matrix, /<autoFilter ref="B8:AP9"/);
  assert.match(matrix, /<f>SUM\(G9:AP9\)<\/f>/);
  assert.doesNotMatch(matrix, /<c r="G9"/);
  assert.match(matrix, /<t xml:space="preserve">=1\+2 &lt;&amp;&gt;<\/t>/);
  assert.match(details, /Сбор не начался/);
  assert.match(details, /<f>SUM\(F7:F30\)<\/f><v>12000<\/v>/);
});
