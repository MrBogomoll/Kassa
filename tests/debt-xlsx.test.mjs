import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { createDebtXlsx } from "../web/debt-xlsx.mjs";

async function workbook(people) {
  const zip = Buffer.from(await createDebtXlsx({ people, period: "За всё время", asOf: "14.12.2026", listName: "Пример & тест" }));
  const files = new Map();
  let i = 0;
  while (zip.readUInt32LE(i) === 0x04034b50) {
    const nameEnd = i + 30 + zip.readUInt16LE(i + 26);
    const start = nameEnd + zip.readUInt16LE(i + 28);
    const end = start + zip.readUInt32LE(i + 18);
    const bytes = zip.subarray(start, end);
    const xml = zip.readUInt16LE(i + 8) === 8 ? inflateRawSync(bytes) : bytes;
    files.set(zip.toString("utf8", i + 30, nameEnd), xml.toString("utf8"));
    i = end;
  }
  assert.equal(zip.readUInt32LE(i), 0x02014b50);
  return files;
}

const person = (name, amount = 0, months = 0) => ({ name, amount, months, color: "#158e77" });
test("A4 report links four chart caches and prints one page with full names and exact kopecks", async () => {
  const files = await workbook([person("=1+2"), person("Крылова", 150050, 3), person("Белов", 200000, 2)]);
  const sheet = files.get("xl/worksheets/sheet1.xml");
  assert.match(sheet, /Пример &amp; тест/);
  assert.match(sheet, /<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="1"/);
  assert.match(sheet, /<f>SUM\(D6:D8\)<\/f><v>3500.5<\/v>/);
  assert.match(sheet, /<f>SUM\(F6:F8\)<\/f><v>5<\/v>/);
  assert.match(sheet, /<f>IFERROR\(D8\/D\$9,&quot;n.a.&quot;\)<\/f><v>0<\/v>/);
  assert.match(sheet, />=1\+2<\/t>/);
  assert.doesNotMatch(sheet, /<f>=?1\+2/);
  assert.match(files.get("xl/worksheets/_rels/sheet1.xml.rels"), /drawings\/drawing1.xml/);
  assert.equal(files.get("xl/drawings/drawing1.xml").match(/<xdr:twoCellAnchor>/g).length, 4);
  for (const [i, expected] of [[2000,1500.5,0],[2000,1500.5],[2,3,0],[2,3]].entries()) {
    const chart = files.get("xl/charts/chart" + (i + 1) + ".xml");
    assert.match(chart, i % 2 ? /<c:doughnutChart>/ : /<c:barDir val="col"/);
    const cache = chart.match(/<c:numCache>(.*?)<\/c:numCache>/s)[1];
    assert.deepEqual([...cache.matchAll(/<c:v>(.*?)<\/c:v>/g)].map(m => Number(m[1])), expected);
    assert.match(chart, /<a:srgbClr val="158E77"/);
  }
});

test("13 to 20 participants keep individual columns, with only debtors in the rings", async () => {
  for (const n of [13, 20]) {
    const files = await workbook(Array.from({ length: n }, (_, i) => person("Участник " + i, i * 10000, i)));
    assert.ok(!files.has("xl/worksheets/sheet2.xml"));
    const sheet = files.get("xl/worksheets/sheet1.xml");
    assert.doesNotMatch(sheet, /Остальные/);
    for (const index of [1, 2, 3, 4]) {
      const chart = files.get("xl/charts/chart" + index + ".xml");
      const labels = chart.match(/<c:strCache>(.*?)<\/c:strCache>/s)[1];
      assert.equal((labels.match(/<c:pt idx=/g) || []).length, index % 2 ? n : n - 1);
      assert.match(chart, /'Долги'!\$B\$6:/);
    }
  }
});

test("Large debt reports repeat headings and retain every participant on the main sheet", async () => {
  const files = await workbook(Array.from({ length: 60 }, (_, i) => person("Участник " + i, 150000, 2)));
  assert.match(files.get("xl/workbook.xml"), /_xlnm.Print_Titles/);
  assert.match(files.get("xl/worksheets/sheet1.xml"), /Участник 59/);
  const summary = files.get("xl/worksheets/sheet2.xml");
  assert.match(summary, /Остальные \(41\)/);
  assert.match(summary, /<f>SUM\('Долги'!D25:D65\)<\/f><v>61500<\/v>/);
  assert.match(summary, /<f>SUM\(F6:F25\)<\/f><v>120<\/v>/);
  assert.match(files.get("xl/charts/chart1.xml"), /'Диаграммы'!\$D\$6:\$D\$25/);
});

test("Empty lists and rosters without debt have no fake pie segments or circular formulas", async () => {
  for (const people of [[], [person("Петров")]]) {
    const files = await workbook(people);
    assert.ok(!files.has("xl/charts/chart1.xml"));
    const sheet = files.get("xl/worksheets/sheet1.xml");
    assert.doesNotMatch(sheet, /#DIV\/0!|<drawing|SUM\(D6:D5\)/);
    assert.match(sheet, /Итого/);
    assert.match(sheet, />n\.a\.</);
    if (people.length) {
      assert.match(sheet, /Петров/);
      assert.match(sheet, /<f>IFERROR\(F6\/F\$7,&quot;n.a.&quot;\)<\/f><v>n\.a\.<\/v>/);
    }
  }
});
