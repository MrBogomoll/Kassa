import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { backupText, change, ledger } from "../../web/model.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
// The amount chart includes “10,5” while the count chart only needs two digits.
const roster = [
  ["Макаров", 11000, 11], ["Соколов", 10500, 21], ["Данилова", 9000, 9],
  ["Пантелеев", 2500, 5], ["Ли", 1800, 4], ["Титов", 1000, 1], ["Волков", 1000, 2],
  ["Дронов", 1000, 1], ["Кузнецов", 0, 0], ["Смирнова", 0, 0], ["Николаев", 0, 0]
];

function fixture(people) {
  const record = (type, key, value = {}) => change(ledger([]), type, key, value);
  const months = Array.from({ length: 21 }, (_, i) => new Date(Date.UTC(2025, 3 + i)).toISOString().slice(0, 7));
  return backupText([
    ...months.map(month => record("month", month)),
    ...people.flatMap(([name, amount, count], i) => {
      const id = "p" + i, length = count || 1, from = months.at(-length);
      const role = amount > length * 500 ? "senior" : "junior";
      const paid = ((role === "senior" ? 1000 : 500) * length - amount) * 100;
      return [record("person", id, { name, terms: [{ role, from, to: null }] }),
        record("payment", id + "@" + from, { person: id, month: from, paid, waived: false, note: "" })];
    })
  ]);
}

function geometry(pane) {
  const bars = [...pane.querySelectorAll(".kd-bar")];
  const bounds = pane.getBoundingClientRect();
  const clipped = bar => {
    const name = bar.querySelector(".kd-name"), box = name.getBoundingClientRect();
    return box.left < bounds.left - 0.5 || box.right > bounds.right + 0.5 || name.scrollWidth > name.clientWidth;
  };
  pane.scrollLeft = 0;
  const firstClipped = clipped(bars[0]);
  pane.scrollLeft = pane.scrollWidth;
  const numbers = bars.map(bar => {
    const text = document.createRange();
    text.selectNodeContents(bar.querySelector(".kd-num"));
    return text.getBoundingClientRect();
  });
  const overlap = numbers.some((box, i) => {
    const next = numbers[i + 1];
    return next && next.left < box.right && box.bottom > next.top && next.bottom > box.top;
  });
  return {
    firstClipped, lastClipped: clipped(bars.at(-1)), overlap, overflow: pane.scrollWidth - pane.clientWidth,
    columns: bars.map(bar => [bar.getBoundingClientRect().x, bar.querySelector(".kd-fill").getBoundingClientRect().width])
  };
}

const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  for (const extra of [0, 18]) {
    const people = roster.concat(Array.from({ length: extra }, (_, i) => ["Яшин " + i, 0, 0]));
    const page = await browser.newPage({ viewport: { width: 405, height: 900 }, locale: "ru-RU",
      isMobile: true, hasTouch: true, deviceScaleFactor: 3, timezoneId: "UTC", reducedMotion: "reduce" });
    await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
    await page.addInitScript(() => {
      localStorage.setItem("kassa.section-animations", "off");
      window.AndroidKassa = { post: text => {
        const { id, action } = JSON.parse(text);
        const data = ["folderInfo", "syncInfo"].includes(action) ? null : {};
        queueMicrotask(() => window.kassaNativeReceive({ id, ok: true, data }));
      } };
    });
    await page.clock.setFixedTime(new Date("2026-12-14T12:00:00Z"));
    await page.goto("http://127.0.0.1/");
    await page.locator("#main[aria-busy=false]").waitFor();
    await page.locator("#import-json").setInputFiles({
      name: "test.json", mimeType: "application/json", buffer: Buffer.from(fixture(people))
    });
    await page.locator("#month-records").getByText("Макаров", { exact: true }).waitFor();
    await page.locator('.navigation [data-key="infographics"]').click();
    await page.locator("#infographics-year").selectOption("all");
    const root = page.locator("#main .debt-charts");
    await root.getByText("10,5", { exact: true }).first().tap();
    assert.deepEqual(await root.locator("section[data-total]").evaluateAll(nodes => nodes.map(n => +n.dataset.total)),
      [3780000, 54]);
    for (const width of [405, 320, 340, 355, 356, 359, 360, 375, 393, 412, 480, 700, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const panes = root.locator(".kd-scroll");
      await panes.first().scrollIntoViewIfNeeded();
      const [amount, months] = await Promise.all([panes.first().evaluate(geometry), panes.last().evaluate(geometry)]);
      const size = people.length + " участников, " + width + " px";
      assert.equal(amount.columns.length, people.length, size);
      assert.equal(amount.overflow > 0, extra > 0, size + " / прокрутка");
      assert.ok(!amount.firstClipped && !amount.lastClipped, size + " / обрезана крайняя фамилия");
      assert.ok(!amount.overlap, size + " / перекрытие чисел");
      assert.deepEqual(months, amount, size);
    }
    await page.close();
  }
  console.log("Проверены ширина и крайние подписи столбцов при 11 и 29 участниках.");
} finally {
  await browser.close();
}
