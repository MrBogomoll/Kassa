export const VERSION = "0.3.0";
import { listRevision } from "./list-lifecycle.mjs";
export const FORMAT = "kassa-ledger";
export const DEFAULT_LIST = Object.freeze({ id: "default", name: "Список Ниггадяев" });
export const MAX_LIST_NAME = 80;
export const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
export const ROLES = { senior: "Старший", junior: "Младший", unset: "Без ранга" };
const DEFAULT_RATES = { senior: 100_000, junior: 50_000 };
const TYPES = new Set(["person", "month", "rate", "category", "categoryRate", "payment", "expense", "source", "setting", "debtRelief"]);
const MONTH = /^(19[0-9]{2}|20[0-9]{2}|21[0-9]{2})-(0[1-9]|1[0-2])$/;
const ID = /^[A-Za-z0-9._:@-]{1,140}$/;
const CUSTOM_CATEGORY = /^cat-[a-f0-9]{32}$/;
const MAX_AMOUNT = 10_000_000_000;
const rubles = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const monthName = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
const names = new Intl.Collator("ru", { sensitivity: "base" });

export function money(amount) {
  return rubles.format(amount / 100) + "\u00a0₽";
}

export function asAmount(value) {
  const match = String(value).trim().replace(/\s/g, "").match(/^\+?(\d+)(?:[.,](\d{1,2}))?$/);
  if (!match) throw new Error("Укажи сумму в рублях, например 500 или 500,50.");
  const amount = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  if (!validAmount(amount)) throw new Error("Сумма должна быть от 0 до 100 000 000 ₽.");
  return amount;
}

function validAmount(amount) {
  return Number.isSafeInteger(amount) && Math.abs(amount) <= MAX_AMOUNT && amount >= 0;
}

export function todayMonth(now = new Date()) {
  return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
}

export function collectionDay(state) {
  return state.items.setting.get("collectionStartDay")?.day ?? 10;
}

export function collectionStartDate(state, period) {
  const [year, month] = period.split("-").map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return new Date(year, month - 1, Math.min(collectionDay(state), lastDay));
}

export function collectionPeriod(state, now = new Date()) {
  const month = todayMonth(now);
  return now < collectionStartDate(state, month) ? moveMonth(month, -1) : month;
}

export function moveMonth(period, offset) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function labelMonth(period) {
  const label = monthName.format(new Date(period + "-01T00:00:00Z"));
  return label[0].toUpperCase() + label.slice(1).replace(/\s*г\.$/u, "");
}

export function validMonth(period) {
  return typeof period === "string" && MONTH.test(period);
}

function validId(id) {
  return typeof id === "string" && ID.test(id);
}

function validCategory(id) {
  return typeof id === "string" && (Object.hasOwn(DEFAULT_RATES, id) || CUSTOM_CATEGORY.test(id));
}

export function uid(prefix) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return prefix + "-" + Array.from(bytes, part => part.toString(16).padStart(2, "0")).join("");
}

function str(value, maxLength, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || value.length > maxLength) throw new Error("Некорректное текстовое поле в базе.");
  return value;
}

function amountValue(value) {
  if (!validAmount(value)) throw new Error("Некорректная сумма в базе.");
  return value;
}

export function validMembershipDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !validMonth(value.slice(0, 7))) return false;
  const [year, month, day] = value.split("-").map(Number);
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function normalizeTerms(terms) {
  if (!Array.isArray(terms) || terms.length < 1 || terms.length > 2000) throw new Error("Укажи хотя бы один период участия.");
  const sorted = terms.map(term => {
    if (!term || !validMonth(term.from) || !(term.to === null || term.to === "2200-01" || validMonth(term.to)) ||
        (term.to && term.to < term.from) || !(term.role === "unset" || validCategory(term.role))) {
      throw new Error("Проверь месяцы и категорию в периодах участия.");
    }
    const result = { from: term.from, to: term.to, role: term.role };
    if (term.joinedOn !== undefined) {
      if (!validMembershipDate(term.joinedOn) || term.joinedOn.slice(0, 7) !== term.from)
        throw new Error("Дата вступления должна приходиться на первый месяц периода.");
      result.joinedOn = term.joinedOn;
    }
    if (term.leftOn !== undefined) {
      if (!term.to || !validMembershipDate(term.leftOn) || term.leftOn.slice(0, 7) < term.from ||
          ![term.to, moveMonth(term.to, -1)].includes(term.leftOn.slice(0, 7)) ||
          (term.joinedOn && term.leftOn < term.joinedOn)) {
        throw new Error("Проверь дату выхода и последний месяц начисления взноса.");
      }
      result.leftOn = term.leftOn;
    }
    if (term.to === term.from && !result.leftOn) {
      throw new Error("Для периода без начислений укажи дату выхода в месяце вступления.");
    }
    return result;
  }).sort((a, b) => a.from.localeCompare(b.from) || Number(b.from === b.to) - Number(a.from === a.to) ||
    (a.joinedOn ?? a.leftOn ?? "").localeCompare(b.joinedOn ?? b.leftOn ?? ""));
  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1], current = sorted[i];
    if (!previous.to || previous.to > current.from ||
        (previous.leftOn && current.joinedOn && previous.leftOn > current.joinedOn)) {
      throw new Error("Периоды участия пересекаются.");
    }
  }
  return sorted;
}

