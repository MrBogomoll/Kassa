import { asAmount, backupText, collectEvents, collectionPeriod, categoryName, change, collectionDay, collectionStartDate, labelMonth, ledger, MAX_BACKUP_BYTES, money, monthDetails, moveMonth, rateFor, readListBackup, status, todayMonth, totals, uid, validMembershipDate, validMonth, VERSION } from "./model.mjs";
import { attachChartCursors, mountInfographics, prepareInfographics } from "./infographics.mjs";
import { windowedList } from "./large-lists.mjs";
import { checkStableRelease } from "./releases.mjs";
import { importWorkbook } from "./xlsx.mjs";
import { exportWorkbook } from "./report-xlsx.mjs";
import { displayedDebtReport } from "./debt-charts.mjs";
import { createDebtXlsx } from "./debt-xlsx.mjs";
import { connectCatalog, connectDatabase, hasHost, hasWindowsHost, hostCall, saveDownload, saveWorkbook } from "./store.mjs";
import { selectedValueButton, setupListPicker } from "./list-picker.mjs";
import { cloudInstructions, cloudPickerFields, listFilename, preferredCloud, rememberCloud } from "./cloud-files.mjs";
import { createFolderSync } from "./folder-sync.mjs";
import { createGoogleDriveSync } from "./google-drive-sync.mjs";
import { createYandexDiskSync } from "./yandex-disk-sync.mjs";
import { createSingleFileSync } from "./single-sync.mjs";
import { AUTO_SYNC_DELAY_MS, createAutoCloudSync } from "./auto-cloud-sync.mjs";
import { setupRefreshControls, setupSectionSwipes } from "./refresh-controls.mjs";
import { removedListState } from "./list-lifecycle.mjs";
import { attachDraftHistory, enableUndoShortcuts, showLedgerHistory } from "./undo-ui.mjs";
import { localRosterDate, membershipAtDate, planMembershipExit, returnMembership, rosterDayInMonth } from "./membership.mjs";
import { contributionRank, defaultParticipantSort, participantSortFields, prioritizeParticipantSort, readParticipantSort, reversePrimaryParticipantSort, sortParticipants } from "./participant-sort.mjs";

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
let catalog, activeList, availableLists = [], openingList = false, savingForm = false;
let activeCollection = collectionPeriod(state), followCurrent = true, deferredRender = false;
let displayedDay = new Date().toDateString();
let page = "month", period = activeCollection, filter = "", searched = "", rosterFilter = "all";
const participantSortKey = "kassa.participant-sort";
let participantSort = defaultParticipantSort;
try { participantSort = readParticipantSort(localStorage.getItem(participantSortKey)); } catch { /* UI preference is optional. */ }
let allMonths = false;
let rosterDate = "";
let infographicYear = "", chartIdleTask;
let syncLink, syncing = null, syncMessage = "", localSaving = false, syncTimer, toastTimer;
let refreshTimer;
let updateInfo, updateBusy = false, stableOffer;
const updateProgress = document.querySelector("#update-progress");
let nativeHistory = {}, changingPreference = false;
let cloudProvider, pendingCloud;
let folderLink, folderEngine, folderHistory = {}, folderMessage = "", folderWarnings = [];
let folderSyncPending = false;
const driveAccounts = {
  google: { name: "Google Диск", login: "Войти в Google", factory: createGoogleDriveSync },
  yandex: { name: "Яндекс Диск", login: "Войти в Яндекс", factory: createYandexDiskSync }
};
let driveProvider = "google";
let driveNameView = null;
try { if (localStorage.getItem("kassa.drive-provider") === "yandex") driveProvider = "yandex"; } catch { /* UI preference is optional. */ }
let driveBusy = false, singleEngine, lifecycleFileSync = false, removedLists = [], catalogRefreshPending = false;
let syncReady = false;
const openDataSections = new Set();
const androidHost = hasHost && !hasWindowsHost;
const swipePreference = "kassa.section-swipes";
const animationPreference = "kassa.section-animations";
let sectionSwipes = true, sectionAnimations = true, mobileTabs;
if (androidHost) {
  try { sectionSwipes = localStorage.getItem(swipePreference) !== "off"; } catch { /* Optional UI preference. */ }
  try { sectionAnimations = localStorage.getItem(animationPreference) !== "off"; } catch { /* Optional UI preference. */ }
  mobileTabs = setupSectionSwipes(main, () => sectionSwipes && !openingList, fillSection, navigateToSection, () => sectionAnimations);
}
let wheelDelta = 0, lastMonthWheel = 0;
const refreshControls = setupRefreshControls({
  android: androidHost, onRefresh: refreshData, onError: showError,
  available: () => hasHost && syncReady && !openingList && !changingPreference && !localSaving
});
const autoCloud = createAutoCloudSync({
  provider: () => driveProvider,
  canSync: id => hasHost && syncReady && driveAccounts[id].session?.connected && navigator.onLine !== false &&
    !openingList && !changingPreference && !localSaving && !driveBusy && !syncing,
  sync: id => driveAction("sync", id)
});

document.querySelector("#version").textContent = VERSION;
document.documentElement.classList.toggle("windows-layout", hasWindowsHost);
if (hasWindowsHost) setupWindowsSidebar();
document.querySelector(".brand-mark").src = document.querySelector('link[rel="icon"]').href;
const listPicker = setupListPicker({
  onSelect: id => openList(() => availableLists.find(list => list.id === id)).catch(showError),
  onCreate: createListDialog
});
listPicker.setBusy(true);

function setupWindowsSidebar() {
  const sidebar = document.querySelector("#sidebar");
  const show = document.querySelector("#show-sidebar");
  const hide = document.querySelector("#hide-sidebar");
  const compact = matchMedia("(max-width: 900px)");
  const key = "kassa.sidebar-collapsed";
  let collapsed = false;
  try { collapsed = localStorage.getItem(key) === "true"; } catch { /* Optional UI preference. */ }

  function updateButtons(open) {
    show.hidden = open && !compact.matches;
    show.setAttribute("aria-expanded", String(open));
    hide.setAttribute("aria-expanded", String(open));
  }
  function updateLayout() {
    const hadFocus = sidebar.contains(document.activeElement);
    if (sidebar.matches(":popover-open")) sidebar.hidePopover();
    if (compact.matches) sidebar.setAttribute("popover", "auto");
    else sidebar.removeAttribute("popover");
    sidebar.hidden = !compact.matches && collapsed;
    updateButtons(!compact.matches && !collapsed);
    if (hadFocus && !show.hidden) show.focus({ preventScroll: true });
  }
  function setPinned(open) {
    collapsed = !open;
    try { localStorage.setItem(key, String(collapsed)); } catch { /* Optional UI preference. */ }
    updateLayout();
  }
  show.addEventListener("click", () => {
    if (compact.matches) sidebar.showPopover({ source: show });
    else setPinned(true);
    hide.focus({ preventScroll: true });
  });
  hide.addEventListener("click", () => {
    if (compact.matches) sidebar.hidePopover();
    else setPinned(false);
    show.focus({ preventScroll: true });
  });
  sidebar.addEventListener("toggle", () => {
    if (compact.matches) updateButtons(sidebar.matches(":popover-open"));
  });
  sidebar.addEventListener("click", event => {
    if (sidebar.matches(":popover-open") && event.target.closest("button[data-action]:enabled")) {
      sidebar.hidePopover();
      show.focus({ preventScroll: true });
    }
  });
  compact.addEventListener("change", updateLayout);
  updateLayout();
}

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

function monthPicker(selected = period, id = "period") {
  const previous = validMonth(moveMonth(period, -1)) ? "" : " disabled";
  const next = validMonth(moveMonth(period, 1)) ? "" : " disabled";
  return `<div class="month-picker"><button type="button" class="button icon" aria-label="Предыдущий месяц" data-action="back-month"${previous}>‹</button>
    <div class="period-field"><input id="${id}" class="period" aria-label="Месяц кассы" title="Колёсико мыши переключает месяц" type="month" min="1900-01" max="2199-12" value="${selected}">
    ${selected ? "" : '<span aria-hidden="true" class="period-placeholder">Выбрать месяц</span>'}</div>
    <button type="button" class="button icon" aria-label="Следующий месяц" data-action="next-month"${next}>›</button></div>`;
}

function sortDirectionLabel({ field, reverse }) {
  const { label, directions } = participantSortFields[field];
  return "Изменить направление сортировки «" + label + "». Сейчас " + directions[Number(reverse)].toLowerCase() + ".";
}

function participantSortControls() {
  const primary = participantSort[0];
  const options = Object.entries(participantSortFields).map(([field, { label }]) =>
    `<option value="${field}"${field === primary.field ? " selected" : ""}>${label}</option>`).join("");
  return `<div class="participant-sort">
    <select id="participant-sort-field" class="participant-sort-field" aria-label="Сортировка"><button type="button"><selectedcontent></selectedcontent></button>${options}</select>
    <button type="button" class="button icon" data-action="reverse-participant-sort" aria-label="${safe(sortDirectionLabel(primary))}"
      title="${safe(sortDirectionLabel(primary))}">${primary.reverse ? "↓" : "↑"}</button>
    <button type="button" class="button compact" data-action="reset-participant-sort" aria-label="Сбросить сортировку" title="Сбросить сортировку"${participantSort === defaultParticipantSort ? " hidden" : ""}><span class="sort-reset-label">Сбросить</span><span class="sort-reset-icon" aria-hidden="true">↺</span></button>
  </div>`;
}

