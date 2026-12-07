import { uid } from "./model.mjs";

const autoCloudPrefix = "kassa.cloud-sync.";
export const AUTO_SYNC_DELAY_MS = 5000;

export function createAutoCloudSync({ provider, canSync, sync, storage,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  locks = globalThis.navigator?.locks, events = globalThis.window }) {
  const fallback = new Map(), retries = new Map();
  let timer = null, running = null, disposed = false;

  function read(key) {
    if (fallback.has(key)) return fallback.get(key);
    try { return (storage ?? globalThis.localStorage).getItem(key); }
    catch { return null; }
  }

  function write(key, value) {
    try {
      (storage ?? globalThis.localStorage).setItem(key, value);
      fallback.delete(key);
    } catch { fallback.set(key, value); }
  }

  // Keep the acknowledgement separate. An upload finishing in a different
  // window must never clear a newer edit, even if both happened in the same ms.
  function pending(id) {
    const key = autoCloudPrefix + id;
    const mark = read(key);
    return mark && mark !== read(key + ".sent") ? mark : null;
  }

  function dueAt(mark) {
    const due = Number(mark.split("/")[0]) || 0;
    return due > now() + AUTO_SYNC_DELAY_MS ? now() : due;
  }

  function resume(retryNow = false) {
    clearTimer(timer);
    timer = null;
    const id = provider();
    if (!id || disposed) return;
    if (retryNow === true) retries.delete(id);
    if (running || !canSync(id)) return;
    const mark = pending(id);
    if (!mark) return;
    const retry = retries.get(id);
    const due = Math.max(dueAt(mark), retry?.mark === mark ? retry.at : 0);
    timer = setTimer(() => {
      timer = null;
      void start(id, false);
    }, Math.max(0, due - now()));
  }

  function start(id, manual) {
    if (disposed || !id) return Promise.resolve(false);
    if (running) return running;
    clearTimer(timer);
    timer = null;

    async function transfer() {
      const mark = pending(id);
      if (disposed || provider() !== id) return false;
      // The timer or cross-window lock could have waited through another edit.
      if (!manual && (!mark || !canSync(id) || dueAt(mark) > now())) return false;
      let success = false;
      try {
        success = await sync(id) === true;
        return success;
      } finally {
        if (mark && pending(id) === mark) {
          if (success) {
            write(autoCloudPrefix + id + ".sent", mark);
            retries.delete(id);
          } else {
            const previous = retries.get(id);
            const delay = previous?.mark === mark ? Math.min(previous.delay * 2, 300000) : 30000;
            retries.set(id, { mark, delay, at: now() + delay });
          }
        }
      }
    }

    running = Promise.resolve().then(async () => {
      if (!locks) return transfer();
      let acquired = false;
      try {
        return await locks.request(autoCloudPrefix + id, () => {
          acquired = true;
          return transfer();
        });
      } catch (error) {
        if (acquired) throw error;
        // Some embedded browsers expose the API but deny it for local pages.
        locks = null;
        return transfer();
      }
    }).catch(() => false).finally(() => {
      running = null;
      resume();
    });
    return running;
  }

  function changed(id) {
    if (!id || disposed) return;
    write(autoCloudPrefix + id, (now() + AUTO_SYNC_DELAY_MS) + "/" + uid("edit"));
    retries.delete(id);
    resume();
  }

  function forget(id) {
    write(autoCloudPrefix + id, "");
    retries.delete(id);
    resume();
  }

  function storageChanged(event) {
    if (event.key === null || event.key.startsWith(autoCloudPrefix)) resume();
  }
  events?.addEventListener("storage", storageChanged);
  function dispose() {
    disposed = true;
    clearTimer(timer);
    events?.removeEventListener("storage", storageChanged);
  }
  return { changed, resume, syncNow: id => start(id, true), forget, dispose };
}