function normalizeValue(type, key, value) {
  if (value === null) {
    const split = key.lastIndexOf("@");
    const owner = key.slice(0, split);
    const month = key.slice(split + 1);
    const valid = {
      person: true, expense: true, source: key === "excel", setting: key === "collectionStartDay",
      month: validMonth(key), rate: validMonth(key), category: validCategory(key),
      payment: split > 0 && validId(owner) && validMonth(month),
      debtRelief: split > 0 && validId(owner) && validMembershipDate(month),
      categoryRate: split > 0 && validCategory(owner) && validMonth(month)
    };
    if (!valid[type]) throw new Error("Некорректный ключ удалённой записи.");
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Некорректная запись в базе.");
  switch (type) {
    case "setting":
      if (key !== "collectionStartDay" || !Number.isInteger(value.day) || value.day < 1 || value.day > 31) {
        throw new Error("Укажи день начала сбора от 1 до 31.");
      }
      return { day: value.day };
    case "source":
      if (key !== "excel" || typeof value.digest !== "string" || !/^[0-9a-f]{64}$/.test(value.digest)) {
        throw new Error("Некорректная запись об исходной книге.");
      }
      return { digest: value.digest };
    case "person": {
      const name = str(value.name, 120).trim();
      if (!name) throw new Error("Введи имя или фамилию.");
      return { name, terms: normalizeTerms(value.terms) };
    }
    case "month":
      if (!validMonth(key)) throw new Error("Некорректный месяц в базе.");
      return {};
    case "rate":
      if (!validMonth(key)) throw new Error("Некорректный месяц ставки.");
      return { senior: amountValue(value.senior), junior: amountValue(value.junior) };
    case "category": {
      if (!validCategory(key)) throw new Error("Некорректный идентификатор категории.");
      const name = str(value.name, 80).trim();
      if (!name) throw new Error("Введи название категории.");
      return { name };
    }
    case "categoryRate":
      if (!validCategory(value.category) || !validMonth(value.month) || key !== value.category + "@" + value.month) {
        throw new Error("Некорректная запись ставки взноса.");
      }
      return { category: value.category, month: value.month, amount: amountValue(value.amount) };
    case "payment": {
      if (!validMonth(value.month) || !validId(value.person) || key !== value.person + "@" + value.month ||
          typeof value.waived !== "boolean") throw new Error("Некорректная запись взноса.");
      return { person: value.person, month: value.month, paid: amountValue(value.paid),
        waived: value.waived, note: str(value.note, 600, "") };
    }
    case "debtRelief": {
      if (!validId(value.person) || !validMembershipDate(value.date) || key !== value.person + "@" + value.date ||
          !Array.isArray(value.months) || value.months.length > 3600) throw new Error("Некорректная запись о списании долга.");
      const months = value.months.map(entry => {
        if (!entry || !validMonth(entry.month) || entry.month > value.date.slice(0, 7) || !validAmount(entry.amount) || !entry.amount) {
          throw new Error("Некорректный месяц или сумма списания долга.");
        }
        return { month: entry.month, amount: entry.amount };
      }).sort((a, b) => a.month.localeCompare(b.month));
      if (new Set(months.map(entry => entry.month)).size !== months.length) throw new Error("Повторяется месяц списания долга.");
      return { person: value.person, date: value.date, months };
    }
    case "expense":
      if (!validMonth(value.month)) throw new Error("Некорректный месяц расхода.");
      return { month: value.month, amount: amountValue(value.amount), note: str(value.note, 600, "") };
    default:
      throw new Error("Неизвестный тип записи.");
  }
}

function normalizeEvent(event) {
  if (!event || !validId(event.id) || !validId(event.key) || !TYPES.has(event.type) ||
      !Number.isSafeInteger(event.time) || event.time < 0 || event.time > 8_640_000_000_000_000 ||
      !Number.isSafeInteger(event.revision) || event.revision < 1 ||
      !Array.isArray(event.parents) || event.parents.length > 1000 || event.parents.some(parent => !validId(parent))) {
    throw new Error("Некорректная версия записи.");
  }
  const parents = [...new Set(event.parents)].sort();
  if (parents.length !== event.parents.length) throw new Error("В базе повторяется ссылка на версию записи.");
  return { id: event.id, type: event.type, key: event.key, time: event.time, revision: event.revision,
    parents, value: normalizeValue(event.type, event.key, event.value) };
}

function groupKey(event) {
  return event.type + "/" + event.key;
}

// An independently imported root may match a workbook that another copy intentionally switched to.
// The transition must already be present in the combined history.
function connectedWorkbookSources(events) {
  const links = new Map();
  function connect(a, b) {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a).push(b);
    links.get(b).push(a);
  }
  for (const event of events) {
    if (event.type !== "source") continue;
    for (const parent of event.parents) connect(event.id, parent);
    if (event.value) connect(event.id, "#" + event.value.digest);
  }
  const seen = new Set();
  const pending = [links.keys().next().value];
  while (pending.length) {
    const node = pending.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    for (const adjacent of links.get(node)) if (!seen.has(adjacent)) pending.push(adjacent);
  }
  return seen.size === links.size;
}

