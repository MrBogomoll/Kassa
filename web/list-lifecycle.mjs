// Legacy backups have revision 0. Odd revisions put a list in the trash;
// the next even revision restores it. A stale replica can never undo either action.
export function listRevision(value = 0) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Некорректная отметка удаления списка.");
  return value;
}

export function removedListState(entry) {
  if ((entry.listLifecycle || 0) % 2 === 1) return "trashed";
  return entry.hidden ? "hidden" : null;
}

export function setListState(entry, action) {
  const revision = listRevision(entry.listLifecycle);
  if (action === "hide") {
    if (!removedListState(entry)) entry.hidden = true;
    return;
  }
  if ((action === "trash" && revision % 2 === 0) || (action === "restore" && revision % 2 === 1)) {
    entry.listLifecycle = listRevision(revision + 1);
  }
  delete entry.hidden;
}

export function selectVisibleList(catalog) {
  if (!catalog.lists.some(row => row.id === catalog.selected && !removedListState(row))) {
    catalog.selected = catalog.lists.find(row => !removedListState(row))?.id ?? null;
  }
}
