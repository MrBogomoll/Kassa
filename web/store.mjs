import { checkListId, collectEvents, DEFAULT_LIST, listIdentity, MAX_LIST_NAME, normalizeListName, uid } from "./model.mjs";
import { actionAvailability, appendLedgerAction, newActionHistory, replayLedgerAction } from "./undo.mjs";
import { listRevision, removedListState, selectVisibleList, setListState } from "./list-lifecycle.mjs";

function openLocalDatabase(name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(name, version);
    let blocked = false;
    opening.onupgradeneeded = () => blocked ? opening.transaction.abort() : upgrade(opening.result);
    opening.onsuccess = () => blocked ? opening.result.close() : resolve(opening.result);
    opening.onerror = () => reject(new Error("Браузер или устройство не смогли открыть локальную базу."));
    opening.onblocked = () => {
      blocked = true;
      reject(new Error("Закрой другие окна Кассы и открой её снова."));
    };
  });
}

export async function connectCatalog() {
  const db = await openLocalDatabase("kassa-list-catalog", 1, database => {
    database.createObjectStore("catalog").put({ lists: [DEFAULT_LIST], selected: DEFAULT_LIST.id }, "device");
  });
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("kassa-list-catalog-change") : null;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    channel?.close();
    db.close();
  }
  db.onversionchange = close;

  function access(writable, operation) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("catalog", writable ? "readwrite" : "readonly");
      const store = tx.objectStore("catalog");
      const request = store.get("device");
      let result, failure, listsChanged = false;
      request.onsuccess = () => {
        try {
          const catalog = request.result;
          const previousLists = writable && JSON.stringify(catalog.lists), previousSelection = catalog.selected;
          result = operation(catalog);
          if (writable) {
            selectVisibleList(catalog);
            listsChanged = JSON.stringify(catalog.lists) !== previousLists;
            if (listsChanged || catalog.selected !== previousSelection) store.put(catalog, "device");
          }
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => {
        if (listsChanged && !closed) channel?.postMessage("change");
        resolve(result);
      };
      tx.onabort = () => reject(failure || tx.error || new Error("Не удалось сохранить каталог списков."));
    });
  }

  const hasName = (lists, name) => lists.some(list => list.name.toLocaleLowerCase("ru") === name.toLocaleLowerCase("ru"));
  function find(catalog, id) {
    const list = catalog.lists.find(item => item.id === id);
    if (!list) throw new Error("Список не найден на этом устройстве.");
    return list;
  }
  function visible(entry) {
    if (removedListState(entry)) throw new Error("Сначала верни список через управление списками.");
    return entry;
  }
  function ensureEntry(lists, value) {
    const list = listIdentity(value);
    const existing = lists.find(item => item.id === list.id);
    if (existing) return existing;
    const originalName = list.name;
    for (let index = 2; hasName(lists, list.name); index++) {
      const suffix = " (" + index + ")";
      const base = originalName.slice(0, MAX_LIST_NAME - suffix.length).replace(/[\uD800-\uDBFF]$/, "");
      list.name = base.trimEnd() + suffix;
    }
    lists.push(list);
    return list;
  }
  function updateState(id, action) {
    return access(true, catalog => {
      const entry = find(catalog, checkListId(id));
      setListState(entry, action);
      return entry;
    });
  }
  return {
    all: () => access(false, catalog => catalog.lists.filter(entry => !removedListState(entry))),
    selected: () => access(false, catalog => catalog.selected ? visible(find(catalog, catalog.selected)) : null),
    removed: () => access(false, catalog => catalog.lists.filter(removedListState)
      .map(entry => ({ ...listIdentity(entry), state: removedListState(entry) }))),
    syncEntries: () => access(false, catalog => catalog.lists),
    hide: id => updateState(id, "hide"),
    trash: id => updateState(id, "trash"),
    restore: id => updateState(id, "restore"),
    mergeLifecycle: (value, revision) => access(true, ({ lists }) => {
      const entry = ensureEntry(lists, value);
      if (listRevision(revision) > (entry.listLifecycle || 0)) entry.listLifecycle = revision;
      return entry;
    }),
    select: id => access(true, catalog => {
      const list = visible(find(catalog, checkListId(id)));
      catalog.selected = list.id;
      return list;
    }),
    create: value => access(true, ({ lists }) => {
      const name = normalizeListName(value);
      if (hasName(lists, name)) throw new Error("Список с таким названием уже есть.");
      const id = uid("list");
      if (lists.some(item => item.id === id)) throw new Error("Не удалось создать список. Попробуй ещё раз.");
      const list = { id, name };
      lists.push(list);
      return list;
    }),
    ensure: value => access(true, ({ lists }) => visible(ensureEntry(lists, value))),
    onChange: listener => channel?.addEventListener("message", listener),
    close
  };
}