export function collectEvents(...lists) {
  const merged = new Map();
  for (const list of lists) {
    if (!Array.isArray(list) || list.length > 100_000) throw new Error("Некорректный или слишком большой журнал.");
    for (const input of list) {
      const event = normalizeEvent(input);
      const old = merged.get(event.id);
      if (old && JSON.stringify(old) !== JSON.stringify(event)) throw new Error("Обнаружены две записи с одним идентификатором.");
      merged.set(event.id, event);
    }
  }
  if (merged.size > 100_000) throw new Error("Журнал содержит больше 100 000 изменений.");
  const people = new Set();
  const months = new Set();
  const sourceRoots = new Set();
  const sourceHeads = new Map();
  const supersededSources = new Set();
  const categories = new Set(Object.keys(DEFAULT_RATES));
  for (const event of merged.values()) {
    if (event.value !== null) {
      if (event.type === "person") people.add(event.key);
      if (event.type === "month") months.add(event.key);
      if (event.type === "category") categories.add(event.key);
    }
    if (event.type === "source") {
      if (!event.parents.length) {
        if (event.value === null) throw new Error("В журнале отсутствует исходная запись о книге.");
        sourceRoots.add(event.value.digest);
      }
      if (event.value !== null) sourceHeads.set(event.id, event.value.digest);
    }
    let nextRevision = 1;
    for (const parentId of event.parents) {
      const parent = merged.get(parentId);
      if (!parent || groupKey(parent) !== groupKey(event) || parent.revision >= event.revision) {
        throw new Error("В журнале отсутствует предыдущая версия записи.");
      }
      if (event.type === "source") {
        supersededSources.add(parentId);
        if (event.value && parent.value && parent.value.digest !== event.value.digest) {
          throw new Error("Сначала отмени перенос предыдущей книги Excel.");
        }
      }
      nextRevision = Math.max(nextRevision, parent.revision + 1);
    }
    if (event.revision !== nextRevision) throw new Error("Нарушена последовательность изменений.");
  }
  for (const id of supersededSources) sourceHeads.delete(id);
  if (new Set(sourceHeads.values()).size > 1 || (sourceRoots.size > 1 && !connectedWorkbookSources(merged.values()))) {
    throw new Error("Копии созданы из разных файлов Excel. Выбери копию с той же исходной книгой.");
  }
  for (const { type, value } of merged.values()) {
    if (value === null) continue;
    if (type === "person" && value.terms.some(term => term.role !== "unset" && !categories.has(term.role))) {
      throw new Error("Участник ссылается на отсутствующую категорию.");
    }
    if (type === "categoryRate" && !categories.has(value.category)) {
      throw new Error("Ставка ссылается на отсутствующую категорию.");
    }
    if (type === "payment" && (!people.has(value.person) || !months.has(value.month))) {
      throw new Error("Взнос ссылается на отсутствующего участника или месяц.");
    }
    if (type === "debtRelief" && (!people.has(value.person) || value.months.some(entry => !months.has(entry.month)))) {
      throw new Error("Списание долга ссылается на отсутствующего участника или месяц.");
    }
    if (type === "expense" && value && !months.has(value.month)) {
      throw new Error("Расход ссылается на отсутствующий месяц.");
    }
  }
  return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function checkListId(id) {
  if (id !== DEFAULT_LIST.id && !(typeof id === "string" && /^list-[0-9a-f]{32}$/.test(id))) {
    throw new Error("Некорректный идентификатор списка.");
  }
  return id;
}

export function normalizeListName(value) {
  if (typeof value !== "string") throw new Error("Введи название списка.");
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || name.length > MAX_LIST_NAME || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new Error("Название списка должно содержать от 1 до " + MAX_LIST_NAME + " символов.");
  }
  return name;
}

