import { totals, monthDetails, categoryName, status, collectionPeriod, moveMonth, rateFor, activeTerm } from "./model.mjs";
import { localRosterDate } from "./membership.mjs";
import { writeXlsx, xlsxColumn } from "./xlsx-writer.mjs";

const xlsxDark = "123C38", xlsxGreen = "096F60";
const xlsxHeading = { fill: xlsxDark, color: "FFFFFF", bold: true, align: "center", wrap: true };
const xlsxMoney = { format: 164, align: "right", indent: 1 };
const xlsxTotal = { bold: true, color: xlsxDark, fill: "D8ECE7", grid: true };
const xlsxInput = { fill: "EDF5FF", color: "115797", grid: true };
const xlsxColors = {
  good: ["DDF3E8", "12634D"], partial: ["FFF0D3", "874911"], due: ["FCE6E4", "A72D23"],
  info: ["E2EFFB", "245D89"], neutral: ["EDF1F2", "496168"]
};

function reportStyles() {
  const styles = {
    body: {},
    title: { bold: true, color: xlsxDark, size: 14, line: true, wrap: true },
    section: { bold: true, color: xlsxGreen, size: 10, wrap: true },
    note: { color: "50666A", wrap: true },
    head: xlsxHeading,
    headMonth: { ...xlsxHeading, format: 168, fill: "17685E", grid: true },
    headQuarter: { ...xlsxHeading, format: 168, fill: "345967", grid: true, left: true },
    headYear: { ...xlsxHeading, format: 168, fill: "1C4564", grid: true, left: true },
    total: xlsxTotal, totalMoney: { ...xlsxTotal, ...xlsxMoney },
    totalSigned: { ...xlsxTotal, ...xlsxMoney, format: 166 },
    label: { ...xlsxTotal, align: "center" },
    kpi: { ...xlsxTotal, format: 164, align: "center" },
    cashLabel: xlsxHeading,
    cash: { ...xlsxHeading, format: 164 },
    debt: { ...xlsxTotal, color: "A72D23", format: 164, align: "center" },
    inputDate: { ...xlsxInput, format: 167, align: "center", bold: true },
    date: { format: 167, align: "center", color: xlsxGreen, bold: true },
    guideStep: { ...xlsxTotal, wrap: true, indent: 1 },
    guide: { grid: true, wrap: true, indent: 1 }
  };
  for (const [name, [fill, color]] of Object.entries(xlsxColors)) {
    styles[name] = { fill, color, grid: true, align: "center", wrap: true };
  }
  for (const [i, fill] of ["FFFFFF", "EBF3F2"].entries()) {
    const stripe = { fill, grid: true };
    const field = { ...xlsxInput, fill: i ? "E4EFFB" : "F4F9FF" };
    styles["name" + i] = { ...stripe, bold: true, wrap: true, indent: 1 };
    styles["signed" + i] = { ...stripe, ...xlsxMoney, bold: true, format: 166 };
    styles["editName" + i] = { ...field, bold: true, wrap: true, indent: 1 };
    styles["editMoney" + i] = { ...field, ...xlsxMoney };
    styles["editMonth" + i] = { ...field, format: 165, align: "center" };
    styles["editText" + i] = { ...field, wrap: true, indent: 1 };
    for (const edge of ["", "Top"]) {
      const row = { ...stripe, top: !!edge };
      styles["text" + edge + i] = { ...row, wrap: true, indent: 1 };
      styles["person" + edge + i] = { ...row, wrap: true, indent: 1, bold: true };
      styles["money" + edge + i] = { ...row, ...xlsxMoney };
      for (const [name, [bg, color]] of Object.entries(xlsxColors))
        styles[name + edge + "Band" + i] = { ...row, fill: bg, color, align: "center", wrap: true };
      for (const band of [0, 1]) {
        styles["month" + edge + i + band] = { ...row, format: 168, align: "center", bold: true,
          fill: band ? "DAE7F4" : "C9E9DF", color: band ? "25486A" : xlsxDark };
      }
    }
    for (const [edge, left] of [["", false], ["Left", true]]) {
      styles["paid" + edge + i] = { ...field, ...xlsxMoney, left };
      styles["fee" + edge + i] = { ...stripe, ...xlsxMoney, left };
      styles["later" + edge + i] = { ...stripe, ...xlsxMoney, left, color: "537073", fill: i ? "EDF1F4" : "F6F8F9" };
    }
  }
  return styles;
}

