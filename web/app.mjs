import { asAmount, backupText, collectionPeriod, categoryName, change, collectionDay, collectionStartDate, labelMonth, ledger, MAX_BACKUP_BYTES, money, monthDetails, moveMonth, rateFor, readBackup, status, todayMonth, totals, uid, validMembershipDate, validMonth, VERSION } from "./model.mjs";
import { attachChartCursors, renderInfographics } from "./infographics.mjs";
import { windowedList } from "./large-lists.mjs";
import { checkStableRelease } from "./releases.mjs";
import { importWorkbook } from "./xlsx.mjs";
import { connectDatabase, hasHost, hasWindowsHost, hostCall, saveDownload } from "./store.mjs";
import { attachDraftHistory, enableUndoShortcuts, showLedgerHistory } from "./undo-ui.mjs";
import { leaveMembership, localRosterDate, membershipAtDate, returnMembership, rosterDayInMonth } from "./membership.mjs";

const main = document.querySelector("#main");
const toast = document.querySelector("#toast");
const dialog = document.querySelector("#dialog");
const modal = document.querySelector("#dialog-content");
const excelInput = document.querySelector("#import-xlsx");
const jsonInput = document.querySelector("#import-json");
const safe = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const action = (label, name, key = "", classes = "") => `<button type="button" class="button ${classes}" data-action="${name}" data-key="${safe(key)}">${safe(label)}</button>`;
const empty = text => `<div class="empty">${safe(text)}</div>`;
const rubInput = amount => String((amount ?? 0) / 100).replace(".", ",");
const formatDate = time => new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" }).format(new Date(time));
const collectionDateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
const quantity = (n, one, few, many) => n + " " + (n % 100 >= 11 && n % 100 <= 14 ? many : n % 10 === 1 ? one : n % 10 >= 2 && n % 10 <= 4 ? few : many);
let database, events = [], state = ledger([]);
let activeCollection = collectionPeriod(state), followCurrent = true, deferredRender = false;
let displayedDay = new Date().toDateString();
let page = "month", period = activeCollection, filter = "", searched = "", rosterFilter = "all";
let allMonths = false;
let rosterDate = "";
let infographicYear = "";
let syncLink, syncing = false, syncMessage = "", localSaving = false, syncTimer, toastTimer;
let syncedHash = "", syncedCount = -1, refreshTimer;
let updateInfo, updateBusy = false, stableOffer;
let nativeHistory = {}, changingPreference = false;
let wheelDelta = 0, lastMonthWheel = 0;

document.querySelector("#version").textContent = VERSION;
document.querySelector(".brand-mark").src = document.querySelector('link[rel="icon"]').href;

function message(text, isError = false) {
  toast.textContent = text;
  toast.classList.toggle("bad", isError);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, isError ? 7000 : 3600);
}

function showError(error) {
  message(error?.message || "Не удалось выполнить действие.", true);
}

function hasLedgerEntries(book = state) {
  return Object.entries(book.items).some(([type, records]) => type !== "setting" && records.size) ||
    book.conflicts.some(record => record.type !== "setting");
}

function heading(title, sub = "", controls = "", eyebrow = "Касса", extraClass = "") {
  return `<header class="heading ${extraClass}"><div><div class="eyebrow">${safe(eyebrow)}</div>
    <h1>${safe(title)}</h1>${sub ? `<p>${safe(sub)}</p>` : ""}</div>${controls ? `<div class="heading-control">${controls}</div>` : ""}</header>`;
}

function metric(title, value, sub = "", featured = false) {
  const formatted = typeof value === "number" ? money(value) : safe(value);
  return `<div class="metric${featured ? " feature" : ""}"><span>${title}</span><strong>${formatted}</strong>
    ${sub ? `<small>${safe(sub)}</small>` : ""}</div>`;
}

function contributionTotals(remaining, received, receivedHint = "", credit = 0) {
  const balance = credit > 0 ? metric("Переплата", "+" + money(credit)) : metric("Не хватает", remaining);
  return balance + metric("Сдано", received, receivedHint);
}

function coveredHint(detail) {
  return "Зачтено " + money(detail.expected - detail.remaining) + " из " + money(detail.expected);
}

function monthMetrics(detail, balance, scope, receivedHint) {
  return `<div class="metrics month-metrics">${contributionTotals(detail.remaining, detail.received, receivedHint)}
    ${metric("Остаток кассы", balance, "За всё время", true)}${metric("Потрачено", detail.spent, scope)}</div>`;
}

function monthPicker(selected = period) {
  const previous = validMonth(moveMonth(period, -1)) ? "" : " disabled";
  const next = validMonth(moveMonth(period, 1)) ? "" : " disabled";
  return `<div class="month-picker"><button type="button" class="button icon" aria-label="Предыдущий месяц" data-action="back-month"${previous}>‹</button>
    <div class="period-field"><input id="period" aria-label="Месяц кассы" title="Колёсико мыши переключает месяц" type="month" min="1900-01" max="2199-12" value="${selected}">
    ${selected ? "" : '<span aria-hidden="true" class="period-placeholder">Выбрать месяц</span>'}</div>
    <button type="button" class="button icon" aria-label="Следующий месяц" data-action="next-month"${next}>›</button></div>`;
}

function monthlyRecords(detail) {
  const query = filter.toLocaleLowerCase("ru").trim();
  const shown = detail.people.filter(entry => entry.name.toLocaleLowerCase("ru").includes(query));
  if (!shown.length) return empty(query ? "Совпадений нет." : "В этом месяце в составе пока никого нет.");
  return `<div class="records"><div class="record record-header"><div>Участник</div><div>Внесено за месяц</div><div>Статус</div><div></div></div>
    ${windowedList(shown, entry => {
      const [text, tone] = status(entry);
      return `<div class="record"><div><strong>${safe(entry.name)}</strong><small>${safe(categoryName(state, entry.role))}</small></div>
      <div><b>${money(entry.paid)}</b>${detail.pendingStart ? "" : `<small>Взнос ${money(entry.due)}</small>`}
        ${entry.fromCredit ? `<small>Из переплаты ${money(entry.fromCredit)}</small>` : ""}</div><div><span class="chip ${tone}">${text}</span></div>
      ${action("Править", "payment", entry.id, "compact")}</div>`;
    }, { label: "Взносы участников" })}</div>`;
}