export function listIdentity(list) {
  return { id: checkListId(list?.id), name: normalizeListName(list?.name) };
}

export function backupText(events, list = DEFAULT_LIST, revision = list?.listLifecycle ?? 0) {
  const identity = listIdentity(list);
  const journal = collectEvents(events);
  const lifecycle = listRevision(revision) ? { listLifecycle: revision } : {};
  if (identity.id !== DEFAULT_LIST.id) return JSON.stringify({ format: FORMAT, schema: 4, list: identity, events: journal, ...lifecycle });
  const hasExactDates = journal.some(event => event.type === "person" &&
    event.value?.terms.some(term => term.joinedOn || term.leftOn));
  const schema = hasExactDates ? 3 : journal.some(event => event.value === null && event.type !== "expense") ? 2 : 1;
  return JSON.stringify({ format: FORMAT, schema, list: identity, events: journal, ...lifecycle });
}

export function readListBackup(text) {
  if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) throw new Error("Копия превышает 16 МБ.");
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Файл не читается как копия приложения.");
  }
  if (data?.format !== FORMAT || ![1, 2, 3, 4].includes(data.schema)) throw new Error("У файла другой формат или версия базы.");
  const list = data.schema < 4 && !Object.hasOwn(data, "list") ? DEFAULT_LIST : listIdentity(data.list);
  if ((data.schema === 4) !== (list.id !== DEFAULT_LIST.id)) throw new Error("Версия копии не соответствует идентификатору списка.");
  const listLifecycle = listRevision(data.listLifecycle);
  return { list, events: collectEvents(data.events), ...(listLifecycle ? { listLifecycle } : {}) };
}

export function readBackup(text) {
  const { list, events } = readListBackup(text);
  if (list.id !== DEFAULT_LIST.id) throw new Error("Копия принадлежит другому списку.");
  return events;
}

function categorySchedule(items) {
  const categories = new Map(Object.keys(DEFAULT_RATES).map(id => [id, { name: ROLES[id] }]));
  for (const [id, value] of items.category) categories.set(id, value);

  const byCategory = new Map([...categories.keys()].map(id => [id, new Map()]));
  for (const [month, rate] of items.rate) {
    byCategory.get("senior").set(month, rate.senior);
    byCategory.get("junior").set(month, rate.junior);
  }
  // An individual rate can replace its legacy value without affecting other categories.
  for (const { category, month, amount } of items.categoryRate.values()) {
    byCategory.get(category).set(month, amount);
  }
  const categoryRates = new Map([...byCategory].map(([id, rates]) =>
    [id, [...rates].sort(([a], [b]) => a.localeCompare(b))]));
  return { categories, categoryRates };
}

