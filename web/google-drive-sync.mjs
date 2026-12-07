import { getWriter, digest, boundedText } from "./cloud-transfer.mjs";
import { createFolderSync } from "./folder-sync.mjs";
import { MAX_BACKUP_BYTES, uid } from "./model.mjs";

const driveOrigin = "https://www.googleapis.com";
const driveFiles = "/drive/v3/files";
const folderMime = "application/vnd.google-apps.folder";
const folderProperties = { kassaKind: "lists-v1" };
const fileFields = "id,name,mimeType,size,parents,ownedByMe,trashed,sha256Checksum,appProperties";
const isDriveId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const deviceId = /^[a-f0-9]{32}$/;
const listIdPattern = /^(default|list-[a-f0-9]{32})$/;
const sha256 = /^[a-f0-9]{64}$/;
const jsonHeaders = { "Content-Type": "application/json" };

function driveError(status, body) {
  if (status === 401) return new Error("Google не подтвердил вход. Подключи аккаунт ещё раз.");
  if (status === 403 && /accessNotConfigured|SERVICE_DISABLED/.test(body)) return new Error("В проекте Google Cloud нужно включить Google Drive API.");
  if (status === 403 && /storageQuotaExceeded/.test(body)) return new Error("На Google Диске закончилось место.");
  if (status === 429 || status >= 500 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(body))) {
    return new Error("Google Диск временно недоступен. Повтори синхронизацию позже.");
  }
  if (status === 403) return new Error("Google не разрешил доступ к файлам «Кассы». Проверь подключённый аккаунт и разрешение на Диск.");
  return new Error("Google Диск вернул ошибку " + status + ". Повтори синхронизацию.");
}

function createDriveRequests(hostCall, fetcher) {
  let token;
  async function request(path, params, options = {}, format = "json") {
    const url = new URL(path, driveOrigin);
    if (params) url.search = new URLSearchParams(params);
    if (url.origin !== driveOrigin || url.username || url.password ||
        !(url.pathname.startsWith(driveFiles) || url.pathname.startsWith("/upload" + driveFiles))) {
      throw new Error("Google Диск вернул неподходящий адрес загрузки.");
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!token || attempt) {
        const result = await hostCall("googleAccess", { refresh: !!attempt });
        if (!result?.accessToken) throw new Error("Войди в Google в разделе «Данные».");
        token = result.accessToken;
      }
      const controller = new AbortController();
      const transfer = format === "media" || options.method === "PUT" || options.body?.length > 500_000;
      const timer = setTimeout(() => controller.abort(), transfer ? 12 * 60_000 : 45_000);
      try {
        const response = await fetcher(url, { ...options, headers: { ...options.headers, Authorization: "Bearer " + token },
          credentials: "omit", redirect: "error", cache: "no-store", signal: controller.signal });
        if (response.status === 401 && !attempt) { await response.body?.cancel(); continue; }
        if (!response.ok) throw driveError(response.status, await boundedText(response, 64 * 1024));
        if (format === "location") {
          const location = response.headers.get("Location");
          if (!location) throw new Error("Google Диск не открыл сеанс загрузки. Повтори синхронизацию.");
          return location;
        }
        const body = await boundedText(response, format === "media" ? MAX_BACKUP_BYTES : 2 * 1024 * 1024);
        return format === "media" ? body : JSON.parse(body);
      } catch (error) {
        if (controller.signal.aborted || error instanceof TypeError) {
          throw new Error("Не удалось связаться с Google Диском. Проверь интернет и повтори синхронизацию.");
        }
        throw error;
      } finally { clearTimeout(timer); }
    }
  }
  return request;
}

async function listFiles(request, query, fields, limit) {
  const items = [], seenTokens = new Set();
  let pageToken;
  do {
    const page = await request(driveFiles, { q: "trashed = false and " + query,
      spaces: "drive", pageSize: "100", fields: "nextPageToken,incompleteSearch,files(" + fields + ")",
      ...(pageToken ? { pageToken } : {}) });
    if (page.incompleteSearch || !Array.isArray(page.files) || page.files.some(f => !isDriveId(f?.id))) {
      throw new Error("Google Диск вернул неполный список файлов. Повтори синхронизацию.");
    }
    items.push(...page.files);
    if (items.length > limit) throw new Error("Слишком много файлов в папке синхронизации на Google Диске.");
    pageToken = page.nextPageToken;
    if (pageToken && (seenTokens.has(pageToken) || seenTokens.size > 1000)) throw new Error("Google Диск не завершил поиск файлов.");
    seenTokens.add(pageToken);
  } while (pageToken);
  return items;
}

