import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const source = name => readFile(new URL("../../web/" + name, import.meta.url), "utf8");
const [template, style, controls] = await Promise.all(["index.html", "app.css", "refresh-controls.mjs"].map(source));
const html = template.replace("__STYLE__", () => style)
  .replace("__CSP__", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:")
  .replace("__APP_ICON__", "data:,")
  .replace('<script type="module">__SCRIPT__</script>', '<script type="module" src="/fixture.mjs"></script>');
const fixture = `
  import { setupRefreshControls } from "/refresh-controls.mjs";
  const main = document.querySelector("#main");
  main.innerHTML = "<h1>Месяц</h1><button type='button'>Править</button>";
  main.style.minHeight = "160vh";
  window.calls = 0;
  window.failures = [];
  window.controls = setupRefreshControls({
    android: location.search === "?android",
    available: () => true,
    onError: error => window.failures.push(error.message),
    onRefresh: () => {
      window.calls++;
      return new Promise((resolve, reject) => {
        window.finish = resolve;
        window.fail = () => reject(new Error("offline"));
      });
    }
  });`;
const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM, args: ["--disable-background-networking"] });

async function exercise(platform) {
  const android = platform === "android";
  const page = await browser.newPage({ viewport: { width: 393, height: 820 }, isMobile: true, hasTouch: true, offline: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://127.0.0.1") return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    if (url.pathname === "/refresh-controls.mjs") return route.fulfill({ contentType: "text/javascript", body: controls });
    if (url.pathname === "/fixture.mjs") return route.fulfill({ contentType: "text/javascript", body: fixture });
    return route.abort();
  });
  await page.goto("http://127.0.0.1/?" + platform);
  const client = await page.context().newCDPSession(page);
  const refresh = page.locator("#refresh-data");
  const start = await page.locator("#main h1").boundingBox();
  const point = (dy, dx = 0, id = 1) => ({ x: start.x + 30 + dx, y: start.y + 12 + dy, id });
  const touch = (type, ...touchPoints) => client.send("Input.dispatchTouchEvent", { type, touchPoints });
  const begin = () => touch("touchStart", point(0));
  const move = dy => touch("touchMove", point(dy));
  const release = () => touch("touchEnd");
  const pull = async () => { await begin(); await move(110); await release(); };
  const calls = () => page.evaluate(() => window.calls);
  const waitState = state => page.waitForFunction(value => document.querySelector("#pull-refresh").dataset.state === value,
    state, { timeout: 3000 });

  if (android) {
    const edit = await page.locator("#main button").boundingBox();
    const controlPoint = { x: edit.x + edit.width / 2, y: edit.y + edit.height / 2, id: 1 };
    await touch("touchStart", controlPoint);
    await touch("touchMove", { ...controlPoint, y: controlPoint.y + 110 });
    await waitState("ready");
    await touch("touchCancel");
    await waitState("idle");
    await page.evaluate(() => window.scrollTo(0, 360));
    await pull();
    assert.ok(await page.evaluate(() => scrollY > 0));
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.equal(await calls(), 0, "Cancelled and mid-page drags must not refresh");

    await begin();
    await move(36);
    await waitState("pulling");
    const edge = page.locator("#pull-refresh .pull-edge");
    const spinner = page.locator("#pull-refresh .pull-indicator");
    assert.ok((await edge.boundingBox()).height > 0, "The header edge must bend during a pull");
    const firstY = (await spinner.boundingBox()).y;
    await move(58);
    assert.ok((await spinner.boundingBox()).y > firstY, "The indicator should follow the finger");
    await release();
    await waitState("idle");
    assert.equal(await calls(), 0, "A short pull must not refresh");

    await begin();
    await move(75);
    await waitState("pulling");
    await move(76);
    await waitState("ready");
    const disc = await spinner.boundingBox();
    const sag = await edge.boundingBox();
    assert.ok(sag.height > 0 && sag.height < disc.height, "The ready-state sag must remain smaller than the spinner");
    assert.ok(Math.abs((disc.x + disc.width / 2) - (sag.x + sag.width / 2)) <= 1, "The spinner must stay on the droplet axis");
    await move(32);
    await waitState("pulling");
    await release();
    await waitState("idle");
    assert.equal(await calls(), 0, "Dragging back below the threshold must disarm refresh");

    await begin();
    await move(110);
    await touch("touchCancel");
    await waitState("idle");
    await begin();
    await move(110);
    await touch("touchStart", point(110), point(90, 40, 2));
    await release();
    await waitState("idle");
    assert.equal(await calls(), 0, "Cancelled and multitouch gestures must not refresh");

    await begin();
    await move(76);
    await waitState("ready");
    assert.equal(await calls(), 0, "A long pull must wait until the finger lifts");
    await release();
    await waitState("refreshing");
    assert.ok(await spinner.evaluate(el => el.getAnimations({ subtree: true }).some(a => a.playState === "running")),
      "The indicator should animate while waiting for the sync result");
    await page.evaluate(() => window.controls.setBusy(true));
    await pull();
    await page.evaluate(() => window.controls.setBusy(false));
    await waitState("refreshing");
    assert.equal(await calls(), 1, "The original sync must remain the only pending refresh");
    assert.equal(await refresh.getAttribute("aria-busy"), "true");
    await page.evaluate(() => window.finish());
    await waitState("idle");

    await pull();
    await waitState("refreshing");
    await page.evaluate(() => window.fail());
    await waitState("idle");
    assert.equal(await calls(), 2);
    assert.deepEqual(await page.evaluate(() => window.failures), ["offline"]);
    assert.equal(await refresh.isEnabled(), true, "A failed refresh must release the gesture lock");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await pull();
    await waitState("refreshing");
    assert.equal(await spinner.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    await page.evaluate(() => window.finish());
    await waitState("idle");
  } else {
    await pull();
    assert.equal(await calls(), 0, "A Windows touchscreen must keep normal scrolling");
    await refresh.click();
    assert.equal(await calls(), 1, "The Windows refresh button remains available");
    await page.evaluate(() => window.finish());
  }
  assert.deepEqual(errors, []);
  await page.close();
}

try {
  for (const platform of ["android", "windows"]) await exercise(platform);
  console.log("Проверены жест обновления Android и кнопка Windows");
} finally {
  await browser.close();
}
