import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createYandexDiskSync } from "../web/yandex-disk-sync.mjs";
import { change, collectEvents, DEFAULT_LIST, ledger } from "../web/model.mjs";

const checksum = (text, algorithm = "sha256") => createHash(algorithm).update(text).digest("hex");
const month = key => change(ledger([]), "month", key, {});
const sample = { id: "list-" + "1".repeat(32), name: "Тестовый" };

function disk() {
  const files = new Map(), trash = [], requests = [];
  let mediaReads = 0;
  const status = code => new Response(null, { status: code });
  async function fetcher(url, options) {
    requests.push({ url, options });
    assert.equal(options.credentials, "omit");
    if (url.host === "cloud-api.yandex.net") {
      assert.equal(options.headers.Authorization, "OAuth test-token");
      assert.equal(options.redirect, "error");
      const path = url.searchParams.get("path");
      assert.ok(path.startsWith("app:/"));
      const name = path.slice("app:/".length);
      if (path === "app:/") {
        const offset = Number(url.searchParams.get("offset"));
        const items = [...files.values()].map(file => file.meta).sort((a, b) => a.name.localeCompare(b.name));
        return Response.json({ resource_id: "synthetic-root", _embedded: { offset, total: items.length, items: items.slice(offset, offset + 2) } });
      }
      if (url.pathname.endsWith("/upload")) {
        assert.equal(url.searchParams.get("overwrite"), "false");
        if (files.has(name)) return status(409);
        return Response.json({ method: "PUT", templated: false, href: "https://uploader1d.dst.yandex.net/upload-target/" + name });
      }
      if (url.pathname.endsWith("/download")) {
        return Response.json({ method: "GET", templated: false, href: "https://downloader.disk.yandex.ru/disk/" + name });
      }
      const file = files.get(name);
      if (!file) return status(404);
      if (options.method === "DELETE") {
        assert.equal(url.searchParams.get("md5"), file.meta.md5);
        assert.equal(url.searchParams.get("permanently"), "false");
        trash.push(file);
        files.delete(name);
        return status(204);
      }
      return Response.json(file.meta);
    }
    const name = url.pathname.split("/").at(-1);
    if (url.host === "uploader1d.dst.yandex.net") {
      assert.equal(options.method, "PUT");
      assert.equal(options.headers.Authorization, undefined);
      if (files.has(name)) return status(409);
      const text = new TextDecoder().decode(options.body);
      files.set(name, { text, meta: { name, type: "file", size: Buffer.byteLength(text), sha256: checksum(text), md5: checksum(text,"md5") } });
      return status(201);
    }
    assert.equal(url.host, "downloader.disk.yandex.ru");
    assert.ok(options.headers.Authorization === undefined || options.headers.Authorization === "OAuth test-token");
    mediaReads++;
    return new Response(files.get(name).text);
  }
  return { files, trash, requests, fetcher, reads: () => mediaReads };
}

function device(fetcher) {
  const lists = new Map([[DEFAULT_LIST.id, DEFAULT_LIST]]);
  const journals = new Map(), storage = new Map(), tokens = [];
  const sync = createYandexDiskSync({
    hostCall: async (action, args) => {
      assert.equal(action, "yandexAccess");
      tokens.push(args.refresh);
      return { accessToken: "test-token" };
    }, fetcher,
    storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    catalog: {
      syncEntries: async () => [...lists.values()],
      ensure: async list => lists.set(list.id, list),
      mergeLifecycle: async (list, revision) => {
        const next = { ...list, listLifecycle: Math.max(lists.get(list.id)?.listLifecycle || 0, revision) };
        lists.set(list.id, next);
        return next;
      }
    },
    connectDatabase: async id => ({
      read: async () => journals.get(id) || [],
      count: async () => (journals.get(id) || []).length,
      append: async items => {
        const merged = collectEvents(journals.get(id) || [], items);
        journals.set(id, merged);
        return merged;
      }, close() {}
    })
  });
  return { run: sync.run, lists, journals, storage, tokens };
}

