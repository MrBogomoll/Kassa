import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createGoogleDriveSync } from "../web/google-drive-sync.mjs";
import { change, collectEvents, DEFAULT_LIST, ledger, readListBackup } from "../web/model.mjs";

const folderType = "application/vnd.google-apps.folder";
const custom = { id: "list-" + "3".repeat(32), name: "Дополнительный" };
const month = monthKey => change(ledger([]), "month", monthKey, {});
const hash = text => createHash("sha256").update(text).digest("hex");
const reply = obj => Response.json(obj);

function drive() {
  const files = new Map(), requests = [];
  let sequence = 0, mediaReads = 0;
  function save(metadata, text) {
    const file = { id: "file-" + (++sequence), trashed: false, ownedByMe: true, ...metadata };
    if (text !== undefined) Object.assign(file, { text, sha256Checksum: hash(text), size: Buffer.byteLength(text) });
    files.set(file.id, file);
    return file;
  }
  async function fetcher(url, options) {
    requests.push({ url, options });
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.match(options.headers.Authorization, /^Bearer token/);
    assert.equal(options.signal.aborted, false);
    if (options.method === "POST" && url.pathname === "/drive/v3/files") return reply(save(JSON.parse(options.body)));
    if (options.method === "POST" && url.pathname === "/upload/drive/v3/files") {
      const boundary = options.headers["Content-Type"].split("boundary=")[1];
      const [, meta, data] = options.body.split("--" + boundary);
      const metadata = JSON.parse(meta.split("\r\n\r\n")[1]);
      const text = data.split("\r\n\r\n")[1].slice(0, -2);
      const saved = save(metadata, text);
      return reply({ id: saved.id, sha256Checksum: saved.sha256Checksum });
    }
    if (options.method === "PATCH") {
      const file = files.get(url.pathname.split("/").at(-1));
      assert.deepEqual(JSON.parse(options.body), { trashed: true });
      assert.equal(file.appProperties?.kassaKind, "snapshot-v1");
      assert.equal(file.ownedByMe, true);
      file.trashed = true;
      return reply({ id: file.id, trashed: true });
    }
    assert.equal(options.method, undefined);
    if (url.searchParams.has("q")) {
      const query = url.searchParams.get("q");
      const parent = /'([^']+)' in parents/.exec(query);
      const result = [...files.values()].filter(file => !file.trashed && (parent ? file.parents?.includes(parent[1]) : file.mimeType === folderType));
      const start = Number(url.searchParams.get("pageToken"));
      const metadata = result.slice(start, start + 1).map(({ text, ...meta }) => meta);
      return reply({ files: metadata, nextPageToken: start + 1 < result.length ? String(start + 1) : undefined });
    }
    if (!url.searchParams.has("alt")) {
      const { text, ...meta } = files.get(url.pathname.split("/").at(-1));
      return reply(meta);
    }
    assert.equal(url.searchParams.get("alt"), "media");
    mediaReads++;
    return new Response(files.get(url.pathname.split("/").at(-1)).text);
  }
  return { files, fetcher, save, requests, mediaReads: () => mediaReads };
}

function device(remote, override) {
  const journals = new Map(), lists = new Map([[DEFAULT_LIST.id, DEFAULT_LIST]]);
  const storage = new Map(), tokens = [];
  const engine = createGoogleDriveSync({
    hostCall: async (action, { refresh }) => {
      assert.equal(action, "googleAccess");
      tokens.push(refresh);
      return { accessToken: refresh ? "token-new" : "token" };
    },
    storage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    fetcher: override || remote.fetcher,
    catalog: {
      syncEntries: async () => [...lists.values()],
      ensure: async entry => lists.set(entry.id, entry),
      mergeLifecycle: async (list, revision) => {
        const entry = { ...list, listLifecycle: Math.max(lists.get(list.id)?.listLifecycle || 0, revision) };
        lists.set(list.id, entry);
        return entry;
      }
    },
    connectDatabase: async id => ({
      count: async () => (journals.get(id) || []).length,
      read: async () => journals.get(id) || [],
      append: async rows => {
        const merged = collectEvents(journals.get(id) || [], rows);
        journals.set(id, merged);
        return merged;
      },
      close() {}
    })
  });
  return { sync: () => engine.run(), journals, lists, storage, tokens };
}