export function ledger(events) {
  const usedParents = new Set(events.flatMap(event => event.parents));
  const groups = new Map();
  for (const event of events) {
    if (usedParents.has(event.id)) continue;
    const key = groupKey(event);
    const group = groups.get(key) || [];
    group.push(event);
    groups.set(key, group);
  }
  const items = Object.fromEntries([...TYPES].map(type => [type, new Map()]));
  const conflicts = [];
  for (const group of groups.values()) {
    group.sort((a, b) => b.time - a.time || b.revision - a.revision || b.id.localeCompare(a.id));
    const head = group[0];
    if (head.value !== null) items[head.type].set(head.key, head.value);
    if (group.length > 1 && group.some(entry => JSON.stringify(entry.value) !== JSON.stringify(head.value))) {
      conflicts.push({ type: head.type, key: head.key, versions: group });
    }
  }
  // Two devices can edit a child and undo its parent independently. Keep the
  // parent's last recorded details while a live child still needs them.
  function retainReferenced(type, keys) {
    const missing = new Set(keys);
    for (const key of items[type].keys()) missing.delete(key);
    if (!missing.size) return;
    const latest = new Map();
    for (const event of events) {
      if (event.type !== type || event.value === null || !missing.has(event.key)) continue;
      const old = latest.get(event.key);
      if (!old || event.revision > old.revision || (event.revision === old.revision &&
          (event.time > old.time || (event.time === old.time && event.id > old.id)))) {
        latest.set(event.key, event);
      }
    }
    for (const [key, event] of latest) items[type].set(key, event.value);
  }
  const paymentRecords = [...items.payment.values()];
  const reliefRecords = [...items.debtRelief.values()].filter(relief => relief.months.length);
  retainReferenced("month", [...paymentRecords, ...items.expense.values(), ...reliefRecords.flatMap(relief => relief.months)].map(item => item.month));
  retainReferenced("person", [...paymentRecords, ...reliefRecords].map(record => record.person));
  const neededCategories = new Set([...items.categoryRate.values()].map(rate => rate.category));
  for (const person of items.person.values()) {
    for (const term of person.terms) neededCategories.add(term.role);
  }
  retainReferenced("category", [...neededCategories].filter(role => CUSTOM_CATEGORY.test(role)));
  const orderedMonths = [...items.month.keys()].sort();
  const orderedRates = [...items.rate].sort(([a], [b]) => a.localeCompare(b));
  const people = [...items.person].sort((a, b) => names.compare(a[1].name, b[1].name));
  const payments = new Map();
  const reliefByMonth = new Map();
  const expenses = new Map();
  for (const payment of items.payment.values()) {
    const monthPayments = payments.get(payment.month) || new Map();
    monthPayments.set(payment.person, payment);
    payments.set(payment.month, monthPayments);
  }
  for (const { person, date, months } of items.debtRelief.values()) {
    if (!items.person.get(person)?.terms.some(term => term.leftOn === date)) continue;
    for (const { month, amount } of months) {
      const peopleRelief = reliefByMonth.get(month) || new Map();
      peopleRelief.set(person, (peopleRelief.get(person) || 0) + amount);
      reliefByMonth.set(month, peopleRelief);
    }
  }
  for (const [id, expense] of items.expense) {
    const monthExpenses = expenses.get(expense.month) || [];
    monthExpenses.push({ id, ...expense });
    expenses.set(expense.month, monthExpenses);
  }
  return { items, people, payments, reliefByMonth, expenses, orderedMonths, orderedRates, groups, conflicts, ...categorySchedule(items) };
}

export function change(state, type, key, value) {
  const parents = state.groups.get(type + "/" + key) || [];
  return normalizeEvent({ id: uid("v"), type, key, value, time: Date.now(),
    parents: parents.map(event => event.id),
    revision: 1 + parents.reduce((largest, event) => Math.max(largest, event.revision), 0) });
}

export function activeTerm(person, period) {
  return person.terms.find(term => term.from <= period && (!term.to || term.to > period));
}

export function categoryName(state, role) {
  if (!role) return "Вне состава";
  return state.categories.get(role)?.name || ROLES.unset;
}

export function rateFor(state, period) {
  const rate = { ...DEFAULT_RATES };
  for (const [id, schedule] of state.categoryRates) {
    let amount = rate[id] ?? 0;
    for (const [from, value] of schedule) {
      if (from > period) break;
      amount = value;
    }
    rate[id] = amount;
  }
  return rate;
}

