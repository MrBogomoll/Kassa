import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { checkFastSwipes } from "./fast-swipes.mjs";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 393, height: 780 }, isMobile: true, hasTouch: true });
  await page.route("**/*", route => route.request().url() === "http://127.0.0.1/" ?
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }) : route.abort());
  await page.addInitScript(() => {
    window.AndroidKassa = { post: value => {
      const request = JSON.parse(value);
      queueMicrotask(() => window.kassaNativeReceive({ id: request.id, ok: true, data: {} }));
    } };
  });
  await page.goto("http://127.0.0.1/");
  const client = await page.context().newCDPSession(page);
  const nav = key => page.locator('.navigation [data-key="' + key + '"]');
  const current = () => page.locator('.navigation [aria-current="page"]').getAttribute("data-key");
  const touch = (type, x, y) => client.send("Input.dispatchTouchEvent", {
    type, touchPoints: x == null ? [] : [{ x, y, id: 1 }]
  });
  async function drag(x, y, dx, dy) {
    await touch("touchStart", x, y);
    for (let step = 1; step <= 6; step++) await touch("touchMove", x + dx * step / 6, y + dy * step / 6);
    await touch("touchEnd");
  }
  async function swipe(dx, dy = 0, x = 170) {
    const title = await page.locator("main h1").boundingBox();
    await drag(x, title.y + 12, dx, dy);
    await page.locator(".swipe-preview").waitFor({ state: "detached" });
  }

  await nav("people").click();
  const form = page.locator("dialog[open]");
  for (let n = 1; n <= 8; n++) {
    await page.locator('.roster-heading [data-action="person"]').click();
    await form.locator("[name=name]").fill("Test Participant " + n);
    await form.locator("[name=from]").fill("2025-01");
    await form.locator("[type=submit]").click();
    await form.waitFor({ state: "hidden" });
  }
  await nav("month").click();
  await page.locator("#period").fill("2025-11");
  await page.locator('[data-action="open-month"]').click();

  async function gesturePoint(selector) {
    return page.locator(selector).first().evaluate(el => {
      if (!el.closest(".list-bar")) el.scrollIntoView({ block: "center" });
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
  }
  // Start the gesture on the controls themselves, including the sticky list picker.
  for (const [section, selector] of [
    ["people", "#person-filter"], ["people", "#roster-filter"], ["people", "#participant-sort-field"],
    ["people", ".person [data-action=history]"], ["people", ".person [data-action=person]"],
    ["people", ".person [data-action=leave-person]"], ["summary", ".month-summary [data-action=jump]"],
    ["summary", ".month-summary td.numeric"], ["people", "#list-picker"], ["people", "#create-list"]
  ]) {
    await nav(section).click();
    const sticky = selector === "#list-picker" || selector === "#create-list";
    if (sticky) await page.evaluate(() => scrollTo(0, 330));
    let point = await gesturePoint(selector);
    const before = await page.evaluate(() => scrollY);
    await drag(point.x, point.y, 3, sticky ? 95 : -95);
    await page.waitForFunction(({ before, sticky }) => sticky ? scrollY < before - 12 : scrollY > before + 12,
      { before, sticky }, { timeout: 2000 });
    assert.equal(await current(), section);
    assert.equal(await form.count(), 0);
    // End the inertial scroll before starting an independent horizontal gesture.
    await nav(section).click();
    point = await gesturePoint(selector);
    const dx = point.x > 145 ? -100 : 100;
    await drag(point.x, point.y, dx, 3);
    await page.locator(".swipe-preview").waitFor({ state: "detached" });
    assert.equal(await current(), section === "people" ? (dx < 0 ? "summary" : "month") :
      (dx < 0 ? "infographics" : "people"), selector);
    assert.equal(await form.count(), 0);
  }
  // If a table really overflows, the same horizontal drag should pan the table.
  await nav("summary").click();
  const wide = page.locator(".month-summary");
  await wide.locator("table").evaluate(el => { el.style.minWidth = "800px"; });
  const widePoint = await gesturePoint(".month-summary");
  assert.equal(await wide.evaluate(el => el.scrollLeft), 0);
  await drag(widePoint.x, widePoint.y, -120, 2);
  assert.equal(await current(), "summary");
  assert.ok(await wide.evaluate(el => el.scrollLeft > 20));

  // At the bottom of a nested list the next vertical drag should scroll the page.
  await nav("people").click();
  await page.locator("#people-records").evaluate(records => {
    const rows = document.createElement("kassa-rows");
    rows.style.maxHeight = "160px";
    rows.append(...records.children);
    records.append(rows);
    records.style.marginBottom = "100vh";
    rows.scrollTop = rows.scrollHeight;
  });
  const nestedPoint = await gesturePoint("kassa-rows");
  const outerScroll = await page.evaluate(() => scrollY);
  await drag(nestedPoint.x, nestedPoint.y, 3, -95);
  await page.waitForFunction(before => scrollY > before + 12, outerScroll, { timeout: 2000 });

  // Reload after the synthetic scroll fixture so momentum cannot consume the next isolated tap.
  await page.reload();
  await nav("people").click();
  await page.locator(".person [data-action=history]").first().tap();
  await form.waitFor();
  await page.keyboard.press("Escape");
  await nav("month").click();
  const marker = page.locator(".tab-highlight");
  async function markerAt(key) {
    await page.waitForFunction(key => {
      const current = document.querySelector('.navigation [data-key="' + key + '"]').getBoundingClientRect();
      const mark = document.querySelector(".tab-highlight").getBoundingClientRect();
      return ["x", "y", "width", "height"].every(prop => Math.abs(current[prop] - mark[prop]) <= 1);
    }, key, { timeout: 2000 });
  }
  await markerAt("month");
  await nav("data").tap();
  await page.waitForFunction(() => document.querySelector(".tab-highlight").getAnimations().length > 0);
  await markerAt("data");
  await nav("month").tap();
  await markerAt("month");
  // Distant tab taps animate only the two endpoints, in the same direction as a swipe.
  const departing = page.locator(".tab-outgoing");
  async function checkTabTap(target, direction) {
    const oldTitle = await page.locator("main h1").innerText();
    await nav(target).tap();
    assert.equal(await current(), target);
    assert.equal(await departing.locator("h1").innerText(), oldTitle);
    const motion = await page.locator("main").evaluate(el => {
      const frames = el.getAnimations()[0].effect.getKeyframes();
      return frames.map(frame => new DOMMatrix(frame.transform).m41);
    });
    assert.ok(direction * motion[0] > 300);
    assert.equal(motion.at(-1), 0);
    await departing.waitFor({ state: "detached" });
    await markerAt(target);
  }
  await checkTabTap("infographics", 1);
  await checkTabTap("month", -1);
  await nav("people").tap();
  await nav("data").tap();
  await departing.waitFor({ state: "detached" });
  assert.equal(await current(), "data");
  await markerAt("data");
  await nav("data").tap();
  assert.equal(await departing.count(), 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await nav("month").tap();
  assert.equal(await current(), "month");
  assert.equal(await departing.count(), 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const y = (await page.locator("main h1").boundingBox()).y + 10;
  await touch("touchStart", 220, y);
  await touch("touchMove", 184, y);
  const preview = page.locator(".swipe-preview");
  assert.equal(await preview.locator("h1").innerText(), "Состав");
  const outgoing = await page.locator("main").boundingBox();
  const incoming = await preview.boundingBox();
  assert.ok(outgoing.x < -20 && Math.abs(outgoing.x + outgoing.width - incoming.x) < 1);
  const monthTab = await nav("month").boundingBox(), peopleTab = await nav("people").boundingBox();
  const draggingTab = await marker.boundingBox();
  assert.ok(draggingTab.x > monthTab.x + 1 && draggingTab.x < peopleTab.x);
  assert.equal(await current(), "month");
  await touch("touchEnd");
  await preview.waitFor({ state: "detached" });
  assert.equal(await current(), "month");
  assert.equal((await page.locator("main").boundingBox()).x, 0);
  await markerAt("month");
  // A locked horizontal drag tolerates normal vertical drift and a quick, shorter flick.
  await touch("touchStart", 225, y);
  await touch("touchMove", 200, y + 3);
  await touch("touchMove", 126, y + 49);
  assert.equal(await preview.count(), 1);
  await touch("touchEnd");
  await preview.waitFor({ state: "detached" });
  assert.equal(await current(), "people");
  await touch("touchStart", 170, y);
  await touch("touchMove", 190, y);
  await touch("touchMove", 223, y + 2);
  await touch("touchEnd");
  await preview.waitFor({ state: "detached" });
  assert.equal(await current(), "month");

  // Keep the two screens together under a slowly moving finger, including a partial reversal.
  for (const [source, target, sign] of [["summary", "infographics", -1], ["infographics", "summary", 1],
                                       ["infographics", "data", -1], ["data", "infographics", 1]]) {
    await nav(source).click();
    await departing.waitFor({state: "detached"});
    await touch("touchStart", 195, y);
    for (const distance of [25, 30, 35, 40, 37, 34, 41, 52, 75, 96]) {
      await touch("touchMove", 195 + sign * distance, y);
      await page.waitForFunction(({distance, sign}) => {
        const panel = document.querySelector(".swipe-preview");
        if (!panel) return false;
        const live = document.querySelector("main").getBoundingClientRect();
        const incoming = panel.getBoundingClientRect();
        return Math.abs(live.x - sign * distance) < 1 &&
          Math.abs(incoming.x - live.x + sign * live.width) < 1;
      }, {distance, sign}, {timeout: 2000});
    }
    await touch("touchEnd");
    await preview.waitFor({state: "detached"});
    assert.equal(await current(), target);
    assert.equal((await page.locator("main").boundingBox()).x, 0);
  }
  await nav("month").click();
  await departing.waitFor({state: "detached"});

  // A short drag held still rolls back visibly; a cancelled touch never navigates.
  await touch("touchStart", 220, y);
  await touch("touchMove", 170, y);
  await page.waitForTimeout(170);
  await touch("touchEnd");
  assert.ok(await preview.evaluate(el => el.getAnimations()[0].effect.getTiming().duration >= 285));
  await preview.waitFor({ state: "detached" });
  assert.equal(await current(), "month");
  await touch("touchStart", 220, y);
  await touch("touchMove", 131, y);
  await touch("touchCancel");
  await preview.waitFor({ state: "detached" });
  assert.equal(await current(), "month");
  const edge = page.locator(".swipe-edge");
  for (const [section, sign, side] of [["month", 1, "left"], ["data", -1, "right"]]) {
    await nav(section).click();
    const row = await page.locator("main h1").boundingBox();
    await touch("touchStart", 170, row.y + 12);
    await touch("touchMove", 170 + sign * 36, row.y + 14);
    assert.equal(await edge.getAttribute("data-side"), side);
    await markerAt(section);
    const first = await edge.boundingBox();
    await touch("touchMove", 170 + sign * 123, row.y + 17);
    const full = await edge.boundingBox();
    assert.ok(full.width > first.width && full.width <= 32);
    assert.ok(Math.abs(side === "left" ? full.x : full.x + full.width - page.viewportSize().width) < 1);
    assert.equal(await preview.count(), 0);
    assert.equal(await page.locator("#pull-refresh").getAttribute("data-state"), "idle");
    await touch(side === "left" ? "touchEnd" : "touchCancel");
    assert.ok(await edge.evaluate(el => el.getAnimations().length > 0));
    await edge.waitFor({ state: "hidden" });
    assert.equal(await current(), section);
  }
  await nav("month").click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await swipe(110);
  assert.equal(await edge.isVisible(), false);
  assert.equal(await current(), "month");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await swipe(110);
  assert.equal(await current(), "month");
  for (const key of ["people", "summary", "infographics", "data"]) {
    await swipe(-110);
    assert.equal(await current(), key);
  }
  assert.deepEqual(await page.evaluate(checkFastSwipes), []);
  // The second swipe can begin during the first one's landing animation.
  await nav("month").click();
  for (let n = 0; n < 2; n++) {
    await touch("touchStart", 205, y);
    await touch("touchMove", 109, y + 3);
    await touch("touchEnd");
  }
  await preview.waitFor({ state: "detached" });
  assert.equal(await current(), "summary");
  // An interrupted landing scrolls the destination to the top. That reset belongs
  // to the first swipe, even when the second touch has already hit the screen.
  for (const [source, distance, destination] of [["data", 105, "summary"], ["people", -82, "infographics"]]) {
    for (const delay of [0, 110]) {
      await nav(source).click();
      await page.evaluate(() => window.scrollTo(0, 200));
      assert.ok(await page.evaluate(() => window.scrollY > 50));
      for (let n = 0; n < 2; n++) {
        if (n && delay) await page.waitForTimeout(delay);
        await touch("touchStart", 170, 27);
        await touch("touchMove", 170 + distance, 30);
        await touch("touchEnd");
      }
      await preview.waitFor({ state: "detached" });
      assert.equal(await current(), destination, source + " double swipe, " + delay + " ms");
      assert.equal(await page.evaluate(() => window.scrollY), 0);
    }
  }
  // The incoming panel must use the exact same text metrics and wrapping after landing.
  const metrics = panel => panel.evaluate(el => {
    const origin = el.getBoundingClientRect();
    const round = value => Math.round(value * 10) / 10;
    return [...el.querySelectorAll("h1,h2,.eyebrow,.person,.roster-filter,.roster-date,.participant-sort-field,.period")].map(node => {
      const box = node.getBoundingClientRect(), style = getComputedStyle(node);
      return [node.tagName, style.fontSize, style.lineHeight, round(box.width), round(box.height),
        Math.round(box.top - origin.top)];
    });
  });
  for (const width of [360, 393, 430]) {
    await page.setViewportSize({ width, height: 780 });
    await nav("month").click();
    for (const [direction, key] of [[-1,"people"],[-1,"summary"],[-1,"infographics"],[-1,"data"],
                                    [1,"infographics"],[1,"summary"],[1,"people"],[1,"month"]]) {
      await touch("touchStart", 190, y);
      await touch("touchMove", 190 + direction * 105, y);
      const before = await metrics(preview);
      await touch("touchEnd");
      await preview.waitFor({ state: "detached" });
      assert.equal(await current(), key);
      await markerAt(key);
      assert.deepEqual(await metrics(page.locator("main")), before, key + " layout at " + width);
    }
  }
  await nav("data").click();
  await swipe(-110);
  assert.equal(await current(), "data");
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await swipe(120);
  assert.equal(await current(), "infographics");
  await swipe(96, 65);
  assert.equal(await current(), "infographics");
  await swipe(100, 0, 9);
  assert.equal(await current(), "infographics");
  await swipe(-24);
  assert.equal(await current(), "infographics");

  await nav("data").click();
  await swipe(6, -85);
  assert.equal(await current(), "data");
  assert.ok(await page.evaluate(() => window.scrollY > 0), "Vertical drag should scroll the page");
  await nav("month").click();
  const heading = await page.locator("main h1").boundingBox();
  await touch("touchStart", 170, heading.y + 12);
  await touch("touchMove", 171, heading.y + 40);
  await touch("touchMove", 177, heading.y + 115);
  assert.equal(await page.locator("#pull-refresh").getAttribute("data-state"), "ready");
  assert.equal(await current(), "month");
  await touch("touchEnd");
  assert.equal(await page.locator("#pull-refresh").getAttribute("data-state"), "refreshing");
  await nav("data").click();
  await page.locator('[data-section="navigation"] summary').click();
  const animationSetting = page.locator("#section-animations");
  assert.ok(await animationSetting.isChecked());
  await animationSetting.uncheck();
  await page.reload();
  await nav("data").click();
  assert.equal(await animationSetting.isChecked(), false);
  assert.ok(await page.locator("#section-swipes").isChecked());
  assert.deepEqual(await page.evaluate(checkFastSwipes), []);
  await nav("month").tap();
  assert.equal(await departing.count(), 0);
  assert.equal(await marker.evaluate(el => el.getAnimations().length), 0);
  await touch("touchStart", 170, y);
  await touch("touchMove", 64, y);
  assert.equal(await preview.count(), 0);
  await touch("touchEnd");
  assert.equal(await current(), "people");
  await nav("month").click();
  await page.locator("#period").fill("2025-03");
  await page.locator('[data-action="open-month"]').click();
  await nav("infographics").click();
  await page.locator("#infographics-year").selectOption("all");
  const balance = page.locator('main .info-frame[data-chart="balance"]');
  const firstView = await balance.elementHandle();
  const monthlyTable = page.locator("main .info-table-details");
  assert.equal(await monthlyTable.locator("table").count(), 0);
  await monthlyTable.locator("summary").click();
  await monthlyTable.locator("tbody tr").first().waitFor();
  assert.equal(await monthlyTable.locator("tbody tr").count(), 2);
  await monthlyTable.locator("summary").click();
  await nav("data").click();
  await nav("infographics").click();
  assert.ok(await balance.evaluate((node, previous) => node === previous, firstView));
  await page.locator("#infographics-year").selectOption("2025");
  assert.ok(await balance.evaluate((node, previous) => node !== previous, firstView));
  await page.locator("#infographics-year").selectOption("all");
  await balance.evaluate(el => el.scrollIntoView({block: "center"}));
  const rect = await balance.boundingBox();
  const py = rect.y + rect.height / 2;
  const monthAtCursor = async () => Number(await balance.getAttribute("aria-valuenow"));
  await touch("touchStart", rect.x + 5, py);
  await touch("touchMove", rect.x + rect.width * .4, py);
  await page.waitForFunction(() => Number(document.querySelector('main [data-chart="balance"]').getAttribute("aria-valuenow")) > 1);
  const midMonth = await monthAtCursor();
  await touch("touchMove", rect.x + rect.width - 4, py);
  await page.waitForFunction(mid => Number(document.querySelector('main [data-chart="balance"]').getAttribute("aria-valuenow")) > mid, midMonth, {timeout: 2000});
  await touch("touchMove", rect.x + 5, py);
  await touch("touchEnd");
  assert.equal(await monthAtCursor(), 1);
  assert.equal(await current(), "infographics");
  const tip = page.locator('main .info-cursor-chart:has([data-chart="balance"]) .info-cursor-tip button');
  assert.ok(await tip.isVisible());
  const chartScroll = await page.evaluate(() => scrollY);
  await drag(rect.x + rect.width * .78, py, 1, -90);
  await page.waitForFunction(before => scrollY > before + 12, chartScroll);
  assert.equal(await current(), "infographics");
  await nav("data").click();
  if (!await animationSetting.isVisible()) await page.locator('[data-section="navigation"] summary').click();
  await animationSetting.check();
  await nav("month").click();
  assert.equal(await current(), "month");
  assert.equal(await departing.count(), 1);
  await departing.waitFor({state: "detached"});
  await nav("data").click();
  if (!await animationSetting.isVisible()) await page.locator('[data-section="navigation"] summary').click();
  await page.locator("#section-swipes").uncheck();
  await page.reload();
  await nav("month").click();
  await swipe(-110);
  assert.equal(await current(), "month");
  await nav("data").click();
  assert.equal(await page.locator("#section-swipes").isChecked(), false);
  console.log("Android section swipes, boundaries, gesture exclusions and preference persistence passed.");
} finally {
  await browser.close();
}
