import { change, collectEvents, ledger } from "./model.mjs";

export function newActionHistory() {
  return { undo: [], redo: [], aliases: new Map() };
}

const undoContexts = new WeakMap();
function actionContext(records) {
  let context = undoContexts.get(records);
  if (!context) {
    context = { state: ledger(records), byId: new Map(records.map(row => [row.id, row])) };
    undoContexts.set(records, context);
  }
  return context;
}

function logicalHeads(group = [], aliases) {
  // An inverse gets a new sync event ID. Locally it represents the exact version
  // it restored, letting multiple edits of the same record unwind in sequence.
  const ids = group.map(row => aliases.has(row.id) ? aliases.get(row.id) : row.id);
  return ids.length === 1 && ids[0] === null ? [] : ids;
}

function sameHeadSet(left, right) {
  if (left.length !== right.length) return false;
  const ids = new Set(left);
  return right.every(id => ids.has(id));
}

function dependencies(type, value) {
  if (!value) return [];
  if (type === "payment") return ["person/" + value.person, "month/" + value.month];
  if (type === "debtRelief") return ["person/" + value.person, ...value.months.map(entry => "month/" + entry.month)];
  if (type === "expense") return ["month/" + value.month];
  if (type === "categoryRate") return value.category.startsWith("cat-") ? ["category/" + value.category] : [];
  if (type === "person") return value.terms.filter(term => term.role.startsWith("cat-")).map(term => "category/" + term.role);
  return [];
}

function canReplay(entry, direction, context, aliases) {
  const { state, byId } = context;
  const restoring = direction === "undo" ? "before" : "after";
  const replacing = direction === "undo" ? "after" : "before";
  const targets = new Map();
  const removed = new Set();
  for (const row of entry.rows) {
    const key = row.type + "/" + row.key;
    const group = state.groups.get(key) || [];
    if (!sameHeadSet(logicalHeads(group, aliases), row[replacing])) return false;
    const versions = row[restoring].map(id => id === null ? { type: row.type, value: null } : byId.get(id));
    targets.set(key, versions);
    if (group[0]?.value && !versions[0]?.value && ["person", "month", "category"].includes(row.type)) removed.add(key);
  }
  // Undo must also preserve records created elsewhere after the local action.
  // Check every live conflict alternative, even when it is not shown as the winner.
  for (const versions of targets.values()) {
    for (const event of versions) {
      for (const key of dependencies(event.type, event.value)) {
        if (!(targets.get(key) || state.groups.get(key))?.[0]?.value) return false;
      }
    }
  }
  if (removed.size) {
    for (const [key, versions] of state.groups) {
      if (targets.has(key)) continue;
      if (versions.some(event => dependencies(event.type, event.value).some(ref => removed.has(ref)))) return false;
    }
  }
  return true;
}

function replayChoice(history, direction, context) {
  const stack = history[direction];
  let blocked = "";
  for (let index = stack.length - 1; index >= 0; index--) {
    if (canReplay(stack[index], direction, context, history.aliases)) return { index, label: stack[index].label, blocked };
    if (!blocked) blocked = stack[index].label;
  }
  return { index: -1, label: "", blocked };
}

export function actionAvailability(records, history) {
  const result = { undo: "", redo: "", undoBlocked: "", redoBlocked: "" };
  if (!history.undo.length && !history.redo.length) return result;
  const context = actionContext(records);
  for (const direction of ["undo", "redo"]) {
    const choice = replayChoice(history, direction, context);
    result[direction] = choice.label;
    result[direction + "Blocked"] = choice.blocked;
  }
  return result;
}

export function appendLedgerAction(existing, additions, history, label = "", mode = "edit") {
  if (!additions.length) return { records: existing, history };
  if (!label) return { records: collectEvents(existing, additions), history };

  const before = actionContext(existing).state;
  if (mode === "workbook") {
    if (before.conflicts.some(item => item.type !== "setting") ||
        Object.entries(before.items).some(([type, items]) => type !== "setting" && items.size)) {
      throw new Error("Перенос Excel доступен при первом заполнении пустой базы.");
    }
    // The workbook has deterministic root IDs. After undo, reimporting the
    // same (or a different) book must descend from the current tombstones.
    additions = additions.map(row => before.groups.has(row.type + "/" + row.key)
      ? change(before, row.type, row.key, row.value) : row);
  } else if (mode === "edit") {
    additions = additions.filter(row => {
      const current = before.groups.get(row.type + "/" + row.key);
      return !current || !sameHeadSet(row.parents, current.map(event => event.id)) ||
        current.some(event => JSON.stringify(event.value) !== JSON.stringify(row.value));
    });
  }

  const records = collectEvents(existing, additions);
  if (records.length === existing.length) return { records, history };
  const after = actionContext(records).state;
  const affected = new Map(additions.map(row => [row.type + "/" + row.key, row]));
  const rows = [];
  const aliases = new Map(history.aliases);
  for (const [group, { type, key }] of affected) {
    const previous = before.groups.get(group) || [];
    const next = after.groups.get(group) || [];
    const previousIds = logicalHeads(previous, aliases);
    const nextIds = logicalHeads(next, aliases);
    if (!sameHeadSet(previousIds, nextIds)) rows.push({ type, key, before: previousIds, after: nextIds });
    const nextHeads = new Set(next.map(event => event.id));
    for (const event of previous) if (!nextHeads.has(event.id)) aliases.delete(event.id);
  }
  return { records, history: rows.length ? { aliases, undo: [...history.undo, { label, rows }], redo: [] } : history };
}

export function replayLedgerAction(records, history, direction) {
  const context = actionContext(records);
  const { index, blocked } = replayChoice(history, direction, context);
  if (index < 0) {
    if (blocked) throw new Error("Запись изменилась или используется другими записями. Действие «" + blocked + "» недоступно.");
    throw new Error(direction === "undo" ? "Нет действий для отмены." : "Нет действий для повтора.");
  }
  const stack = history[direction].slice();
  const [entry] = stack.splice(index, 1);
  const target = direction === "undo" ? "before" : "after";
  const opposite = direction === "undo" ? "redo" : "undo";
  const aliases = new Map(history.aliases);
  const additions = [];
  const time = Date.now();
  for (const row of entry.rows) {
    const key = row.type + "/" + row.key;
    const previous = context.state.groups.get(key) || [];
    for (const old of previous) aliases.delete(old.id);
    const targetIds = row[target].length ? row[target] : [null];
    let parentState = context.state;
    if (row.type === "source" && targetIds.some(id => {
      const digest = context.byId.get(id)?.value?.digest;
      return digest && previous.some(old => old.value && old.value.digest !== digest);
    })) {
      // An imported backup may already contain the switch from one workbook to
      // another. Reversing that switch follows the same explicit removal step.
      const removed = change(parentState, row.type, row.key, null);
      additions.push(removed);
      parentState = { groups: new Map([[key, [removed]]]) };
    }
    targetIds.forEach((id, position) => {
      const event = change(parentState, row.type, row.key, id === null ? null : context.byId.get(id).value);
      // Reconstitute competing branches as siblings, in their original display order.
      event.time = time - position;
      aliases.set(event.id, id);
      additions.push(event);
    });
  }
  return { records: collectEvents(records, additions),
    history: { aliases, [direction]: stack, [opposite]: [...history[opposite], entry] } };
}