test("manual sync discovers all lists, retains offline events in both directions and skips archived snapshot downloads", async () => {
  const remote = drive(), pc = device(remote), phone = device(remote);
  const march = month("2026-03"), april = month("2026-04"), may = month("2026-05");
  pc.lists.set(custom.id, custom);
  pc.journals.set(custom.id, [march]);
  const first = pc.sync();
  assert.equal(first, pc.sync());
  assert.deepEqual((await first).warnings, []);
  assert.equal(remote.files.size, 3);
  assert.equal((await phone.sync()).lists, 2);
  assert.equal(phone.lists.get(custom.id).name, custom.name);
  pc.journals.set(custom.id, [march, april]);
  phone.journals.set(custom.id, [march, may]);
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.deepEqual((await phone.sync()).warnings, []);
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.deepEqual(phone.journals.get(custom.id), pc.journals.get(custom.id));
  assert.deepEqual(phone.journals.get(custom.id), collectEvents([march, april, may]));
  assert.notEqual(pc.storage.get("kassa.google-drive.writer"), phone.storage.get("kassa.google-drive.writer"));
  const before = remote.mediaReads();
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.equal(remote.mediaReads(), before);
  const third = device(remote);
  assert.deepEqual((await third.sync()).warnings, []);
  assert.equal(remote.mediaReads() - before, 3);
  assert.deepEqual(third.journals.get(custom.id), pc.journals.get(custom.id));
});

test("Drive retries an offline deletion and sends an explicit restore even with no new payments", async () => {
  const remote = drive(), phone = device(remote);
  let failWrite = false;
  const pc = device(remote, (url, options) => failWrite && url.pathname.startsWith("/upload/")
    ? new Response("{}", { status: 503 }) : remote.fetcher(url, options));
  pc.lists.set(custom.id, custom);
  pc.journals.set(custom.id, [month("2026-05")]);
  await pc.sync();
  await phone.sync();
  pc.lists.set(custom.id, { ...custom, listLifecycle: 1 });
  failWrite = true;
  assert.equal((await pc.sync()).warnings.length, 1);
  await phone.sync();
  assert.equal(phone.lists.get(custom.id).listLifecycle, undefined);
  failWrite = false;
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.ok((await phone.sync()).changedIds.includes(custom.id));
  assert.equal(phone.lists.get(custom.id).listLifecycle, 1);
  phone.lists.set(custom.id, { ...custom, listLifecycle: 2 });
  await phone.sync();
  await pc.sync();
  assert.equal(pc.lists.get(custom.id).listLifecycle, 2);
  assert.deepEqual(pc.journals.get(custom.id), phone.journals.get(custom.id));
});

test("after racing folder creation both devices find both folders and incomplete listings abort before writes", async () => {
  const remote = drive(), pc = device(remote), phone = device(remote);
  pc.journals.set("default", [month("2026-03")]);
  phone.journals.set("default", [month("2026-04")]);
  await Promise.all([pc.sync(), phone.sync()]);
  assert.equal([...remote.files.values()].filter(f => f.mimeType === folderType).length, 2);
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.deepEqual((await phone.sync()).warnings, []);
  assert.equal(pc.journals.get("default").length, 2);
  assert.deepEqual(pc.journals.get("default"), phone.journals.get("default"));
  const stale = device(remote, (url, options) => {
    if (url.searchParams.get("q")?.includes("in parents")) return reply({ files: [], incompleteSearch: true });
    return remote.fetcher(url, options);
  });
  stale.journals.set("default", [month("2026-05")]);
  const fileCount = remote.files.size;
  await assert.rejects(stale.sync(), /неполный/);
  assert.equal(remote.files.size, fileCount);
  assert.equal(stale.journals.get("default").length, 1);
});

test("one expired token is refreshed; failed uploads and missing receipts retain local events for retry", async () => {
  const remote = drive();
  let expire = true, error = "missing";
  const pc = device(remote, (url, options) => {
    if (expire) { expire = false; return new Response("{}", { status: 401 }); }
    if (url.pathname.startsWith("/upload/")) {
      if (error === "missing") return reply({});
      if (error === "quota") return new Response('{"reason":"storageQuotaExceeded"}', { status: 403 });
    }
    return remote.fetcher(url, options);
  });
  const original = [month("2026-03")];
  pc.journals.set("default", original);
  assert.match((await pc.sync()).warnings.join(), /не подтвердил/);
  assert.deepEqual(pc.tokens, [false, true]);
  error = "quota";
  assert.match((await pc.sync()).warnings.join(), /закончилось место/);
  assert.deepEqual(pc.journals.get("default"), original);
  error = null;
  assert.deepEqual((await pc.sync()).warnings, []);
  const file = [...remote.files.values()].find(f => f.text);
  assert.deepEqual(readListBackup(file.text).events, original);
});

