import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { backupText, change, ledger } from "../../web/model.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const record = (type, key, value = {}) => change(ledger([]), type, key, value);
const person = (id, name, role = "junior", to = null) =>
  record("person", id, { name, terms: [{ role, from: "2025-12", to }] });
const pay = (person, month, paid, waived = false) => record("payment", person + "@" + month,
  { person, month, paid, waived, note: "Не для печати" });
const fixture = backupText([
  ...["2024-12", "2025-12", "2026-01", "2026-02"].map(month => record("month", month)),
  person("p1", "Орлов", "senior"), person("p2", "Ким"), person("p3", "Зотов"),
  person("p4", "Вышедший", "junior", "2026-02"),
  pay("p1", "2026-01", 12525), pay("p1", "2026-02", 0, true),
  pay("p2", "2025-12", 50000), pay("p2", "2026-02", 25000), pay("p3", "2026-01", 150000)
]);

function installHost(platform) {
  localStorage.setItem("kassa.section-animations", "off");
  window.files = [];
  let receive;
  function post(request) {
    let data = ["folderInfo", "syncInfo"].includes(request.action) ? null : {};
    if (request.action === "exportXlsx") {
      window.files.push(request);
      data = window.files.length > 1; // Cancel the first save.
    }
    queueMicrotask(() => receive({ id: request.id, ok: true, data }));
  }
  if (platform === "android") {
    window.CompressionStream = undefined;
    receive = message => window.kassaNativeReceive(JSON.stringify(message));
    window.AndroidKassa = { post: text => post(JSON.parse(text)) };
  } else {
    window.chrome ??= {};
    window.chrome.webview = { addEventListener(_, cb) { receive = e => cb({ data: e }); }, postMessage: post };
  }
}

