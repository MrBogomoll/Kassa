import { getWriter, digest, boundedText } from "./cloud-transfer.mjs";
import { createFolderSync } from "./folder-sync.mjs";
import { MAX_BACKUP_BYTES, uid } from "./model.mjs";

const yandexResources = "https://cloud-api.yandex.net/v1/disk/resources";
const yandexSnapshot = /^Kassa-(default|list-[a-f0-9]{32})-([a-f0-9]{32})-(first|[a-f0-9]{64})-([a-f0-9]{64})\.json$/;
const yandexItemFields = "name,type,size,sha256,md5";
const yandexListFields = "resource_id,_embedded.offset,_embedded.total," +
  yandexItemFields.split(",").map(field => "_embedded.items." + field).join(",");

function yandexError(status) {
  const reasons = {
    401: "Войди в Яндекс ещё раз в разделе «Данные».",
    403: "Яндекс не разрешил доступ к папке «Кассы». Проверь разрешение приложения и свободное место на Диске.",
    423: "Яндекс Диск временно приостановил загрузку файлов. Повтори сверку позже.",
    429: "Слишком много запросов к Яндекс Диску. Повтори сверку позже.",
    507: "На Яндекс Диске закончилось место."
  };
  const error = new Error(reasons[status] || "Яндекс Диск вернул ошибку " + status + ". Повтори синхронизацию.");
  error.status = status;
  return error;
}

function yandexTransferTarget(link, method) {
  let url;
  try { url = new URL(link?.href); } catch { throw new Error("Яндекс Диск не вернул адрес передачи файла."); }
  const upload = method === "PUT";
  const host = upload ? /^uploader[a-z0-9-]*\.(disk|dst)\.yandex\.net$/ :
    /^downloader[a-z0-9-]*\.(disk|dst)\.yandex\.(ru|net|com)$/;
  if (link.method !== method || link.templated || url.protocol !== "https:" || url.port ||
      url.username || url.password || !host.test(url.hostname) ||
      !url.pathname.startsWith(upload ? "/upload-target/" : "/disk/")) {
    throw new Error("Яндекс Диск вернул неподходящий адрес передачи файла.");
  }
  return url;
}

function yandexConnection(hostCall, fetcher) {
  let token;
  async function send(url, { method = "GET", body, authenticated = true, media = false } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (authenticated && (!token || attempt)) {
        const auth = await hostCall("yandexAccess", { refresh: Boolean(attempt) });
        if (!auth?.accessToken) throw yandexError(401);
        token = auth.accessToken;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), media ? 12 * 60_000 : 45_000);
      try {
        const response = await fetcher(url, { method, body, signal: controller.signal,
          headers: authenticated ? { Authorization: "OAuth " + token } : {},
          credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
          // The downloader can redirect to Yandex storage. Fetch removes the
          // Authorization header on a cross-origin redirect; the app CSP limits the destination.
          redirect: media && method === "GET" ? "follow" : "error" });
        if (response.status === 401 && authenticated && !attempt && !media) {
          await response.body?.cancel();
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw yandexError(response.status);
        }
        if (method === "PUT" || method === "DELETE") {
          await response.body?.cancel();
          return response.status;
        }
        const text = await boundedText(response, media ? MAX_BACKUP_BYTES : 2 * 1024 * 1024);
        return media ? text : JSON.parse(text);
      } catch (error) {
        if (controller.signal.aborted || error instanceof TypeError) {
          throw new Error("Не удалось связаться с Яндекс Диском. Проверь интернет и повтори синхронизацию.");
        }
        throw error;
      } finally { clearTimeout(timer); }
    }
  }
  function request(route, params, options) {
    const url = new URL(yandexResources + route);
    url.search = new URLSearchParams(params);
    return send(url, options);
  }
  return { request, send };
}