function setParticipantSort(rules) {
  participantSort = rules;
  try {
    if (rules === defaultParticipantSort) localStorage.removeItem(participantSortKey);
    else localStorage.setItem(participantSortKey, JSON.stringify(rules));
  } catch { /* UI preference is optional. */ }
  const primary = rules[0];
  const select = main.querySelector("#participant-sort-field");
  select.value = primary.field;
  const direction = main.querySelector('[data-action="reverse-participant-sort"]');
  direction.textContent = primary.reverse ? "↓" : "↑";
  direction.title = sortDirectionLabel(primary);
  direction.setAttribute("aria-label", direction.title);
  main.querySelector('[data-action="reset-participant-sort"]').hidden = rules === defaultParticipantSort;
  const monthRecords = main.querySelector("#month-records");
  const peopleRecords = main.querySelector("#people-records");
  const summaryRecords = main.querySelector("#summary-records");
  if (monthRecords) monthRecords.innerHTML = monthlyRecords(monthDetails(state, period));
  if (peopleRecords) peopleRecords.innerHTML = personRows();
  if (summaryRecords) summaryRecords.innerHTML = summaryPersonRows(totals(state));
}

function monthlyPaymentRank(row) {
  if (!row) return null;
  return row.pendingStart ? contributionRank(row.plannedDue, row.paid) : contributionRank(row.due, row.covered);
}

function quickPaymentButton(entry) {
  if (!entry.remaining) return "";
  const key = entry.id + "@" + entry.key;
  const label = safe(`Внести ${money(entry.remaining)} · ${entry.name} · ${labelMonth(entry.key)}`);
  return `<button type="button" class="button secondary quick-payment" data-action="quick-payment"
    data-key="${safe(key)}" data-amount="${entry.remaining}" title="${label}" aria-label="${label}">+</button>`;
}

function monthlyRecords(detail) {
  const query = filter.toLocaleLowerCase("ru").trim();
  const matches = detail.people.filter(entry => entry.name.toLocaleLowerCase("ru").includes(query));
  const shown = sortParticipants(matches, participantSort, entry => ({
    name: entry.name, payment: monthlyPaymentRank(entry),
    rate: detail.rate[entry.role] ?? 0, membership: entry.role ? 0 : 1
  }));
  const byRate = participantSort.some(rule => rule.field === "rate");
  if (!shown.length) return empty(query ? "Совпадений нет." : "В этом месяце в составе пока никого нет.");
  return `<div class="records"><div class="record record-header"><div>Участник</div><div>Внесено за месяц</div><div>Статус</div><div></div></div>
    ${windowedList(shown, entry => {
      const [text, tone] = status(entry);
      const rateText = byRate && entry.role ? " · " + money(detail.rate[entry.role] ?? 0) : "";
      return `<div class="record"><div><strong>${safe(entry.name)}</strong><small>${safe(categoryName(state, entry.role) + rateText)}</small></div>
      <div><b>${money(entry.paid)}</b>${detail.pendingStart ? "" : `<small>Взнос ${money(entry.due)}</small>`}
        ${entry.fromCredit ? `<small>Из переплаты ${money(entry.fromCredit)}</small>` : ""}
        ${entry.writtenOff ? `<small>Списано ${money(entry.writtenOff)}</small>` : ""}</div><div><span class="chip ${tone}">${text}</span></div>
      <div class="payment-actions">${action("Править", "payment", entry.id, "compact")}${quickPaymentButton(entry)}</div></div>`;
    }, { label: "Взносы участников" })}</div>`;
}

