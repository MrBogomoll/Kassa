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
  const [overview, matrix, roster, expenses, details, guide, allocation] =
    [1, 2, 3, 4, 5, 6, 7].map(n => files.get("xl/worksheets/sheet" + n + ".xml"));
  return { overview, matrix, roster, expenses, details, guide, allocation,
    book: files.get("xl/workbook.xml"), styles: files.get("xl/styles.xml") };
}

function cell(xml, ref) {
  const match = xml.match(new RegExp(`<c r="${ref}"[^>]*?(?:/>|>.*?</c>)`));
  assert.ok(match, "Missing cell " + ref);
  return match[0];
}

test("Excel report handles empty lists and zero months without self-referencing totals", async () => {
  for (const events of [[], [person("p", "Участник")]]) {
    const { overview, matrix, details, expenses, book, guide } = await report(ledger(events), { reserve: 0 });
    assert.match(overview, /Пока нет месяцев/);
    assert.match(cell(overview, "C6"), /<f>SUM\(D11:D11\)<\/f><v>0<\/v>/);
    assert.doesNotMatch(matrix, /SUM\(F|SUM\([A-F]6:[A-F]5/);
    assert.doesNotMatch(book, /FeeGrid|DebtGrid/);
    assert.match(details, /Нет начислений/);
    assert.doesNotMatch(details, /autoFilter/);
    assert.match(cell(expenses, "D4"), /<f>SUM\(D6:D6\)<\/f><v>0<\/v>/);
    assert.match(guide, /Режим отчёта/);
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
  const { overview, matrix, details, roster } = await report(final, { reserve: 0 });
  assert.match(cell(overview, "B6"), /<f>ROUND\(C6-D6,2\)<\/f><v>2500\.25<\/v>/);
  assert.match(cell(overview, "G6"), /<f>-SUMIF\([^<]+<\/f><v>500\.25<\/v>/);
  assert.match(cell(matrix, "B6"), /Тёзка \(1\)/);
  assert.match(cell(matrix, "B7"), /Тёзка \(2\)/);
  assert.match(cell(matrix, "C5"), />Недостача</);
  assert.match(cell(matrix, "C6"), /<f>ROUND\(N\(D6\)-N\(E6\),2\)<\/f><v>-500\.25<\/v>/);
  assert.match(cell(matrix, "G6"), /<v>0<\/v>/); // Covered by credit, no second receipt.
  assert.match(cell(roster, "H6"), /<v>0<\/v>/); // Waiver.
  assert.match(details, />Сдано из переплаты</);
  assert.match(details, />Освобождён</);
  assert.equal((details.match(/>Долг списан</g) || []).length, 2);
  assert.match(details, /<f>SUM\(I6:I10\)<\/f><v>2000<\/v>/);
  assert.match(details, /<f>SUM\(H6:H10\)<\/f><v>1000<\/v>/);
  assert.doesNotMatch(details, /=1\+2/);
  const { details: withNotes } = await report(final, { notes: true, reserve: 0 });
  assert.match(withNotes, /<t xml:space="preserve">=1\+2<\/t>/);
  assert.doesNotMatch(withNotes, /<f>=?1\+2/);
});

test("Excel handles wide histories, pending months and text beginning with a formula sign", async () => {
  const rows = [person("p", "=1+2 <&>")];
  for (let i = 0; i < 36; i++) rows.push(add("month", moveMonth("2025-01", i)));
  const { matrix, details, roster } = await report(ledger(rows), { reserve: 0 });
  assert.match(details, /<autoFilter ref="B5:K29"/);
  assert.match(cell(matrix, "E6"), /<f>SUM\(F6:AO6\)<\/f>/);
  assert.match(cell(matrix, "F6"), /\/>$/); // Not yet in the roster.
  assert.match(cell(roster, "B6"), /<t xml:space="preserve">=1\+2 &lt;&amp;&gt;<\/t>/);
  assert.match(cell(matrix, "B6"), /t="str"><f>[^<]+<\/f><v>=1\+2 &lt;&amp;&gt;<\/v>/);
  assert.match(cell(roster, "AO6"), /<f>IF\(AO\$5&lt;='Сводка'!\$C\$3,1000,0\)<\/f><v>0<\/v>/);
  assert.match(details, /Сбор не начался/);
  assert.match(details, /<f>SUM\(F6:F29\)<\/f><v>12000<\/v>/);
});

test("Excel links future months and spare people to totals without rewriting the archive", async () => {
  const state = ledger([person("p", "Участник"), add("month", "2026-12")]);
  const { book, overview, matrix, roster, allocation, expenses, details, guide } = await report(state, { reserve: 1 });
  // One existing person and month plus ten empty rows and twelve months through December 2027.
  assert.match(book, /<sheet name="Расчёт"[^>]*state="hidden"/);
  assert.match(book, /name="FeeGrid">'Состав'!\$F\$6:\$R\$16</);
  assert.match(book, /name="DebtGrid">'Расчёт'!\$F\$6:\$R\$16</);
  assert.match(book, /name="_xlnm.Print_Area"[^>]*>'Взносы'!\$B\$2:\$F\$6</);
  assert.match(overview, /type="date"[^>]*sqref="C3"/);
  assert.match(cell(overview, "D23"), /<f>'Взносы'!R4<\/f>/);
  assert.match(cell(overview, "E23"), /SUM\('Расчёт'!R6:R16\)/);
  assert.match(cell(overview, "F23"), /SUMIFS\('Расходы'!\$D\$6:\$D\$105/);
  assert.match(cell(matrix, "C6"), /<v>1000<\/v>/);
  assert.match(cell(matrix, "B16"), /t="str"><f>IF\('Состав'!B16[^<]+<\/f><v><\/v>/);
  assert.match(cell(matrix, "D16"), /SUM\('Состав'!F16:R16\)/);
  assert.match(cell(matrix, "E16"), /SUM\(F16:R16\)/);
  assert.match(cell(matrix, "R4"), /SUM\(R6:R16\)/);
  assert.match(cell(roster, "F6"), /<v>1000<\/v>/);
  assert.doesNotMatch(cell(roster, "F6"), /<f>/);
  assert.match(cell(roster, "R16"), /R\$5&gt;'Сводка'!\$C\$3,.*\$D16&gt;=DATE\(.*\$E16&lt;R\$5.*N\(\$C16\)/);
  assert.match(cell(allocation, "F16"), /N\('Взносы'!\$C16\)-SUM\(G16:\$R16\)/);
  assert.doesNotMatch(cell(allocation, "R16"), /SUM\(/);
  assert.match(matrix, /type="decimal"[^>]*sqref="F6:R16"/);
  assert.match(matrix, /INDEX\(FeeGrid,/);
  assert.match(matrix, /INDEX\(DebtGrid,/);
  assert.match(roster, /type="date"[^>]*sqref="D6:E16"/);
  assert.match(expenses, /type="decimal"[^>]*sqref="D6:D105"/);
  assert.match(details, /autoFilter ref="B5:K6"/);
  assert.match(guide, /Новый участник/);
  assert.match(guide, /Выход из состава/);
  assert.match(guide, /12\.2027/);
  await assert.rejects(report(state, { reserve: 2 }), /запас/);
});

test("Excel keeps planned rate changes and gaps before rejoining in future months", async () => {
  const state = ledger([add("month", "2026-12"),
    add("categoryRate", "senior@2027-02", { category: "senior", month: "2027-02", amount: 150000 }),
    add("person", "a", { name: "Первый", terms: [
      { role: "senior", from: "2026-12", to: "2027-03" },
      { role: "junior", from: "2027-04", to: null }
    ] })]);
  const { roster } = await report(state, { reserve: 1 });
  assert.match(cell(roster, "C6"), /<v>1000<\/v>/);
  assert.match(cell(roster, "E6"), /\/>$/);
  assert.match(cell(roster, "G6"), /N\(\$C6\)/);
  assert.match(cell(roster, "H6"), /,1500\)<\/f>/);
  assert.match(cell(roster, "I6"), /\/>$/);
  assert.match(cell(roster, "J6"), /,500\)<\/f>/);
});

test("Excel separates month groups and participant rows, keeping long instructions outside frozen columns", async () => {
  const state = ledger([person("p", "Первый"), person("q", "Второй"), add("month", "2026-03"), add("month", "2026-04")]);
  const { matrix, details, roster, styles } = await report(state, { reserve: 0 });
  for (const sheet of [matrix, roster, details]) {
    assert.match(sheet, /xSplit="2" ySplit="5"/);
    assert.doesNotMatch(sheet, /mergeCell/);
  }
  const style = (sheet, ref) => cell(sheet, ref).match(/ s="(\d+)"/)[1];
  assert.notEqual(style(details, "B6"), style(details, "B8")); // Alternating month colours.
  assert.notEqual(style(matrix, "F6"), style(matrix, "F7")); // Participant stripes.
  assert.notEqual(style(matrix, "F5"), style(matrix, "G5")); // Quarter boundary.
  assert.match(styles, /<top style="medium"/);
  assert.match(styles, /<left style="medium"/);
  assert.match(styles, /numFmtId="166" formatCode="#,##0[^"+]*;&quot;−&quot;#,##0[^"+]*;0 &quot;₽&quot;"/);
});