async function listYandexSnapshots(request) {
  const files = new Map();
  const names = new Set();
  let offset = 0, total, root;
  do {
    const page = await request("", { path: "app:/", fields: yandexListFields, sort: "name", limit: 100, offset });
    const data = page._embedded;
    if (!data || !Array.isArray(data.items) || data.offset !== offset ||
        !Number.isSafeInteger(data.total) || data.total < offset + data.items.length ||
        (total !== undefined && total !== data.total) || (!data.items.length && offset < data.total) ||
        (root && page.resource_id !== root)) {
      throw new Error("Содержимое папки на Яндекс Диске изменилось. Повтори сверку.");
    }
    total = data.total;
    if (total > 20_000) throw new Error("В папке «Кассы» на Яндекс Диске слишком много файлов.");
    root = page.resource_id;
    for (const item of data.items) {
      if (typeof item.name !== "string" || names.has(item.name)) throw new Error("Яндекс Диск вернул неполный перечень файлов.");
      names.add(item.name);
      const fields = yandexSnapshot.exec(item.name);
      if (item.type === "file" && fields) {
        const [, listId, writer, parent, hash] = fields;
        files.set(item.name, { ...item, listId, writer, parent, hash });
      }
    }
    offset += data.items.length;
  } while (offset < total);
  return { files, root };
}

function yandexFamily(file) {
  return file.listId + "/" + file.writer + "/";
}

function yandexHeads(files) {
  const parents = new Set();
  for (const file of files.values()) {
    if (file.hash === file.sha256 && file.hash !== file.parent) parents.add(yandexFamily(file) + file.parent);
  }
  return [...files.values()].filter(file => file.hash !== file.sha256 || !parents.has(yandexFamily(file) + file.hash));
}