function renderMonth() {
  const controls = monthPicker(allMonths ? "" : period) + action("Текущий", "today", "", "secondary") +
    `<button type="button" class="button${allMonths ? " primary" : ""}" data-action="all-months" aria-pressed="${allMonths}">За всё время</button>`;
  const prefix = heading(allMonths ? "За всё время" : labelMonth(period), "", controls, "Месяц", "period-heading");
  if (allMonths) return renderSummary(prefix);
  const detail = monthDetails(state, period);
  const startHint = detail.pendingStart ? "Сбор начнётся " + collectionDateFormat.format(collectionStartDate(state, period)) : "";
  const overall = totals(state);
  if (!detail.open) {
    return prefix + monthMetrics(detail, overall.balance, "За месяц", "Месяц ещё не открыт") + `
      <section class="panel"><div class="panel-head"><div><h2>Месяц ещё не открыт</h2><p>${detail.people.length} в составе на этот месяц.</p>${startHint ? `<p>${startHint}</p>` : ""}</div></div>
      <div class="panel-actions">${action("Открыть месяц", "open-month", "", "primary")}
      ${!hasLedgerEntries() ? action("Импортировать Excel", "pick-xlsx") + action("Загрузить копию", "pick-json") : ""}</div></section>`;
  }
  const done = detail.people.filter(entry => entry.due > 0 && entry.remaining === 0).length;
  const duePeople = detail.people.filter(entry => entry.due > 0).length;
  const receivedHint = detail.pendingStart ? "До начала сбора" : detail.expected ? coveredHint(detail) : "За месяц";
  const progressText = startHint || (duePeople ? "Закрыто взносов " + done + " из " + duePeople : "За этот месяц взносы не начислены.");
  return prefix + monthMetrics(detail, overall.balance, "За месяц", receivedHint) + `
    <div class="columns">
      <section class="panel"><div class="panel-head"><div><h2>Взносы</h2><p>${progressText}</p></div>
      <div class="filter"><input id="filter" type="search" aria-label="Поиск участника" placeholder="Поиск" value="${safe(filter)}"></div></div>
      ${duePeople ? `<progress class="progress" max="${duePeople}" value="${done}" aria-label="Полностью покрытые взносы"></progress>` : ""}
      <div id="month-records">${monthlyRecords(detail)}</div></section>
      <section class="panel"><div class="panel-head"><h2>Расходы</h2>${action("+ Расход", "expense", "", "primary compact")}</div>
      ${detail.expenses.length ? detail.expenses.map(item => `<div class="expense"><span>${safe(item.note || "Расход")}<b>${money(item.amount)}</b></span>
      ${action("Править", "expense", item.id, "compact")}</div>`).join("") : empty("Расходов пока нет.")}</section>
    </div>`;
}

function rosterAsOf() {
  if (rosterDate) return rosterDate;
  const today = localRosterDate();
  return followCurrent || today.startsWith(period) ? today : rosterDayInMonth(period, 31);
}

function chooseRosterDate(date) {
  if (!validMembershipDate(date)) throw new Error("Выбери дату для просмотра состава.");
  rosterDate = date === localRosterDate() && followCurrent ? "" : date;
  render();
}

function shiftRosterDate(direction) {
  const date = rosterAsOf();
  const month = moveMonth(date.slice(0, 7), direction);
  if (validMonth(month)) chooseRosterDate(rosterDayInMonth(month, Number(date.slice(-2))));
}

function rosterDateText(date) {
  return date.split("-").reverse().join(".");
}

function personRows() {
  const date = rosterAsOf();
  const query = searched.trim().toLocaleLowerCase("ru");
  const shown = state.people.filter(([, person]) => {
    const active = Boolean(membershipAtDate(person, date).active);
    return (rosterFilter === "all" || active === (rosterFilter === "active")) && person.name.toLocaleLowerCase("ru").includes(query);
  });
  return shown.length ? windowedList(shown, ([id, person]) => {
    const { active, previous, next } = membershipAtDate(person, date);
    const parts = active ? ["В составе", categoryName(state, active.role)] : ["Вне состава"];
    if (active?.joinedOn) parts.push("вступление " + rosterDateText(active.joinedOn));
    if (active?.leftOn) parts.push("выход " + rosterDateText(active.leftOn));
    if (!active && previous) parts.push(previous.leftOn ? "выход " + rosterDateText(previous.leftOn) :
      "последний месяц участия — " + labelMonth(moveMonth(previous.to, -1)));
    if (!active && next) parts.push("вступление — " + (next.joinedOn ? rosterDateText(next.joinedOn) : labelMonth(next.from)));
    const exit = active || previous;
    return `<div class="person"><div><strong>${safe(person.name)}</strong><small class="roster-status">${safe(parts.join(" · "))}</small></div>
      <div class="panel-actions">${action("История", "history", id, "compact")}${action("Править", "person", id, "compact")}
      ${exit ? action(exit.to ? "Изменить дату выхода" : "Вывести из состава", "leave-person", id, "compact") : ""}
      ${active ? "" : action("Вернуть в состав", "return-person", id, "compact secondary")}</div></div>`;
  }, { label: "Состав" }) : empty("Участников с таким фильтром нет.");
}

function renderPeople() {
  const everyone = state.people.length;
  const date = rosterAsOf(), month = date.slice(0, 7);
  const active = state.people.filter(([, person]) => membershipAtDate(person, date).active).length;
  const picker = `<div class="month-picker"><button type="button" class="button icon" aria-label="Предыдущий месяц" data-action="back-roster"${validMonth(moveMonth(month, -1)) ? "" : " disabled"}>‹</button>
    <input id="roster-date" aria-label="Состав на дату" title="Колёсико мыши переключает месяц" type="date" min="1900-01-01" max="2199-12-31" value="${date}">
    <button type="button" class="button icon" aria-label="Следующий месяц" data-action="next-roster"${validMonth(moveMonth(month, 1)) ? "" : " disabled"}>›</button></div>`;
  return heading("Состав", "На " + rosterDateText(date) + " · в составе " + active + " · всего в истории " + everyone,
    picker + action("Сегодня", "today-roster", "", "secondary") + action("Категории", "show-categories") + action("+ Участник", "person", "", "primary"), "Касса", "period-heading") +
    `<section class="panel"><div class="panel-head"><div class="filter"><input id="person-filter" type="search" aria-label="Поиск в составе" placeholder="Найти участника" value="${safe(searched)}"></div>
      <select id="roster-filter" aria-label="Показать участников"><option value="all"${rosterFilter === "all" ? " selected" : ""}>Все</option><option value="active"${rosterFilter === "active" ? " selected" : ""}>В составе</option><option value="archived"${rosterFilter === "archived" ? " selected" : ""}>Вне состава</option></select></div>
      <div id="people-records">${personRows()}</div></section>`;
}

function moneyRow(label, expected, received, remaining, key, fromCredit = 0) {
  const left = key ? action(label, "jump", key, "compact") : safe(label);
  const creditUsed = fromCredit ? `<small class="credit-applied">Из переплаты <span>${money(fromCredit)}</span></small>` : "";
  return `<tr><td>${left}</td><td class="numeric">${money(expected)}${creditUsed}</td><td class="numeric">${money(received)}</td><td class="numeric">${money(remaining)}</td></tr>`;
}

