import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
const widths = [320, 360, 379, 380, 381, 405, 420, 510, 560, 699, 700, 701, 740, 800,
  899, 900, 901, 950, 1100, 1150, 1260, 1440, 1920, 3440];

function installTestHost(platform) {
  const reply = request => {
    let data = {};
    if (request.action.endsWith("Status")) data = { connected: false, configured: true };
    if (request.action === "folderInfo") data = { label: "ДлинноеИмяПапки".repeat(8) };
    if (request.action === "updateInfo") data = { source: "C:/Kassa/" + "updates-".repeat(15) };
    return { id: request.id, ok: true, data };
  };
  if (platform === "android") {
    window.AndroidKassa = { post: value => queueMicrotask(() => window.kassaNativeReceive(reply(JSON.parse(value)))) };
    return;
  }
  let receive;
  window.chrome ??= {};
  window.chrome.webview = {
    addEventListener(type, callback) { if (type === "message") receive = callback; },
    postMessage(request) { queueMicrotask(() => receive({ data: reply(request) })); }
  };
}

function geometry() {
  const problems = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.getBoundingClientRect().width + 1) problems.push("Горизонтальная прокрутка страницы");
  const controls = document.querySelectorAll(".participant-toolbar selectedcontent, .sidebar");
  for (const control of controls) {
    if (control.checkVisibility() && control.scrollWidth > control.clientWidth + 1)
      problems.push("Обрезан элемент " + (control.closest("select")?.id || control.className));
  }
  for (const value of document.querySelectorAll(".metric strong")) {
    if (value.clientHeight > parseFloat(getComputedStyle(value).lineHeight) + 1)
      problems.push("Перенос суммы " + value.textContent);
  }
  return {
    problems,
    textSizes: ["html", "h1", "h2", ".metric strong", ".metric small", ".navigation button"].map(selector => {
      const element = document.querySelector(selector);
      return element ? getComputedStyle(element).fontSize : null;
    })
  };
}

try {
  for (const platform of ["windows", "android"]) {
    const mobile = platform === "android";
    const page = await browser.newPage({
      locale: "ru-RU", viewport: { width: 1440, height: 900 },
      hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2.75 : 1
    });
    await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
    await page.addInitScript(installTestHost, platform);
    await page.goto("http://127.0.0.1/");
    const navigate = key => page.locator(`.navigation [data-key="${key}"]`).click();

    await navigate("people");
    await page.locator('.roster-heading [data-action="person"]').click();
    const form = page.locator("dialog[open]");
    await form.locator("[name=name]").fill("Тестовый участник");
    await form.locator("[name=from]").fill("2025-01");
    await form.locator("[type=submit]").click();
    await form.waitFor({ state: "hidden" });
    await page.locator("#participant-sort-field").selectOption("rate");
    await navigate("month");
    await page.locator("#period").fill("2025-11");
    await page.locator('[data-action="open-month"]').click();
    await page.locator('[data-action="payment"]').click();
    await form.locator("[name=amount]").fill("12500");
    await form.locator("[type=submit]").click();
    await form.waitFor({ state: "hidden" });

    for (const key of ["month", "people", "summary", "infographics", "data"]) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await navigate(key);
      if (key === "data") await page.locator("#main details").evaluateAll(items => items.forEach(item => { item.open = true; }));
      const reference = await page.evaluate(geometry);
      assert.equal(reference.textSizes[1], "42px");
      for (const height of [900, 360]) {
        for (const width of height === 900 ? widths : [...widths].reverse()) {
          await page.setViewportSize({ width, height });
          const actual = await page.evaluate(geometry);
          const description = `${platform} / ${key} / ${width}×${height}`;
          assert.deepEqual(actual.textSizes, reference.textSizes, description);
          assert.deepEqual(actual.problems, [], description);
        }
      }
    }
    await page.close();
    console.log(`Размеры окна проверены (${platform})`);
  }
} finally {
  await browser.close();
}