async function findFolders(request) {
  const query = "'me' in owners and mimeType = '" + folderMime +
    "' and appProperties has { key='kassaKind' and value='lists-v1' }";
  const folders = await listFiles(request, query, "id", 32);
  if (!folders.length) {
    const created = await request(driveFiles, { fields: "id" }, { method: "POST", headers: jsonHeaders,
      body: JSON.stringify({ name: "Касса", mimeType: folderMime, appProperties: folderProperties }) });
    if (!isDriveId(created?.id)) throw new Error("Google Диск не подтвердил создание папки.");
    folders.push(created);
  }
  // If both devices created a folder at the same time, scan both on every
  // later sync and send new snapshots to the same deterministically chosen one.
  return [...new Set(folders.map(file => file.id))].sort();
}

function appSnapshot(file) {
  const p = file.appProperties;
  return p?.kassaKind === "snapshot-v1" && listIdPattern.test(p.kassaList || "") &&
    deviceId.test(p.kassaWriter || "") && sha256.test(p.kassaDigest || "");
}

function replicaName(listId, writer) {
  return "Kassa-" + listId + "-" + writer + ".json";
}

function snapshotPredecessor(child, files) {
  if (!appSnapshot(child)) return null;
  const p = child.appProperties;
  const old = files.get(p.kassaPrevious);
  return old && old.id !== child.id && appSnapshot(old) && p.kassaDigest === child.sha256Checksum &&
    p.kassaPreviousHash === old.sha256Checksum && p.kassaList === old.appProperties.kassaList &&
    p.kassaWriter === old.appProperties.kassaWriter ? old : null;
}

function createDriveFolder(request, folders, writer) {
  let files = new Map(), ownHeads = new Map();
  async function scan() {
    files = new Map();
    ownHeads = new Map();
    for (const folder of folders) {
      const query = "'" + folder + "' in parents and mimeType != '" + folderMime + "'";
      const children = await listFiles(request, query, fileFields, 20_000 - files.size);
      for (const child of children) {
        if (appSnapshot(child) || /\.json$/i.test(child.name)) files.set(child.id, child);
      }
    }
    // Snapshots are immutable. Only hide a predecessor while both server
    // checksums still match the content this client actually published.
    const replaced = new Set();
    for (const child of files.values()) {
      const old = snapshotPredecessor(child, files);
      if (old) replaced.add(old.id);
    }
    const heads = [], names = new Set();
    for (const file of [...files.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      if (replaced.has(file.id)) continue;
      let name = file.name;
      if (appSnapshot(file)) {
        const p = file.appProperties;
        name = replicaName(p.kassaList, p.kassaWriter);
        if (names.has(name)) {
          // Concurrent writes using the same installation ID are independent
          // heads. Give the folder engine a different replica name to merge.
          name = replicaName(p.kassaList, (await digest(file.id)).slice(0, 32));
        } else if (p.kassaWriter === writer) ownHeads.set(p.kassaList, file);
        names.add(name);
      }
      heads.push({ ref: file.id, name });
    }
    return { files: heads };
  }
  async function read({ ref, ifHash }) {
    const file = files.get(ref);
    if (!file) throw new Error("Файл исчез с Google Диска. Повтори синхронизацию.");
    if (Number(file.size) > MAX_BACKUP_BYTES) throw new Error("Копия списка превышает 16 МБ.");
    if (ifHash && file.sha256Checksum === ifHash) return { hash: ifHash, unchanged: true };
    const text = await request(driveFiles + "/" + ref, { alt: "media" }, {}, "media");
    const hash = await digest(text);
    if (file.sha256Checksum && file.sha256Checksum !== hash) throw new Error("Файл изменился во время загрузки. Повтори синхронизацию.");
    return { text, hash };
  }
  async function write({ listId, text, expectedHash }) {
    const previous = ownHeads.get(listId);
    if (previous?.sha256Checksum && expectedHash !== previous.sha256Checksum) return { changed: true };
    const hash = await digest(text);
    const props = { kassaKind: "snapshot-v1", kassaList: listId, kassaWriter: writer, kassaDigest: hash };
    if (previous && expectedHash) {
      props.kassaPrevious = previous.id;
      props.kassaPreviousHash = expectedHash;
    }
    const name = replicaName(listId, writer);
    const metadata = { name, mimeType: "application/json", parents: [folders[0]], appProperties: props };
    const saved = await uploadSnapshot(request, metadata, text);
    if (!isDriveId(saved?.id) || (saved.sha256Checksum && saved.sha256Checksum !== hash)) {
      throw new Error("Google Диск не подтвердил сохранение списка. Повтори синхронизацию.");
    }
    files.set(saved.id, { ...metadata, ...saved, ownedByMe: true });
    return { hash };
  }
  return { folderRead: read, folderWrite: write, folderScan: scan,
    prune: () => pruneOwnSnapshots(files, folders, writer, request) };
}

async function pruneOwnSnapshots(files, folders, writer, request) {
  const candidates = new Map(), children = new Map(), previous = new Map();
  for (const file of files.values()) {
    if (appSnapshot(file) && file.appProperties.kassaWriter === writer && file.ownedByMe === true &&
        file.sha256Checksum === file.appProperties.kassaDigest && file.parents?.some(id => folders.includes(id))) {
      candidates.set(file.id, file);
    }
  }
  for (const file of candidates.values()) {
    const parent = snapshotPredecessor(file, candidates);
    if (!parent) continue;
    previous.set(file.id, parent.id);
    if (!children.has(parent.id)) children.set(parent.id, []);
    children.get(parent.id).push(file.id);
  }
  const keep = new Set(), carrier = new Map();
  for (const id of candidates.keys()) {
    if (children.has(id)) continue;
    // Keep every live branch head and its most recent recoverable predecessor.
    keep.add(id);
    if (previous.has(id)) keep.add(previous.get(id));
    for (let cursor = id; cursor && !carrier.has(cursor); cursor = previous.get(cursor)) carrier.set(cursor, id);
  }

  async function stillOwnedSnapshot(id) {
    const old = candidates.get(id);
    const live = await request(driveFiles + "/" + id, { fields: fileFields });
    return live?.id === id && live.ownedByMe === true && live.trashed === false && appSnapshot(live) &&
      live.parents?.some(parent => folders.includes(parent)) && live.sha256Checksum === old.sha256Checksum &&
      live.appProperties.kassaDigest === live.sha256Checksum && live.appProperties.kassaList === old.appProperties.kassaList &&
      live.appProperties.kassaWriter === writer && live.appProperties.kassaPrevious === old.appProperties.kassaPrevious &&
      live.appProperties.kassaPreviousHash === old.appProperties.kassaPreviousHash;
  }
  const checkedHeads = new Set();
  const queue = [...candidates.keys()].filter(id => !previous.has(id));
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (!carrier.has(id)) continue;
    if (keep.has(id)) {
      queue.push(...(children.get(id) || []));
      continue;
    }
    const head = carrier.get(id);
    if (!checkedHeads.has(head)) {
      if (!await stillOwnedSnapshot(head)) continue;
      checkedHeads.add(head);
    }
    if (!await stillOwnedSnapshot(id)) continue;
    const updated = await request(driveFiles + "/" + id, { fields: "id,trashed" }, { method: "PATCH",
      headers: jsonHeaders, body: JSON.stringify({ trashed: true }) });
    if (updated?.id !== id || updated.trashed !== true) throw new Error("Google Диск не подтвердил перенос старой копии в корзину.");
    // A failed cleanup leaves an uninterrupted chain. Never remove a middle
    // link while an older copy would reappear as an independent current head.
    queue.push(...(children.get(id) || []));
  }
}