// Inspect the exact bytes sent through the native bridge, including the print settings.
function values(file) {
  assert.match(file.filename, /\.xlsx$/);
  return JSON.parse(execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", `
import io, json, sys, zipfile, xml.etree.ElementTree as ET
z = zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
assert z.testzip() is None
parts = {p: ET.fromstring(z.read(p)) for p in z.namelist() if p.endswith(".xml")}
assert len([p for p in parts if p.startswith("xl/charts/chart")]) == 4
assert any(n.get("name") == "_xlnm.Print_Area" for n in parts["xl/workbook.xml"].iterfind(".//{*}definedName"))
assert parts["xl/worksheets/sheet1.xml"].find("{*}pageSetup").get("paperSize") == "9"
cells = []
for p, xml in parts.items():
    if p.startswith("xl/worksheets/sheet"):
        for cell in xml.iterfind(".//{*}c"):
            assert cell.get("t") != "e"
            if cell.get("t") == "inlineStr":
                cells.append(cell.findtext("{*}is/{*}t"))
            elif cell.get("t", "n") == "n" and cell.findtext("{*}v"):
                cells.append(float(cell.findtext("{*}v")))
print(json.dumps(cells))
`], { input: Buffer.from(file.base64, "base64") }));
}

// The centre of a doughnut is empty. Hit the middle of the painted band.
async function selectSlice(page, slice, mobile) {
  await slice.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const point = await slice.evaluate(el => {
    const matrix = el.getScreenCTM();
    const box = el.ownerSVGElement.viewBox.baseVal;
    for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 12) {
      const location = new DOMPoint(box.width * (.5 + .375 * Math.cos(angle)), box.height * (.5 + .375 * Math.sin(angle)));
      if (el.isPointInFill(location) || el.isPointInStroke(location)) {
        const { x, y } = location.matrixTransform(matrix);
        return [x, y];
      }
    }
  });
  assert.ok(point);
  if (mobile) await page.touchscreen.tap(...point);
  else await page.mouse.move(...point);
  assert.equal(await slice.evaluate(el => el.matches(":focus") || getComputedStyle(el).outlineStyle !== "none"), false);
}

const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  for (const platform of ["android", "windows"]) {
    const mobile = platform === "android", errors = [];
    const page = await browser.newPage({ viewport: { width: mobile ? 360 : 1160, height: 840 },
      isMobile: mobile, hasTouch: mobile, timezoneId: "UTC", reducedMotion: "reduce" });
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
    await page.addInitScript(installHost, platform);
    await page.clock.setFixedTime(new Date("2026-02-14T12:00:00Z"));
    await page.goto("http://127.0.0.1/");
    await page.locator("#main[aria-busy=false]").waitFor();
    await page.locator("#import-json").setInputFiles({
      name: "test.json", mimeType: "application/json", buffer: Buffer.from(fixture)
    });
    await page.locator("#month-records").getByText("Орлов", { exact: true }).waitFor();
    await page.locator('.navigation [data-key="infographics"]').click();
    const root = page.locator("#main .debt-charts");
    const year = page.locator("#infographics-year");
    await year.selectOption("2026");
    await root.getByText("Незакрытые взносы", { exact: true }).first().waitFor();
    const selected = async (name, duration) => {
      await root.locator(".kd-detail:visible").filter({ hasText: name }).first().waitFor();
      const details = await root.locator(".kd-detail:visible").allInnerTexts();
      assert.ok(details.length >= 2 && details.every(text => text.includes(name) && text.includes(duration)), details.join(", "));
      assert.equal(await root.locator('.kd-bar[aria-pressed="true"]').count(), 2);
    };
    for (const metric of ["amount", "months"]) {
      const section = root.locator('section[data-metric="' + metric + '"]');
      const bars = section.locator("button.kd-bar");
      await bars.first().scrollIntoViewIfNeeded();
      const heights = await bars.evaluateAll(nodes => Object.fromEntries(nodes.map(node =>
        [node.dataset.id, node.querySelector(".kd-fill").getBoundingClientRect().height])));
      assert.deepEqual(Object.keys(heights).sort(), ["p1", "p2", "p3"]);
      assert.equal(heights.p3, 0);
      assert.ok(metric === "amount" ? heights.p1 > heights.p2 : heights.p1 < heights.p2);
      const slices = section.locator("path.kd-slice");
      assert.deepEqual((await slices.evaluateAll(nodes => nodes.map(n => n.dataset.id))).sort(), ["p1", "p2"]);
      const zero = section.locator('.kd-bar[data-id="p3"]');
      if (mobile) await zero.tap();
      else await zero.hover();
      await selected("Зотов", "Без долга");
      assert.equal(await root.locator(".kd-slice.kd-on").count(), 0);
      await selectSlice(page, section.locator('.kd-slice[data-id="p1"]'), mobile);
      await selected("Орлов", "Долг за 1 месяц");
      assert.equal(await root.locator('.kd-slice.kd-on[data-id="p1"]').count(), 2);
      assert.match(await root.locator(".kd-detail:visible").first().innerText(), /874,75\s*₽/);
      const key = section.locator('.kd-key[data-id="p2"]');
      if (mobile) await key.tap();
      else await key.press("Enter");
      await selected("Ким", "Долг за 2 месяца");
    }
    // Returning to a cached section must preserve the selection and the report behind the button.
    await page.locator('.navigation [data-key="summary"]').click();
    await page.locator('.navigation [data-key="infographics"]').click();
    // Offscreen panels use content-visibility:auto. Bring them back before reading rendered text.
    await root.locator(".kd-heading").scrollIntoViewIfNeeded();
    await selected("Ким", "Долг за 2 месяца");
    const save = root.locator('[data-action="export-debts-xlsx"]');
    const heading = root.locator(".kd-heading h2");
    const titleBox = await heading.boundingBox(), buttonBox = await save.boundingBox();
    assert.ok(buttonBox.x >= titleBox.x + titleBox.width && Math.abs(
      buttonBox.y + buttonBox.height / 2 - titleBox.y - titleBox.height / 2) < 1);

    for (const i of [0, 1, 2]) {
      if (i === 2) await year.selectOption("all");
      await save.click();
      await page.waitForFunction(count => window.files.length === count, i + 1);
      await page.waitForFunction(() => !document.querySelector('[data-action="export-debts-xlsx"]').disabled);
      const toast = await page.locator("#toast").textContent();
      assert.equal(/сохран[её]н/i.test(toast), i !== 0);
      const file = await page.evaluate(() => window.files.at(-1));
      assert.ok(file.filename.endsWith("-Долги-" + (i === 2 ? "всё-время" : "2026") + "-14.02.2026.xlsx"));
      const cells = values(file);
      for (const name of ["Орлов", "Ким", "Зотов"]) assert.ok(cells.includes(name));
      for (const text of ["Вышедший", "Не для печати"]) assert.ok(!cells.includes(text));
      assert.ok(cells.includes(i === 2 ? 1874.75 : 874.75));
      assert.ok(cells.includes(750));
      assert.ok(cells.includes(i === 2 ? "За всё время" : "2026 год"));
      assert.ok(cells.includes("На 14.02.2026"));
    }
    await year.selectOption("2025");
    const whole = root.locator(".kd-slice");
    assert.equal(await whole.count(), 2);
    await root.locator(".kd-bar[data-id=p3]").first().click();
    await selected("Зотов", "Без долга");
    await selectSlice(page, whole.first(), mobile);
    await selected("Орлов", "Долг за 1 месяц");
    await year.selectOption("2024");
    assert.equal(await root.locator(".kd-slice").count(), 0);
    assert.equal(await root.locator(".kd-bar").count(), 6);
    assert.equal(await root.getByText("Все взносы закрыты", { exact: true }).count(), 2);
    if (mobile) {
      // A horizontal pan on an overflowing debt chart must not switch tabs.
      await year.selectOption("all");
      const pane = root.locator(".kd-scroll").first();
      await pane.locator(".kd-plot").evaluate(el => { el.style.minWidth = "760px"; });
      await pane.evaluate(el => el.scrollIntoView({ block: "center" }));
      const rect = await pane.boundingBox();
      const session = await page.context().newCDPSession(page);
      const touch = (type, x, y) => session.send("Input.dispatchTouchEvent", {
        type, touchPoints: x == null ? [] : [{ x, y, id: 1 }]
      });
      const y = rect.y + 75;
      await touch("touchStart", rect.x + 215, y);
      for (let dx = 20; dx <= 120; dx += 20) await touch("touchMove", rect.x + 215 - dx, y);
      await touch("touchEnd");
      await page.waitForFunction(() => document.querySelector("#main .kd-scroll")?.scrollLeft > 20, null, {timeout: 2000});
      assert.equal(await page.locator('.navigation [aria-current="page"]').getAttribute("data-key"), "infographics");
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log("Проверены диаграммы долгов, период и печатная книга Excel (" + platform + ").");
  }
} finally {
  await browser.close();
}