function reportDate(key) {
  const [year, month, day = 1] = key.split("-").map(Number);
  const serial = Date.UTC(year, month - 1, day) / 86400000 + 25569;
  return serial < 61 ? serial - 1 : serial; // Excel treats 1900 as a leap year.
}

function reportHeight(text, width) {
  const lines = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / (width * .77))), 0);
  return Math.min(405, 10 + 15 * lines);
}

function reportMoney(kopecks, style, formula) {
  return [kopecks / 100, style, formula];
}

const reportHead = labels => labels.map(label => [label, "head"]);
const reportValidation = range => ({ range, type: "decimal", min: 0, max: 100000000,
  message: "Введи сумму в рублях от 0 до 100 000 000." });
const reportRule = (range, formula, tone) => ({ range, formula, fill: xlsxColors[tone][0], color: xlsxColors[tone][1] });

// Future ledger rows and columns are aligned on both working sheets. Historical
// charges are values so changing a person's rate cannot rewrite the original list.
export async function exportWorkbook(state, listName, { now = new Date(), notes = false, reserve = 5 } = {}) {
  const summary = totals(state, undefined, now);
  const periods = summary.periods;
  const months = periods.map(({ key }) => monthDetails(state, key, now));
  const cycle = collectionPeriod(state, now);
  const through = periods.length && periods.at(-1).key < cycle ? periods.at(-1).key : cycle;
  const start = periods.length ? moveMonth(periods.at(-1).key, 1) : moveMonth(cycle, 1);
  const extra = new Map([[0, 0], [1, 10], [5, 30], [10, 100]]).get(reserve);
  if (extra == null) throw new Error("Выбери запас для книги Excel.");
  const extension = Array.from({ length: reserve * 12 }, (_, i) => moveMonth(start, i));
  const keys = [...periods.map(m => m.key), ...extension];
  const end = keys.at(-1) || through;
  const futureRates = new Map(extension.map(key => [key, rateFor(state, key)]));
  const rate = futureRates.get(start) || rateFor(state, start);
  const people = [...state.people].sort((a, b) => a[1].name.localeCompare(b[1].name, "ru") || a[0].localeCompare(b[0]));
  const names = new Map(), counts = new Map(), seen = new Map();
  for (const [, { name }] of people) counts.set(name, (counts.get(name) || 0) + 1);
  const rows = people.map(([id, person]) => {
    const name = person.name;
    seen.set(name, (seen.get(name) || 0) + 1);
    const display = counts.get(name) > 1 ? `${name} (${seen.get(name)})` : name;
    names.set(id, display);
    const term = activeTerm(person, start) || person.terms.find(t => t.from > start) || person.terms.at(-1);
    const until = person.terms.at(-1).to;
    const last = until ? moveMonth(until, -1) : null;
    const initialRate = futureRates.get(term.from) || rate;
    const item = summary.byPerson.get(id);
    return { person, display, first: term.from, last, amount: initialRate[term.role] || 0, expected: item?.expected || 0,
      received: item?.received || 0, history: new Map(item?.history.map(p => [p.key, p])) };
  });
  const slots = Math.max(1, people.length + extra);
  const bottom = slots + 5;
  const last = xlsxColumn(5 + keys.length);
  const col = i => xlsxColumn(6 + i);
  const historyEnd = 5 + people.length;
  const expenseCount = months.reduce((n, m) => n + m.expenses.length, 0);
  const expenseEnd = 5 + Math.max(1, expenseCount + reserve * 100);
  const entryCount = months.reduce((n, m) => n + m.people.length, 0);
  const precise = !!reserve || months.some(m => m.people.some(p => [p.paid, p.due, p.fromCredit, p.writtenOff, m.rate[p.role] || 0]
    .some(amount => amount % 100)) || m.expenses.some(e => e.amount % 100));
  const digits = Math.ceil(Math.log10(1 + Math.max(summary.expected, summary.received, summary.spent) / 100) * 4 / 3);
  const width = Math.max(16, digits + 5) + (precise ? 3 : 0);
  const nameWidth = 24;
  const stamp = reportDate(localRosterDate(now));
  const feeGrid = `$F$6:$${last}$${bottom}`;
  const paidGrid = `F6:${last}${bottom}`;
  const amountDue = "INDEX(FeeGrid,ROW()-5,COLUMN()-5)";
  const unpaid = "INDEX(DebtGrid,ROW()-5,COLUMN()-5)";
  const rowEnd = 10 + Math.max(1, keys.length);
  const matrixWidth = [nameWidth, Math.max(19, width), width, width, ...keys.map(() => width)];
  const gridPrint = `B2:${xlsxColumn(5 + periods.length)}${Math.max(historyEnd, 6)}`;
  const header = (name, count) => [[name, "title"], ...Array(count - 1).fill([null, "title"])];
  const block = i => (Number(keys[i].slice(-2)) - 1) % 3 === 0;
  const monthHeaders = keys.map((k, i) => [reportDate(k), k.endsWith("-01") ? "headYear" : block(i) ? "headQuarter" : "headMonth"]);
  const monthSums = field => keys.map((_, i) => {
    const c = col(i), sum = `SUM(${c}6:${c}${bottom})`;
    if (periods[i]) return reportMoney(periods[i][field], "totalMoney", sum);
    return ["", "totalMoney", `IF(AND(${c}5>'Сводка'!$C$3,${sum}=0),"",${sum})`];
  });
  const sumRows = c => `SUM(${c}6:${c}${bottom})`;
  const sumRange = c => `SUM(${c}11:${c}${rowEnd})`;
  const maxDate = reportDate(moveMonth(end, 1)) - 1;
  const rangeLabel = k => k.split("-").reverse().join(".");

  const overview = {
    name: "Сводка", tabColor: xlsxDark, widths: [23, 21, 21, 21, 21, 23].map(w => Math.max(w, width)),
    freezeRows: 10, printArea: `B2:G${Math.max(11, 10 + periods.length)}`,
    validations: [{ range: "C3", type: "date", min: reportDate(through), max: maxDate,
      message: `Введи дату с ${rangeLabel(through)} по ${rangeLabel(end)} включительно.` }],
    conditional: [reportRule(`E11:E${rowEnd}`, "N(E11)>0", "due"),
      reportRule(`B11:B${rowEnd}`, "$B11>$C$3", "neutral"), reportRule("C9", "C9<>0", "due")],
    *rows() {
      yield [2, [["Сводка", "title"], [listName, "section"]], reportHeight(listName, 21) + 8];
      yield [3, [["Начислять по", "label"], [reportDate(through), "inputDate"], ["Запас до", "label"],
        [reportDate(end), "date"], ["Выгрузка", "label"], [stamp, "date"]], 26];
      yield [5, [["Остаток кассы", "cashLabel"], ...["Собрано", "Потрачено", "Начислено", "Недостача", "Переплата"].map(t => [t, "label"])], 23];
      const net = `'Взносы'!C6:C${bottom}`;
      yield [6, [reportMoney(summary.balance, "cash", "ROUND(C6-D6,2)"), reportMoney(summary.received, "kpi", sumRange("D")),
        reportMoney(summary.spent, "kpi", `SUM('Расходы'!D6:D${expenseEnd})`), reportMoney(summary.expected, "kpi", sumRange("C")),
        reportMoney(summary.remaining, "debt", `SUMIF(${net},">0")`), reportMoney(summary.credit, "kpi", `-SUMIF(${net},"<0")`)], 29];
      yield [8, [["По месяцам", "section"], ["Порядок работы", "note"], ["Лист «Памятка»", "section"]], 19];
      yield [9, [["Контроль расходов", "note"], [0, "totalMoney", `ROUND(D6-${sumRange("F")},2)`],
        ["Вне таблицы", "note"], ["Должно быть 0 ₽", "note"]], 20];
      yield [10, reportHead(["Месяц", "Начислено", "Внесено", "Недостача", "Расходы", "Остаток кассы"]), 23];
      let balance = 0;
      for (const [i, key] of keys.entries()) {
        const r = 11 + i, m = periods[i], c = col(i), history = !!m;
        const style = "money" + (i % 2);
        balance += (m?.received || 0) - (m?.spent || 0);
        const expenseMonths = `'Расходы'!$B$6:$B$${expenseEnd}`;
        const atMonth = `SUMIFS('Расходы'!$D$6:$D$${expenseEnd},${expenseMonths},">="&B${r},${expenseMonths},"<"&DATE(YEAR(B${r}),MONTH(B${r})+1,1))`;
        const debt = `SUM('Расчёт'!${c}6:${c}${bottom})`;
        const running = `ROUND(SUM(D$11:D${r})-SUM(F$11:F${r}),2)`;
        yield [r, [[reportDate(key), "month" + (i % 2) + (Math.floor(i / 3) % 2)],
          [history ? m.expected / 100 : "", style, `'Состав'!${c}4`],
          [history ? m.received / 100 : "", style, `'Взносы'!${c}4`],
          [history ? m.remaining / 100 : "", style, history ? debt : `IF(C${r}="","",${debt})`],
          [history ? m.spent / 100 : "", style, history ? atMonth : `IF(AND(B${r}>$C$3,${atMonth}=0),"",${atMonth})`],
          [history ? balance / 100 : "", style, history ? running : `IF(COUNT(C${r}:F${r})=0,"",${running})`]], 23];
      }
      if (!keys.length) yield [11, [["Пока нет месяцев", "note"]], 24];
    }
  };

  const matrix = {
    name: "Взносы", tabColor: xlsxGreen, freezeRows: 5, freezeColumns: 2, widths: matrixWidth,
    repeatColumns: keys.length > 8 ? "B" : null, printArea: gridPrint,
    validations: keys.length ? [reportValidation(paidGrid)] : [],
    conditional: [
      reportRule(`C6:C${bottom}`, "N(C6)>0", "due"), reportRule(`C6:C${bottom}`, "N(C6)<0", "info"),
      reportRule(`B6:B${bottom}`, 'AND(B6="",N(E6)>0)', "due"),
      ...(keys.length ? [
        reportRule(paidGrid, `AND(F6>0,F6>N(${amountDue}))`, "info"),
        reportRule(paidGrid, `AND(N(${amountDue})>0,${unpaid}=0)`, "good"),
        reportRule(paidGrid, `AND(${unpaid}>0,${unpaid}<N(${amountDue}))`, "partial"),
        reportRule(paidGrid, `${unpaid}>0`, "due"),
        reportRule(paidGrid, `AND(COLUMN()<=${5 + periods.length},N(${amountDue})=0)`, "neutral")
      ] : [])
    ],
    *rows() {
      yield [2, header("Взносы", 4), 28];
      yield [3, [["См. «Памятку»", "note"], ["Оплачено", "good"], ["Частично", "partial"], ["Не сдано", "due"],
        ["Аванс", "info"], ["Без взноса", "neutral"]].slice(0, matrixWidth.length), 24];
      yield [4, [["Итого", "total"], reportMoney(summary.expected - summary.received, "totalSigned", sumRows("C")),
        reportMoney(summary.expected, "totalMoney", sumRows("D")), reportMoney(summary.received, "totalMoney", sumRows("E")),
        ...monthSums("received")], 26];
      yield [5, [...reportHead(["Участник", "Недостача", "Начислено", "Внесено"]), ...monthHeaders], 26];
      for (let i = 0; i < slots; i++) {
        const p = rows[i], stripe = i % 2, r = i + 6, display = p?.display || "";
        const monthly = keys.map((key, j) => {
          const entry = p?.history.get(key);
          const variant = j >= periods.length ? "later" : "paid";
          return [entry ? entry.paid / 100 : null, variant + (block(j) ? "Left" : "") + stripe];
        });
        const link = `'Состав'!B${r}`;
        const total = (amount, style, formula) => p || !keys.length
          ? reportMoney(amount, style + stripe, keys.length ? formula : undefined)
          : ["", style + stripe, `IF(AND($B${r}="",${formula}=0),"",${formula})`];
        yield [r, [[display, "name" + stripe, `IF(${link}="","",${link})`],
          total((p?.expected || 0) - (p?.received || 0), "signed", `ROUND(N(D${r})-N(E${r}),2)`),
          total(p?.expected || 0, "money", `SUM('Состав'!F${r}:${last}${r})`),
          total(p?.received || 0, "money", `SUM(F${r}:${last}${r})`), ...monthly],
          reportHeight(display, nameWidth)];
      }
    }
  };

  const roster = {
    name: "Состав", tabColor: "39788A", freezeRows: 5, freezeColumns: 2, widths: matrixWidth,
    repeatColumns: keys.length > 8 ? "B" : null, printArea: gridPrint,
    namedRanges: keys.length ? { FeeGrid: feeGrid } : {},
    validations: [reportValidation(`C6:C${bottom}`), ...(keys.length ? [reportValidation(paidGrid)] : []),
      { range: `D6:E${bottom}`, type: "date", min: 1, max: reportDate("2200-01"), message: "Укажи дату, например 01.02.2027." }],
    conditional: [reportRule(`B6:D${bottom}`, 'AND($B6<>"",OR($C6="",$D6=""))', "partial")],
    *rows() {
      yield [2, header("Состав", 4), 28];
      yield [3, [[reserve ? `Авто с ${rangeLabel(start)}` : "Отчёт на дату", "note"], ["В месяц", "note"],
        ["Первый месяц", "note"], ["Последний вкл.", "note"]], 23];
      yield [4, [["Начислено", "total"], ...Array(3).fill([null, "total"]), ...monthSums("expected")], 26];
      yield [5, [...reportHead(["Участник", "Ставка", "С месяца", "По месяц"]), ...monthHeaders], 26];
      for (let i = 0; i < slots; i++) {
        const p = rows[i], r = i + 6, stripe = i % 2;
        const fees = keys.map((key, j) => {
          const entry = p?.history.get(key), c = col(j);
          const edge = (block(j) ? "Left" : "") + stripe;
          if (j < periods.length) {
            if (!entry) return [null, "fee" + edge];
            if (entry.pendingStart) return [0, "fee" + edge, `IF(${c}$5<='Сводка'!$C$3,${entry.plannedDue / 100},0)`];
            return reportMoney(entry.due, "fee" + edge);
          }
          // Keep gaps between scheduled terms and rate changes from the app.
          // For ordinary months the editable base rate in column C still applies.
          let fee = `N($C${r})`;
          if (p && p.first <= key && (!p.last || key <= p.last)) {
            const term = activeTerm(p.person, key);
            if (!term) return [null, "later" + edge];
            const scheduled = futureRates.get(key)[term.role] || 0;
            if (scheduled !== p.amount) fee = String(scheduled / 100);
          }
          // Compare calendar months (including both end points) even if an
          // accountant entered the actual day of joining or leaving.
          const date = `${c}$5`;
          return ["", "later" + edge,
            `IF(OR($B${r}="",$D${r}="",${date}>'Сводка'!$C$3,$D${r}>=DATE(YEAR(${date}),MONTH(${date})+1,1),AND($E${r}<>"",$E${r}<${date})),"",${fee})`];
        });
        yield [r, [[p?.display || null, "editName" + stripe], [p ? p.amount / 100 : null, "editMoney" + stripe],
          [p ? reportDate(p.first) : null, "editMonth" + stripe], [p?.last ? reportDate(p.last) : null, "editMonth" + stripe],
          ...fees], reportHeight(p?.display || "", nameWidth)];
      }
    }
  };

  // After paying its own month, credit covers the oldest unpaid charges
  // first. The remaining debt therefore occupies the newest deficits first.
  const allocation = {
    name: "Расчёт", tabColor: "809793", hidden: true, widths: matrixWidth,
    namedRanges: keys.length ? { DebtGrid: feeGrid } : {},
    *rows() {
      for (let i = 0; i < slots && keys.length; i++) {
        const r = i + 6;
        yield [r, [null, null, null, null, ...keys.map((key, j) => {
          const ref = col(j) + r;
          const later = j + 1 < keys.length ? `-SUM(${col(j + 1)}${r}:$${last}${r})` : "";
          return reportMoney(rows[i]?.history.get(key)?.remaining || 0, "body",
            `MAX(0,ROUND(MIN(N('Состав'!${ref})-N('Взносы'!${ref}),N('Взносы'!$C${r})${later}),2))`);
        })]];
      }
    }
  };

  // Preserve the app's original categories, waivers, write-offs and optional
  // notes in a separate, dated record. Working sheets never sum this archive.
  const history = {
    name: "Начисления", tabColor: "657D90", freezeRows: 5, freezeColumns: 2,
    widths: [23, nameWidth, 21, width, width, width, Math.max(width, 21), width, width, 25, ...(notes ? [50] : [])],
    filter: entryCount ? [5, 5 + entryCount] : null,
    *rows() {
      yield [2, header("Начисления", 10), 28];
      yield [3, [[`Архив ${localRosterDate(now).split("-").reverse().join(".")}`, "note"], ["Без пересчёта", "note"]], 24];
      yield [4, [["Итого на дату", "total"], ...Array(3).fill([null, "total"]),
        ...[summary.expected, summary.received,
          months.reduce((s, m) => s + m.people.reduce((v, p) => v + p.fromCredit, 0), 0),
          months.reduce((s, m) => s + m.people.reduce((v, p) => v + p.writtenOff, 0), 0),
          summary.remaining].map((v, i) => reportMoney(v, "totalMoney", entryCount ? `SUM(${xlsxColumn(i+6)}6:${xlsxColumn(i+6)}${5+entryCount})` : undefined)),
        [null, "total"], ...(notes ? [[null, "total"]] : [])], 26];
      yield [5, reportHead(["Месяц", "Участник", "Категория", "Ставка", "Начислено", "Внесено", "Из переплаты", "Списано",
        "Недостача", "Статус", ...(notes ? ["Примечание"] : [])]), 26];
      let row = 6, band = 0;
      for (const m of months) {
        if (!m.people.length) continue;
        for (const [j, p] of m.people.entries()) {
          const [label, tone] = status(p);
          const name = names.get(p.id), role = categoryName(state, p.role);
          const edge = j ? "" : "Top", suffix = edge + (j % 2);
          const money = "money" + suffix;
          const height = Math.max(reportHeight(name, nameWidth), reportHeight(role, 21), notes ? reportHeight(p.note, 50) : 0);
          yield [row++, [[reportDate(p.key), "month" + suffix + band], [name, "person" + suffix], [role, "text" + suffix],
            reportMoney(m.rate[p.role] || 0, money), reportMoney(p.due, money), reportMoney(p.paid, money),
            reportMoney(p.fromCredit, money), reportMoney(p.writtenOff, money), reportMoney(p.remaining, money),
            [label, tone + edge + "Band" + (j % 2)], ...(notes ? [[p.note, "text" + suffix]] : [])], height];
        }
        band = 1 - band;
      }
      if (!entryCount) yield [6, [["Нет начислений", "note"]], 23];
    }
  };

  const expenses = {
    name: "Расходы", tabColor: "B56A43", widths: [23, 55, Math.max(23, width)], freezeRows: 5,
    filter: [5, expenseEnd], printArea: `B2:D${Math.max(6, expenseCount + 5)}`,
    validations: [reportValidation(`D6:D${expenseEnd}`), ...(keys.length ? [{ range: `B6:B${expenseEnd}`,
      type: "date", min: reportDate(keys[0]), max: maxDate, message: "Укажи дату в пределах месяцев книги." }] : [])],
    conditional: [reportRule(`B6:D${expenseEnd}`, "AND($D6>0,N($B6)<1)", "due")],
    *rows() {
      yield [2, header("Расходы", 3), 28];
      yield [3, [["Месяц покупки", "note"], ["Введи дату, описание и сумму покупки в свободной строке.", "note"]], 33];
      yield [4, [["Всего", "total"], [null, "total"], reportMoney(summary.spent, "totalMoney", `SUM(D6:D${expenseEnd})`)], 25];
      yield [5, reportHead(["Месяц", "Назначение", "Сумма"]), 26];
      let row = 6;
      for (const [i, m] of months.entries()) {
        for (const expense of m.expenses) {
          const note = expense.note || "Без описания", stripe = row % 2;
          yield [row, [[reportDate(periods[i].key), "editMonth" + stripe], [note, "editText" + stripe],
            reportMoney(expense.amount, "editMoney" + stripe)], reportHeight(note, 55)];
          row++;
        }
      }
      for (; row <= expenseEnd; row++) yield [row, [[null, "editMonth" + (row % 2)], [null, "editText" + (row % 2)],
        [null, "editMoney" + (row % 2)]], 23];
    }
  };

  const guide = {
    name: "Памятка", tabColor: "758A4D", widths: [23, 51], freezeRows: 3,
    *rows() {
      yield [2, header("Памятка", 2), 28];
      yield [3, reportHead(["Задача", "Как вести кассу"]), 26];
      const tips = [
        ["Это отдельная книга", "Изменения сохраняются в Excel. Они не передаются в приложение. Перед началом работы сохрани исходную копию."],
        ...(reserve ? [
          ["Новый месяц", `На листе «Сводка» в C3 укажи первое число нужного месяца, например 01.${rangeLabel(start)}. Откроются начисления сразу за все месяцы до этой даты включительно.`],
          ["Новый участник", `На листе «Состав» заполни свободную строку. В B введи имя, в C ставку, в D первый месяц взносов, например 01.${rangeLabel(start)}. Имя появится во «Взносах».`],
          ["Выход из состава", "В столбце E листа «Состав» укажи последний оплачиваемый месяц. Например, если человек уходит с февраля, введи 1 января. Не удаляй строку, чтобы сохранить историю."],
          ["Ставка и льготы", `С ${rangeLabel(start)} действует ставка из C. Книга учитывает отдельные ставки и перерывы, заданные в приложении. Чтобы изменить взнос за один месяц, впиши сумму в его столбец. Для освобождения поставь 0.`],
          ["Что уже начислено", "Начисления из приложения сохранены по прежним ставкам. Даты в D и E управляют новыми месяцами. Если месяц уже был в приложении, исправляй его сумму отдельно."],
          ["Запас книги", `Месяцы до ${rangeLabel(end)} включительно. При выгрузке добавлено мест для участников — ${extra}, для расходов — ${reserve * 100}. Не вставляй и не сортируй строки по отдельности на связанных листах.`]
        ] : [["Режим отчёта", "В книге только открытые месяцы. Для продолжения учёта при экспорте из приложения выбери запас на 1, 5 или 10 лет."]]),
        ["Взнос", "Во «Взносах» найди имя и месяц. Впиши всю сумму за этот месяц в рублях. Пусто означает, что платёж не записан. Начисленные суммы смотри в «Составе»."],
        ["Недостача", "Сумма без знака — долг, с минусом — переплата. Ноль означает, что долг закрыт. В строке «Итого» показана разница. В «Сводке» долги и переплаты разных людей указаны отдельно."],
        ["Зачёт", "Излишек сначала покрывает самые ранние долги того же человека. Зелёная ячейка без платежа означает зачёт. Жёлтая означает частичную оплату, красная — долг, голубая — аванс."],
        ["Расход", "В свободной строке «Расходов» укажи дату, назначение и сумму. Если в «Сводке» контроль расходов отличается от нуля, проверь даты и месяцы покупок."],
        ["Архив", "«Начисления» хранят ставки, статусы и списания на дату выгрузки. Новые платежи и исправления меняют рабочие листы и «Сводку». Архив остаётся прежним."]
      ];
      for (const [i, [label, text]] of tips.entries())
        yield [4 + i, [[label, "guideStep"], [text, "guide"]], Math.max(reportHeight(label, 22), reportHeight(text, 47))];
    }
  };
  return writeXlsx([overview, matrix, roster, expenses, history, guide, allocation], reportStyles(), precise);
}
