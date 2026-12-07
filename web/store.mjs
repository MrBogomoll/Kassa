import { collectEvents, uid } from "./model.mjs";
import { actionAvailability, appendLedgerAction, newActionHistory, replayLedgerAction } from "./undo.mjs";

export async function connectDatabase() {
  const opening = indexedDB.open("kassa-ledger", 2);
  const db = await new Promise((resolve, reject) => {
    opening.onupgradeneeded = () => {
      if (!opening.result.objectStoreNames.contains("events")) opening.result.createObjectStore("events", { keyPath: "id" });
      opening.result.createObjectStore("localHistory");
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(new Error("Браузер или устройство не смогли открыть локальную базу."));
    opening.onblocked = () => reject(new Error("Закрой другие окна Кассы и открой её снова."));
  });
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("kassa-ledger-change") : null;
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
        if (added) channel?.postMessage("change");
        resolve(next.records);
      };
      tx.onabort = () => reject(failure || new Error("Запись не сохранилась. Проверь свободное место и доступ к хранилищу."));
      tx.onerror = () => reject(failure || tx.error || new Error("Ошибка локальной базы."));
    });
  }
  db.onversionchange = () => db.close();
  return {
    read: () => transaction(),
    append: (rows, label, mode) => transaction(rows, label, mode),
    undo: () => transaction([], "", "", "undo"),
    redo: () => transaction([], "", "", "redo"),
    get history() { return availability; },
    onChange: listener => channel?.addEventListener("message", listener)
  };
}

const pendingNative = new Map();
const android = globalThis.AndroidKassa;
const webview2 = globalThis.chrome?.webview;
export const hasHost = Boolean(android || webview2);
export const hasWindowsHost = Boolean(webview2 && !android);

function receiveNative(message) {
  const reply = typeof message === "string" ? JSON.parse(message) : message;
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
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingNative.delete(id);
      reject(new Error("Действие заняло слишком много времени."));
    }, action === "installStableUpdate" ? 30 * 60_000 : 180_000);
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

export async function saveDownload(filename, text, mime = "application/json") {
  if (hasHost) return hostCall("export", { filename, text });
  const blob = new Blob([text], { type: mime });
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
