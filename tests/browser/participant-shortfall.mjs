import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { backupText, change, ledger, money } from "../../web/model.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const record = (type, key, value) => change(ledger([]), type, key, value);
const month = "2025-12";
const events = [record("month", month, {}), record("rate", month, { senior: 2300000, junior: 1150000 })];
for (const [id, name, paid] of [["p1", "Андреев", 2200000], ["p2", "Белов", 2300000], ["p3", "Ветрова", 2400000]]) {
  events.push(record("person", id, { name, terms: [{ role: "senior", from: month, to: null }] }),
    record("payment", id + "@" + month, { person: id, month, paid, waived: false }));
}

const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  for (const mobile of [true, false]) {
    const page = await browser.newPage({ viewport: { width: mobile ? 407 : 1280, height: 900 },
      locale: "ru-RU", isMobile: mobile, hasTouch: mobile });
    await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
    await page.addInitScript(android => {
      localStorage.setItem("kassa.section-animations", "off");
      const reply = id => ({ id, ok: true, data: {} });
      if (android) window.AndroidKassa = { post: value => queueMicrotask(() => window.kassaNativeReceive(reply(JSON.parse(value).id))) };
      else {
        let receive;
        window.chrome ??= {};
        window.chrome.webview = { addEventListener(_, cb) { receive = cb; }, postMessage: r => queueMicrotask(() => receive({ data: reply(r.id) })) };
      }
    }, mobile);
    await page.clock.setFixedTime(new Date("2025-12-20T12:00:00Z"));
    await page.goto("http://127.0.0.1/");
    await page.locator("#main[aria-busy=false]").waitFor();
    await page.locator("#import-json").setInputFiles({
      name: "test.json", mimeType: "application/json", buffer: Buffer.from(backupText(events))
    });
    await page.locator("#month-records").getByText("Андреев").waitFor();
    const table = page.locator("#summary-records");
    for (const section of ["summary", "month"]) {
      await page.locator(`.navigation [data-key="${section}"]`).click();
      if (section === "month") await page.locator('[data-action="all-months"]').click();
      assert.equal(await table.locator("th:last-child").textContent(), "Недостача");
      const shortfalls = await table.locator("td:last-child").allTextContents();
      assert.deepEqual(shortfalls.map(text => text.replace(/\s/g, " ")), ["1 000 ₽", "0 ₽", "−1 000 ₽"]);
      assert.equal(await page.locator(".month-summary td:last-child").textContent(), money(100000));
    }
    await page.locator("#participant-sort-field").selectOption("rate");
    for (const width of [320, 360, 407, 560, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await table.evaluate(el => document.documentElement.scrollWidth <= innerWidth && el.scrollWidth <= el.clientWidth + 1 &&
        [...el.querySelectorAll(".numeric, .button")].every(cell => cell.scrollWidth <= cell.clientWidth + 1)), String(width));
    }
    await page.close();
  }
  console.log("Проверены знаки недостачи, переплаты и нуля по участникам на Android и Windows.");
} finally {
  await browser.close();
}