function renderSummary(monthHeader) {
  const total = totals(state);
  const headers = (name, balanceLabel) => `<thead><tr><th scope="col">${name}</th><th scope="col" class="numeric">Начислено</th><th scope="col" class="numeric">Собрано</th><th scope="col" class="numeric">${balanceLabel}</th></tr></thead>`;
  const byMonth = windowedList([...total.periods].reverse(), item => moneyRow(labelMonth(item.key), item.expected, item.received, item.remaining, item.key),
    { label: "Итоги по месяцам", head: headers("Период", "Недостача"), columns: 4 });
  const byPerson = windowedList(state.people, ([id, person]) => {
    const item = total.byPerson.get(id) || { expected: 0, received: 0, remaining: 0, credit: 0 };
    const balance = item.credit > 0 ? "+" + money(item.credit) : (item.remaining ? "−" : "") + money(item.remaining);
    return `<tr><td>${action(person.name, "history", id, "compact")}</td><td class="numeric">${money(item.expected)}</td><td class="numeric">${money(item.received)}</td><td class="numeric">${balance}</td></tr>`;
  }, { label: "Итоги по участникам", head: headers("Участник", "Баланс"), columns: 4 });
  const metrics = monthHeader ? monthMetrics(total, total.balance, "За всё время", coveredHint(total)) :
    `<div class="metrics">${metric("Остаток кассы", total.balance, "", true)}${metric("Собрано", total.received, "Взносов")}
    ${metric("Потрачено", total.spent)}${metric("Недостача", total.remaining, "После зачёта личных переплат")}</div>`;
  return (monthHeader || heading("Итоги кассы", "Все открытые месяцы")) + metrics +
    `<div class="stack"><section class="panel"><div class="panel-head"><h2>По месяцам</h2></div>${total.periods.length ? `<div class="table-scroll">${byMonth}</div>` : empty("Открой месяц или импортируй книгу.")}</section>
    <section class="panel"><div class="panel-head"><h2>По участникам</h2></div>${state.people.length ? `<div class="table-scroll">${byPerson}</div>` : empty("Участников пока нет.")}</section></div>`;
}

function conflictLabel(conflict) {
  const { type, key, versions } = conflict;
  if (type === "setting") return "День начала сбора";
  if (type === "person") return versions.find(version => version.value)?.value.name || "Участник";
  if (type === "expense") return versions.find(version => version.value)?.value.note || "Расход";
  if (type === "source") return "Исходная книга Excel";
  if (type === "category") return versions.find(version => version.value)?.value.name || categoryName(state, key);
  if (type === "categoryRate") {
    const { category, month } = versions.find(version => version.value).value;
    return categoryName(state, category) + " · " + labelMonth(month);
  }
  if (type === "payment") {
    const value = versions.find(version => version.value).value;
    return (state.items.person.get(value.person)?.name || "Взнос") + " · " + labelMonth(value.month);
  }
  return (type === "rate" ? "Ставка · " : "Месяц · ") + labelMonth(key);
}

function renderCategories() {
  const rates = rateFor(state, period);
  const entries = [...state.categories].map(([id, category]) => {
    const history = [...(state.categoryRates.get(id) || [])].reverse();
    return `<article class="category-card"><div class="person category-main">
      <div><h3>${safe(category.name)}</h3><small>${money(rates[id] ?? 0)} / мес. · ${safe(labelMonth(period))}</small></div>
      <div class="panel-actions">${action("Название", "category", id, "compact")}
      ${action("+ Ставка", "category-rate", id, "compact secondary")}</div></div>
      ${history.length ? `<details class="category-history"><summary>История ставок</summary>
      ${history.map(([key, amount]) => `<div class="person"><div><b>${money(amount)}</b><small>С месяца «${safe(labelMonth(key))}»</small></div>
      ${action("Править", "category-rate", id + "@" + key, "compact")}</div>`).join("")}</details>` : ""}</article>`;
  }).join("");
  return `<section class="panel" id="categories"><div class="panel-head"><div><h2>Категории и ставки</h2>
    <p>Категорию можно выбрать для каждого периода участия.</p></div>
    ${action("+ Категория", "category", "", "compact primary")}</div>
    <div class="category-grid">${entries}</div></section>`;
}