export async function connectDatabase(id = DEFAULT_LIST.id) {
  const key = checkListId(id);
  const name = key === DEFAULT_LIST.id ? "kassa-ledger" : "kassa-ledger-" + key;
  const db = await openLocalDatabase(name, 2, database => {
    if (!database.objectStoreNames.contains("events")) database.createObjectStore("events", { keyPath: "id" });
    database.createObjectStore("localHistory");
  });
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(name + "-change") : null;
  let closed = false;
  let availability = actionAvailability([], newActionHistory());
  let committed = null;
  function transaction(additions = [], label = "", mode = "edit", direction = "") {
    return new Promise((resolve, reject) => {
      const writable = Boolean(direction || additions.length);
      const tx = db.transaction(["events", "localHistory"], writable ? "readwrite" : "readonly");
      const store = tx.objectStore("events");
      const local = tx.objectStore("localHistory");
      let next, failure, added = false;
      function process(base) {
        try {
          // Incoming sync rows may reuse an ID with different content. Only skip
          // full normalization if every incoming row exactly matches a stored one.
          const known = !direction && (!additions.length || (!label && additions.length <= base.records.length &&
            additions.every(row => {
              const old = base.byId.get(row?.id);
              return old && (old === row || JSON.stringify(old) === JSON.stringify(row));
            })));
          if (known) { next = base; return; }
          const result = direction ? replayLedgerAction(base.records, base.history, direction) :
            appendLedgerAction(base.records, additions, base.history, label, mode);
          if (result.records.length === base.records.length && result.history === base.history) { next = base; return; }
          const byId = new Map(result.records.map(row => [row.id, row]));
          for (const row of result.records) if (!base.byId.has(row.id)) store.add(row);
          added = result.records.length > base.records.length;
          if (result.history !== base.history) local.put(result.history, "actions");
          next = { ...result, byId, availability: actionAvailability(result.records, result.history) };
        } catch (error) {
          failure = error;
          tx.abort();
        }
      }
      function readSnapshot() {
        const request = store.getAll();
        const localRequest = local.get("actions");
        function loaded() {
          if (next || failure || request.readyState !== "done" || localRequest.readyState !== "done") return;
          try {
            const records = collectEvents(request.result);
            const history = localRequest.result || newActionHistory();
            process({ records, history, byId: new Map(records.map(row => [row.id, row])),
              availability: actionAvailability(records, history) });
          } catch (error) { failure = error; tx.abort(); }
        }
        request.onsuccess = loaded;
        localRequest.onsuccess = loaded;
      }
      if (committed) {
        // Events are append-only and every history change adds events in the
        // same transaction. The count inside this transaction sees other tabs'
        // commits even if their BroadcastChannel notification hasn't arrived.
        const count = store.count();
        count.onsuccess = () => count.result === committed.records.length ? process(committed) : readSnapshot();
      } else {
        readSnapshot();
      }
      tx.oncomplete = () => {
        committed = next;
        availability = next.availability;
        if (added && !closed) channel?.postMessage("change");
        resolve(next.records);
      };
      tx.onabort = () => reject(failure || new Error("Запись не сохранилась. Проверь свободное место и доступ к хранилищу."));
      tx.onerror = () => reject(failure || tx.error || new Error("Ошибка локальной базы."));
    });
  }
  function close() {
    if (closed) return;
    closed = true;
    channel?.close();
    db.close();
  }
  db.onversionchange = close;
  return {
    read: () => transaction(),
    count: () => new Promise((resolve, reject) => {
      const tx = db.transaction("events", "readonly");
      const request = tx.objectStore("events").count();
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error("Не удалось прочитать список."));
    }),
    append: (rows, label, mode) => transaction(rows, label, mode),
    undo: () => transaction([], "", "", "undo"),
    redo: () => transaction([], "", "", "redo"),
    get history() { return availability; },
    onChange: listener => channel?.addEventListener("message", listener),
    close
  };
}

const pendingNative = new Map();
const android = globalThis.AndroidKassa;
const webview2 = globalThis.chrome?.webview;
export const hasHost = Boolean(android || webview2);
export const hasWindowsHost = Boolean(webview2 && !android);

function receiveNative(message) {
  const reply = typeof message === "string" ? JSON.parse(message) : message;
  if (reply?.type === "updateProgress") {
    globalThis.dispatchEvent(new CustomEvent("kassa-update-progress", { detail: reply.percent }));
    return;
  }
  const waiting = pendingNative.get(reply?.id);
  if (!waiting) return;
  pendingNative.delete(reply.id);
  clearTimeout(waiting.timer);
  if (reply.ok) waiting.resolve(reply.data);
  else waiting.reject(new Error(reply.error || "Действие не выполнено."));
}

globalThis.kassaNativeReceive = receiveNative;
webview2?.addEventListener("message", event => receiveNative(event.data));

export function hostCall(action, data = {}) {
  if (!hasHost) return Promise.reject(new Error("В этой версии доступен перенос копии файла вручную."));
  const id = uid("request");
  const timeout = action === "installStableUpdate" ? 30 * 60_000 : action === "googleSignIn" ? 5 * 60_000 : 180_000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingNative.delete(id);
      reject(new Error("Действие заняло слишком много времени."));
    }, timeout);
    pendingNative.set(id, { resolve, reject, timer });
    const request = { id, action, ...data };
    try {
      if (android) android.post(JSON.stringify(request));
      else webview2.postMessage(request);
    } catch (error) {
      pendingNative.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

export async function saveDownload(filename, text, mime = "application/json") {
  if (hasHost) return hostCall("export", { filename, text });
  return downloadBlob(filename, new Blob([text], { type: mime }));
}

export async function saveWorkbook(filename, bytes) {
  if (bytes.length > 16 * 1024 * 1024) throw new Error("Размер книги Excel превышает 16 МБ.");
  if (!hasHost) return downloadBlob(filename, new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  }));
  // Encode whole triples so padding appears only at the end of the last chunk.
  const chunks = [];
  const size = 3 * 8192;
  for (let i = 0; i < bytes.length; i += size)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))));
  return hostCall("exportXlsx", { filename, base64: chunks.join("") });
}