test("concurrent writes with the same installation ID create independent heads and retain both histories", async () => {
  const remote = drive(), first = device(remote), second = device(remote);
  await first.sync();
  second.storage.set("kassa.google-drive.writer", first.storage.get("kassa.google-drive.writer"));
  await second.sync();
  first.journals.set("default", [month("2026-05")]);
  second.journals.set("default", [month("2026-06")]);
  const writes = await Promise.all([first.sync(), second.sync()]);
  assert.deepEqual(writes.map(result => result.warnings), [[], []]);
  const reader = device(remote);
  assert.deepEqual((await reader.sync()).warnings, []);
  assert.equal(reader.journals.get("default").length, 2);
  assert.deepEqual((await first.sync()).warnings, []);
  assert.deepEqual(first.journals.get("default"), reader.journals.get("default"));
});

test("compaction trashes only confirmed obsolete app snapshots and never prunes after a failed write", async () => {
  const remote = drive();
  let failWrite = false;
  const pc = device(remote, (url, options) => {
    if (failWrite && url.pathname.startsWith("/upload/")) return new Response("{}", { status: 503 });
    return remote.fetcher(url, options);
  });
  const records = [];
  async function add(monthKey) {
    records.push(month(monthKey));
    pc.journals.set("default", [...records]);
    return pc.sync();
  }
  assert.deepEqual((await add("2026-01")).warnings, []);
  const folder = [...remote.files.values()].find(f => f.mimeType === folderType);
  const unrelated = remote.save({ name: "other.json", parents: [folder.id], mimeType: "application/json" }, '{"example":1}');
  assert.deepEqual((await add("2026-02")).warnings, []);
  failWrite = true;
  assert.equal((await add("2026-03")).warnings.length, 1);
  assert.equal([...remote.files.values()].filter(f => f.trashed).length, 0);
  failWrite = false;
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.deepEqual((await add("2026-04")).warnings, []);
  assert.deepEqual((await add("2026-05")).warnings, []);
  const own = [...remote.files.values()].filter(f => f.appProperties?.kassaKind === "snapshot-v1");
  assert.equal(own.length, 5);
  assert.deepEqual(own.map(f => f.trashed), [true, true, true, false, false]);
  assert.equal(unrelated.trashed, false);
  const newcomer = device(remote);
  assert.deepEqual((await newcomer.sync()).warnings, []);
  assert.deepEqual(newcomer.journals.get("default"), collectEvents(records));
  const retained = own.at(-2);
  retained.text = '{"external":true}';
  retained.sha256Checksum = hash(retained.text);
  assert.equal((await add("2026-06")).warnings.length, 1);
  assert.equal(retained.trashed, false);
});

test("large snapshots use a Google upload session and reject a redirected session URL before transmitting data", async () => {
  const remote = drive();
  let sessionOrigin = "https://unrelated.invalid", uploaded = 0, metadata;
  const pc = device(remote, (url, options) => {
    if (url.searchParams.get("uploadType") === "resumable") {
      metadata = JSON.parse(options.body);
      return new Response(null, { headers: { Location: sessionOrigin + "/upload/drive/v3/files?upload_id=example" } });
    }
    if (options.method === "PUT") {
      assert.equal(url.origin, "https://www.googleapis.com");
      assert.equal(url.searchParams.get("upload_id"), "example");
      assert.ok(options.body.length > 5_000_000);
      const { id, sha256Checksum } = remote.save(metadata, new TextDecoder().decode(options.body));
      uploaded++;
      return reply({ id, sha256Checksum });
    }
    return remote.fetcher(url, options);
  });
  const empty = ledger([]), rows = [month("2026-03")];
  const value = { month: "2026-03", amount: 1000, note: "Я".repeat(560) };
  for (let i = 0; i < 4100; i++) rows.push(change(empty, "expense", "entry-" + i, value));
  pc.journals.set("default", rows);
  assert.match((await pc.sync()).warnings.join(), /адрес загрузки/);
  assert.equal(uploaded, 0);
  sessionOrigin = "https://www.googleapis.com";
  assert.deepEqual((await pc.sync()).warnings, []);
  assert.equal(uploaded, 1);
});
