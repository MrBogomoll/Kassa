import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const html = await readFile(new URL("../../generated/index.html", import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.KASSA_CHROMIUM });
try {
  for (const platform of ["android", "windows"]) {
    const page = await browser.newPage({ viewport: { width: platform === "android" ? 360 : 1000, height: 800 } });
    await page.addInitScript(platform => {
      let receive;
      function post(request) {
        if (request.action === "installStableUpdate") {
          window.finishDownload = reply => receive({ id: request.id, ...reply });
        } else {
          queueMicrotask(() => receive({ id: request.id, ok: true, data: {} }));
        }
      }
      window.progress = percent => receive({ type: "updateProgress", percent });
      if (platform === "android") {
        receive = message => window.kassaNativeReceive(JSON.stringify(message));
        window.AndroidKassa = { post: text => post(JSON.parse(text)) };
      } else {
        window.chrome ??= {};
        window.chrome.webview = { addEventListener(_, cb) { receive = message => cb({ data: message }); }, postMessage: post };
      }
    }, platform);
    const filename = "Kassa-9.0.0-" + (platform === "android" ? "Android.apk" : "Windows-x64-Setup.exe");
    const release = { tag_name: "v9.0.0", draft: false, prerelease: false, assets: [{ name: filename, size: 1000000,
      digest: "sha256:" + "a".repeat(64), state: "uploaded",
      browser_download_url: "https://github.com/MrBogomoll/Kassa/releases/download/v9.0.0/" + filename }] };
    await page.route("https://api.github.com/**", route => route.fulfill({ json: release, headers: { "Access-Control-Allow-Origin": "*" } }));
    await page.route("http://127.0.0.1/", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
    await page.goto("http://127.0.0.1/");
    await page.locator('.navigation [data-key="data"]').click();
    const ring = page.getByRole("progressbar", { name: "Загрузка обновления" });
    for (const fail of [true, false]) {
      await page.locator('[data-action="check-stable"]:visible').last().click();
      await page.locator('[data-action="install-stable"]').click();
      await page.waitForFunction(() => typeof window.finishDownload === "function");
      for (const percent of [0, 27, 68]) {
        await page.evaluate(n => window.progress(n), percent);
        assert.equal(await ring.innerText(), percent + "%");
        assert.equal(await ring.getAttribute("aria-valuenow"), String(percent));
      }
      if (!fail) {
        await page.locator('dialog [data-action="close"]').click();
        await page.evaluate(() => window.progress(100));
        assert.equal(await ring.innerText(), "100%");
        assert.equal(await page.locator(".update-phase").innerText(), "Проверяем файл…");
      }
      await page.evaluate(fail => {
        window.finishDownload(fail ? { ok: false, error: "Сеть недоступна" } : { ok: true, data: { status: "started" } });
        delete window.finishDownload;
      }, fail);
      await ring.waitFor({ state: "hidden" });
      if (fail) assert.match(await page.locator("dialog").innerText(), /Сеть недоступна/);
    }
    await page.close();
    console.log("Update progress, retry and background completion passed for " + platform);
  }
} finally { await browser.close(); }
