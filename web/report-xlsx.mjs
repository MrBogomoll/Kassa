import { totals, monthDetails, categoryName, labelMonth, status } from "./model.mjs";
import { localRosterDate } from "./membership.mjs";
import { writeXlsx, xlsxColumn } from "./xlsx-writer.mjs";

const xlsxDark = "123C38", xlsxGreen = "096F60";
const xlsxHeading = { fill: xlsxDark, color: "FFFFFF", bold: true, align: "center" };
const xlsxMoney = { format: 164, align: "right" };
const xlsxTotal = { bold: true, color: xlsxDark, fill: "DDEFEA" };
const xlsxColors = {
  good: ["DDF3E8", "12634D"], partial: ["FFF0D3", "874911"], due: ["FCE6E4", "A72D23"],
  info: ["E2EFFB", "245D89"], neutral: ["EDF1F2", "496168"]
};

function reportStyles() {
  const styles = {
    body: {},
    title: { bold: true, color: xlsxDark, size: 15, line: true },
    section: { bold: true, color: xlsxGreen, size: 11 },
    note: { color: "50666A", italic: true },
    head: xlsxHeading,
    total: xlsxTotal, totalMoney: { ...xlsxTotal, ...xlsxMoney },
    label: { ...xlsxTotal, align: "center" },
    kpi: { ...xlsxTotal, format: 164, align: "center" },
    cashLabel: xlsxHeading,
    cash: { ...xlsxHeading, format: 164 },
    debt: { ...xlsxTotal, color: "A72D23", format: 164, align: "center" }
  };
  for (const [name, [fill, color]] of Object.entries(xlsxColors)) {
    styles[name] = { fill, color, align: "center" };
    styles[name + "Money"] = { fill, color, ...xlsxMoney };
  }
  for (const [i, fill] of ["FFFFFF", "F2F7F6"].entries()) {
    styles["text" + i] = { fill, wrap: true };
    styles["money" + i] = { fill, ...xlsxMoney };
    styles["month" + i] = { fill, format: 165, align: "center" };
  }
  return styles;
}

function reportDate(key) {
  const [year, month, day = 1] = key.split("-").map(Number);
  const serial = Date.UTC(year, month - 1, day) / 86400000 + 25569;
  return serial < 61 ? serial - 1 : serial; // Excel treats 1900 as a leap year.
}

function reportHeight(text, width) {
  const lines = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / (width * .82))), 0);
  return Math.min(405, 8 + 14 * lines);
}

function reportMoney(kopecks, style, formula) {
  return [kopecks / 100, style, formula];
}

function reportSum(value, col, start, end, style = "totalMoney") {
  return reportMoney(value, style, end >= start ? `SUM(${col}${start}:${col}${end})` : undefined);
}

const reportHead = labels => labels.map(label => [label, "head"]);
const reportFilter = (header, count) => count ? [header, header + count] : null;

function reportPayment(entry) {
  const [label, tone] = status(entry);
  if (entry.paid) return reportMoney(entry.paid, tone + "Money");
  if (tone === "neutral") return [label, tone];
  if (entry.fromCredit && !entry.remaining) return ["Зачёт", tone];
  return reportMoney(0, tone + "Money");
}

