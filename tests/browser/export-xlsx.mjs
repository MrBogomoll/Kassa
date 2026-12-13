import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { backupText, change, ledger } from "../../web/model.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const record = (type, key, value) => change(ledger([]), type, key, value);
const person = name => record("person", "p1", { name, terms: [{ role: "junior", from: "2025-11", to: null }] });
const name = "Тестов & Семёнов";
const note = "=1+2 <личное>";
const expense = "Бумага & ручки";
const fixture = backupText([
  person(name), record("month", "2025-11", {}), record("month", "2025-12", {}),
  record("payment", "p1@2025-11", { person: "p1", month: "2025-11", paid: 37525, waived: false, note }),
  record("expense", "e1", { month: "2025-12", amount: 12050, note: expense })
], { id: "list-" + "a".repeat(32), name: "Команда" });

function installHost(platform) {
  localStorage.setItem("kassa.section-animations", "off");
  window.files = [];
  let receive;
  function post(request) {
    let data = ["folderInfo", "syncInfo"].includes(request.action) ? null : {};
    if (request.action === "exportXlsx" || request.action === "export") {
      window.files.push(request);
      data = window.files.length > 1; // Cancel the first native save dialog.
    }
    queueMicrotask(() => receive({ id: request.id, ok: true, data }));
  }
  if (platform === "android") {
    // Older Android WebViews must also produce a readable ZIP.
    window.CompressionStream = undefined;
    receive = message => window.kassaNativeReceive(JSON.stringify(message));
    window.AndroidKassa = { post: text => post(JSON.parse(text)) };
  } else {
    window.chrome ??= {};
    window.chrome.webview = { addEventListener(_, cb) { receive = message => cb({ data: message }); }, postMessage: post };
  }
}

// Inspect the exact bytes received by the host using only Python's standard library.
function workbook(base64) {
  const buffer = Buffer.from(base64, "base64");
  assert.equal(buffer.toString("base64"), base64);
  return JSON.parse(execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
archive = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
assert archive.testzip() is None
def xml(path):
    return ET.fromstring(archive.read(path))
targets = {r.get("Id"): r.get("Target") for r in xml("xl/_rels/workbook.xml.rels")}
sheets = {}
for sheet in xml("xl/workbook.xml").findall(".//{*}sheet"):
    target = targets[sheet.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]]
    root = xml(target[1:] if target.startswith("/") else "xl/" + target)
    cells = sheets[sheet.get("name")] = []
    for cell in root.iterfind(".//{*}c"):
        if cell.get("t") == "inlineStr":
            cells.append(cell.findtext("{*}is/{*}t"))
        elif cell.get("t") == "str" and cell.findtext("{*}v"):
            cells.append(cell.findtext("{*}v"))
        elif cell.get("t", "n") == "n" and cell.findtext("{*}v"):
            cells.append(float(cell.findtext("{*}v")))
print(json.dumps(sheets))
`], { input: buffer }));
}

const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  for (const platform of ["android", "windows"]) {
    const mobile = platform === "android";
    const page = await browser.newPage({ viewport: { width: mobile ? 360 : 1100, height: 800 },
      isMobile: mobile, hasTouch: mobile, timezoneId: "UTC" });
    await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
    await page.addInitScript(installHost, platform);
    await page.clock.setFixedTime(new Date("2025-12-20T12:00:00Z"));
    await page.goto("http://127.0.0.1/");
    await page.locator("#main[aria-busy=false]").waitFor();
    const load = text => page.locator("#import-json").setInputFiles({
      name: "test.json", mimeType: "application/json", buffer: Buffer.from(text)
    });
    await load(backupText([person("Другой список"), record("month", "2025-12", {})]));
    await page.locator("#month-records").getByText("Другой список").waitFor();
    await load(fixture);
    const dialog = page.locator("dialog[open]");
    const submit = dialog.locator("[type=submit]");
    await submit.click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator('.navigation [data-key="data"]').click();

    const reserves = ["5", "1", "0", "10"];
    for (const [index, reserve] of reserves.entries()) {
      const notes = index === 1;
      await page.locator('[data-action="export-xlsx"]').click();
      const capacity = dialog.locator("select[name=reserve]");
      assert.equal(await capacity.inputValue(), "5");
      if (reserve !== "5") await capacity.selectOption(reserve);
      const checkbox = dialog.locator("input[name=notes]");
      assert.equal(await checkbox.isChecked(), false);
      if (notes) await checkbox.check();
      await submit.click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await page.locator("#toast").textContent()).includes("Excel сохранён"), index !== 0);
      const request = await page.evaluate(i => window.files[i], index);
      assert.equal(request.action, "exportXlsx");
      assert.equal(request.filename, "Kassa-Команда-2025-12-20.xlsx");
      const sheets = workbook(request.base64);
      assert.deepEqual(Object.keys(sheets), ["Сводка", "Взносы", "Состав", "Расходы", "Начисления", "Памятка", "Расчёт"]);
      assert.ok(sheets["Сводка"].includes("Команда"));
      assert.ok(sheets["Сводка"].includes(254.75)); // Cash after the expense.
      assert.ok(sheets["Взносы"].includes(name));
      assert.ok(sheets["Взносы"].includes("Недостача"));
      assert.ok(sheets["Взносы"].includes(375.25));
      assert.ok(sheets["Взносы"].includes(624.75)); // Two junior months, one partial payment.
      assert.ok(sheets["Состав"].includes(name));
      assert.ok(sheets["Состав"].includes(500));
      assert.equal(sheets["Памятка"].includes("Новый месяц"), reserve !== "0");
      const lastMonth = Date.UTC(2025 + Number(reserve), 11, 1) / 86400000 + 25569;
      assert.ok(sheets["Сводка"].includes(lastMonth));
      assert.ok(sheets["Взносы"].includes(lastMonth));
      assert.ok(sheets["Состав"].includes(lastMonth));
      assert.equal(sheets["Начисления"].filter(value => value === name).length, 2);
      assert.equal(sheets["Начисления"].includes("Примечание"), notes);
      assert.ok(sheets["Расходы"].includes(expense));
      assert.ok(sheets["Расходы"].includes(120.5));
      const cells = Object.values(sheets).flat();
      assert.equal(cells.includes(note), notes);
      assert.ok(!cells.includes("Другой список"));
    }
    await page.locator('[data-action="export"]').click();
    await page.waitForFunction(count => window.files.length === count + 1, reserves.length);
    const copy = await page.evaluate(() => window.files.at(-1));
    assert.equal(copy.action, "export");
    assert.match(copy.filename, /\.json$/);
    assert.deepEqual(JSON.parse(copy.text), JSON.parse(fixture));
    await page.close();
    console.log("Проверены экспорт Excel, отмена сохранения, примечания и копия JSON (" + platform + ").");
  }
} finally {
  await browser.close();
}
