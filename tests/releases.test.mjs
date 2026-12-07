import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkStableRelease as checkUnconfigured } from "../web/releases.mjs";

// Load the same constant the web build supplies, without changing the project's feed.
const slug = "Example/Kassa";
const source = await readFile(new URL("../web/releases.mjs", import.meta.url), "utf8");
const configuredSource = source.replace('const releaseRepository = "";', 'const releaseRepository = "' + slug + '";');
const { checkStableRelease } = await import("data:text/javascript;base64," + Buffer.from(configuredSource).toString("base64"));
const size = 123456;

function release(tag = "v1.10.2") {
  const version = tag.replace(/^v/, "");
  const assets = ["Android.apk", "Windows-x64-Setup.exe"].map(suffix => {
    const name = "Kassa-" + version + "-" + suffix;
    return {
      name, size, state: "uploaded", digest: "sha256:" + "1".repeat(64),
      browser_download_url: "https://github.com/" + slug + "/releases/download/" + tag + "/" + name
    };
  });
  return { tag_name: tag, draft: false, prerelease: false, assets };
}

function mockRelease(t, metadata, status = 200) {
  return t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/" + slug + "/releases/latest");
    assert.equal(options.credentials, "omit");
    return { status, ok: status === 200, json: async () => metadata };
  });
}

test("the unconfigured update button stays offline", async t => {
  const fetch = mockRelease(t, release());
  assert.deepEqual(await checkUnconfigured("windows", "0.0.0_b.9"), { status: "notConfigured" });
  assert.equal(fetch.mock.callCount(), 0);
});

for (const [platform, current, tag, status] of [
  ["windows", "0.1.0_b.1", "v0.1.0", "current"],
  ["android", "0.1.0_b.2", "v0.1.0", "current"],
  ["windows", "0.1.0_b.12", "v0.1.1", "available"],
  ["android", "0.1.0_b.2", "v0.1.1", "available"],
  ["windows", "1.9.9_b.10", "v1.10.0", "available"],
  ["android", "1.9.9", "1.10.2", "available"],
  ["windows", "1.10.2", "v1.10.2", "current"],
  ["android", "1.10.3_b.8", "v1.10.2", "current"]
]) {
  test(platform + " compares " + current + " to " + tag, async t => {
    const fetch = mockRelease(t, release(tag));
    const version = tag.replace(/^v/, "");
    const expected = status === "available" ? { status, tag, version, size } : { status, version };
    assert.deepEqual(await checkStableRelease(platform, current), expected);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

for (const [name, alter] of [
  ["draft", metadata => { metadata.draft = true; }],
  ["prerelease", metadata => { metadata.prerelease = true; }],
  ["beta tag", metadata => { metadata.tag_name += "_b.3"; }],
  ["missing Android installer", metadata => { metadata.assets.shift(); }],
  ["oversized Android installer", metadata => { metadata.assets[0].size = 512 * 1024 * 1024 + 1; }],
  ["wrong Android download URL", metadata => { metadata.assets[0].browser_download_url += "?other"; }],
  ["absent checksum", metadata => { delete metadata.assets[0].digest; }]
]) {
  test(name + " is never offered", async t => {
    const metadata = release();
    alter(metadata);
    mockRelease(t, metadata);
    await assert.rejects(checkStableRelease("android", "1.0.0"));
  });
}

test("a repository without releases reports their unavailability", async t => {
  mockRelease(t, undefined, 404);
  await assert.rejects(checkStableRelease("windows", "1.0.0"), /релиз пока недоступен/);
});
