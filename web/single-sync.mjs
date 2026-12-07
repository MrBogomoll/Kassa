import { backupText, MAX_BACKUP_BYTES, readListBackup } from "./model.mjs";

export function createSingleFileSync({ hostCall, catalog, connectDatabase }) {
  const checkpoints = new Map();

  async function reconcile(entry, db, changedIds) {
    const listId = entry.id;
    for (let attempt = 0; attempt < 3; attempt++) {
      const previous = checkpoints.get(listId);
      const revision = entry.listLifecycle || 0;
      const count = await db.count();
      const ifHash = previous?.count === count && previous.revision === revision ? previous.hash : "";
      const remote = await hostCall("readSync", { listId, ifHash });
      if (remote.unchanged && ifHash && remote.hash === ifHash) return;

      const source = readListBackup(remote.text);
      if (source.list.id !== listId) throw new Error("Выбран файл списка «" + source.list.name + "». Нужна копия списка «" + entry.name + "».");
      const remoteRevision = source.listLifecycle || 0;
      const merged = await db.append(source.events);
      if (merged.length !== count) changedIds.add(listId);
      entry = await catalog.mergeLifecycle(source.list, remoteRevision);
      const mergedRevision = entry.listLifecycle || 0;
      if (mergedRevision !== revision) changedIds.add(listId);
      if (entry.hidden) return;

      let hash = remote.hash;
      if (merged.length > source.events.length || mergedRevision > remoteRevision) {
        const text = backupText(merged, entry, mergedRevision);
        if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Файл синхронизации превышает 16 МБ.");
        const saved = await hostCall("writeSync", { listId, text, hash });
        if (saved.changed) {
          checkpoints.delete(listId);
          continue;
        }
        hash = saved.hash;
      }
      checkpoints.set(listId, { count: merged.length, revision: mergedRevision, hash });
      return;
    }
    throw new Error("Файл меняется на другом устройстве. Повтори сверку.");
  }

  async function run(activeId = null) {
    const changedIds = new Set(), warnings = [];
    for (const entry of await catalog.syncEntries()) {
      if (entry.hidden || (entry.id !== activeId && !entry.listLifecycle)) continue;
      let db;
      try {
        if (!await hostCall("syncInfo", { listId: entry.id })) {
          checkpoints.delete(entry.id);
          continue;
        }
        db = await connectDatabase(entry.id);
        await reconcile(entry, db, changedIds);
      } catch (error) {
        checkpoints.delete(entry.id);
        warnings.push(entry.name + " — " + error.message);
      } finally {
        db?.close();
      }
    }
    return { changedIds: [...changedIds], warnings };
  }
  return { run, invalidate: id => checkpoints.delete(id) };
}