export function status(row) {
  if (row.waived) return ["Освобождён", "neutral"];
  if (!row.role || row.role === "unset") return ["Без начисления", "neutral"];
  if (row.pendingStart && row.paid > 0) return ["Внесено заранее", "info"];
  if (row.pendingStart && row.plannedDue > 0) return ["Сбор не начался", "neutral"];
  if (row.writtenOff && row.remaining === 0) return ["Долг списан", "neutral"];
  if (row.due === 0 && row.paid === 0) return ["Без начисления", "neutral"];
  if (row.paid > row.due) return ["Сверх взноса", "info"];
  if (row.remaining === 0) return [row.fromCredit > 0 ? "Сдано из переплаты" : "Сдано", "good"];
  if (row.covered === 0) return ["Не сдано", "due"];
  return ["Частично", "partial"];
}

function monthEntries(state, period, cycle) {
  const rate = rateFor(state, period);
  const open = state.items.month.has(period);
  const pendingStart = period > cycle;
  const payments = state.payments.get(period) || new Map();
  const relief = state.reliefByMonth.get(period);
  const people = [];
  for (const [id, person] of state.people) {
    const term = activeTerm(person, period);
    const payment = payments.get(id);
    if (!term && !payment) continue;
    const role = term?.role;
    const paid = payment?.paid || 0;
    const waived = payment?.waived || false;
    const nominalDue = open && !waived ? (rate[role] || 0) : 0;
    const writtenOff = Math.min(nominalDue, relief?.get(id) || 0);
    const plannedDue = nominalDue - writtenOff;
    const due = pendingStart ? 0 : plannedDue;
    const covered = Math.min(due, paid);
    people.push({ key: period, id, name: person.name, role, paid, due, plannedDue, pendingStart, waived, writtenOff,
      note: payment?.note || "", covered, fromCredit: 0, remaining: due - covered });
  }
  const expenses = state.expenses.get(period) || [];
  return { open, pendingStart, people, expenses, rate, ...people.reduce((sum, row) => {
    sum.received += row.paid;
    sum.expected += row.due;
    sum.remaining += row.remaining;
    return sum;
  }, { received: 0, expected: 0, remaining: 0 }),
  spent: expenses.reduce((sum, expense) => sum + expense.amount, 0) };
}

function settleLedger(state, cycle, through) {
  const months = new Map();
  const byPerson = new Map();
  let received = 0, spent = 0, expected = 0;
  for (const key of state.orderedMonths) {
    if (through && key > through) break;
    const month = monthEntries(state, key, cycle);
    months.set(key, month);
    received += month.received;
    spent += month.spent;
    expected += month.expected;
    for (const row of month.people) {
      const item = byPerson.get(row.id) || { received: 0, expected: 0, remaining: 0, credit: 0, history: [] };
      item.received += row.paid;
      item.expected += row.due;
      item.credit += row.paid - row.covered;
      item.history.push(row);
      byPerson.set(row.id, item);
    }
  }

  // Each payment covers its named month first. Only the excess can cover the
  // same participant's other charges, starting with their oldest unpaid month.
  let remaining = 0, credit = 0;
  for (const item of byPerson.values()) {
    for (const row of item.history) {
      const applied = Math.min(row.remaining, item.credit);
      row.fromCredit = applied;
      row.covered += applied;
      row.remaining -= applied;
      item.credit -= applied;
      item.remaining += row.remaining;
      months.get(row.key).remaining -= applied;
    }
    remaining += item.remaining;
    credit += item.credit;
  }
  const periods = Array.from(months, ([key, month]) => ({
    key, pendingStart: month.pendingStart, received: month.received, spent: month.spent,
    expected: month.expected, remaining: month.remaining
  }));
  return { months, summary: { received, spent, expected, remaining, credit, balance: received - spent, byPerson, periods } };
}

// Each edit/merge creates a new ledger object. A change of collection month can
// also create charges, even when the journal has not changed.
const settlementCache = new WeakMap();
function fullSettlement(state, cycle) {
  let result = settlementCache.get(state);
  if (result?.cycle !== cycle) {
    result = { cycle, ...settleLedger(state, cycle) };
    settlementCache.set(state, result);
  }
  return result;
}

export function monthDetails(state, period, now = new Date()) {
  const cycle = collectionPeriod(state, now);
  if (!state.items.month.has(period)) return monthEntries(state, period, cycle);
  return fullSettlement(state, cycle).months.get(period);
}

export function totals(state, through, now = new Date()) {
  const cycle = collectionPeriod(state, now);
  if (through && through < state.orderedMonths.at(-1)) return settleLedger(state, cycle, through).summary;
  return fullSettlement(state, cycle).summary;
}
