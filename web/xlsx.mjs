import { asAmount, collectEvents, ledger, moveMonth, totals, validMonth } from "./model.mjs";

const XLSX_LIMIT = 12 * 1024 * 1024;
const PART_LIMIT = 6 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function zipParts(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const parts = new Map();
  let end = -1;
  for (let offset = buffer.byteLength - 22; offset >= Math.max(0, buffer.byteLength - 65_557); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50 && offset + 22 + view.getUint16(offset + 20, true) === buffer.byteLength) {
      end = offset;
      break;
    }
  }
  if (end < 0 || view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0) {
    throw new Error("Не удалось открыть архив Excel. Нужен обычный файл .xlsx.");
  }
  let position = view.getUint32(end + 16, true);
  const count = view.getUint16(end + 10, true);
  if (!count || count > 2048) throw new Error("В книге слишком много частей.");
  for (let i = 0; i < count; i++) {
    if (position + 46 > end || view.getUint32(position, true) !== 0x02014b50) throw new Error("Повреждён архив Excel.");
    const flags = view.getUint16(position + 8, true);
    const method = view.getUint16(position + 10, true);
    const size = view.getUint32(position + 20, true);
    const uncompressed = view.getUint32(position + 24, true);
    const nameSize = view.getUint16(position + 28, true);
    const extraSize = view.getUint16(position + 30, true);
    const commentSize = view.getUint16(position + 32, true);
    const local = view.getUint32(position + 42, true);
    const name = utf8.decode(bytes.subarray(position + 46, position + 46 + nameSize));
    position += 46 + nameSize + extraSize + commentSize;
    if (position > end || parts.has(name)) throw new Error("Повреждён список файлов Excel.");
    parts.set(name, { method, flags, size, uncompressed, local });
  }
  return async function readPart(name, optional = false) {
    const part = parts.get(name);
    if (!part && optional) return "";
    if (!part || part.uncompressed > PART_LIMIT || part.flags & 1 || part.local + 30 > end ||
        view.getUint32(part.local, true) !== 0x04034b50) throw new Error("Не удалось прочитать лист Excel.");
    const start = part.local + 30 + view.getUint16(part.local + 26, true) + view.getUint16(part.local + 28, true);
    if (start + part.size > end) throw new Error("Повреждена часть файла Excel.");
    const compressed = bytes.subarray(start, start + part.size);
    if (part.method === 0 && part.size === part.uncompressed) return utf8.decode(compressed);
    if (part.method !== 8) throw new Error("Этот формат сжатия Excel не поддерживается.");
    if (!globalThis.DecompressionStream) throw new Error("Обнови браузер или системный Android WebView для импорта Excel.");
    const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const result = new Uint8Array(part.uncompressed);
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > result.length) throw new Error("Размер части Excel не совпадает с заявленным.");
        result.set(value, offset);
        offset += value.length;
      }
    } finally {
      await reader.cancel();
    }
    if (offset !== result.length) throw new Error("Часть Excel прочиталась не полностью.");
    return utf8.decode(result);
  };
}

function xmlDoc(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("Книга содержит неподдерживаемые объявления XML.");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagNameNS("*", "parsererror").length) throw new Error("Повреждена структура Excel.");
  return doc;
}

function tags(node, name) {
  return [...node.getElementsByTagNameNS("*", name)];
}

function sheetRows(text, shared) {
  const root = xmlDoc(text);
  return tags(root, "row").map(row => {
    const values = {};
    const formulas = new Set();
    for (const cell of tags(row, "c")) {
      const col = cell.getAttribute("r")?.match(/^[A-Z]+/)?.[0];
      if (!col) continue;
      const type = cell.getAttribute("t");
      const value = tags(cell, "v")[0]?.textContent;
      if (tags(cell, "f").length) formulas.add(col);
      if (type === "s" && value !== undefined) values[col] = shared[Number(value)];
      else if (type === "inlineStr") values[col] = tags(cell, "t").map(part => part.textContent).join("");
      else if ((type === null || type === "n") && value !== undefined && value !== "") values[col] = Number(value);
      else if (value !== undefined) values[col] = value;
    }
    return { row: Number(row.getAttribute("r")), values, formulas };
  });
}

function excelAmount(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 ||
      Math.abs(value * 100 - Math.round(value * 100)) > 1e-4) throw new Error("Сумма в Excel должна быть числом с точностью до копейки.");
  return asAmount(value.toFixed(2));
}

