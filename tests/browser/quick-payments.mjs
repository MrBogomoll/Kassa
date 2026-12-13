import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { backupText, change, ledger, money } from "../../web/model.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const person = "test@1";
const record = (type, key, value) => change(ledger([]), type, key, value);
const fixture = backupText([
  record("person", person, { name: "Участник", terms: [
    { role: "junior", from: "2025-01", to: "2025-03" }, { role: "senior", from: "2025-03", to: null }
  ] }),
  ...Array.from({ length: 12 }, (_, i) => record("month", "2025-" + String(i + 1).padStart(2, "0"), {})),
  record("payment", person + "@2025-11", { person, month: "2025-11", paid: 0, waived: true }),
  record("payment", person + "@2025-12", { person, month: "2025-12", paid: 25000, waived: false, note: "Аванс" })
]);

const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 407, height: 740 }, isMobile: true, hasTouch: true });
  await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
  await page.addInitScript(() => {
    window.AndroidKassa = { post: value => {
      const { id } = JSON.parse(value);
      queueMicrotask(() => window.kassaNativeReceive({ id, ok: true, data: {} }));
    } };
  });
  await page.clock.setFixedTime(new Date("2025-12-20T12:00:00Z"));
  await page.goto("http://127.0.0.1/");
  await page.locator("#main[aria-busy=false]").waitFor();
  await page.locator("#import-json").setInputFiles({
    name: "payments.json", mimeType: "application/json", buffer: Buffer.from(fixture)
  });
  const quick = (scope, month) => page.locator(
    `${scope} [data-action="quick-payment"][data-key="${person}@2025-${month}"]:enabled`);
  const december = quick("#month-records", "12");
  const dialog = page.locator("dialog[open]");
  const paid = page.locator("#month-records .chip.good");
  await december.tap();
  await paid.waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await december.count(), 0);
  await page.locator('#month-records [data-action="payment"]').tap();
  assert.equal(await dialog.locator("[name=amount]").inputValue(), "1000");
  assert.equal(await dialog.locator("[name=note]").inputValue(), "Аванс");
  await dialog.getByRole("button", { name: "Закрыть" }).tap();
  await page.locator("#ledger-undo").tap();
  await december.waitFor();
  assert.equal(await page.locator("#month-records .record b").textContent(), money(25000));
  await page.locator("#ledger-redo").tap();
  await paid.waitFor();

  const bottom = page.locator(".month-picker-bottom");
  await bottom.locator('[data-action="back-month"]').tap();
  assert.equal(await page.locator("#period").inputValue(), "2025-11");
  assert.equal(await quick("#month-records", "11").count(), 0);
  await bottom.locator('[data-action="next-month"]').tap();
  assert.equal(await page.locator("#period-bottom").inputValue(), "2025-12");
  await page.locator("#period-bottom").fill("2025-04");
  assert.equal(await page.locator("#period").inputValue(), "2025-04");

  await page.locator('.navigation [data-key="people"]').tap();
  await page.locator('#people-records [data-action="history"]').tap();
  const history = dialog.locator(".history-scroll");
  const scroll = await history.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
  assert.ok(scroll > 0);
  for (const month of ["11", "12"]) assert.equal(await quick(".history-scroll", month).count(), 0);
  for (const [month, received] of [["03", 2000], ["02", 2500], ["01", 3000]]) {
    const button = quick(".history-scroll", month);
    await button.tap();
    await dialog.locator(".contribution-totals").getByText(money(received * 100), { exact: true }).waitFor();
    assert.equal(await button.count(), 0);
    assert.deepEqual(await dialog.locator(".contribution-totals strong").allTextContents(),
      [money((10000 - received) * 100), money(received * 100)]);
    assert.ok(Math.abs((await history.evaluate(el => el.scrollTop)) - scroll) <= 1);
  }
  // Dispatch a burst before IndexedDB can answer. A repeated tap on the
  // same month must not create another payment or another undo step.
  await history.locator('[data-action="quick-payment"]').evaluateAll(buttons => {
    for (const button of buttons.slice(0, 3)) {
      button.click();
      button.click();
    }
  });
  const amounts = dialog.locator(".contribution-totals strong");
  await history.locator(`[data-action="quick-payment"][data-key="${person}@2025-08"]`).waitFor({ state: "detached" });
  assert.deepEqual(await amounts.allTextContents(), [money(400000), money(600000)]);
  await dialog.getByRole("button", { name: "Закрыть" }).tap();
  await page.locator('.navigation [data-key="month"]').tap();
  assert.equal(await page.locator("#period").inputValue(), "2025-04");
  await quick("#month-records", "04").waitFor();
  await page.locator("#period-bottom").fill("2025-08");
  await paid.waitFor();
  await page.locator("#ledger-undo").tap();
  await quick("#month-records", "08").waitFor();
  await page.locator("#ledger-redo").tap();
  await paid.waitFor();
  await page.reload();
  await page.locator("#period").fill("2025-08");
  await paid.waitFor();
  console.log("Проверены быстрые взносы, отмена и повтор, переключение месяца и три оплаты в истории.");
} finally {
  await browser.close();
}