async function yandexFolder(connection, catalogPage, writer) {
  const { request, send } = connection;
  const { files } = catalogPage;
  const heads = yandexHeads(files);
  const names = new Set(), own = new Map(), entries = [];
  for (const head of heads.sort((a, b) => a.name.localeCompare(b.name))) {
    let owner = head.writer;
    if (names.has(head.listId + "/" + owner)) owner = (await digest(head.name)).slice(0, 32);
    names.add(head.listId + "/" + owner);
    if (writer === owner) own.set(head.listId, head);
    entries.push({ ref: head.name, name: "Kassa-" + head.listId + "-" + owner + ".json" });
  }
  async function read({ ref, ifHash }) {
    const file = files.get(ref);
    if (!file || file.size > MAX_BACKUP_BYTES) throw new Error("Не удалось прочитать копию списка допустимого размера.");
    if (file.sha256 && file.sha256 !== file.hash) throw new Error("Содержимое копии на Яндекс Диске изменилось вне «Кассы».");
    if (ifHash && file.sha256 === ifHash) return { hash: ifHash, unchanged: true };
    const link = await request("/download", { path: "app:/" + ref });
    const target = yandexTransferTarget(link, "GET");
    let text;
    try { text = await send(target, { authenticated: false, media: true }); }
    catch (error) {
      if (error.status !== 401 && error.status !== 403) throw error;
      // Some signed links are sufficient on their own. Disk also documents
      // private downloads that require the same OAuth grant on its downloader.
      text = await send(target, { media: true });
    }
    if (await digest(text) !== file.hash) throw new Error("Яндекс Диск вернул неполную или изменённую копию списка.");
    return { text, hash: file.hash };
  }
  async function write({ listId, text, expectedHash }) {
    const previous = own.get(listId);
    if ((previous?.hash ?? null) !== expectedHash) return { changed: true };
    const hash = await digest(text);
    if (hash === previous?.hash) return { hash };
    const name = "Kassa-" + listId + "-" + writer + "-" + (expectedHash || "first") + "-" + hash + ".json";
    const path = "app:/" + name;
    try {
      const link = await request("/upload", { path, overwrite: false });
      await send(yandexTransferTarget(link, "PUT"), { method: "PUT", media: true, authenticated: false,
        body: new TextEncoder().encode(text) });
    } catch (error) {
      // After an interrupted upload or concurrent identical writes, the
      // immutable path can already exist. Require the same checksum below.
      if (error.status !== 409) throw error;
    }
    // The storage server can return 202 before the resource is visible to
    // the REST API. Verify the published checksum before removing any old copy.
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 150 * 2 ** (attempt - 1)));
      let saved;
      try { saved = await request("", { path, fields: yandexItemFields }); }
      catch (error) { if (error.status === 404) continue; throw error; }
      if (saved.name !== name || saved.type !== "file" || (saved.sha256 && saved.sha256 !== hash)) break;
      if (!saved.sha256) continue;
      files.set(name, { ...saved, listId, writer, parent: expectedHash || "first", hash });
      return { hash };
    }
    throw new Error("Яндекс Диск ещё не подтвердил сохранение списка. Повтори сверку.");
  }
  async function prune() {
    // Retain each head and its immediate predecessor. Only clean up older
    // snapshots made by this installation, and ask Disk to verify their MD5.
    const keep = new Set(), children = new Map(), carrier = new Map();
    const owned = [...files.values()].filter(file => file.writer === writer && file.hash === file.sha256);
    const byHash = new Map(owned.map(file => [yandexFamily(file) + file.hash, file]));
    for (const file of owned) {
      const parent = byHash.get(yandexFamily(file) + file.parent);
      if (parent && parent !== file) {
        if (!children.has(parent.name)) children.set(parent.name, []);
        children.get(parent.name).push(file);
      }
    }
    for (const head of owned.filter(file => !children.has(file.name))) {
      keep.add(head.name);
      const parent = byHash.get(yandexFamily(head) + head.parent);
      if (parent) keep.add(parent.name);
      let cursor = head;
      while (cursor && !carrier.has(cursor.name)) {
        carrier.set(cursor.name, head);
        cursor = byHash.get(yandexFamily(cursor) + cursor.parent);
      }
    }
    const verified = new Set();
    const queue = owned.filter(file => !byHash.has(yandexFamily(file) + file.parent));
    for (let i = 0; i < queue.length; i++) {
      const file = queue[i], head = carrier.get(file.name);
      if (!head) continue;
      if (!keep.has(file.name)) {
        if (!/^[a-f0-9]{32}$/.test(file.md5)) continue;
        if (!verified.has(head.name)) {
          const live = await request("", { path: "app:/" + head.name, fields: yandexItemFields });
          if (live.type !== "file" || live.name !== head.name || live.sha256 !== head.hash) continue;
          verified.add(head.name);
        }
        try {
          await request("", { path: "app:/" + file.name, md5: file.md5, permanently: false }, { method: "DELETE" });
        } catch (error) {
          if (error.status !== 404) throw error;
        }
      }
      queue.push(...(children.get(file.name) || []));
    }
  }
  return { folderRead: read, folderWrite: write, folderScan: () => ({ files: entries }), prune };
}

export function createYandexDiskSync({ hostCall, catalog, connectDatabase, fetcher = fetch, storage = localStorage }) {
  let active, transport;
  const engine = createFolderSync({ hostCall: (action, args) => transport[action](args), catalog, connectDatabase });
  async function synchronize() {
    const writer = getWriter(storage, "kassa.yandex-disk.writer");
    const connection = yandexConnection(hostCall, fetcher);
    const page = await listYandexSnapshots(connection.request);
    transport = await yandexFolder(connection, page, writer);
    try {
      // resource_id distinguishes accounts across sign-in changes; if a server
      // doesn't advertise it, skip the cross-run cache for this sync.
      const result = await engine.run({ key: page.root || uid("folder"), writer });
      if (!result.warnings.length) {
        try { await transport.prune(); }
        catch { result.warnings.push("Списки сверены. Очистка старых копий на Яндекс Диске продолжится при следующей сверке."); }
      }
      return result;
    } finally { transport = null; }
  }
  return { run() {
    if (!active) active = synchronize().finally(() => { active = null; });
    return active;
  } };
}