function renderData() {
  const day = collectionDay(state);
  const conflicts = state.conflicts.map((item, index) =>
    `<div class="person"><div><strong>${safe(conflictLabel(item))}</strong><small>${item.versions.length} версии</small></div>
    ${action("Сравнить", "resolve", String(index), "compact")}</div>`).join("");
  return heading("Данные", "Копии базы, перенос из Excel и ставки взносов") + `<div class="stack">
    ${conflicts ? `<section class="panel"><div class="panel-head"><div><h2>Разные версии записей</h2><p>Укажи, какие изменения оставить.</p></div></div>${conflicts}</section>` : ""}
    <section class="panel"><div class="panel-head"><div><h2>Начало сбора взносов</h2>
      <p id="collection-day-hint">В открытом месяце взносы начисляются с выбранного числа. Если такого числа в месяце нет, сбор начинается в его последний день.</p></div></div>
      <div class="filter"><label class="label" for="collection-start-day">День начала сбора</label><select id="collection-start-day" aria-describedby="collection-day-hint">
      ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${day === i + 1 ? " selected" : ""}>${i + 1}</option>`).join("")}</select></div></section>
    <section class="panel"><h2>Файлы</h2><p>Копия JSON включает состав, движения по кассе и историю изменений. Её можно открыть на другом устройстве.</p>
    <div class="panel-actions">${action("Создать копию", "export", "", "primary")}${action("Загрузить копию", "pick-json")}${!hasLedgerEntries() ? action("Импортировать Excel V3", "pick-xlsx") : ""}</div></section>
    ${hasHost ? `<section class="panel"><h2>Синхронизация по файлу</h2>
      <p>Сохрани копию JSON в облако и выбери один и тот же файл на обоих устройствах. Приложение обновляет его, пока открыто. Облачный провайдер должен дать доступ на запись.</p>
      <p id="sync-info" class="hint">${safe(syncLink?.label || "Файл не выбран")}${syncMessage ? " · " + safe(syncMessage) : ""}</p>
      <div class="panel-actions">${action(syncLink ? "Выбрать другой файл" : "Выбрать файл", "link-sync")}
      ${syncLink ? action("Обновить сейчас", "sync-now", "", "secondary") + action("Отключить", "unlink-sync") : ""}${preferenceButtons("sync")}</div></section>` : ""}
    ${renderUpdatePanel()}${renderCategories()}
    <p class="hint">Версия ${VERSION}</p></div>`;
}

function preferenceButtons(setting) {
  const history = nativeHistory[setting];
  if (!history) return "";
  const item = setting === "sync" ? "выбор файла" : "выбор папки";
  return ["undo", "redo"].map(direction => {
    const label = (direction === "undo" ? "Отменить " : "Вернуть ") + item;
    return `<button type="button" class="button compact" data-action="step-preference" data-key="${setting}/${direction}"${history[direction] && !changingPreference ? "" : " disabled"}>${label}</button>`;
  }).join("");
}

function renderUpdatePanel() {
  if (!hasWindowsHost) return "";
  const source = updateInfo?.source || "Загрузки";
  const disabled = updateBusy ? " disabled" : "";
  const installHint = updateInfo?.installed === false ? "Запусти установщик один раз, чтобы обновляться из приложения." :
    "Сохрани новый установщик в указанную папку, затем проверь обновления.";
  return `<section class="panel"><h2>Локальные обновления Windows</h2><p>${installHint}</p>
    <p class="hint">Папка обновлений · <span id="update-source">${safe(source)}</span></p>
    <div class="panel-actions"><button type="button" class="button primary" data-action="check-app-update"${disabled}>Проверить в папке</button>
    <button type="button" class="button" data-action="choose-update-source"${disabled}>Выбрать папку</button>${preferenceButtons("source")}</div></section>`;
}

function setUpdateBusy(busy) {
  updateBusy = busy;
  for (const button of document.querySelectorAll('[data-action="check-stable"], [data-action="check-app-update"], [data-action="choose-update-source"]')) {
    button.disabled = busy;
  }
}

function updateSize(bytes) {
  const [unit, scale] = bytes >= 1048576 ? ["МБ", 1048576] : bytes >= 1024 ? ["КБ", 1024] : ["Б", 1];
  return (bytes / scale).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "\u00a0" + unit;
}

function showUpdateState(view, text, buttons = "") {
  if (!dialog.open || !modal.contains(view)) return false;
  view.querySelector('[role="status"]').textContent = text;
  view.querySelector(".panel-actions").innerHTML = buttons;
  return true;
}

function showUpdateFailure(view, error) {
  const notice = error?.message || "Не удалось получить обновление.";
  if (!showUpdateState(view, notice, action("Повторить проверку", "check-stable", "", "secondary"))) message(notice, true);
}

async function checkStable() {
  if (updateBusy) return;
  stableOffer = null;
  setUpdateBusy(true);
  openModal("Обновление приложения", `<section id="stable-update">
    <p>Установлена версия <strong>${safe(VERSION)}</strong></p><p role="status">Проверяем стабильную версию…</p>
    <div class="panel-actions"></div></section>`);
  const view = modal.querySelector("#stable-update");
  try {
    const release = await checkStableRelease(hasWindowsHost || !hasHost ? "windows" : "android", VERSION);
    if (release.status === "notConfigured") {
      showUpdateState(view, "Стабильные обновления появятся после публикации приложения на GitHub.");
    } else if (release.status === "current") {
      showUpdateState(view, "Новых стабильных версий нет.");
    } else if (release.status === "available") {
      const notice = "Доступна стабильная версия " + release.version + ". Размер загрузки — " + updateSize(release.size) + ".";
      if (!hasHost) {
        showUpdateState(view, notice + " Для установки открой приложение на компьютере или телефоне.");
      } else if (showUpdateState(view, notice, action("Скачать и установить", "install-stable", "", "primary") + action("Отмена", "close"))) {
        stableOffer = release;
      }
    } else {
      throw new Error("Не удалось определить доступную версию приложения.");
    }
  } catch (error) {
    showUpdateFailure(view, error);
  } finally { setUpdateBusy(false); }
}

async function installStable() {
  const view = modal.querySelector("#stable-update");
  if (updateBusy || !stableOffer || !dialog.open || !view) return;
  const { tag, version } = stableOffer;
  stableOffer = null;
  setUpdateBusy(true);
  showUpdateState(view, "Загружаем версию " + version + ". После проверки файла откроется установщик.");
  try {
    const result = await hostCall("installStableUpdate", { tag });
    const notices = {
      started: "Установщик запущен. Приложение откроется после обновления.",
      cancelled: "Установка отменена.",
      installerOpened: "Подтверди обновление в системном окне Android.",
      permissionRequired: "Разреши установку для этого приложения в настройках Android и вернись. Затем подтверди обновление в системном окне."
    };
    const notice = notices[result?.status];
    if (!notice) throw new Error("Не удалось узнать, запустился ли установщик.");
    if (!showUpdateState(view, notice)) message(notice);
  } catch (error) {
    showUpdateFailure(view, error);
  } finally { setUpdateBusy(false); }
}

async function useUpdater(hostAction) {
  if (updateBusy || changingPreference || !hasWindowsHost) return;
  setUpdateBusy(true);
  if (page === "data") render();
  try {
    const result = await hostCall(hostAction);
    if (hostAction === "chooseUpdateSource") {
      if (result) updateInfo = result;
      if (result) await refreshPreferenceHistory();
    } else if (result?.status === "current") {
      message("В папке обновлений нет версии новее.");
    } else if (result?.status === "started") {
      message(result.version ? "Устанавливаю версию " + result.version + "…" : "Запускаю обновление…");
    }
  } finally {
    setUpdateBusy(false);
    if (page === "data") render();
  }
}

function render() {
  for (const button of document.querySelectorAll(".navigation button")) {
    if (button.dataset.key === page) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  const views = { month: renderMonth, people: renderPeople, summary: renderSummary,
    infographics: () => renderInfographics(state, infographicYear), data: renderData };
  const alert = state.conflicts.length && page !== "data" ?
    `<div class="note warning noticebar">Есть расхождения между копиями. ${action("Посмотреть", "nav", "data", "compact")}</div>` : "";
  main.innerHTML = alert + views[page]();
  main.setAttribute("aria-busy", "false");
}

function updateCollectionPeriod() {
  const current = collectionPeriod(state);
  const changed = current !== activeCollection;
  if (followCurrent) period = current;
  activeCollection = current;
  return changed;
}

function refreshVisiblePeriod() {
  if (!database || document.hidden) return;
  const day = new Date().toDateString();
  const refreshRoster = page === "people" && !rosterDate && followCurrent && displayedDay !== day;
  displayedDay = day;
  if (!updateCollectionPeriod() && !refreshRoster) return;
  if (dialog.open) deferredRender = true;
  else render();
}

function refreshHistoryButtons() {
  const history = database?.history;
  showLedgerHistory(history?.undo, history?.redo, localSaving, history?.undoBlocked, history?.redoBlocked);
}

function reload(items, redraw = true) {
  events = items;
  state = ledger(items);
  updateCollectionPeriod();
  deferredRender = !redraw;
  refreshHistoryButtons();
  if (redraw) render();
}

async function writeLocal(operation) {
  if (localSaving) throw new Error("Сохраняется предыдущая запись.");
  localSaving = true;
  refreshHistoryButtons();
  try {
    reload(await operation());
    clearTimeout(syncTimer);
    if (syncLink) syncTimer = setTimeout(() => sync(), 1500);
  } finally {
    localSaving = false;
    refreshHistoryButtons();
  }
}

function commit(additions, label, mode = "edit") {
  return writeLocal(() => database.append(additions, label, mode));
}

async function stepLedger(direction) {
  if (dialog.open || localSaving) return;
  const label = database.history[direction];
  if (!label) return;
  await writeLocal(() => database[direction]());
  message((direction === "undo" ? "Отменено: " : "Возвращено: ") + label + ".");
}

function openModal(title, body, submitLabel, onSubmit, extra = "") {
  const content = `<div class="dialog-head"><h2 id="modal-title">${safe(title)}</h2>${action("Закрыть", "close", "", "compact")}</div>`;
  if (dialog.open) dialog.close();
  modal.innerHTML = content + (onSubmit ? `<form class="dialog-form">${body}
    <p class="form-error" role="alert" hidden></p><footer>${extra}${action("Отмена", "close")}<button class="button primary" type="submit">${safe(submitLabel)}</button></footer></form>` : body);
  if (onSubmit) {
    const form = modal.querySelector("form");
    attachDraftHistory(form);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const error = form.querySelector(".form-error");
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      error.hidden = true;
      try {
        await onSubmit(new FormData(form), form);
        if (modal.contains(form)) dialog.close();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      } finally {
        button.disabled = false;
      }
    });
  }
  dialog.showModal();
}

function editPayment(id) {
  const detail = monthDetails(state, period);
  const entry = detail.people.find(row => row.id === id);
  if (!entry || !detail.open) return;
  const paymentMonth = period;
  openModal(entry.name + " · " + labelMonth(paymentMonth), `<p class="hint">Взнос по ставке ${money(detail.rate[entry.role] || 0)}.</p>
    <label><span>Внесено за месяц, ₽</span><input name="amount" type="text" inputmode="decimal" placeholder="0" value="${entry.paid ? rubInput(entry.paid) : ""}" autofocus></label>
    <label class="checkbox"><input type="checkbox" name="waived"${entry.waived ? " checked" : ""}>Освобождён от взноса за месяц</label>
    <label><span>Примечание</span><textarea name="note" maxlength="600">${safe(entry.note)}</textarea></label>`,
  "Сохранить", async data => {
    await commit([change(state, "payment", id + "@" + paymentMonth, { person: id, month: paymentMonth,
      paid: asAmount(data.get("amount").trim() || "0"), waived: data.has("waived"), note: data.get("note").trim() })], "взнос · " + entry.name);
    message("Взнос сохранён.");
  });
  if (entry.paid) modal.querySelector('[name="amount"]').select();
}

function editExpense(id) {
  const entry = state.items.expense.get(id);
  const expenseMonth = entry?.month || period;
  openModal(entry ? "Расход" : "Новый расход", `<p class="hint">${safe(labelMonth(expenseMonth))}</p>
    <label><span>Сумма, ₽</span><input name="amount" type="text" inputmode="decimal" value="${entry ? rubInput(entry.amount) : ""}" required autofocus></label>
    <label><span>На что потрачено</span><textarea name="note" maxlength="600">${safe(entry?.note)}</textarea></label>`,
  "Сохранить", async data => {
    const amount = asAmount(data.get("amount"));
    if (!amount && !entry) throw new Error("Введи сумму больше нуля.");
    await commit([change(state, "expense", id || uid("x"), { month: expenseMonth, amount, note: data.get("note").trim() })], entry ? "изменение расхода" : "добавление расхода");
    message("Расход сохранён.");
  }, entry ? action("Удалить", "delete-expense", id, "danger") : "");
}

function deleteExpense(id) {
  const expense = state.items.expense.get(id);
  if (!expense) return;
  openModal("Удалить расход?", `<p>${money(expense.amount)} · ${safe(expense.note || labelMonth(expense.month))}</p>`,
    "Удалить", async () => {
      await commit([change(state, "expense", id, null)], "удаление расхода");
      message("Расход удалён.");
    });
}

function rosterCategoryOptions(selectedRole) {
  return [...state.categories, ["unset", { name: categoryName(state, "unset") }]].map(([role, category]) =>
    `<option value="${safe(role)}"${selectedRole === role ? " selected" : ""}>${safe(category.name)}</option>`).join("");
}

function membershipDateInput(name, value, required = false) {
  return `<input type="date" name="${name}" value="${safe(value)}" min="1900-01-01" max="2199-12-31"${required ? " required" : ""}>`;
}

function periodFields(term = { from: "", to: null, role: "junior" }) {
  return `<div class="term"><label><span>С месяца</span><input aria-label="Первый месяц участия" name="from" type="month" value="${safe(term.from)}" required></label>
    <label><span>По месяц</span><input aria-label="Последний месяц участия" name="until" type="month" value="${term.to ? moveMonth(term.to, -1) : ""}"></label>
    <label><span>Категория</span><select name="role">${rosterCategoryOptions(term.role)}</select></label>${action("×", "remove-term", "", "icon")}
    <details class="term-dates"><summary>Точные даты участия</summary>
    <div class="split"><label><span>Дата вступления</span>${membershipDateInput("joinedOn", term.joinedOn)}</label>
    <label><span>Дата выхода</span>${membershipDateInput("leftOn", term.leftOn)}</label></div></details></div>`;
}

function currentPersonVersion(id) {
  return (state.groups.get("person/" + id) || []).map(event => event.id).join(",");
}

function checkPersonVersion(id, originalVersion) {
  if (currentPersonVersion(id) !== originalVersion) throw new Error("Запись участника изменилась. Открой её ещё раз.");
}

function editPerson(id) {
  const person = state.items.person.get(id);
  const originalVersion = currentPersonVersion(id);
  const terms = person?.terms || [{ from: rosterAsOf().slice(0, 7), to: null, role: "junior" }];
  openModal(person ? "Участник" : "Новый участник",
    `<label><span>Имя или фамилия</span><input name="name" maxlength="120" value="${safe(person?.name)}" required autofocus></label>
      <div><h3>Периоды участия</h3><p class="hint">«По месяц» — последний месяц начисления взноса включительно. Оставь его пустым для открытого периода.</p></div>
      <div id="terms">${terms.map(periodFields).join("")}</div><div>${action("+ Период", "add-term", "", "compact")}</div>`,
    "Сохранить", async data => {
      const from = data.getAll("from"), until = data.getAll("until"), roles = data.getAll("role");
      const joined = data.getAll("joinedOn"), left = data.getAll("leftOn");
      checkPersonVersion(id, originalVersion);
      const nextTerms = from.map((start, index) => {
        if (until[index] && !validMonth(until[index])) throw new Error("Укажи последний месяц участия.");
        const term = { from: start, to: until[index] ? moveMonth(until[index], 1) : null, role: roles[index] };
        if (joined[index]) term.joinedOn = joined[index];
        if (left[index]) term.leftOn = left[index];
        return term;
      });
      await commit([change(state, "person", id || uid("p"), { name: data.get("name"), terms: nextTerms })],
        (person ? "изменение участника · " : "добавление участника · ") + data.get("name").trim());
      message("Состав обновлён.");
    });
}

function leavePerson(id) {
  const person = state.items.person.get(id);
  if (!person) return;
  const date = rosterAsOf(), { active, previous } = membershipAtDate(person, date);
  const term = active || previous;
  if (!term) return;
  const originalVersion = currentPersonVersion(id);
  const existingDate = term.leftOn || (active ? date : "");
  const charged = !term.leftOn || term.to !== term.leftOn.slice(0, 7);
  const next = person.terms[person.terms.indexOf(term) + 1];
  openModal((term.to ? "Изменить дату выхода · " : "Вывести из состава · ") + person.name,
    `<label><span>Дата выхода</span>${membershipDateInput("leftOn", existingDate, true)}</label>
    <p class="hint">С этой даты участник будет вне состава.</p>
    <label class="checkbox"><input type="checkbox" name="chargeExitMonth"${charged ? " checked" : ""}>Начислить взнос за месяц выхода</label>
    <p id="exit-charge-hint" class="note" aria-live="polite"></p>`,
    "Сохранить", async data => {
      checkPersonVersion(id, originalVersion);
      const left = data.get("leftOn");
      const value = leaveMembership(person, term, left, data.has("chargeExitMonth"));
      await commit([change(state, "person", id, value)], "дата выхода · " + person.name);
      chooseRosterDate(left);
      message("Выход сохранён · " + rosterDateText(left));
    });
  const form = modal.querySelector("form");
  function previewCharge() {
    const month = form.elements.leftOn.value.slice(0, 7);
    const label = validMonth(month) ? labelMonth(month) : "Месяц выхода";
    form.querySelector("#exit-charge-hint").textContent = validMonth(month) && next?.from === month ?
      label + " — один взнос по категории следующего периода." :
      label + (form.elements.chargeExitMonth.checked ? " — взнос начисляется полностью." : " — взнос не начисляется.");
  }
  form.addEventListener("input", previewCharge);
  form.addEventListener("draftrestore", previewCharge);
  previewCharge();
}

function returnPerson(id) {
  const person = state.items.person.get(id);
  if (!person) return;
  const date = rosterAsOf(), { previous, next } = membershipAtDate(person, date);
  const originalVersion = currentPersonVersion(id);
  openModal("Вернуть в состав · " + person.name,
    `<label><span>Дата возвращения</span>${membershipDateInput("joinedOn", date, true)}</label>
    <label><span>Категория</span><select name="role">${rosterCategoryOptions(previous?.role || next?.role || "junior")}</select></label>
    <p class="hint">Взнос начисляется с месяца возвращения. Если выход и возвращение пришлись на один месяц, за него действует одна ставка — по новой категории.</p>`,
    "Вернуть в состав", async data => {
      checkPersonVersion(id, originalVersion);
      const joined = data.get("joinedOn");
      const value = returnMembership(person, joined, data.get("role"));
      await commit([change(state, "person", id, value)], "возвращение в состав · " + person.name);
      chooseRosterDate(joined);
      message("Участник вернулся в состав · " + rosterDateText(joined));
    });
}

function history(id) {
  const person = state.items.person.get(id);
  if (!person) return;
  const item = totals(state).byPerson.get(id);
  const rows = [...(item?.history || [])].reverse();
  const head = '<thead><tr><th>Месяц</th><th class="numeric">Взнос</th><th class="numeric">Внесено</th><th class="numeric">Долг</th></tr></thead>';
  const table = rows.length ? windowedList(rows, entry =>
    moneyRow(labelMonth(entry.key), entry.due, entry.paid, entry.remaining, entry.key, entry.fromCredit),
  { head, columns: 4, label: "История по месяцам" }) : empty("Истории взносов пока нет.");
  openModal(person.name, `<div class="contribution-history"><div class="contribution-totals">${contributionTotals(item?.remaining ?? 0, item?.received ?? 0, "", item?.credit ?? 0)}</div>
    <div class="history-scroll" role="region" aria-label="История взносов по месяцам"${rows.length ? ' tabindex="0"' : ""}>
      <p class="hint">Взносы по всем открытым месяцам. Освобождения учтены в начислениях.</p>
      ${table}</div></div>`);
}

function rateFields(from, amount, fixed = false) {
  return `<label><span>Действует с месяца</span><input name="month" type="month" value="${from}" min="1900-01" max="2199-12" ${fixed ? "readonly" : ""} required></label>
      <label><span>Взнос в месяц, ₽</span><input name="amount" inputmode="decimal" value="${rubInput(amount)}" required></label>`;
}

function categoryRateChange(category, month, amount) {
  return change(state, "categoryRate", category + "@" + month, { category, month, amount });
}

function editCategory(id) {
  const existing = state.categories.get(id);
  openModal(existing ? "Название категории" : "Новая категория",
    `<label><span>Название категории</span><input name="name" maxlength="80" value="${safe(existing?.name)}" required autofocus></label>
      ${existing ? "" : rateFields(period, 0)}`,
    "Сохранить", async data => {
      const name = data.get("name").trim();
      const comparable = name.normalize("NFC").toLocaleLowerCase("ru");
      if (!name) throw new Error("Введи название категории.");
      if (comparable === categoryName(state, "unset").toLocaleLowerCase("ru") ||
          [...state.categories].some(([key, item]) => key !== id && item.name.normalize("NFC").toLocaleLowerCase("ru") === comparable)) {
        throw new Error("Категория с таким названием уже есть.");
      }
      const key = id || uid("cat");
      const entries = [change(state, "category", key, { name })];
      if (!existing) entries.push(categoryRateChange(key, data.get("month"), asAmount(data.get("amount"))));
      await commit(entries, (existing ? "название категории · " : "новая категория · ") + name);
      message("Категория сохранена.");
    });
}

function editCategoryRate(key) {
  const [id, from] = key.split("@");
  if (!state.categories.has(id)) return;
  const history = state.categoryRates.get(id) || [];
  const amount = from ? history.find(([month]) => month === from)?.[1] : rateFor(state, period)[id];
  openModal(categoryName(state, id) + " · ставка",
    rateFields(from || period, amount, Boolean(from)) +
      '<p class="note">Начисления пересчитываются с выбранного месяца до следующей ставки этой категории.</p>',
    "Сохранить", async data => {
      const start = data.get("month");
      if (!from && history.some(([month]) => month === start)) throw new Error("На этот месяц уже есть ставка. Открой её в истории ставок.");
      await commit([categoryRateChange(id, start, asAmount(data.get("amount")))], "ставка · " + categoryName(state, id));
      message("Ставка сохранена.");
    });
}

function versionDescription(type, value) {
  if (value === null) return type === "expense" ? "Расход удалён" : "Запись удалена";
  if (type === "source") return "Книга Excel · " + value.digest.slice(0, 12);
  if (type === "setting") return "Сбор с " + value.day + "-го числа";
  if (type === "expense") return money(value.amount) + " · " + (value.note || "Расход");
  if (type === "payment") return money(value.paid) + (value.waived ? " · освобождён" : "") + (value.note ? " · " + value.note : "");
  if (type === "category") return value.name;
  if (type === "categoryRate") return money(value.amount) + " · с месяца «" + labelMonth(value.month) + "»";
  if (type === "rate") return categoryName(state, "senior") + " " + money(value.senior) + " · " + categoryName(state, "junior") + " " + money(value.junior);
  if (type === "person") return value.name + " · " + value.terms.map(term =>
    labelMonth(term.from) + " — " + (term.to ? labelMonth(moveMonth(term.to, -1)) : "по настоящее время") + " · " + categoryName(state, term.role)).join(" / ");
  return "Месяц открыт";
}

function resolveConflict(index) {
  const conflict = state.conflicts[index];
  if (!conflict) return;
  openModal(conflictLabel(conflict), conflict.versions.map((version, i) => `<label class="note"><span><input type="radio" name="choice" value="${i}" required> ${safe(versionDescription(conflict.type, version.value))}</span>
    <small>${safe(formatDate(version.time))}</small></label>`).join(""), "Оставить выбранное",
  async data => {
    const versions = state.groups.get(conflict.type + "/" + conflict.key) || [];
    if (versions.length !== conflict.versions.length || versions.some((version, i) => version.id !== conflict.versions[i].id)) {
      throw new Error("Запись обновилась. Закрой окно и сравни версии ещё раз.");
    }
    await commit([change(state, conflict.type, conflict.key, conflict.versions[Number(data.get("choice"))].value)], "выбор версии · " + conflictLabel(conflict));
    message("Версия сохранена.");
  });
}

async function importExcel(file) {
  if (hasLedgerEntries()) throw new Error("Перенос Excel доступен при первом заполнении пустой базы.");
  message("Читаем Excel…");
  const parsed = await importWorkbook(file);
  openModal("Перенос из Excel", `<p>${quantity(parsed.people, "участник", "участника", "участников")} · ${quantity(parsed.months, "месяц", "месяца", "месяцев")} · ${quantity(parsed.expenses, "расход", "расхода", "расходов")}</p>
    <div class="note">Собрано ${money(parsed.received)}<br>Потрачено ${money(parsed.spent)}<br>Остаток ${money(parsed.balance)}</div>
    <p class="hint">${parsed.waived} отметок «–» перенесены как освобождения от взноса. Участники последнего заполненного месяца остаются в составе до указанной даты ухода.</p>`,
  "Импортировать", async () => {
    if (hasLedgerEntries(ledger(await database.read()))) throw new Error("База уже содержит записи.");
    page = "month";
    followCurrent = true;
    allMonths = false;
    await commit(parsed.events, "импорт из Excel", "workbook");
    message("Книга перенесена. Суммы сходятся.");
  });
}

function updateSync(text = "") {
  syncMessage = text;
  const info = document.querySelector("#sync-info");
  if (info) info.textContent = (syncLink?.label || "Файл не выбран") + (syncMessage ? " · " + syncMessage : "");
}

async function sync(manual = false) {
  if (!syncLink || syncing || changingPreference || localSaving || !database) return;
  syncing = true;
  updateSync("Обновляется…");
  try {
    let matched = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ifHash = syncedCount === events.length ? syncedHash : "";
      const remote = await hostCall("readSync", ifHash ? { ifHash } : {});
      if (remote.unchanged && ifHash && remote.hash === ifHash) {
        const latest = await database.read();
        if (latest.length === syncedCount) {
          matched = true;
          break;
        }
        reload(latest, !dialog.open);
        syncedHash = "";
        continue;
      }
      const old = readBackup(remote.text);
      const updated = await database.append(old);
      if (updated.length !== events.length) reload(updated, !dialog.open);
      if (updated.length > old.length) {
        const text = backupText(updated);
        if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Файл синхронизации превышает 16 МБ.");
        const saved = await hostCall("writeSync", { text, hash: remote.hash });
        if (saved?.changed) {
          syncedHash = "";
          continue;
        }
        syncedHash = saved?.hash || "";
      } else {
        syncedHash = remote.hash;
      }
      syncedCount = updated.length;
      matched = true;
      break;
    }
    if (!matched) throw new Error("Файл меняется на другом устройстве. Обнови ещё раз.");
    updateSync("Последнее обновление " + formatDate(Date.now()));
    if (manual) message("Копии сверены.");
  } catch (error) {
    updateSync(error.message);
    if (manual) showError(error);
  } finally {
    syncing = false;
  }
}

async function refreshPreferenceHistory() {
  nativeHistory = await hostCall("preferenceHistory").catch(() => null) || {};
}

async function changePreference(setting, direction) {
  if (changingPreference || (setting === "sync" ? syncing : updateBusy)) throw new Error("Дождись завершения текущего действия.");
  changingPreference = true;
  try {
    if (direction === "link") {
      const selected = await hostCall("linkSync");
      if (!selected) return;
      syncLink = selected;
    } else if (direction === "unlink") {
      await hostCall("unlinkSync");
      syncLink = null;
    } else {
      await hostCall("stepPreference", { setting, direction });
      if (setting === "sync") syncLink = await hostCall("syncInfo");
      else updateInfo = await hostCall("updateInfo");
    }
    if (setting === "sync") {
      syncMessage = syncedHash = "";
      syncedCount = -1;
      scheduleRefresh();
    }
    await refreshPreferenceHistory();
  } finally {
    changingPreference = false;
    if (page === "data") render();
  }
  if (setting === "sync" && syncLink) await sync(true);
}

function selectPeriod(value, toMonthPage = false, follow = false) {
  if (!validMonth(value)) throw new Error("Выбери корректный месяц.");
  if (dialog.open) dialog.close();
  if (toMonthPage) page = "month";
  allMonths = false;
  rosterDate = "";
  followCurrent = follow;
  period = value;
  render();
  if (toMonthPage) window.scrollTo(0, 0);
}

const actions = {
  nav: key => { page = key; render(); window.scrollTo(0, 0); },
  today: () => selectPeriod(collectionPeriod(state), false, true),
  "all-months": () => { allMonths = !allMonths; render(); },
  "back-month": () => selectPeriod(moveMonth(period, -1)),
  "next-month": () => selectPeriod(moveMonth(period, 1)),
  jump: key => selectPeriod(key, true),
  undo: () => stepLedger("undo"),
  redo: () => stepLedger("redo"),
  "open-month": async () => { await commit([change(state, "month", period, {})], "открытие месяца · " + labelMonth(period)); },
  payment: editPayment,
  expense: editExpense,
  "delete-expense": deleteExpense,
  person: editPerson,
  "leave-person": leavePerson,
  "return-person": returnPerson,
  "back-roster": () => shiftRosterDate(-1),
  "next-roster": () => shiftRosterDate(1),
  "today-roster": () => chooseRosterDate(localRosterDate()),
  history,
  category: editCategory,
  "category-rate": editCategoryRate,
  "show-categories": () => { page = "data"; render(); main.querySelector("#categories").scrollIntoView(); },
  resolve: resolveConflict,
  close: () => dialog.close(),
  "add-term": () => modal.querySelector("#terms")?.insertAdjacentHTML("beforeend", periodFields({ from: rosterAsOf().slice(0, 7), to: null, role: "junior" })),
  "remove-term": (_key, button) => {
    if (modal.querySelectorAll(".term").length > 1) button.closest(".term").remove();
    else message("У участника должен быть хотя бы один период.", true);
  },
  "pick-xlsx": () => excelInput.click(),
  "pick-json": () => jsonInput.click(),
  export: async () => {
    const text = backupText(await database.read());
    if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Копия превышает 16 МБ.");
    const saved = await saveDownload("Kassa-" + todayMonth() + ".json", text);
    if (saved) message("Копия сохранена.");
  },
  "link-sync": () => changePreference("sync", "link"),
  "step-preference": key => changePreference(...key.split("/")),
  "sync-now": () => sync(true),
  "choose-update-source": () => useUpdater("chooseUpdateSource"),
  "check-stable": checkStable,
  "install-stable": installStable,
  "check-app-update": () => useUpdater("checkUpdate"),
  "unlink-sync": () => changePreference("sync", "unlink")
};

document.addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button || button.disabled) return;
  const name = button.dataset.action;
  if (!database && name !== "check-stable" && name !== "install-stable" && name !== "close") return;
  Promise.resolve().then(() => actions[name]?.(button.dataset.key, button)).catch(showError);
});

main.addEventListener("wheel", event => {
  const field = event.target.closest("#period, #roster-date");
  if (!field || event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  event.preventDefault();
  const direction = Math.sign(event.deltaY);
  if (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL) {
    if (event.timeStamp - lastMonthWheel > 220 || Math.sign(wheelDelta) !== direction) wheelDelta = 0;
    lastMonthWheel = event.timeStamp;
    wheelDelta += event.deltaY;
    if (Math.abs(wheelDelta) < 36) return;
  }
  wheelDelta = 0;
  if (field.id === "roster-date") {
    const focused = document.activeElement === field;
    shiftRosterDate(direction);
    if (focused) main.querySelector("#roster-date")?.focus({ preventScroll: true });
    return;
  }
  const next = moveMonth(period, direction);
  if (!validMonth(next)) return;
  const focused = document.activeElement === field;
  selectPeriod(next);
  if (focused) main.querySelector("#period")?.focus({ preventScroll: true });
}, { passive: false });

main.addEventListener("change", async event => {
  if (event.target.id === "roster-date") {
    try { chooseRosterDate(event.target.value); } catch (error) {
      event.target.value = rosterAsOf();
      showError(error);
    }
    return;
  }
  if (event.target.id === "collection-start-day") {
    const field = event.target;
    const day = Number(field.value);
    if (day === collectionDay(state)) return;
    field.disabled = true;
    try {
      await commit([change(state, "setting", "collectionStartDay", { day })], "день начала сбора");
      message("День начала сбора сохранён.");
    } catch (error) {
      field.value = String(collectionDay(state));
      showError(error);
    } finally { field.disabled = false; }
    main.querySelector("#collection-start-day")?.focus({ preventScroll: true });
    return;
  }
  if (event.target.id === "infographics-year") {
    infographicYear = event.target.value;
    render();
    main.querySelector("#infographics-year")?.focus({ preventScroll: true });
  }
  if (event.target.id === "period") {
    try { selectPeriod(event.target.value); } catch (error) { showError(error); }
  }
  if (event.target.id === "roster-filter") {
    rosterFilter = event.target.value;
    main.querySelector("#people-records").innerHTML = personRows();
  }
});
main.addEventListener("input", event => {
  if (event.target.id === "filter") {
    filter = event.target.value;
    main.querySelector("#month-records").innerHTML = monthlyRecords(monthDetails(state, period));
  }
  if (event.target.id === "person-filter") {
    searched = event.target.value;
    main.querySelector("#people-records").innerHTML = personRows();
  }
});
excelInput.addEventListener("change", async () => {
  const file = excelInput.files[0];
  excelInput.value = "";
  if (file) await importExcel(file).catch(showError);
});
jsonInput.addEventListener("change", async () => {
  const file = jsonInput.files[0];
  jsonInput.value = "";
  if (!file) return;
  try {
    if (file.size > MAX_BACKUP_BYTES) throw new Error("Копия превышает 16 МБ.");
    const additions = readBackup(await file.text());
    await commit(additions, "загрузка копии", "merge");
    message("Копия объединена с локальной базой.");
  } catch (error) { showError(error); }
});
function refreshOnWake() {
  if (document.hidden) return;
  refreshVisiblePeriod();
  void sync();
}

function onHistoryBackdrop(event) {
  if (event.target !== dialog || !modal.querySelector(".contribution-history")) return false;
  const bounds = dialog.getBoundingClientRect();
  return event.clientX < bounds.left || event.clientX >= bounds.right ||
    event.clientY < bounds.top || event.clientY >= bounds.bottom;
}

let pressedBackdrop = false;
dialog.addEventListener("pointerdown", event => {
  pressedBackdrop = event.isPrimary && event.button === 0 && onHistoryBackdrop(event);
});
dialog.addEventListener("pointercancel", () => { pressedBackdrop = false; });
dialog.addEventListener("click", event => {
  if (pressedBackdrop && onHistoryBackdrop(event)) dialog.close();
  pressedBackdrop = false;
});

dialog.addEventListener("close", () => {
  pressedBackdrop = false;
  if (dialog.open) return;
  modal.replaceChildren();
  if (deferredRender) {
    deferredRender = false;
    render();
  }
});
document.addEventListener("visibilitychange", () => { refreshOnWake(); scheduleRefresh(); });
window.addEventListener("focus", refreshVisiblePeriod);
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (document.hidden) return;
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  refreshTimer = setTimeout(() => {
    refreshOnWake();
    scheduleRefresh();
  }, syncLink ? Math.min(30_000, midnight - now) : midnight - now);
}
scheduleRefresh();
enableUndoShortcuts();
attachChartCursors(main);

try {
  database = await connectDatabase();
  reload(await database.read());
  database.onChange(async () => {
    try { reload(await database.read(), !dialog.open); } catch (error) { showError(error); }
  });
  if (hasHost) {
    void refreshPreferenceHistory().then(() => { if (page === "data" && !dialog.open) render(); });
    if (hasWindowsHost) {
      void hostCall("updateInfo").then(info => {
        updateInfo = info;
        if (page === "data" && !dialog.open) render();
      }).catch(() => {});
    }
    syncLink = await hostCall("syncInfo").catch(() => null);
    scheduleRefresh();
    if (syncLink) sync();
  }
} catch (error) {
  main.setAttribute("aria-busy", "false");
  main.innerHTML = heading(document.title) + `<section class="panel"><h2>Локальная база недоступна</h2><p>${safe(error.message)}</p></section>`;
}
