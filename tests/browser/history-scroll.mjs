import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { backupText, change, ledger, money } from "../../web/model.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const portrait = { width: 405, height: 830 }, landscape = { width: 860, height: 340 };
const record = (type, key, value = {}) => change(ledger([]), type, key, value);
const fixture = backupText([
  record("person", "p", { name: "Ким", terms: [{ role: "junior", from: "2025-01", to: null }] }),
  ...Array.from({ length: 24 }, (_, i) =>
    record("month", new Date(Date.UTC(2025, i)).toISOString().slice(0, 7)))
]);

const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: portrait, isMobile: true, hasTouch: true });
  await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("kassa.section-animations", "off");
    window.AndroidKassa = { post: value => {
      const { id } = JSON.parse(value);
      queueMicrotask(() => window.kassaNativeReceive({ id, ok: true, data: {} }));
    } };
  });
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
  await page.goto("http://127.0.0.1/");
  await page.locator("#main[aria-busy=false]").waitFor();
  await page.locator("#import-json").setInputFiles({
    name: "history.json", mimeType: "application/json", buffer: Buffer.from(fixture)
  });
  await page.locator('#month-records [data-action="payment"]').first().waitFor();
  await page.locator('.navigation [data-key="summary"]').tap();
  await page.locator('#summary-records [data-action="history"]').tap();
  const dialog = page.locator("dialog[open]");
  const title = dialog.locator("#modal-title");
  const month = dialog.locator('[data-action="jump"]').first();
  const buttons = dialog.locator('[data-action="quick-payment"]');
  const totals = dialog.locator(".contribution-totals strong");
  const pinned = () => dialog.locator('#modal-title, [data-action="close"], .contribution-totals strong')
    .evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().top));
  await month.waitFor();
  const client = await page.context().newCDPSession(page);
  const touch = (type, x, y) => client.send("Input.dispatchTouchEvent", {
    type, touchPoints: x == null ? [] : [{ x, y, id: 1 }]
  });
  const scroller = await month.evaluateHandle(el => {
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
      if (node.matches("dialog")) break;
    }
  });
  assert.ok(scroller.asElement());
  const reset = (offset = 0) => scroller.evaluate(async (el, y) => {
    el.scrollTop = y;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, offset);

  // Keep the dialog open as the phone rotates. Drag down on the pinned title
  // and up on the totals and rows. All must move the same month list.
  for (const viewport of [portrait, landscape, portrait]) {
    await page.setViewportSize(viewport);
    for (const target of [title, totals.first(), totals.last(), month, dialog.locator("td.numeric").first(), buttons.first()]) {
      const down = target === title;
      const offset = down ? 120 : 0;
      await reset(offset);
      const { x, y, hit, blocked } = await target.evaluate((el, owner) => {
        const rect = el.getBoundingClientRect();
        const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
        // A non-scrolling nested region with overscroll containment may still
        // trap touches on Android even when desktop Chromium forwards them.
        let blocked = !owner.contains(el);
        for (let node = el; node && node !== owner; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (/auto|scroll/.test(style.overflowY) && style.overscrollBehaviorY !== "auto") blocked = true;
        }
        return { x, y, hit: el.contains(document.elementFromPoint(x, y)), blocked };
      }, scroller);
      const label = viewport.width + "px " + target;
      assert.ok(hit, label + " must be reachable");
      const background = await page.evaluate(() => scrollY);
      const start = (await month.boundingBox()).y;
      const before = await pinned();
      await touch("touchStart", x, y);
      const dy = down ? 90 : -Math.min(90, y - 4);
      for (let i = 1; i <= 6; i++) await touch("touchMove", x, y + dy * i / 6);
      // Pause the finger before release so inertia cannot affect the next gesture.
      await page.waitForTimeout(120);
      await touch("touchEnd");
      assert.ok(await dialog.isVisible(), label);
      const delta = (await month.boundingBox()).y - start;
      assert.ok((down ? delta : -delta) > 20, label + " did not move the month list");
      const scroll = await scroller.evaluate(el => el.scrollTop);
      assert.ok(!blocked && (down ? scroll < offset - 20 : scroll > 20), label + " lost the shared scroll area");
      const after = await pinned();
      assert.ok(after.length === 4 && after.every((y, i) => Math.abs(y - before[i]) <= 1), label + " shifted the header");
      assert.equal(await page.evaluate(() => scrollY), background, label);
      assert.equal(await buttons.count(), 24, label);
    }
  }

  await reset();
  await buttons.first().tap();
  await totals.last().filter({ hasText: money(50000) }).waitFor();
  assert.deepEqual(await totals.allTextContents(), [money(1150000), money(50000)]);
  assert.equal(await buttons.count(), 23);
  await dialog.getByRole("button", { name: "Закрыть" }).tap();
  await dialog.waitFor({ state: "hidden" });
  console.log("Проверены жесты на итогах, месяцах и кнопках при повороте телефона.");
} finally {
  await browser.close();
}
