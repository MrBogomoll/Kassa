const draftFields = "input[name]:not([type=hidden]):not([type=file]):not([readonly]):not(:disabled), textarea[name]:not([readonly]):not(:disabled), select[name]:not(:disabled)";

function nativeUndoField(target) {
  return target instanceof Element && (target.isContentEditable ||
    target.matches('textarea:not([readonly]), input:not([readonly]):is(:not([type]), [type=text], [type=search], [type=number], [type=url], [type=email], [type=tel], [type=password])'));
}

export function showLedgerHistory(undoLabel, redoLabel, busy = false, undoBlocked = "", redoBlocked = "") {
  for (const [direction, verb, label, blocked] of [
    ["undo", "Отменить", undoLabel, undoBlocked],
    ["redo", "Вернуть", redoLabel, redoBlocked]
  ]) {
    const button = document.getElementById("ledger-" + direction);
    button.disabled = busy || !label;
    const available = label ? verb + " — " + label : "Нет доступных действий";
    const reason = blocked ? "Действие «" + blocked + "» недоступно: запись изменилась или от неё зависят другие записи." : "";
    button.title = [available, reason].filter(Boolean).join(". ");
    button.setAttribute("aria-description", button.title);
  }
}

function undoShortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) ||
      nativeUndoField(event.target)) return;
  const key = event.key.toLowerCase();
  const z = key === "z" || event.code === "KeyZ";
  const y = key === "y" || event.code === "KeyY";
  if (!z && !(y && !event.shiftKey)) return;
  const direction = z && !event.shiftKey ? "undo" : "redo";
  const dialog = document.querySelector("dialog[open]");
  const button = dialog ? dialog.querySelector('[data-draft-action="' + direction + '"]') :
    document.getElementById("ledger-" + direction);
  if (!button || button.disabled) return;
  event.preventDefault();
  button.click();
}

export function enableUndoShortcuts() {
  document.addEventListener("keydown", undoShortcut);
}

function draftSnapshot(form, terms) {
  const rows = terms ? Array.from(terms.children) : [];
  const fields = Array.from(form.querySelectorAll(draftFields), field => {
    const property = field.type === "checkbox" || field.type === "radio" ? "checked" : "value";
    return { field, property, value: field[property] };
  });
  return { rows, fields };
}

function sameDraftRows(rows, previous) {
  return rows.length === previous.length && rows.every((row, i) => row === previous[i]);
}

function sameDraft(snapshot, previous) {
  return previous && sameDraftRows(snapshot.rows, previous.rows) &&
    snapshot.fields.length === previous.fields.length &&
    snapshot.fields.every(({ field, value }, i) => field === previous.fields[i].field && value === previous.fields[i].value);
}

export function attachDraftHistory(form) {
  if (!form.querySelector(draftFields) || form.querySelector(".draft-history")) return;
  const group = document.createElement("div");
  group.className = "draft-history";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Изменения в этой форме");
  group.innerHTML = '<button type="button" class="button compact" data-draft-action="undo" title="Отменить изменение в этой форме" disabled><span aria-hidden="true">↶</span> Отменить</button>' +
    '<button type="button" class="button compact" data-draft-action="redo" title="Вернуть изменение в этой форме" disabled><span aria-hidden="true">↷</span> Вернуть</button>';
  form.prepend(group);

  const terms = form.querySelector("#terms");
  const snapshots = [draftSnapshot(form, terms)];
  const [undoButton, redoButton] = group.querySelectorAll("button");
  let cursor = 0;
  let typingField = null;
  let lastTypedAt = 0;

  function refresh() {
    undoButton.disabled = cursor === 0;
    redoButton.disabled = cursor === snapshots.length - 1;
  }

  function record(event) {
    const snapshot = draftSnapshot(form, terms);
    if (sameDraft(snapshot, snapshots[cursor])) return;
    const nativeDirection = event?.inputType === "historyUndo" ? -1 : event?.inputType === "historyRedo" ? 1 : 0;
    if (nativeDirection && sameDraft(snapshot, snapshots[cursor + nativeDirection])) {
      cursor += nativeDirection;
      typingField = null;
    } else {
      const field = event?.type === "input" && !nativeDirection && nativeUndoField(event.target) ? event.target : null;
      const now = performance.now();
      const extend = field && field === typingField && now - lastTypedAt < 1000 && cursor === snapshots.length - 1;
      if (extend) snapshots[cursor] = snapshot;
      else {
        snapshots.length = cursor + 1;
        snapshots.push(snapshot);
        cursor++;
      }
      typingField = field;
      lastTypedAt = now;
    }
    refresh();
  }

  const observer = terms ? new MutationObserver(() => record()) : null;
  if (terms) observer.observe(terms, { childList: true });
  form.addEventListener("input", record);
  form.addEventListener("change", record);
  form.addEventListener("focusout", () => { typingField = null; });

  group.addEventListener("click", event => {
    const target = event.target.closest("[data-draft-action]");
    if (!target || target.disabled || form.querySelector('[type="submit"]:disabled')) return;
    record();
    const next = cursor + (target.dataset.draftAction === "undo" ? -1 : 1);
    const snapshot = snapshots[next];
    if (!snapshot) return;
    if (terms && !sameDraftRows(snapshot.rows, Array.from(terms.children))) {
      terms.replaceChildren(...snapshot.rows);
      observer.takeRecords();
    }
    for (const { field, property, value } of snapshot.fields) {
      if (field[property] !== value) field[property] = value;
    }
    const error = form.querySelector(".form-error");
    if (error) error.hidden = true;
    cursor = next;
    typingField = null;
    refresh();
    form.dispatchEvent(new Event("draftrestore"));
  });
}