// Use the same settled rows as the UI. A credit can cover another month,
// but only the original payment is a receipt in the cash-flow statement.
export async function exportWorkbook(state, listName, { now = new Date(), notes = false } = {}) {
  const summary = totals(state, undefined, now);
  const periods = summary.periods;
  const months = periods.map(({ key }) => monthDetails(state, key, now));
  const people = [...state.people].sort((a, b) => a[1].name.localeCompare(b[1].name, "ru") || a[0].localeCompare(b[0]));
  const names = new Map(), counts = new Map();
  for (const [, { name }] of people) counts.set(name, (counts.get(name) || 0) + 1);
  const seen = new Map();
  for (const [id, { name }] of people) {
    seen.set(name, (seen.get(name) || 0) + 1);
    names.set(id, counts.get(name) > 1 ? `${name} (${seen.get(name)})` : name);
  }
  const nCharges = months.reduce((n, m) => n + m.people.length, 0);
  const nExpenses = months.reduce((n, m) => n + m.expenses.length, 0);
  const precise = months.some(m => m.people.some(p => [p.paid, p.due, p.fromCredit, p.writtenOff, m.rate[p.role] || 0]
    .some(amount => amount % 100)) || m.expenses.some(e => e.amount % 100));
  const date = localRosterDate(now).split("-").reverse().join(".");
  const largest = Math.max(summary.expected, summary.received, summary.spent);
  const width = Math.max(16, Math.ceil(Math.log10(1 + largest / 100) * 4 / 3) + 5) + (precise ? 3 : 0);
  const nameWidth = 28;
  function* heading(title, count) {
    yield [2, Array.from({ length: count }, (_, i) => [i ? null : title, "title"]), 29];
    yield [3, [["На " + date, "note"], [listName, "section"]], 22];
  }

  const overview = {
    name: "Сводка", tabColor: xlsxDark, widths: [26, 21, 21, 21, 21, 23], freezeRows: 10,
    *rows() {
      yield* heading("Касса за всё время", overview.widths.length);
      yield [5, [["Остаток кассы", "cashLabel"], ...["Собрано", "Потрачено", "Начислено", "Долг", "Переплата"].map(t => [t, "label"])], 23];
      const last = 10 + periods.length;
      yield [6, [reportMoney(summary.balance, "cash", "C6-D6"), reportSum(summary.received, "D", 11, last, "kpi"),
        reportSum(summary.spent, "F", 11, last, "kpi"), reportSum(summary.expected, "C", 11, last, "kpi"),
        reportSum(summary.remaining, "E", 11, last, "debt"), reportMoney(summary.credit, "kpi", "'Взносы'!F" + (9 + people.length))], 32];
      yield [8, [["Движение денег по месяцам", "section"]], 22];
      yield [9, [["Долг учитывает списания и зачёт переплат. В остаток кассы входят только реальные поступления и расходы.", "note"]], 18];
      yield [10, reportHead(["Месяц", "Начислено", "Внесено", "Долг", "Расходы", "Остаток кассы"]), 23];
      let balance = 0;
      for (const [i, m] of periods.entries()) {
        const r = 11 + i, style = "money" + (i % 2);
        balance += m.received - m.spent;
        yield [r, [[reportDate(m.key), "month" + (i % 2)], reportMoney(m.expected, style), reportMoney(m.received, style),
          reportMoney(m.remaining, m.remaining ? "dueMoney" : style), reportMoney(m.spent, style),
          reportMoney(balance, style, (i ? `G${r-1}+` : "") + `D${r}-F${r}`)], 22];
      }
      yield [last + 1, [["Итого", "total"], ...[summary.expected, summary.received, summary.remaining, summary.spent, summary.balance]
        .map((v, i) => reportMoney(v, "totalMoney", ["E6", "C6", "F6", "D6", "B6"][i]))], 24];
      if (!periods.length) yield [13, [["Пока нет открытых месяцев.", "note"]], 20];
    }
  };

  const matrix = {
    name: "Взносы", tabColor: xlsxGreen, freezeRows: 8, freezeColumns: 2, filter: reportFilter(8, people.length),
    repeatColumns: periods.length > 8 ? "B" : null,
    widths: [nameWidth, width, width, width, width, ...periods.map(() => Math.max(20, width))],
    *rows() {
      yield* heading("Взносы по участникам", matrix.widths.length);
      yield [5, [["Взнос закрыт", "good"], ["Частично", "partial"], ["Не сдано", "due"], ["Сверх / аванс", "info"], ["Без взноса", "neutral"]], 21];
      yield [6, [["В ячейках указаны внесённые суммы. Пустая ячейка означает, что участника не было в составе.", "note"]], 18];
      yield [7, [["«Зачёт» означает, что месяц закрыт из переплаты. Подробности есть на листе «Начисления».", "note"]], 18];
      yield [8, [...reportHead(["Участник", "Начислено", "Внесено", "Долг", "Переплата"]),
        ...periods.map(m => [labelMonth(m.key), "head"])], 24];
      const lastCol = xlsxColumn(matrix.widths.length + 1);
      const paidByMonth = new Map(periods.map(({ key }, i) => [key, i]));
      for (const [i, [id]] of people.entries()) {
        const person = summary.byPerson.get(id) || { expected: 0, received: 0, remaining: 0, credit: 0, history: [] };
        const cells = Array(periods.length).fill(null), r = i + 9;
        for (const p of person.history) cells[paidByMonth.get(p.key)] = reportPayment(p);
        const style = "money" + (i % 2);
        yield [r, [[names.get(id), "text" + (i % 2)], reportMoney(person.expected, style),
          reportMoney(person.received, style, periods.length ? `SUM(G${r}:${lastCol}${r})` : undefined),
          reportMoney(person.remaining, person.remaining ? "dueMoney" : style, `MAX(0,ROUND(C${r}-D${r},2))`),
          reportMoney(person.credit, person.credit ? "infoMoney" : style, `MAX(0,ROUND(D${r}-C${r},2))`), ...cells],
          reportHeight(names.get(id), nameWidth)];
      }
      const values = [summary.expected, summary.received, summary.remaining, summary.credit, ...periods.map(m => m.received)];
      yield [9 + people.length, [["Итого", "total"], ...values.map((v, i) => reportSum(v, xlsxColumn(i + 3), 9, 8 + people.length))], 24];
      if (!people.length) yield [11, [["Пока нет участников.", "note"]], 20];
    }
  };

  const details = {
    name: "Начисления", tabColor: "497C98", freezeRows: 6, freezeColumns: 2, filter: reportFilter(6, nCharges),
    widths: [17, nameWidth, 20, width, width, width, Math.max(width, 20), width, width, 25, ...(notes ? [52] : [])],
    *rows() {
      yield* heading("Начисления", details.widths.length);
      yield [5, [["Ставка указана за соответствующий месяц. Начислено с учётом освобождений и списаний. Зачёт переплаты не увеличивает сумму взносов.", "note"]], 20];
      yield [6, reportHead(["Месяц", "Участник", "Категория", "Ставка", "Начислено", "Внесено", "Из переплаты", "Списано", "Долг", "Статус",
        ...(notes ? ["Примечание"] : [])]), 24];
      let row = 7, credit = 0, relief = 0;
      for (const m of months) {
        for (const p of m.people) {
          const [label, tone] = status(p);
          const name = names.get(p.id), role = categoryName(state, p.role);
          const text = "text" + (row % 2), money = "money" + (row % 2);
          const height = Math.max(reportHeight(name, nameWidth), reportHeight(role, 20), notes ? reportHeight(p.note, 52) : 0);
          credit += p.fromCredit;
          relief += p.writtenOff;
          yield [row, [[reportDate(p.key), "month" + (row % 2)], [name, text], [role, text], reportMoney(m.rate[p.role] || 0, money),
            reportMoney(p.due, money), reportMoney(p.paid, money), reportMoney(p.fromCredit, money), reportMoney(p.writtenOff, money),
            reportMoney(p.remaining, p.remaining ? "dueMoney" : money), [label, tone], ...(notes ? [[p.note, text]] : [])], height];
          row++;
        }
      }
      yield [row, [["Итого", "total"], ...Array(3).fill([null, "total"]),
        ...[summary.expected, summary.received, credit, relief, summary.remaining].map((v, i) => reportSum(v, xlsxColumn(i + 6), 7, row - 1)),
        [null, "total"], ...(notes ? [[null, "total"]] : [])], 24];
      if (!nCharges) yield [row + 2, [["Пока нет начислений.", "note"]], 20];
    }
  };

  const expenses = {
    name: "Расходы", tabColor: "B56A43", widths: [23, 68, 23], freezeRows: 5, filter: reportFilter(5, nExpenses),
    *rows() {
      yield* heading("Расходы", 3);
      yield [5, reportHead(["Месяц", "Назначение", "Сумма"]), 24];
      let row = 6;
      for (const [i, m] of months.entries()) {
        for (const expense of m.expenses) {
          const note = expense.note || "Без описания";
          yield [row, [[reportDate(periods[i].key), "month" + (row % 2)], [note, "text" + (row % 2)],
            reportMoney(expense.amount, "money" + (row % 2))], reportHeight(note, 68)];
          row++;
        }
      }
      yield [row, [["Итого", "total"], [null, "total"], reportSum(summary.spent, "D", 6, row - 1)], 24];
      if (!nExpenses) yield [row + 2, [["Расходов пока нет.", "note"]], 20];
    }
  };

  return writeXlsx([overview, matrix, details, expenses], reportStyles(), precise);
}
