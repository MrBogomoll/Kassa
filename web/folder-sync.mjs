import { backupText, collectEvents, FORMAT, MAX_BACKUP_BYTES, readListBackup } from "./model.mjs";

const folderReplicaName = /^Kassa-(default|list-[0-9a-f]{32})-([0-9a-f]{32})\.json$/i;

function readFolderBackup(text, name, replica) {
  try {
    const backup = readListBackup(text);
    if (replica && backup.list.id !== replica[1].toLowerCase()) {
      throw new Error("Имя файла и идентификатор списка не совпадают.");
    }
    return backup;
  } catch (error) {
    // Dedicated replicas and recognizable old backups should report damage.
    // Other applications can keep their own JSON in the chosen directory.
    if (replica) throw error;
    let document;
    try { document = JSON.parse(text.replace(/^\uFEFF/, "")); }
    catch {
      if (/^Kassa-/i.test(name) || text.includes('"' + FORMAT + '"')) throw error;
      return null;
    }
    if (document?.format === FORMAT) throw error;
    return null;
  }
}

function folderSignature(files) {
  return JSON.stringify(files.map(file => JSON.stringify([file.name, file.hash])).sort());
}

export function createFolderSync({ hostCall, catalog, connectDatabase }) {
  let folderKey, writerId;
  let index = new Map();
  const checkpoints = new Map();

  async function run(info) {
    if (folderKey !== info.key || writerId !== info.writer) {
      index.clear();
      checkpoints.clear();
      folderKey = info.key;
      writerId = info.writer;
    }
    const changedIds = new Set();
    for (let attempt = 0; ; attempt++) {
      const result = await scan(info, changedIds);
      if (attempt || !result.raced) {
        return { lists: result.lists, warnings: result.warnings, changedIds: [...changedIds] };
      }
    }
  }

  async function scan(info, changedIds) {
    const { key, writer } = info;
    const { files } = await hostCall("folderScan", { key });
    const nextIndex = new Map(), groups = new Map(), blocked = new Set(), warnings = [];
    const local = new Map((await catalog.syncEntries()).map(list => [list.id, list]));
    // Retain at most one backup's worth of freshly downloaded payloads across
    // lists. The persistent cache stores identities and hashes, never journals.
    const fresh = new Map();
    let freshBytes = 0;
    for (const { name, ref } of files) {
      const replica = folderReplicaName.exec(name);
      const previous = index.get(ref);
      let entry = previous?.name === name ? previous : null;
      try {
        const reply = await hostCall("folderRead", { key, ref, ifHash: entry?.hash });
        if (!entry || !reply.unchanged || reply.hash !== entry.hash) {
          const backup = readFolderBackup(reply.text, name, replica);
          entry = { name, ref, hash: reply.hash, list: backup?.list, revision: backup?.listLifecycle || 0 };
          if (backup) {
            const bytes = new TextEncoder().encode(reply.text).length;
            if (freshBytes + bytes <= MAX_BACKUP_BYTES) {
              fresh.set(ref, backup);
              freshBytes += bytes;
            }
          }
        }
        nextIndex.set(ref, entry);
        if (entry.list) {
          const id = entry.list.id;
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push(entry);
        }
      } catch (error) {
        if (replica) blocked.add(replica[1].toLowerCase());
        if (previous?.list) blocked.add(previous.list.id);
        // Keep the last known identity if access stays unavailable next time.
        if (previous) nextIndex.set(ref, previous);
        warnings.push(name + " — " + error.message);
      }
    }
    index = nextIndex;

    let lists = 0, raced = false;
    for (const id of new Set([...groups.keys(), ...local.keys()])) {
      if (blocked.has(id)) { checkpoints.delete(id); continue; }
      const entries = groups.get(id) || [];
      let list = local.get(id) || entries[0].list;
      const remoteRevision = entries.reduce((latest, entry) => Math.max(latest, entry.revision), 0);
      const ownName = "Kassa-" + id + "-" + writer + ".json";
      const own = entries.filter(entry => entry.name.toLowerCase() === ownName.toLowerCase());
      const signature = folderSignature(entries);
      const prior = checkpoints.get(id);
      let db;
      try {
        if (own.length > 1) throw new Error("В папке несколько файлов этой копии устройства.");
        if (remoteRevision > (list.listLifecycle || 0)) {
          list = await catalog.mergeLifecycle(list, remoteRevision);
          changedIds.add(id);
        }
        if (list.hidden) { checkpoints.delete(id); continue; }
        const revision = list.listLifecycle || 0;
        db = await connectDatabase(id);
        let records;
        if (prior && prior.signature === signature && prior.revision === revision && remoteRevision === revision && local.has(id)) {
          const count = db.count ? await db.count() : (await db.read()).length;
          if (count === prior.count) { lists++; continue; }
          // Local records are append-only. Every unchanged remote event has
          // already been validated and committed in the previous round.
          if (count > prior.count) records = await db.read();
        }
        let remoteCount = prior?.count;
        if (!records) {
          let remote = [];
          const seen = new Set();
          for (const entry of entries) {
            if (seen.has(entry.hash)) continue;
            seen.add(entry.hash);
            let backup = fresh.get(entry.ref);
            if (!backup) {
              const reply = await hostCall("folderRead", { key, ref: entry.ref });
              if (reply.hash !== entry.hash) {
                raced = true;
                throw new Error("Файл изменился во время чтения. Повтори сверку.");
              }
              backup = readListBackup(reply.text);
            }
            remote = remote.length ? collectEvents(remote, backup.events) : backup.events;
          }
          remoteCount = remote.length;
          const before = await db.read();
          records = remote.length ? await db.append(remote) : before;
          if (before.length !== records.length || !local.has(id)) changedIds.add(id);
          if (!local.has(id) && !revision) await catalog.ensure(list);
        }
        if (!entries.length || records.length > remoteCount || revision > remoteRevision) {
          const text = backupText(records, list, revision);
          if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Копия списка превышает 16 МБ.");
          const saved = await hostCall("folderWrite", { key, listId: id, text, expectedHash: own[0]?.hash ?? null });
          if (saved.changed) {
            raced = true;
            throw new Error("Файл изменился во время записи. Повтори сверку.");
          }
          const after = entries.filter(entry => entry !== own[0]);
          after.push({ name: own[0]?.name || ownName, hash: saved.hash });
          checkpoints.set(id, { signature: folderSignature(after), count: records.length, revision });
        } else {
          checkpoints.set(id, { signature, count: records.length, revision });
        }
        lists++;
      } catch (error) {
        checkpoints.delete(id);
        warnings.push(list.name + " — " + error.message);
      } finally { db?.close(); }
    }
    return { lists, warnings, raced };
  }
  return { run };
}