async function uploadSnapshot(request, metadata, text) {
  const bodyBytes = new TextEncoder().encode(text);
  const fields = "id,sha256Checksum";
  if (bodyBytes.length > 5_000_000) {
    const session = await request("/upload" + driveFiles, { uploadType: "resumable", fields }, {
      method: "POST", headers: { ...jsonHeaders, "X-Upload-Content-Type": "application/json",
        "X-Upload-Content-Length": String(bodyBytes.length) }, body: JSON.stringify(metadata)
    }, "location");
    // Inspect the upload capability before sending any data or credentials.
    const target = new URL(session);
    if (target.origin !== driveOrigin || target.pathname !== "/upload" + driveFiles || !target.searchParams.get("upload_id")) {
      throw new Error("Google Диск вернул неподходящий адрес загрузки.");
    }
    return request(target, null, { method: "PUT", headers: jsonHeaders, body: bodyBytes });
  }
  const boundary = uid("kassa");
  const body = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(metadata) +
    "\r\n--" + boundary + "\r\nContent-Type: application/json\r\n\r\n" + text + "\r\n--" + boundary + "--";
  return request("/upload" + driveFiles, { uploadType: "multipart", fields },
    { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body });
}

export function createGoogleDriveSync({ hostCall, catalog, connectDatabase, fetcher = fetch, storage = localStorage }) {
  let active, transport;
  const engine = createFolderSync({ hostCall: (action, args) => transport[action](args), catalog, connectDatabase });
  async function synchronize() {
    const writer = getWriter(storage, "kassa.google-drive.writer");
    const request = createDriveRequests(hostCall, fetcher);
    const folders = await findFolders(request);
    transport = createDriveFolder(request, folders, writer);
    try {
      const result = await engine.run({ key: folders.join(","), writer });
      if (!result.warnings.length) {
        try { await transport.prune(); }
        catch { result.warnings.push("Списки сверены. Уборку предыдущих копий Google Диск продолжит при следующей синхронизации."); }
      }
      return result;
    }
    finally { transport = null; }
  }
  return { run() {
    if (!active) active = synchronize().finally(() => { active = null; });
    return active;
  } };
}