test("Yandex exchanges offline changes and list removal/restoration across two devices", async () => {
  const cloud = disk(), pc = device(cloud.fetcher), phone = device(cloud.fetcher);
  const a = month("2026-01"), b = month("2026-02"), c = month("2026-03");
  pc.lists.set(sample.id, sample);
  pc.journals.set(sample.id, [a]);
  const first = pc.run();
  assert.equal(pc.run(), first);
  assert.deepEqual((await first).warnings, []);
  assert.equal((await phone.run()).lists, 2);
  assert.equal(phone.lists.get(sample.id).name, sample.name);
  pc.journals.set(sample.id, [a, b]);
  phone.journals.set(sample.id, [a, c]);
  await Promise.all([pc.run(), phone.run()]);
  assert.deepEqual((await pc.run()).warnings, []);
  assert.deepEqual((await phone.run()).warnings, []);
  assert.deepEqual(pc.journals.get(sample.id), collectEvents([a,b,c]));
  assert.deepEqual(phone.journals.get(sample.id), pc.journals.get(sample.id));
  const reads = cloud.reads();
  assert.deepEqual((await phone.run()).warnings, []);
  assert.equal(cloud.reads(), reads);
  pc.lists.set(sample.id, { ...sample, listLifecycle: 1 });
  await pc.run();
  await phone.run();
  assert.equal(phone.lists.get(sample.id).listLifecycle, 1);
  phone.lists.set(sample.id, { ...sample, listLifecycle: 2 });
  await phone.run();
  await pc.run();
  assert.equal(pc.lists.get(sample.id).listLifecycle, 2);
  assert.deepEqual(pc.journals.get(sample.id), collectEvents([a, b, c]));
});

test("Yandex preserves forks of a copied writer ID and verifies old snapshots before trashing them", async () => {
  const cloud = disk(), pc = device(cloud.fetcher), clone = device(cloud.fetcher);
  await pc.run();
  for (const [key,value] of pc.storage) clone.storage.set(key, value);
  await clone.run();
  const a = month("2026-04"), b = month("2026-05");
  pc.journals.set("default", [a]);
  clone.journals.set("default", [b]);
  const writes = await Promise.all([pc.run(), clone.run()]);
  assert.deepEqual(writes.map(r => r.warnings), [[],[]]);
  const reader = device(cloud.fetcher);
  await reader.run();
  assert.deepEqual(reader.journals.get("default"), collectEvents([a,b]));
  await pc.run();
  for (const key of ["2026-06", "2026-07", "2026-08"]) {
    pc.journals.set("default", collectEvents([...pc.journals.get("default"), month(key)]));
    assert.deepEqual((await pc.run()).warnings, []);
  }
  assert.ok(cloud.trash.length > 0);
  const newer = device(cloud.fetcher);
  await newer.run();
  assert.deepEqual(newer.journals.get("default"), pc.journals.get("default"));
});

test("Yandex rejects incomplete listings and untrusted upload links, refreshes an expired session once", async () => {
  const cloud = disk();
  let mode = "expired", expired = false;
  const pc = device(async (url, options) => {
    if (mode === "expired" && !expired) { expired = true; return new Response(null, { status: 401 }); }
    if (mode === "partial" && url.searchParams.get("path") === "app:/") {
      return Response.json({ _embedded: { offset: 0, total: 1, items: [] } });
    }
    if (mode === "unsafe" && url.pathname.endsWith("/upload")) {
      return Response.json({ method: "PUT", href: "https://example.org/upload-target/secret" });
    }
    return cloud.fetcher(url, options);
  });
  assert.deepEqual((await pc.run()).warnings, []);
  assert.deepEqual(pc.tokens, [false, true]);
  pc.journals.set("default", [month("2026-08")]);
  mode = "partial";
  await assert.rejects(pc.run(), /Повтори сверку/);
  mode = "unsafe";
  assert.match((await pc.run()).warnings.join(), /неподходящий адрес/);
  assert.equal(cloud.files.size, 1);
  assert.equal(pc.journals.get("default").length, 1);
});

test("a 202 from storage counts as success only after Disk confirms the uploaded checksum", async () => {
  const cloud = disk();
  let reads = 0;
  const pc = device(async (url, options) => {
    if (options.method === "PUT") {
      await cloud.fetcher(url, options);
      return new Response(null, { status: 202 });
    }
    if (url.pathname === "/v1/disk/resources" && url.searchParams.get("path") !== "app:/" && !reads++) {
      return new Response(null, { status: 404 });
    }
    return cloud.fetcher(url, options);
  });
  assert.deepEqual((await pc.run()).warnings, []);
  assert.equal(reads, 2);
  const before = cloud.files.size;
  await pc.run();
  assert.equal(cloud.files.size, before);
});

test("signed downloads try without credentials and retry only on the approved private downloader", async () => {
  const cloud = disk();
  await device(cloud.fetcher).run();
  const headers = [];
  const phone = device(async (url, options) => {
    if (url.hostname === "downloader.disk.yandex.ru") {
      headers.push(options.headers.Authorization);
      if (headers.length === 1) return new Response(null, { status: 403 });
    }
    return cloud.fetcher(url, options);
  });
  assert.deepEqual((await phone.run()).warnings, []);
  assert.deepEqual(headers, [undefined, "OAuth test-token"]);
});