export async function importWorkbook(file) {
  if (file.size < 22 || file.size > XLSX_LIMIT) throw new Error("Размер Excel-файла должен быть меньше 12 МБ.");
  const buffer = await file.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  const digest = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
  const token = digest.slice(0, 32);
  let sequence = 0;
  const importedEvent = (type, key, value) => ({ id: "v-" + token + "-" + (++sequence), type, key, value,
    time: 0, parents: [], revision: 1 });
  const read = zipParts(buffer);
  const sharedText = await read("xl/sharedStrings.xml", true);
  const shared = sharedText ? tags(xmlDoc(sharedText), "si").map(item => tags(item, "t").map(text => text.textContent).join("")) : [];
  const workbook = xmlDoc(await read("xl/workbook.xml"));
  const relationships = xmlDoc(await read("xl/_rels/workbook.xml.rels"));
  const targets = new Map(tags(relationships, "Relationship").filter(rel => rel.getAttribute("TargetMode") !== "External")
    .map(rel => [rel.getAttribute("Id"), rel.getAttribute("Target")]));
  let rows, header;
  for (const sheet of tags(workbook, "sheet")) {
    const id = sheet.getAttribute("r:id") || sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    const path = targets.get(id)?.replace(/^\/?xl\//, "") || "";
    if (!/^worksheets\/[^/]+\.xml$/i.test(path)) continue;
    const candidate = sheetRows(await read("xl/" + path), shared);
    const match = candidate.find(({ values }) => values.C === "Год" && values.D === "Номер месяца" &&
      values.F === "Фамилия" && values.G === "Ранг" && values.H === "Сумма" && values.J === "Траты");
    if (match) {
      rows = candidate;
      header = match.row;
      break;
    }
  }
  if (!rows) throw new Error("В Excel не найдены колонки списка V3.");
  const people = new Map();
  const periods = new Set();
  const payments = [];
  const expenses = [];
  let year, period, lastRoster;
  for (const { row, values, formulas } of rows) {
    if (row <= header) continue;
    if (values.C !== undefined) year = Number(values.C);
    if (values.D !== undefined) {
      period = String(year) + "-" + String(Number(values.D)).padStart(2, "0");
      if (!validMonth(period)) throw new Error("Некорректный год или месяц в строке " + row + ".");
      periods.add(period);
    }
    const name = String(values.F ?? "").trim().replace(/\s+/g, " ");
    const incoming = values.H;
    const outgoing = values.J;
    const note = String(values.K ?? "").trim();
    if (!(name || incoming !== undefined || outgoing !== undefined || note || formulas.has("J"))) continue;
    if (!period) throw new Error("Не найден месяц для строки " + row + ".");
    if (name) {
      const identity = name.normalize("NFC").toLocaleLowerCase("ru");
      const person = people.get(identity) || { id: "p-" + token + "-" + (people.size + 1), name, observed: new Map() };
      if (person.observed.has(period)) throw new Error("В одном месяце повторяется фамилия. Проверь строку " + row + ".");
      const textRole = String(values.G ?? "").trim();
      const role = textRole === "Старший" ? "senior" : textRole === "Младший" ? "junior" : "unset";
      if (role === "unset" && !["", "-", "Не выбран"].includes(textRole)) throw new Error("Неизвестный ранг в строке " + row + ".");
      person.observed.set(period, role);
      people.set(identity, person);
      if (!lastRoster || period > lastRoster) lastRoster = period;
      if (incoming !== undefined && incoming !== "") {
        const waived = ["-", "—", "–"].includes(incoming);
        payments.push({ person: person.id, month: period, paid: waived ? 0 : excelAmount(incoming), waived, note: "" });
      }
    } else if (incoming !== undefined && incoming !== 0 && incoming !== "") {
      throw new Error("Взнос без фамилии в строке " + row + ".");
    }
    if (formulas.has("J") && typeof outgoing !== "number") throw new Error("Сумма расхода в строке " + row + " требует пересчёта книги в Excel.");
    if (outgoing !== undefined || note) {
      expenses.push({ month: period, amount: outgoing === undefined || outgoing === "" ? 0 : excelAmount(outgoing), note });
    }
  }
  if (!periods.size || !people.size) throw new Error("В книге нет заполненных месяцев или участников.");
  const sortedPeriods = [...periods].sort();
  const initialRate = rows.find(row => row.row === 3)?.values.O;
  if (initialRate !== undefined && typeof initialRate !== "number") throw new Error("Не удалось прочитать ставку старшего.");
  const senior = initialRate === undefined ? 100_000 : excelAmount(initialRate);
  const events = sortedPeriods.map(month => importedEvent("month", month, {}));
  events.push(importedEvent("source", "excel", { digest }));
  events.push(importedEvent("rate", sortedPeriods[0], { senior, junior: Math.round(senior / 2) }));
  for (const person of people.values()) {
    const terms = [];
    for (const [month, role] of [...person.observed].sort(([a], [b]) => a.localeCompare(b))) {
      const previous = terms.at(-1);
      const to = month === lastRoster ? null : moveMonth(month, 1);
      if (previous?.to === month && previous.role === role) previous.to = to;
      else terms.push({ from: month, to, role });
    }
    events.push(importedEvent("person", person.id, { name: person.name, terms }));
  }
  for (const payment of payments) events.push(importedEvent("payment", payment.person + "@" + payment.month, payment));
  for (const [index, expense] of expenses.entries()) events.push(importedEvent("expense", "x-" + token + "-" + index, expense));
  const checked = collectEvents(events);
  const aggregate = totals(ledger(checked));
  const controls = rows.find(row => row.row === 3)?.values || {};
  if ((typeof controls.E === "number" && excelAmount(controls.E) !== aggregate.received) ||
      (typeof controls.F === "number" && excelAmount(controls.F) !== aggregate.spent) ||
      (typeof controls.G === "number" && Math.round(controls.G * 100) !== aggregate.balance)) {
    throw new Error("Итоги импорта расходятся с итоговыми ячейками Excel. Проверь книгу перед переносом.");
  }
  return { events: checked, people: people.size, months: periods.size, expenses: expenses.length,
    waived: payments.filter(payment => payment.waived).length, ...aggregate };
}