function renderMonth() {
  const controls = `<div class="month-controls">${monthPicker(allMonths ? "" : period)}
    <div class="period-actions">${action("Текущий", "today", "", "secondary")}
    <button type="button" class="button${allMonths ? " primary" : ""}" data-action="all-months" aria-pressed="${allMonths}">За всё время</button></div></div>`;
  const prefix = heading(allMonths ? "За всё время" : labelMonth(period), "", controls, "Месяц", "period-heading month-heading");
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
      <section class="panel participant-panel"><div class="panel-head participant-toolbar month-participant-toolbar">
      <div class="contributions-heading"><h2>Взносы</h2><p>${progressText}</p></div>
      <div class="participant-tools"><div class="filter"><input id="filter" type="search" aria-label="Поиск участника" placeholder="Поиск" value="${safe(filter)}"></div>
      ${participantSortControls()}</div></div>
      ${duePeople ? `<progress class="progress" max="${duePeople}" value="${done}" aria-label="Полностью покрытые взносы"></progress>` : ""}
      <div id="month-records">${monthlyRecords(detail)}</div>
      <div class="month-picker-bottom">${monthPicker(period, "period-bottom")}</div></section>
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
  const periodAtDate = date.slice(0, 7);
  const byPayment = participantSort.some(rule => rule.field === "payment");
  const byRate = participantSort.some(rule => rule.field === "rate");
  const payments = byPayment ? new Map(monthDetails(state, periodAtDate).people.map(row => [row.id, row])) : null;
  const rates = byRate ? rateFor(state, periodAtDate) : null;
  const paymentMonth = byPayment ? safe(labelMonth(periodAtDate)) : "";
  const matches = state.people.filter(([, person]) => person.name.toLocaleLowerCase("ru").includes(query))
    .map(([id, person]) => ({ id, person, ...membershipAtDate(person, date) }))
    .filter(({ active }) => rosterFilter === "all" || Boolean(active) === (rosterFilter === "active"));
  const shown = sortParticipants(matches, participantSort, ({ id, person, active }) => ({
    name: person.name, payment: monthlyPaymentRank(payments?.get(id)),
    rate: rates?.[active?.role] ?? 0, membership: active ? 0 : 1
  }));
  return shown.length ? windowedList(shown, ({ id, person, active, previous, next }) => {
    const parts = active ? ["В составе", categoryName(state, active.role)] : ["Вне состава"];
    if (active && rates) parts.push(money(rates[active.role] ?? 0));
    if (active?.joinedOn) parts.push("вступление " + rosterDateText(active.joinedOn));
    if (active?.leftOn) parts.push("выход " + rosterDateText(active.leftOn));
    if (!active && previous) parts.push(previous.leftOn ? "выход " + rosterDateText(previous.leftOn) :
      "последний месяц участия — " + labelMonth(moveMonth(previous.to, -1)));
    if (!active && next) parts.push("вступление — " + (next.joinedOn ? rosterDateText(next.joinedOn) : labelMonth(next.from)));
    const exit = active || previous;
    const payment = payments?.get(id);
    const paymentText = byPayment ? `<small>${paymentMonth} · ${payment ? status(payment)[0] : "Без начисления"}</small>` : "";
    return `<div class="person"><div><strong>${safe(person.name)}</strong><small class="roster-status">${safe(parts.join(" · "))}</small>${paymentText}</div>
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
    <input id="roster-date" class="roster-date" aria-label="Состав на дату" title="Колёсико мыши переключает месяц" type="date" min="1900-01-01" max="2199-12-31" value="${date}">
    <button type="button" class="button icon" aria-label="Следующий месяц" data-action="next-roster"${validMonth(moveMonth(month, 1)) ? "" : " disabled"}>›</button></div>`;
  return heading("Состав", "На " + rosterDateText(date) + " · в составе " + active + " · всего в истории " + everyone,
    `<div class="roster-calendar">${picker}${action("Сегодня", "today-roster", "", "secondary")}</div>
     <div class="period-actions">${action("Категории", "show-categories")}${action("+ Участник", "person", "", "primary")}</div>`, "Касса", "period-heading roster-heading") +
    `<section class="panel participant-panel"><div class="panel-head participant-toolbar participant-tools roster-participant-toolbar"><div class="filter"><input id="person-filter" type="search" aria-label="Поиск в составе" placeholder="Найти участника" value="${safe(searched)}"></div>
      <select id="roster-filter" class="roster-filter" aria-label="Показать участников"><button type="button"><selectedcontent></selectedcontent></button><option value="all"${rosterFilter === "all" ? " selected" : ""}>Все</option><option value="active"${rosterFilter === "active" ? " selected" : ""}>В составе</option><option value="archived"${rosterFilter === "archived" ? " selected" : ""}>Вне состава</option></select>
      ${participantSortControls()}</div><div id="people-records" class="people-records">${personRows()}</div></section>`;
}

function moneyRow(entry, personal = false) {
  const { key, remaining, fromCredit, writtenOff } = entry;
  const expected = personal ? entry.due : entry.expected;
  const received = personal ? entry.paid : entry.received;
  const label = labelMonth(key);
  const left = personal
    ? `<button type="button" class="button compact history-month" data-action="jump" data-key="${key}" aria-label="${label}" title="${label}">
        <span>${label}</span><span>${label.slice(0, 3)} ${key.slice(0, 4)}</span></button>`
    : action(label, "jump", key, "compact");
  const creditUsed = fromCredit ? `<small class="credit-applied">Из переплаты <span>${money(fromCredit)}</span></small>` : "";
  const relief = writtenOff ? `<small class="credit-applied">Списано <span>${money(writtenOff)}</span></small>` : "";
  const payment = personal ? `<td class="history-payment">${quickPaymentButton(entry)}</td>` : "";
  return `<tr><td>${left}</td><td class="numeric">${money(expected)}${creditUsed}${relief}</td><td class="numeric">${money(received)}</td><td class="numeric">${money(remaining)}</td>${payment}</tr>`;
}

function summaryHeaders(name) {
  return `<thead><tr><th scope="col">${name}</th><th scope="col" class="numeric">Начислено</th><th scope="col" class="numeric">Собрано</th><th scope="col" class="numeric">Недостача</th></tr></thead>`;
}

function summaryPersonRows(total) {
  const date = localRosterDate(), rates = rateFor(state, date.slice(0, 7));
  const byMembership = participantSort.some(rule => rule.field === "membership");
  const byRate = participantSort.some(rule => rule.field === "rate");
  const rows = state.people.map(([id, person]) => ({
    id, person, active: membershipAtDate(person, date).active,
    item: total.byPerson.get(id) || { expected: 0, received: 0, remaining: 0, credit: 0 }
  }));
  const sorted = sortParticipants(rows, participantSort, ({ person, active, item }) => ({
    name: person.name, payment: contributionRank(item.expected, item.expected - item.remaining),
    rate: rates[active?.role] ?? 0, membership: active ? 0 : 1
  }));
  return windowedList(sorted, ({ id, person, active, item }) => {
    const shortfall = item.credit ? "−" + money(item.credit) : money(item.remaining);
    const details = [byMembership ? (active ? "В составе сейчас" : "Вне состава сейчас") : "",
      byRate && active ? categoryName(state, active.role) + " · " + money(rates[active.role] ?? 0) : ""].filter(Boolean).join(" · ");
    const hint = details ? `<small class="participant-summary-detail">${safe(details)}</small>` : "";
    return `<tr><td>${action(person.name, "history", id, "compact")}${hint}</td><td class="numeric">${money(item.expected)}</td><td class="numeric">${money(item.received)}</td><td class="numeric">${shortfall}</td></tr>`;
  }, { label: "Итоги по участникам", head: summaryHeaders("Участник"), columns: 4 });
}

function renderSummary(monthHeader) {
  const total = totals(state);
  const byMonth = windowedList([...total.periods].reverse(), item => moneyRow(item),
    { label: "Итоги по месяцам", head: summaryHeaders("Период"), columns: 4 });
  const metrics = monthHeader ? monthMetrics(total, total.balance, "За всё время", coveredHint(total)) :
    `<div class="metrics summary-metrics">${metric("Остаток кассы", total.balance, "", true)}${metric("Собрано", total.received, "Взносов")}
    ${metric("Потрачено", total.spent)}${metric("Недостача", total.remaining, "После зачёта личных переплат")}</div>`;
  return (monthHeader || heading("Итоги кассы", "Все открытые месяцы")) + metrics +
    `<div class="stack"><section class="panel"><div class="panel-head"><h2>По месяцам</h2></div>${total.periods.length ? `<div class="table-scroll month-summary">${byMonth}</div>` : empty("Открой месяц или импортируй книгу.")}</section>
    <section class="panel participant-panel"><div class="panel-head participant-toolbar summary-participant-toolbar"><h2>По участникам</h2>${state.people.length ? participantSortControls() : ""}</div>
      ${state.people.length ? `<div class="table-scroll" id="summary-records">${summaryPersonRows(total)}</div>` : empty("Участников пока нет.")}</section></div>`;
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
  if (type === "debtRelief") {
    const value = versions.find(version => version.value).value;
    return "Списание долга · " + (state.items.person.get(value.person)?.name || "Участник") + " · " + rosterDateText(value.date);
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
  return `<div class="setting-row" id="categories"><div class="panel-head"><div><h3>Категории и ставки</h3>
    <p>Категорию можно выбрать для каждого периода участия.</p></div>
    ${action("+ Категория", "category", "", "compact primary")}</div>
    <div class="category-grid">${entries}</div></div>`;
}

function folderButtons() {
  const history = ["undo", "redo"].filter(key => folderHistory[key]).map(key =>
    action(key === "undo" ? "Отменить выбор папки" : "Вернуть выбор папки", "folder-step", key, "compact")).join("");
  return `<div class="panel-actions">
    ${folderLink ? action("Сверить все списки", "folder-sync", "", "primary") : ""}
    ${action(folderLink ? "Сменить папку" : "Подключить папку", "folder-choose", "", folderLink ? "" : "primary")}
    ${folderLink ? action("Отключить папку", "folder-unlink") : ""}${history}</div>`;
}

function folderStatus() {
  return `${folderLink ? `<p>Папка <strong>${safe(folderLink.label)}</strong></p>` : ""}
    <p id="folder-status" class="hint" role="status">${safe(folderMessage)}</p>
    <div id="folder-warnings" class="folder-warnings">${folderWarningDetails()}</div>`;
}

function folderWarningDetails() {
  if (!folderWarnings.length) return "";
  return `<details><summary>Что не удалось сверить (${folderWarnings.length})</summary><ul>
    ${folderWarnings.map(warning => `<li>${safe(warning)}</li>`).join("")}</ul></details>`;
}

function driveIdentityContent() {
  const revealed = driveNameView !== null && !driveNameView.failed;
  const label = revealed ? "Скрыть имя аккаунта" : "Показать имя аккаунта";
  const eye = revealed
    ? '<path d="m3 3 18 18M10.6 5.2a11.1 11.1 0 0 1 1.4-.1c6 0 10 6.9 10 6.9a17.4 17.4 0 0 1-3.2 3.8M6.3 6.3A18 18 0 0 0 2 12s4 6.9 10 6.9c1.8 0 3.5-.6 5-1.5M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'
    : '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>';
  return `<p class="hint">Аккаунт подключён</p>
    <div class="drive-identity-row"><span aria-live="polite">${revealed
      ? safe(driveNameView.name || "Получаем имя…")
      : '<span aria-hidden="true">••••••••</span>'}</span>
      <button type="button" class="drive-eye" data-action="drive-name" aria-label="${label}" title="${label}" aria-pressed="${revealed}"${driveBusy && !revealed ? " disabled" : ""}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${eye}</svg>
      </button></div>
    ${driveNameView?.failed ? '<small role="status">Не удалось получить имя. Проверь интернет и нажми на глазок ещё раз.</small>' : ""}`;
}

function refreshDriveIdentity() {
  const identity = main.querySelector("#drive-identity");
  if (!identity) return;
  const focused = identity.contains(document.activeElement);
  identity.innerHTML = driveIdentityContent();
  if (focused) identity.querySelector("button").focus({ preventScroll: true });
}

async function toggleDriveName() {
  const account = driveAccounts[driveProvider];
  if (!account.session?.connected || (driveBusy && !driveNameView)) return;
  if (driveNameView && !driveNameView.failed) {
    driveNameView = null;
    refreshDriveIdentity();
    return;
  }
  const view = { name: account.session.account || "", failed: false };
  driveNameView = view;
  refreshDriveIdentity();
  if (view.name) return;
  const session = await hostCall(driveProvider + "Status", { resolveAccount: true }).catch(() => null);
  if (driveNameView !== view) return;
  if (session?.connected === false) {
    account.session = session;
    driveNameView = null;
    refreshDrivePanel();
    return;
  }
  view.name = session?.account || "";
  view.failed = !view.name;
  if (view.name) account.session = session;
  refreshDriveIdentity();
}

function drivePanelContent() {
  const account = driveAccounts[driveProvider];
  const session = account.session || {};
  const disabled = driveBusy ? " disabled" : "";
  const options = Object.entries(driveAccounts).map(([id, drive]) =>
    `<option value="${id}"${id === driveProvider ? " selected" : ""}>${drive.name}</option>`).join("");
  return `<div class="drive-controls"><label class="filter" for="drive-provider"><span>Облако</span>
    <select id="drive-provider"${disabled}>${options}</select></label>
    <div class="panel-actions">${session.connected
      ? `<button type="button" class="button primary" data-action="drive-sync"${disabled}>Синхронизировать все списки</button>
         <button type="button" class="button" data-action="drive-sign-out"${disabled}>Выйти из аккаунта</button>`
      : `<button type="button" class="button primary" data-action="drive-sign-in"${disabled}>${account.login}</button>`}</div></div>
    ${session.connected ? `<div id="drive-identity" class="drive-identity">${driveIdentityContent()}</div>` : ""}
    <p class="hint" role="status">${safe(account.message || session.reason)}</p>
    ${account.warnings?.length ? `<details><summary>Что не удалось сверить (${account.warnings.length})</summary><ul>
      ${account.warnings.map(item => `<li>${safe(item)}</li>`).join("")}</ul></details>` : ""}`;
}

function refreshDrivePanel() {
  const panel = document.querySelector("#drive-panel");
  if (panel) panel.innerHTML = drivePanelContent();
}

function cloudChanged() {
  const account = driveAccounts[driveProvider];
  if (!hasHost || account.session?.connected === false) return;
  autoCloud.changed(driveProvider);
  if (account.session?.connected) {
    account.message = navigator.onLine === false ? "Сохранено на устройстве. Ждём подключения к интернету." :
      "Изменения сохранены. Синхронизация через 5 секунд.";
    refreshDrivePanel();
  }
}

async function refreshData() {
  const id = driveProvider, account = driveAccounts[id];
  if (!account.session) await account.statusReady;
  if (account.session?.connected) {
    const ok = await autoCloud.syncNow(id);
    message(ok ? "Данные обновлены · " + account.name : account.warnings?.[0] || account.message || "Не удалось обновить данные.", !ok);
    return;
  }
  if (folderLink || syncLink) {
    await sync(true);
    return;
  }
  if (lifecycleFileSync) {
    const entries = await catalog.syncEntries();
    for (const entry of entries) {
      if (entry.listLifecycle && !entry.hidden && await hostCall("syncInfo", { listId: entry.id })) {
        await sync(true);
        return;
      }
    }
  }
  page = "data";
  render();
  window.scrollTo(0, 0);
  message("Для обновления подключи облако, папку или файл в разделе «Синхронизация».");
}

async function driveAction(operation, id = driveProvider) {
  if (driveBusy || !catalog || id !== driveProvider) return false;
  const account = driveAccounts[id];
  if (operation !== "sync") driveNameView = null;
  driveBusy = true;
  refreshControls.setBusy(true);
  account.sessionTouched = true;
  account.warnings = [];
  account.message = { login: "Открываем вход…", logout: "Выходим из аккаунта…", sync: "Сверяем списки…" }[operation];
  refreshDrivePanel();
  try {
    if (operation === "sync") {
      if (syncing) await syncing;
      const { lists, warnings, changedIds } = await account.engine.run();
      await refreshSyncedLists(changedIds);
      account.warnings = warnings;
      account.message = `${formatDate(Date.now())} · Сверено списков: ${lists}.${warnings.length ? " Проверь сообщения ниже." : ""}`;
      return !warnings.length;
    } else if (operation === "login") {
      const session = await hostCall(id + "SignIn");
      if (session) account.session = session;
      account.message = account.session?.connected ? "" : "Вход отменён.";
    } else {
      await hostCall(id + "SignOut");
      account.session = { connected: false };
      autoCloud.forget(id);
      account.engine = account.factory({ hostCall, catalog, connectDatabase });
      account.message = "Выход выполнен. Списки сохранены на устройстве.";
    }
  } catch (error) {
    account.message = error.message || "Не удалось связаться с облаком.";
    driveNameView = null;
    account.session = await hostCall(id + "Status").catch(() => account.session) || {};
    return false;
  } finally {
    driveBusy = false;
    refreshControls.setBusy(Boolean(syncing));
    autoCloud.resume();
    refreshDrivePanel();
    if (folderSyncPending || lifecycleFileSync) scheduleSavedSync();
  }
}

function dataSection(key, title, body, standalone = false) {
  return `<details class="${standalone ? "panel data-section" : "data-section inset-section"}" data-section="${key}"${openDataSections.has(key) ? " open" : ""}>
    <summary>${safe(title)}</summary><div class="data-section-body">${body}</div></details>`;
}

function fileSyncTools() {
  const single = !folderLink && activeList ? `<div class="setting-row"><h3>Файл одного списка</h3>
    <p>${syncLink ? `Список «${safe(activeList.name)}» связан с выбранным файлом.` : "Создай файл для этого списка или открой существующий JSON для двустороннего обмена."}</p>
    <p id="sync-info" class="hint" role="status">${safe(syncLink?.label || "")}${syncMessage ? " · " + safe(syncMessage) : ""}</p>
    <div class="panel-actions">${syncLink
      ? action("Сверить файл", "sync-now", "", "secondary") + action("Сменить файл", "cloud-open") + action("Отключить файл", "unlink-sync")
      : action("Создать файл", "cloud-create") + action("Открыть файл", "cloud-open")}${preferenceButtons("sync")}</div></div>` : "";
  return dataSection("files", "Синхронизация через проводник", `<p>Выбери общую папку или файл в системном проводнике. «Касса» проверяет их каждые 30 секунд, пока приложение открыто.</p>
    ${cloudPickerFields(cloudProvider || "onedrive", hasWindowsHost)}
    <div class="setting-row"><h3>Папка всех списков</h3>${folderStatus()}${folderButtons()}</div>${single}`);
}

function listSettings() {
  const day = collectionDay(state);
  return dataSection("settings", "Взносы и категории", `<label class="filter" for="collection-start-day"><span>День начала сбора</span>
    <select id="collection-start-day" aria-describedby="collection-day-hint">
    ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${day === i + 1 ? " selected" : ""}>${i + 1}</option>`).join("")}</select></label>
    <p id="collection-day-hint" class="hint">Если в месяце нет выбранного числа, взносы начисляются с последнего дня месяца.</p>
    ${renderCategories()}`, true);
}

function listManagement() {
  const removed = removedLists.map(list => `<div class="person"><div><strong>${safe(list.name)}</strong>
    <small>${list.state === "hidden" ? "Скрыт на этом устройстве" : "В корзине"}</small></div>
    ${action("Восстановить", "restore-list", list.id, "compact")}</div>`).join("");
  return `<section class="panel"><div class="panel-head"><div><h2>Списки и копии</h2>
    <p>${activeList ? `Выбран список «${safe(activeList.name)}».` : "На этом устройстве нет открытых списков."}</p></div></div>
    <div class="panel-actions">${activeList ? action("Создать копию", "export") : action("Создать список", "new-list", "", "primary")}
    ${action("Загрузить копию", "pick-json")}${activeList && !hasLedgerEntries() ? action("Импортировать Excel", "pick-xlsx") : ""}
    ${activeList ? action("Экспорт в Excel", "export-xlsx", "", "secondary") + action("Удалить список", "remove-list", activeList.id, "danger") : ""}</div>
    ${removed ? dataSection("trash", "Скрытые и удалённые (" + removedLists.length + ")", removed) : ""}</section>`;
}

async function exportDebts(_key, button) {
  const report = displayedDebtReport(button);
  const list = activeList;
  if (!report || !list || button.disabled) return;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    const bytes = await createDebtXlsx({ ...report, listName: list.name });
    if (activeList !== list || !main.contains(button)) return;
    const period = report.year === "all" ? "всё-время" : report.year;
    const filename = listFilename(list) + "-Долги-" + period + "-" + report.asOf + ".xlsx";
    if (await saveWorkbook(filename, bytes)) message("Отчёт по долгам сохранён.");
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

function exportExcelDialog() {
  const owner = database, list = activeList;
  openModal("Экспорт в Excel", `<p>В книгу «${safe(list.name)}» войдут все открытые месяцы, имена участников, их взносы, долги и расходы с описаниями.</p>
    ${state.conflicts.length ? '<p class="hint">В списке есть разные версии записей. В отчёт попадут суммы, которые сейчас показывает «Касса».</p>' : ""}
    <label>Запас для ведения кассы в Excel
      <select name="reserve">
        <option value="0">Только отчёт на сегодня</option>
        <option value="1">1 год и 10 новых участников</option>
        <option value="5" selected>5 лет и 30 новых участников</option>
        <option value="10">10 лет и 100 новых участников</option>
      </select>
    </label>
    <label class="checkbox"><input type="checkbox" name="notes">Добавить примечания к взносам</label>
    <p class="hint">На листе «Памятка» есть инструкция для нового ответственного. Изменения в Excel останутся в файле. Для восстановления списка используй «Создать копию».</p>`,
  "Сохранить .xlsx", async (data, form) => {
    form.querySelector('[type="submit"]').textContent = "Подготовка…";
    try {
      const current = ledger(await owner.read());
      const now = new Date();
      const bytes = await exportWorkbook(current, list.name, { now, notes: data.has("notes"), reserve: Number(data.get("reserve")) });
      if (database !== owner || !dialog.open || !modal.contains(form)) return;
      const saved = await saveWorkbook(listFilename(list) + "-" + localRosterDate(now) + ".xlsx", bytes);
      if (saved) message("Отчёт Excel сохранён.");
    } finally {
      form.querySelector('[type="submit"]').textContent = "Сохранить .xlsx";
    }
  });
}

function renderData() {
  const conflicts = state.conflicts.map((item, index) =>
    `<div class="person"><div><strong>${safe(conflictLabel(item))}</strong><small>${item.versions.length} версии</small></div>
    ${action("Сравнить", "resolve", String(index), "compact")}</div>`).join("");
  return heading("Данные") + `<div class="stack">
    ${conflicts ? `<section class="panel"><div class="panel-head"><div><h2>Разные версии записей</h2><p>Выбери, какие изменения оставить.</p></div></div>${conflicts}</section>` : ""}
    ${hasHost ? `<section class="panel cloud-panel"><h2>Синхронизация</h2><p>Изменения отправляются в выбранное облако через 5 секунд после последней правки. Чтобы получить их на другом устройстве, нажми «Обновить данные» вверху.</p>
      <div id="drive-panel">${drivePanelContent()}</div>${fileSyncTools()}</section>` : ""}
    ${listManagement()}${activeList ? listSettings() : ""}
    ${androidHost ? dataSection("navigation", "Навигация", `<label class="checkbox"><input type="checkbox" id="section-swipes"${sectionSwipes ? " checked" : ""}>Переключать разделы свайпом</label>
      <label class="checkbox"><input type="checkbox" id="section-animations"${sectionAnimations ? " checked" : ""}>Анимации переходов</label>`, true) : ""}
    ${renderUpdatePanel()}</div>`;
}

function preferenceButtons(setting) {
  const history = nativeHistory[setting];
  if (!history) return "";
  const item = setting === "sync" ? "выбор файла" : "выбор папки";
  return ["undo", "redo"].filter(direction => history[direction]).map(direction => {
    const label = (direction === "undo" ? "Отменить " : "Вернуть ") + item;
    return `<button type="button" class="button compact" data-action="step-preference" data-key="${setting}/${direction}"${history[direction] && !changingPreference ? "" : " disabled"}>${label}</button>`;
  }).join("");
}

function placeUpdateProgress() {
  const view = dialog.open && modal.querySelector("#stable-update");
  const parent = view || document.body;
  if (updateProgress.parentNode !== parent) parent.append(updateProgress);
}

function showDownloadProgress(percent) {
  if (!Number.isInteger(percent) || percent < -1 || percent > 100) return;
  updateProgress.hidden = percent < 0;
  if (percent < 0) return;
  placeUpdateProgress();
  const ring = updateProgress.querySelector(".update-ring");
  ring.style.setProperty("--fill", percent + "%");
  ring.setAttribute("aria-valuenow", percent);
  ring.firstElementChild.textContent = percent + "%";
  const phase = updateProgress.querySelector(".update-phase");
  const label = percent === 100 ? "Проверяем файл…" : "Скачиваем обновление…";
  if (phase.textContent !== label) phase.textContent = label;
}

window.addEventListener("kassa-update-progress", event => showDownloadProgress(event.detail));

function stableUpdateButton() {
  return `<button type="button" class="button" data-action="check-stable"${updateBusy ? " disabled" : ""}>Проверить обновления</button>`;
}

function renderUpdatePanel() {
  return `<section class="panel"><h2>Обновления приложения</h2><p class="hint">Версия ${VERSION}</p>
    <div class="panel-actions">${stableUpdateButton()}</div>${localUpdateSettings()}</section>`;
}

function localUpdateSettings() {
  if (!hasWindowsHost) return "";
  const source = updateInfo?.source || "Загрузки";
  const disabled = updateBusy ? " disabled" : "";
  const installHint = updateInfo?.installed === false ? "Запусти установщик один раз, чтобы обновляться из приложения." :
    "Сохрани новый установщик в указанную папку, затем проверь обновления.";
  return dataSection("updates", "Локальные обновления Windows", `<p>${installHint}</p>
    <p class="hint">Папка обновлений · <span id="update-source">${safe(source)}</span></p>
    <div class="panel-actions"><button type="button" class="button primary" data-action="check-app-update"${disabled}>Проверить в папке</button>
    <button type="button" class="button" data-action="choose-update-source"${disabled}>Выбрать папку</button>${preferenceButtons("source")}</div>`);
}

function setUpdateBusy(busy) {
  updateBusy = busy;
  if (!busy) resumeCatalogRefresh();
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
      showUpdateState(view, "Последняя стабильная версия на GitHub — " + release.version + ". Обновление не требуется.");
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
  showUpdateState(view, "Обновление до версии " + version);
  showDownloadProgress(0);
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
  } finally { showDownloadProgress(-1); setUpdateBusy(false); }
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
  if (page !== "data") driveNameView = null;
  for (const button of document.querySelectorAll(".navigation button")) {
    if (button.dataset.action === "nav") button.disabled = !database && button.dataset.key !== "data";
    if (button.dataset.key === page) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  mobileTabs?.updateHighlight();
  fillSection(main, page);
  warmChartView();
  main.setAttribute("aria-busy", "false");
}

function sectionNotice(key) {
  return state.conflicts.length && key !== "data" ?
    `<div class="note warning noticebar">Есть расхождения между копиями. ${action("Посмотреть", "nav", "data", "compact")}</div>` : "";
}

// Prepare the next chart screen only during spare time on an adjacent tab.
function warmChartView() {
  if (!androidHost || !window.requestIdleCallback || chartIdleTask != null ||
      !["summary", "data"].includes(page) || !state.orderedMonths.length) return;
  chartIdleTask = requestIdleCallback(deadline => {
    chartIdleTask = null;
    if (!document.hidden && !openingList && !dialog.open && deadline.timeRemaining() > 10 &&
        ["summary", "data"].includes(page)) {
      prepareInfographics(state, infographicYear, sectionNotice("infographics"));
    }
  });
}

function fillSection(target, key) {
  const views = { month: renderMonth, people: renderPeople, summary: renderSummary,
    data: renderData };
  const alert = sectionNotice(key);
  if (key === "infographics") mountInfographics(target, state, infographicYear, alert);
  else target.innerHTML = alert + views[key]();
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
  const liveRoster = page === "people" && !rosterDate && followCurrent;
  const summaryPage = page === "summary" || (page === "month" && allMonths);
  const liveSummary = summaryPage && participantSort.some(rule => rule.field === "membership" || rule.field === "rate");
  const refreshMembership = (liveRoster || liveSummary || page === "infographics") && displayedDay !== day;
  displayedDay = day;
  if (!updateCollectionPeriod() && !refreshMembership) return;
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
  const historyView = dialog.open && modal.querySelector(".contribution-history");
  deferredRender = !redraw || Boolean(historyView);
  refreshHistoryButtons();
  if (historyView) fillHistory(historyView);
  else if (redraw) {
    const list = main.querySelector("#month-records kassa-rows");
    const top = list?.scrollTop;
    render();
    if (list) main.querySelector("#month-records kassa-rows")?.restorePosition(list, top);
  }
}

async function writeLocal(operation) {
  if (openingList) throw new Error("Список открывается. Повтори действие после загрузки.");
  if (localSaving) throw new Error("Сохраняется предыдущая запись.");
  localSaving = true;
  refreshHistoryButtons();
  try {
    const before = events.length;
    const saved = await operation();
    if (saved.length !== before) cloudChanged();
    reload(saved);
    if (folderLink || syncLink) folderSyncPending = true;
    scheduleSavedSync();
  } finally {
    localSaving = false;
    refreshHistoryButtons();
    resumeCatalogRefresh();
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
  const head = `<div class="dialog-head"><h2 id="modal-title">${safe(title)}</h2>${action("Закрыть", "close", "", "compact")}</div>`;
  if (dialog.open) dialog.close();
  const content = onSubmit ? `<form class="dialog-form">${body}
    <p class="form-error" role="alert" hidden></p><footer>${extra}${action("Отмена", "close")}<button class="button primary" type="submit">${safe(submitLabel)}</button></footer></form>` : body;
  modal.innerHTML = typeof content === "function" ? content(head) : head + content;
  if (onSubmit) {
    const form = modal.querySelector("form");
    attachDraftHistory(form);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (savingForm || openingList) return;
      savingForm = true;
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
        savingForm = false;
        button.disabled = false;
      }
    });
  }
  dialog.showModal();
  if (!updateProgress.hidden) placeUpdateProgress();
}

// Several months can be tapped before IndexedDB has finished the first write.
// Resolve each key against the newly settled ledger, never against the selected month.
let quickPayments = Promise.resolve();
function quickPayment(key, button) {
  const owner = database;
  const split = key.lastIndexOf("@");
  const id = key.slice(0, split), month = key.slice(split + 1);
  button.disabled = true;
  quickPayments = quickPayments.then(async () => {
    if (database !== owner) return;
    const entry = monthDetails(state, month).people.find(row => row.id === id);
    if (!entry?.remaining) return;
    if (entry.remaining !== Number(button.dataset.amount))
      throw new Error("Сумма взноса изменилась. Проверь остаток и нажми ещё раз.");
    if (state.conflicts.some(item => item.type === "payment" && item.key === key))
      throw new Error("Сначала выбери версию этого взноса в разделе «Данные».");
    await commit([change(state, "payment", key, {
      person: id, month, paid: entry.paid + entry.remaining, waived: entry.waived, note: entry.note
    })], "взнос · " + entry.name + " · " + labelMonth(month));
  }).catch(error => {
    const alert = dialog.open && modal.querySelector(".contribution-history .form-error");
    if (!alert) return showError(error);
    alert.textContent = error.message;
    alert.hidden = false;
  }).finally(() => { button.disabled = false; });
  return quickPayments;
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
  return selectedValueButton + [...state.categories, ["unset", { name: categoryName(state, "unset") }]].map(([role, category]) =>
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

function currentPersonVersion(id, book = state) {
  return (book.groups.get("person/" + id) || []).map(event => event.id).join(",");
}

function checkPersonVersion(id, originalVersion, book = state) {
  if (currentPersonVersion(id, book) !== originalVersion) throw new Error("Запись участника изменилась. Открой её ещё раз.");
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
  const writeOff = state.items.debtRelief.has(id + "@" + term.leftOn);
  const next = person.terms[person.terms.indexOf(term) + 1];
  openModal((term.to ? "Изменить дату выхода · " : "Вывести из состава · ") + person.name,
    `<label><span>Дата выхода</span>${membershipDateInput("leftOn", existingDate, true)}</label>
    <p class="hint">С этой даты участник будет вне состава.</p>
    <label class="checkbox"><input type="checkbox" name="chargeExitMonth"${charged ? " checked" : ""}>Начислить взнос за месяц выхода</label>
    <p id="exit-charge-hint" class="note" aria-live="polite"></p>
    <label class="checkbox"><input type="checkbox" name="writeOffDebt"${writeOff ? " checked" : ""} aria-describedby="exit-debt-hint">Списать долг</label>
    <p id="exit-debt-hint" class="note" aria-live="polite"></p>`,
    "Сохранить", async data => {
      const left = data.get("leftOn");
      await writeLocal(async () => {
        const latest = await database.read();
        const book = ledger(latest);
        checkPersonVersion(id, originalVersion, book);
        const currentTerm = book.items.person.get(id).terms[person.terms.indexOf(term)];
        const { additions } = planMembershipExit(book, latest, id, currentTerm, left,
          data.has("chargeExitMonth"), data.has("writeOffDebt"));
        return database.append(additions, "дата выхода · " + person.name, "edit");
      });
      chooseRosterDate(left);
      message("Выход сохранён · " + rosterDateText(left));
    });
  const form = modal.querySelector("form");
  function previewCharge() {
    const left = form.elements.leftOn.value;
    const month = left.slice(0, 7);
    const charge = form.elements.chargeExitMonth.checked;
    const forgive = form.elements.writeOffDebt.checked;
    const label = validMonth(month) ? labelMonth(month) : "Месяц выхода";
    form.querySelector("#exit-charge-hint").textContent = validMonth(month) && next?.from === month ?
      label + " — один взнос по категории следующего периода." :
      label + (charge ? " — взнос начисляется полностью." : " — взнос не начисляется.");
    const debtHint = form.querySelector("#exit-debt-hint");
    debtHint.textContent = "Укажи дату выхода, чтобы увидеть сумму долга.";
    if (!validMembershipDate(left)) return;
    try {
      checkPersonVersion(id, originalVersion);
      const currentPerson = state.items.person.get(id);
      const currentTerm = currentPerson.terms[person.terms.indexOf(term)];
      const { amount } = planMembershipExit(state, events, id, currentTerm, left, charge, forgive);
      debtHint.textContent = (forgive ? "Будет списано " : "Останется к оплате ") + money(amount) + ".";
    } catch (error) { debtHint.textContent = error.message; }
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
  openModal(person.name, head => `<div class="contribution-history history-scroll" data-person="${safe(id)}"
      role="region" aria-label="История взносов по месяцам" tabindex="0">
    ${head}
    <div class="history-summary">
      <div class="contribution-totals" aria-live="polite"></div>
      <p class="form-error" role="alert" hidden></p>
    </div>
    <p class="hint">Взносы по всем открытым месяцам. Освобождения учтены в начислениях.</p>
    <div class="history-rows"></div>
  </div>`);
  const view = modal.querySelector(".contribution-history");
  fillHistory(view);

  // Keep the table heading below the pinned content, even after rotation
  // or a payment that changes the number of lines in the totals.
  const title = view.querySelector(".dialog-head");
  const summary = view.querySelector(".history-summary");
  const sizes = new ResizeObserver(() => {
    const available = view.clientHeight - 108; // Leave room for column headings and a payment row.
    const titleHeight = title.offsetHeight;
    const combined = titleHeight + summary.offsetHeight;
    view.classList.toggle("pin-title", titleHeight <= available);
    view.classList.toggle("pin-summary", combined <= available);
    view.style.setProperty("--title-height", titleHeight + "px");
    view.style.setProperty("--pinned-height", (combined <= available ? combined : titleHeight <= available ? titleHeight : 0) + "px");
  });
  for (const element of [view, title, summary]) sizes.observe(element, { box: "border-box" });
  dialog.addEventListener("close", () => sizes.disconnect(), { once: true });
}

function fillHistory(view) {
  const item = totals(state).byPerson.get(view.dataset.person);
  const rows = [...(item?.history || [])].reverse();
  const head = '<thead><tr><th>Месяц</th><th class="numeric">Взнос</th><th class="numeric">Внесено</th><th class="numeric">Долг</th><th class="history-payment" aria-label="Внести остаток"></th></tr></thead>';
  const top = view.scrollTop;
  const list = view.querySelector("kassa-rows");
  view.querySelector(".contribution-totals").innerHTML = contributionTotals(item?.remaining ?? 0, item?.received ?? 0, "", item?.credit ?? 0);
  view.querySelector(".form-error").hidden = true;
  view.querySelector(".history-rows").innerHTML = rows.length ? windowedList(rows, entry => moneyRow(entry, true),
    { head, columns: 5, label: "История по месяцам" }) : empty("Истории взносов пока нет.");
  if (list) view.querySelector("kassa-rows")?.restorePosition(list, top);
  else view.scrollTop = top;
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
  if (type === "debtRelief") return "Списано " + money(value.months.reduce((sum, entry) => sum + entry.amount, 0));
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
  const owner = database;
  const parsed = await importWorkbook(file);
  if (owner !== database || openingList) return;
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

function sync(manual = false) {
  if (syncing) return syncing;
  if (!hasHost || !catalog || !(syncLink || folderLink || lifecycleFileSync) || changingPreference || localSaving || openingList || driveBusy) return;
  clearTimeout(syncTimer);
  syncTimer = null;
  folderSyncPending = false;
  refreshControls.setBusy(true);
  syncing = (async () => {
    if (folderLink) await syncFolderLists(manual);
    if ((!folderLink && syncLink) || lifecycleFileSync) await syncCurrentList(manual && !folderLink);
  })().finally(() => {
    syncing = null;
    refreshControls.setBusy(driveBusy);
    autoCloud.resume();
    if (folderSyncPending && !changingPreference) scheduleSavedSync();
  });
  return syncing;
}

function scheduleSavedSync() {
  clearTimeout(syncTimer);
  if (syncLink || folderLink || lifecycleFileSync) syncTimer = setTimeout(() => { syncTimer = null; void sync(); }, AUTO_SYNC_DELAY_MS);
}

function updateFolderStatus(text, warnings) {
  folderMessage = text;
  folderWarnings = warnings;
  const status = document.querySelector("#folder-status");
  if (status) status.textContent = text;
  const details = document.querySelector("#folder-warnings");
  if (details) details.innerHTML = folderWarningDetails();
}

async function syncFolderLists(manual) {
  try {
    if (manual || !folderMessage) updateFolderStatus("Сверяются списки…", []);
    const { lists, warnings, changedIds } = await folderEngine.run(folderLink);
    await refreshSyncedLists(changedIds);
    updateFolderStatus(`Сверка ${formatDate(Date.now())} · списков сверено: ${lists}`, warnings);
    if (manual) message(warnings.length ? "Часть файлов требует внимания." : "Списки сверены.", Boolean(warnings.length));
  } catch (error) {
    updateFolderStatus(error.message || "Не удалось сверить папку.", []);
    if (manual) showError(error);
  }
}

async function refreshSyncedLists(changedIds) {
  if (!changedIds.length) return;
  await reconcileCatalog();
  if (activeList && changedIds.includes(activeList.id)) {
    const owner = database;
    const latest = await owner.read();
    if (database === owner && latest !== events) reload(latest, !dialog.open);
  }
}

function chooseFolder() {
  openModal("Подключить папку всех списков?", `<p>Все списки с этого устройства будут сохранены в выбранной папке. Списки из папки появятся в «Кассе».</p>
    <p class="hint">На другом устройстве выбери ту же папку. У каждого, кто имеет к ней доступ, будут видны участники и суммы.</p>`,
    "Подключить папку", () => changeFolder("choose"));
}

async function changeFolder(direction) {
  if (openingList || changingPreference || localSaving || driveBusy) throw new Error("Дождись завершения текущего действия.");
  changingPreference = true;
  try {
    if (syncing) await syncing;
    if (direction === "choose") {
      const selected = await hostCall("folderChoose", { provider: cloudProvider || "onedrive" });
      if (!selected) return;
      folderLink = selected;
    } else {
      if (direction === "unlink") await hostCall("folderUnlink");
      else await hostCall("folderStep", { direction });
      folderLink = await hostCall("folderInfo");
    }
    folderHistory = await hostCall("folderHistory").catch(() => ({}));
    folderSyncPending = false;
    folderMessage = syncMessage = "";
    folderWarnings = [];
    scheduleRefresh();
  } finally {
    changingPreference = false;
    resumeCatalogRefresh();
    if (page === "data") render();
  }
  if (folderLink) await sync(true);
  else if (syncLink) void sync();
}

async function syncCurrentList(manual) {
  if (manual) updateSync("Сверяем файл…");
  try {
    const result = await singleEngine.run(folderLink ? null : activeList?.id || null);
    await refreshSyncedLists(result.changedIds);
    const warning = result.warnings.join(" · ");
    const notice = warning || "Последняя сверка " + formatDate(Date.now());
    if (syncLink) updateSync(notice);
    if (manual) message(warning || "Файл сверен.", Boolean(warning));
    if (warning && !syncLink) { folderWarnings = [...new Set([...folderWarnings, ...result.warnings])]; updateFolderStatus(folderMessage, folderWarnings); }
  } catch (error) {
    updateSync(error.message);
    if (manual) showError(error);
  }
}

async function refreshPreferenceHistory() {
  const owner = activeList;
  const history = await hostCall("preferenceHistory", { listId: owner?.id || "default" }).catch(() => null);
  if (owner === activeList) nativeHistory = history || {};
}

async function changePreference(setting, direction) {
  if (changingPreference || (setting === "sync" ? syncing : updateBusy)) throw new Error("Дождись завершения текущего действия.");
  changingPreference = true;
  try {
    if (direction === "unlink") {
      await hostCall("unlinkSync", { listId: activeList.id });
      syncLink = null;
    } else {
      await hostCall("stepPreference", { listId: activeList?.id || "default", setting, direction });
      if (setting === "sync") syncLink = await hostCall("syncInfo", { listId: activeList.id });
      else updateInfo = await hostCall("updateInfo");
    }
    if (setting === "sync") {
      syncMessage = "";
      singleEngine.invalidate(activeList.id);
      scheduleRefresh();
    }
    await refreshPreferenceHistory();
  } finally {
    changingPreference = false;
    resumeCatalogRefresh();
    if (page === "data") render();
  }
  if (setting === "sync" && syncLink) await sync(true);
}

function discardCloudSelection() {
  const ticket = pendingCloud?.ticket;
  pendingCloud = null;
  if (ticket) void hostCall("cloudCancel", { ticket }).catch(() => {});
}

async function connectCloudFile(create) {
  if (changingPreference || openingList || localSaving) return;
  const provider = cloudProvider;
  changingPreference = true;
  try {
    if (syncing) await syncing;
    if (create) {
      const text = backupText(await database.read(), activeList, activeList.listLifecycle);
      if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Копия превышает 16 МБ.");
      const link = await hostCall("cloudCreate", {
        provider, listId: activeList.id, text, filename: listFilename(activeList) + ".json"
      });
      if (!link) return;
      syncLink = link;
      rememberCloud(activeList.id, provider);
      syncMessage = "";
      singleEngine.invalidate(activeList.id);
      scheduleRefresh();
      await refreshPreferenceHistory();
    } else {
      const file = await hostCall("cloudPick", { provider });
      if (!file) return;
      try {
        const backup = readListBackup(file.text);
        const note = backup.listLifecycle % 2 === 1 ? "В файле список отмечен для удаления. При загрузке будет учтена эта отметка." :
          "«Касса» будет сверять этот список с выбранным файлом.";
        openModal("Подключить список «" + backup.list.name + "»?", `<p>${safe(note)}</p><p class="hint">${safe(file.label)}</p>`, "Подключить", async () => {
          await receiveListBackup(backup, { ticket: file.ticket, provider, list: backup.list });
          pendingCloud = null;
        });
        pendingCloud = { ticket: file.ticket };
      } catch (error) {
        void hostCall("cloudCancel", { ticket: file.ticket }).catch(() => {});
        throw error;
      }
      return;
    }
  } finally {
    changingPreference = false;
    resumeCatalogRefresh();
    if (page === "data") render();
  }
  await sync(true);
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

function pickMonth(value, control) {
  const bottom = control.closest(".month-picker-bottom");
  const y = bottom?.getBoundingClientRect().top;
  selectPeriod(value);
  if (!bottom) return;
  const next = main.querySelector(".month-picker-bottom");
  if (next) window.scrollBy(0, next.getBoundingClientRect().top - y);
  else window.scrollTo(0, 0);
}

function navigateToSection(key) {
  if (openingList || (!database && !catalog)) return;
  page = key;
  render();
  window.scrollTo(0, 0);
}

const actions = {
  nav: (key, button) => {
    if (mobileTabs && button.closest(".navigation")) mobileTabs.select(button);
    else navigateToSection(key);
  },
  today: () => selectPeriod(collectionPeriod(state), false, true),
  "all-months": () => { allMonths = !allMonths; render(); },
  "back-month": (_, button) => pickMonth(moveMonth(period, -1), button),
  "next-month": (_, button) => pickMonth(moveMonth(period, 1), button),
  jump: key => selectPeriod(key, true),
  undo: () => stepLedger("undo"),
  redo: () => stepLedger("redo"),
  "open-month": async () => { await commit([change(state, "month", period, {})], "открытие месяца · " + labelMonth(period)); },
  payment: editPayment,
  "quick-payment": quickPayment,
  expense: editExpense,
  "delete-expense": deleteExpense,
  person: editPerson,
  "leave-person": leavePerson,
  "return-person": returnPerson,
  "back-roster": () => shiftRosterDate(-1),
  "next-roster": () => shiftRosterDate(1),
  "today-roster": () => chooseRosterDate(localRosterDate()),
  "reverse-participant-sort": () => setParticipantSort(reversePrimaryParticipantSort(participantSort)),
  "reset-participant-sort": () => {
    setParticipantSort(defaultParticipantSort);
    main.querySelector("#participant-sort-field")?.focus({ preventScroll: true });
  },
  history,
  category: editCategory,
  "category-rate": editCategoryRate,
  "show-categories": () => {
    page = "data";
    openDataSections.add("settings");
    render();
    main.querySelector("#categories")?.scrollIntoView({ block: "center" });
  },
  resolve: resolveConflict,
  close: () => dialog.close(),
  "add-term": () => modal.querySelector("#terms")?.insertAdjacentHTML("beforeend", periodFields({ from: rosterAsOf().slice(0, 7), to: null, role: "junior" })),
  "remove-term": (_key, button) => {
    if (modal.querySelectorAll(".term").length > 1) button.closest(".term").remove();
    else message("У участника должен быть хотя бы один период.", true);
  },
  "pick-xlsx": () => excelInput.click(),
  "export-xlsx": exportExcelDialog,
  "export-debts-xlsx": exportDebts,
  "pick-json": () => jsonInput.click(),
  export: async () => {
    const list = activeList;
    const text = backupText(await database.read(), list, list.listLifecycle);
    if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Копия превышает 16 МБ.");
    const saved = await saveDownload(listFilename(list) + "-" + todayMonth() + ".json", text);
    if (saved) message("Копия сохранена.");
  },
  "cloud-create": () => connectCloudFile(true),
  "cloud-open": () => connectCloudFile(false),
  "folder-choose": chooseFolder,
  "folder-sync": () => sync(true),
  "drive-sign-in": () => driveAction("login"),
  "drive-sync": () => autoCloud.syncNow(driveProvider),
  "drive-name": toggleDriveName,
  "drive-sign-out": () => driveAction("logout"),
  "new-list": createListDialog,
  "remove-list": removeListDialog,
  "restore-list": restoreList,
  "folder-step": key => changeFolder(key),
  "folder-unlink": () => changeFolder("unlink"),
  "step-preference": key => changePreference(...key.split("/")),
  "sync-now": () => sync(true),
  "choose-update-source": () => useUpdater("chooseUpdateSource"),
  "check-stable": checkStable,
  "install-stable": installStable,
  "check-app-update": () => useUpdater("checkUpdate"),
  "unlink-sync": () => changePreference("sync", "unlink")
};

const catalogActions = new Set(["nav", "new-list", "restore-list", "pick-json", "drive-sign-in", "drive-sync", "drive-sign-out", "drive-name", "folder-choose", "folder-sync", "folder-step", "folder-unlink", "check-app-update", "choose-update-source", "step-preference"]);
document.addEventListener("click", event => {
  const button = event.target.closest("button[data-action]");
  if (!button || button.disabled) return;
  const name = button.dataset.action;
  if (openingList) return;
  if (!database && name !== "check-stable" && name !== "install-stable" && name !== "close" && !(catalog && catalogActions.has(name))) return;
  Promise.resolve().then(() => actions[name]?.(button.dataset.key, button)).catch(showError);
});

main.addEventListener("wheel", event => {
  const field = event.target.closest("input.period, #roster-date");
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
  pickMonth(next, field);
  if (focused) document.getElementById(field.id)?.focus({ preventScroll: true });
}, { passive: false });

main.addEventListener("toggle", event => {
  const section = event.target;
  if (!section.dataset.section || !main.contains(section)) return;
  if (section.open) openDataSections.add(section.dataset.section);
  else openDataSections.delete(section.dataset.section);
}, true);

main.addEventListener("change", async event => {
  if (event.target.id === "section-animations") {
    sectionAnimations = event.target.checked;
    try { localStorage.setItem(animationPreference, sectionAnimations ? "on" : "off"); } catch { /* Optional UI preference. */ }
    mobileTabs.resetMotion();
    return;
  }
  if (event.target.id === "section-swipes") {
    sectionSwipes = event.target.checked;
    try { localStorage.setItem(swipePreference, sectionSwipes ? "on" : "off"); } catch { /* Optional UI preference. */ }
    return;
  }
  if (event.target.id === "participant-sort-field") {
    const field = event.target.value;
    if (Object.hasOwn(participantSortFields, field)) setParticipantSort(prioritizeParticipantSort(participantSort, field));
    return;
  }
  if (event.target.id === "drive-provider" && Object.hasOwn(driveAccounts, event.target.value)) {
    driveNameView = null;
    driveProvider = event.target.value;
    try { localStorage.setItem("kassa.drive-provider", driveProvider); } catch { /* Optional UI preference. */ }
    autoCloud.resume();
    refreshDrivePanel();
    main.querySelector("#drive-provider")?.focus({ preventScroll: true });
    return;
  }
  if (event.target.id === "cloud-provider") {
    cloudProvider = event.target.value;
    main.querySelector("#cloud-instructions").textContent = cloudInstructions(cloudProvider, hasWindowsHost);
    return;
  }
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
  if (event.target.matches("input.period")) {
    try { pickMonth(event.target.value, event.target); } catch (error) { showError(error); }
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
async function receiveListBackup(backup, cloud = null) {
  if (backup.listLifecycle) {
    const archive = await connectDatabase(backup.list.id);
    let entry;
    try {
      await archive.append(backup.events, "загрузка копии", "merge");
      entry = await catalog.mergeLifecycle(backup.list, backup.listLifecycle);
      cloudChanged();
    } finally { archive.close(); }
    if (removedListState(entry)) {
      if (cloud) {
        await hostCall("cloudBind", { ticket: cloud.ticket, listId: entry.id });
        rememberCloud(entry.id, cloud.provider);
        singleEngine.invalidate(entry.id);
      }
      await reconcileCatalog();
      if (cloud) scheduleSavedSync();
      message("Копия сохранена. Список находится в разделе «Скрытые и удалённые».");
      return;
    }
  }
  await openList(() => catalog.ensure(backup.list), { imported: backup.listLifecycle ? [] : backup.events, fromForm: true, cloud });
  if (!backup.listLifecycle) cloudChanged();
  message((cloud ? "Подключён список «" : "Копия открыта в списке «") + activeList.name + "».");
}

jsonInput.addEventListener("change", async () => {
  const file = jsonInput.files[0];
  jsonInput.value = "";
  if (!file) return;
  try {
    if (file.size > MAX_BACKUP_BYTES) throw new Error("Копия превышает 16 МБ.");
    const owner = database;
    const backup = readListBackup(await file.text());
    if (owner !== database || openingList) return;
    if (!backup.listLifecycle && backup.list.id === activeList?.id) {
      await commit(backup.events, "загрузка копии", "merge");
      message("Копия объединена со списком «" + activeList.name + "».");
      return;
    }
    const exists = availableLists.some(list => list.id === backup.list.id);
    const detail = backup.listLifecycle % 2 === 1 ? "Копия содержит отметку удаления. Список будет помещён в корзину, если на устройстве нет более нового восстановления."
      : exists ? "Записи из копии будут добавлены к сохранённым на устройстве." : "Записи будут загружены в отдельный список.";
    openModal("Загрузить копию «" + backup.list.name + "»?", `<p>${safe(detail)}</p>`, "Загрузить", () => receiveListBackup(backup));
  } catch (error) { showError(error); }
});
function refreshOnWake() {
  if (document.hidden) return;
  refreshVisiblePeriod();
  if (!syncTimer) void sync();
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
  discardCloudSelection();
  placeUpdateProgress();
  modal.replaceChildren();
  if (deferredRender) {
    deferredRender = false;
    render();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && driveNameView) {
    driveNameView = null;
    refreshDriveIdentity();
  }
  refreshOnWake();
  if (!document.hidden) autoCloud.resume();
  scheduleRefresh();
});
window.addEventListener("online", () => autoCloud.resume(true));
window.addEventListener("focus", refreshVisiblePeriod);
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (document.hidden) return;
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  refreshTimer = setTimeout(() => {
    refreshOnWake();
    scheduleRefresh();
  }, syncLink || folderLink || lifecycleFileSync ? Math.min(30_000, midnight - now) : midnight - now);
}
scheduleRefresh();
enableUndoShortcuts();
attachChartCursors(main);

async function refreshListOptions() {
  const [lists, removed, entries] = await Promise.all([catalog.all(), catalog.removed(), catalog.syncEntries()]);
  availableLists = lists;
  if (activeList) activeList = lists.find(item => item.id === activeList.id) || activeList;
  removedLists = removed;
  lifecycleFileSync = hasHost && entries.some(entry => entry.listLifecycle);
  listPicker.render(lists, activeList?.id || "");
}

function resumeCatalogRefresh() {
  refreshControls.update();
  autoCloud.resume();
  if (!catalogRefreshPending || openingList || changingPreference || updateBusy || localSaving) return;
  catalogRefreshPending = false;
  void reconcileCatalog().catch(showError);
}

async function reconcileCatalog() {
  await refreshListOptions();
  if (openingList || changingPreference || updateBusy || localSaving) {
    catalogRefreshPending = true;
    return;
  }
  if (availableLists.length && (!activeList || !availableLists.some(item => item.id === activeList.id))) {
    if (dialog.open) dialog.close();
    await openList(() => catalog.selected(), { fromForm: true, remember: false, afterSync: true });
  } else if (!availableLists.length) {
    if (activeList && dialog.open) dialog.close();
    database?.close();
    database = activeList = syncLink = null;
    events = [];
    state = ledger([]);
    page = "data";
    listPicker.render([], "");
    listPicker.setBusy(false);
    refreshHistoryButtons();
    render();
    scheduleRefresh();
  } else if (page === "data") {
    if (dialog.open) deferredRender = true;
    else render();
  }
}

function removeListDialog(id) {
  const list = availableLists.find(item => item.id === id);
  if (!list) return;
  openModal("Удалить список «" + list.name + "»?", `<fieldset class="removal-options"><legend>Где убрать список?</legend>
    <label><input type="radio" name="scope" value="device" checked><span>Только на этом устройстве<small>Список можно вернуть в разделе «Скрытые и удалённые».</small></span></label>
    <label><input type="radio" name="scope" value="everywhere"><span>На всех устройствах<small>Список переместится в корзину. Другие устройства получат это изменение при следующей синхронизации.</small></span></label></fieldset>`,
    "Скрыть на устройстве", async data => {
      if (driveBusy || changingPreference || localSaving) throw new Error("Дождись завершения текущего действия.");
      if (syncing) await syncing;
      const global = data.get("scope") === "everywhere";
      if (global) {
        await catalog.trash(id);
        cloudChanged();
      } else await catalog.hide(id);
      await reconcileCatalog();
      if (global) scheduleSavedSync();
      message(global ? "Список перемещён в корзину." : "Список скрыт на этом устройстве.");
    });
  const form = modal.querySelector("form");
  form.addEventListener("change", () => {
    form.querySelector("[type=submit]").textContent = form.elements.scope.value === "everywhere" ? "Переместить в корзину" : "Скрыть на устройстве";
  });
}

async function restoreList(id) {
  if (driveBusy || changingPreference || localSaving) throw new Error("Дождись завершения текущего действия.");
  if (syncing) await syncing;
  const wasTrashed = removedLists.some(list => list.id === id && list.state === "trashed");
  await openList(async () => {
    const list = await catalog.restore(id);
    if (wasTrashed) cloudChanged();
    return list;
  }, { fromForm: true });
  await refreshListOptions();
  scheduleSavedSync();
  render();
  message("Список «" + activeList.name + "» восстановлен.");
}

function createListDialog() {
  openModal("Новый список", '<label class="label">Название списка<input name="listName" maxlength="80" required autofocus autocomplete="off"></label>',
    "Создать", async data => {
      await openList(async () => {
        const list = await catalog.create(data.get("listName"));
        cloudChanged();
        return list;
      }, { fromForm: true });
      message("Список «" + activeList.name + "» создан.");
    });
}

async function openList(getList, { fromForm = false, imported = null, remember = true, cloud = null, afterSync = false } = {}) {
  if (openingList || localSaving || changingPreference || updateBusy || (savingForm && !fromForm)) {
    throw new Error("Дождись завершения текущего действия.");
  }
  openingList = true;
  listPicker.setBusy(true);
  main.inert = true;
  main.setAttribute("aria-busy", "true");
  let nextDatabase;
  const firstOpen = !database;
  try {
    const pendingSave = Boolean(syncTimer);
    clearTimeout(syncTimer);
    syncTimer = null;
    if (syncing && !afterSync) await syncing;
    if (pendingSave && syncLink && !folderLink && !afterSync) await syncCurrentList(false);
    let nextLink;
    if (cloud) {
      const existing = (await catalog.syncEntries()).find(entry => entry.id === cloud.list.id);
      if (existing && removedListState(existing)) throw new Error("Сначала верни список в разделе «Скрытые и удалённые».");
      nextDatabase = await connectDatabase(cloud.list.id);
      collectEvents(await nextDatabase.read(), imported);
      nextLink = await hostCall("cloudBind", { ticket: cloud.ticket, listId: cloud.list.id });
      rememberCloud(cloud.list.id, cloud.provider);
    }
    const list = await getList();
    if (!list) throw new Error("Список не найден.");
    if (!nextDatabase) nextDatabase = await connectDatabase(list.id);
    if (!cloud && hasHost) nextLink = await hostCall("syncInfo", { listId: list.id }).catch(() => null);
    const lists = await catalog.all();
    if (imported) await nextDatabase.append(imported, "загрузка копии", "merge");
    const records = await nextDatabase.read();
    if (remember) await catalog.select(list.id);
    const previous = database;
    database = nextDatabase;
    activeList = list;
    cloudProvider = cloud?.provider || preferredCloud(list.id);
    availableLists = lists;
    nextDatabase = null;
    previous?.close();
    const boundDatabase = database;
    async function readChanges() {
      if (database !== boundDatabase) return;
      try {
        const latest = await boundDatabase.read();
        if (database === boundDatabase && latest !== events) reload(latest, !dialog.open);
      } catch (error) { if (database === boundDatabase) showError(error); }
    }
    database.onChange(readChanges);
    syncLink = nextLink;
    if (cloud) singleEngine.invalidate(list.id);
    syncMessage = "";
    nativeHistory = {};
    followCurrent = true;
    allMonths = false;
    rosterFilter = "all";
    filter = searched = rosterDate = infographicYear = "";
    wheelDelta = lastMonthWheel = 0;
    toast.hidden = true;
    listPicker.render(availableLists, list.id);
    reload(records);
    // Include edits from another window committed between our first read and subscription.
    await readChanges();
    window.scrollTo(0, 0);
    if (hasHost) {
      await refreshPreferenceHistory();
      if (page === "data") render();
    }
  } finally {
    nextDatabase?.close();
    openingList = false;
    resumeCatalogRefresh();
    listPicker.setBusy(!catalog);
    main.inert = false;
    main.setAttribute("aria-busy", "false");
    scheduleRefresh();
  }
  if (afterSync) return;
  if (folderLink) {
    if (firstOpen || fromForm || folderSyncPending) void sync();
  } else if (syncLink) void sync();
}

try {
  catalog = await connectCatalog();
  if (hasHost) {
    folderEngine = createFolderSync({ hostCall, catalog, connectDatabase });
    singleEngine = createSingleFileSync({ hostCall, catalog, connectDatabase });
    for (const [id, account] of Object.entries(driveAccounts)) {
      account.engine = account.factory({ hostCall, catalog, connectDatabase });
      account.statusReady = hostCall(id + "Status").then(session => {
        if (!account.sessionTouched) {
          account.session = session || {};
          if (session?.connected === false) autoCloud.forget(id);
        }
        if (id === driveProvider) refreshDrivePanel();
        autoCloud.resume();
      }).catch(() => {});
    }
    [folderLink, folderHistory] = await Promise.all([
      hostCall("folderInfo").catch(error => { folderMessage = error.message; return null; }),
      hostCall("folderHistory").catch(() => ({}))
    ]);
  }
  await refreshListOptions();
  if (availableLists.length) await openList(() => catalog.selected(), { remember: false });
  else { await reconcileCatalog(); void sync(); }
  syncReady = true;
  refreshControls.update();
  autoCloud.resume();
  catalog.onChange(() => { void reconcileCatalog().catch(showError); });
  if (hasWindowsHost) {
    void hostCall("updateInfo").then(info => {
      updateInfo = info;
      if (page === "data" && !dialog.open) render();
    }).catch(() => {});
  }
} catch (error) {
  main.setAttribute("aria-busy", "false");
  main.innerHTML = heading(document.title) + `<section class="panel"><h2>Локальная база недоступна</h2><p>${safe(error.message)}</p>${stableUpdateButton()}</section>`;
}
