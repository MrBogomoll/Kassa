import { writeXlsx, xlsxEscape } from "./xlsx-writer.mjs";

// A fixed-size A4 chart block stays legible when the full roster spans pages.
// Both measures use the same order and the same colour key as the table.
const debtChartLimit = 20;
const debtDataStart = 6;

function debtChartXml({ sheet, people, amounts, ring, numbered, precise }) {
  const size = people.length;
  const labels = numbered ? "B" : "C";
  const values = amounts ? "D" : "F";
  const range = col => `'${sheet}'!$${col}$${debtDataStart}:$${col}$${debtDataStart + size - 1}`;
  const ref = (col, type, fn) => `<c:${type}Ref><c:f>${xlsxEscape(range(col))}</c:f><c:${type}Cache>` +
    (type === "num" ? "<c:formatCode>General</c:formatCode>" : "") +
    `<c:ptCount val="${size}"/>` + people.map((p, i) => `<c:pt idx="${i}"><c:v>${xlsxEscape(fn(p, i))}</c:v></c:pt>`).join("") +
    `</c:${type}Cache></c:${type}Ref>`;
  const noLine = '<a:ln><a:noFill/></a:ln>';
  const fill = color => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
  const text = (angle = 0) => `<c:txPr><a:bodyPr rot="${angle * 60000}"/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900">${fill("365354")}<a:latin typeface="Helvetica Neue"/></a:defRPr></a:pPr><a:endParaRPr lang="ru-RU"/></a:p></c:txPr>`;
  const series = '<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>' +
    (amounts ? "Сумма задолженности" : "Незакрытые взносы") + '</c:v></c:tx>' +
    people.map(({ paint }, i) => `<c:dPt><c:idx val="${i}"/><c:spPr>${fill(paint)}${ring ? `<a:ln w="12700">${fill("FFFFFF")}</a:ln>` : noLine}</c:spPr></c:dPt>`).join("") +
    `<c:cat>${ref(labels, "str", p => numbered ? p.index : p.name)}</c:cat>` +
    `<c:val>${ref(values, "num", p => amounts ? p.amount / 100 : p.months)}</c:val></c:ser>`;
  const ticks = '<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>';
  const scale = '<c:scaling><c:orientation val="minMax"/><c:min val="0"/></c:scaling>';
  const numeric = amounts && precise ? "#,##0.00" : "#,##0";
  const unit = !amounts && people.every(p => p.months <= 8) ? '<c:majorUnit val="1"/>' : '';
  const graph = ring
    ? `<c:doughnutChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`
    : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="1"/>${series}<c:gapWidth val="50"/><c:axId val="1"/><c:axId val="2"/></c:barChart>
      <c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${ticks}<c:spPr><a:ln w="9525">${fill("85AAA4")}</a:ln></c:spPr>${text(numbered || size <= 3 ? 0 : -45)}
      <c:crossAx val="2"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="65"/><c:tickLblSkip val="1"/><c:tickMarkSkip val="1"/></c:catAx>
      <c:valAx><c:axId val="2"/>${scale}<c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr><a:ln w="6350">${fill("DCE6E4")}</a:ln></c:spPr></c:majorGridlines>
      <c:numFmt formatCode="${numeric}" sourceLinked="0"/>${ticks}<c:spPr>${noLine}</c:spPr>${text()}<c:crossAx val="1"/><c:crosses val="autoZero"/><c:crossBetween val="between"/>${unit}</c:valAx>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
    <c:lang val="ru-RU"/><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${graph}</c:plotArea>
    <c:plotVisOnly val="1"/><c:dispBlanksAs val="zero"/></c:chart><c:spPr><a:noFill/>${noLine}</c:spPr></c:chartSpace>`;
}

function debtSheetStyles() {
  const header = { bold: true, color: "FFFFFF", fill: "123C38", align: "center", wrap: true };
  const total = { color: "123C38", fill: "DDF0EB", bold: true, top: true, align: "right", indent: 1 };
  const strip = { color: "FFFFFF", fill: "106F61", bold: true, size: 12, indent: 1 };
  const styles = {
    body: {},
    title: { bold: true, color: "123C38", size: 16 },
    period: { bold: true, color: "096F60", align: "right", size: 12 },
    list: { color: "365354", wrap: true },
    date: { color: "365354", align: "right" },
    note: { color: "365354", wrap: true },
    head: header, headName: { ...header, align: "left", indent: 1 },
    totalName: { ...total, align: "left" }, totalMoney: { ...total, format: 164 },
    totalCount: total, totalShare: { ...total, format: 10 },
    chartHeading: strip, chartMoney: { ...strip, align: "right", format: 164 },
    chartCount: { ...strip, align: "right", format: 3 }
  };
  for (const [i, fill] of ["FFFFFF", "EFF6F4"].entries()) {
    const row = { fill, indent: 1, align: "right" };
    styles["name" + i] = { ...row, align: "left", wrap: true };
    styles["money" + i] = { ...row, format: 164 };
    styles["count" + i] = { ...row, format: 3 };
    styles["share" + i] = { ...row, format: 10, color: "496462" };
  }
  return styles;
}

export async function createDebtXlsx({ listName, period, asOf, people }) {
  const grouped = people.length > debtChartLimit;
  const directCount = grouped ? debtChartLimit - 1 : people.length;
  const rows = people.slice().sort((a, b) => b.amount - a.amount || b.months - a.months)
    .map((p, i) => ({ ...p, index: String(i + 1), name: p.name.trim().replace(/\s+/gu, " "),
      paint: !p.amount ? "DCE6E4" : i < directCount && /^#[a-f0-9]{6}$/i.test(p.color) ? p.color.slice(1).toUpperCase() : "637B80" }));
  const total = rows.reduce((acc, p) => ({ amount: acc.amount + p.amount, months: acc.months + p.months,
    owing: acc.owing + Number(p.amount > 0) }), { amount: 0, months: 0, owing: 0 });
  if (!Number.isSafeInteger(total.amount)) throw new Error("Сумма задолженности слишком велика для Excel.");
  const precise = rows.some(p => p.amount % 100);
  const styles = debtSheetStyles();
  const first = debtDataStart;
  const dataName = "Долги";
  const textWidth = value => value.replace(/[A-ZА-ЯЁ]/gu, "XX").length;
  const dense = rows.length > 12;
  const rowHeight = p => Math.ceil(textWidth(p.name) / 21) * 15 + (dense ? 2 : 4);
  const separate = total.amount > 0 && (grouped || rows.reduce((n, p) => n + rowHeight(p), 0) > 345);
  const listHeight = 16 * Math.ceil(textWidth(listName) / 48) + 4;
  const widths = [rows.length > 9999 ? 9 : 6, 28, Math.max(20, String(Math.floor(total.amount / 100)).length * 1.4 + (precise ? 7 : 4)), 13, 19, 13];
  function sheet(name, data, charts, summary) {
    const source = `'${dataName}'!`;
    const end = first + data.length - 1;
    const final = end + 1;
    const merges = ["B2:E2", "F2:G2", "B3:E3", "F3:G3", "B4:G4", `B${final}:C${final}`];
    const objects = [];
    const numbered = dense || data.some(p => p.name.length > 13 || p.alias) || new Set(data.map(p => p.name)).size !== data.length;
    const caption = `В составе ${rows.length}   ·   С долгом ${total.owing}   ·   Без долга ${rows.length - total.owing}`;
    const groups = [];
    if (charts) {
      for (const amounts of [true, false]) {
        const heading = amounts ? "Сумма задолженности" : "Незакрытые взносы";
        const r = final + 2 + groups.length * 3;
        groups.push({ r, heading, amounts });
        merges.push(`B${r}:E${r}`, `F${r}:G${r}`);
        for (const ring of [false, true]) {
          const points = ring ? data.filter(p => p.amount > 0) : data;
          objects.push({ name: heading + (ring ? " по долям" : " по участникам"),
            from: [ring ? 6 : 2, r + 1], to: [ring ? 8 : 6, r + 2],
            xml: debtChartXml({ sheet: name, people: points, amounts, ring, numbered, precise }) });
        }
      }
    }
    function* contents() {
      yield [1, [], 5];
      yield [2, [[charts && summary ? "Диаграммы задолженности" : "Долги по взносам", "title"], , , , [period, "period"]], 25];
      yield [3, [[listName, "list"], , , , ["На " + asOf, "date"]], listHeight];
      yield [4, [[caption + (charts && numbered ? "   ·   Под столбцами указаны номера из таблицы" : ""), "note"]], 21];
      yield [5, ["№", "Участник", "Сумма долга", "Доля\nдолга", "Незакрытые\nвзносы", "Доля\nвзносов"].map((v, i) => [v, i === 1 ? "headName" : "head"]), 31];
      for (let i = 0; i < data.length; i++) {
        const p = data[i], row = first + i, a = i % 2, color = p.paint;
        const formula = col => !summary ? undefined : p.group ? `SUM(${source}${col}${row}:${col}${first + rows.length - 1})` : `${source}${col}${row}`;
        const share = (col, n, all) => [all ? n / all : "n.a.", "share" + a, `IFERROR(${col}${row}/${col}$${final},"n.a.")`];
        yield [row, [[p.index, "badge" + color], [p.name, "name" + a, p.group || p.alias ? undefined : formula("C")],
          [p.amount / 100, "money" + a, formula("D")], share("D", p.amount, total.amount),
          [p.months, "count" + a, formula("F")], share("F", p.months, total.months)], rowHeight(p)];
      }
      const sum = (col, n, style) => [n, style, data.length ? `SUM(${col}${first}:${col}${end})` : undefined];
      const totalShare = (col, n) => [n ? 1 : "n.a.", "totalShare",
        data.length ? `IF(COUNT(${col}${first}:${col}${end})>0,SUM(${col}${first}:${col}${end}),"n.a.")` : undefined];
      yield [final, [["Итого", "totalName"], [null, "totalName"], sum("D", total.amount / 100, "totalMoney"),
        totalShare("E", total.amount), sum("F", total.months, "totalCount"), totalShare("G", total.months)], 23];
      for (const { r, heading, amounts } of groups) {
        yield [r - 1, [], 9];
        yield [r, [[heading, "chartHeading"], , , , amounts ? [total.amount / 100, "chartMoney", "D" + final] : [total.months, "chartCount", "F" + final]], 23];
        yield [r + 1, [], dense ? 132 : 165];
      }
    }
    for (const { paint } of data) {
      if (styles["badge" + paint]) continue;
      const [r, g, b] = [0, 2, 4].map(pos => parseInt(paint.slice(pos, pos + 2), 16));
      styles["badge" + paint] = { fill: paint, bold: true, color: r * .3 + g * .59 + b * .11 > 151 ? "172F32" : "FFFFFF", align: "center" };
    }
    return { name, rows: contents, widths, tabColor: "096F60", portrait: true, singlePage: charts, charts: objects, merges,
      freezeRows: 5, printArea: `B1:G${groups.length ? groups[1].r + 1 : final}` };
  }
  const sheets = [sheet(dataName, rows, !separate && total.amount > 0, false)];
  if (separate) {
    // Keep full names on the roster. A long label on the chart key must not
    // scale down both charts on the printed page.
    const shown = rows.slice(0, directCount).map(p => {
      if (textWidth(p.name) <= 21) return p;
      const short = Array.from(p.name).slice(0, 17);
      while (textWidth(short.join("")) > 19) short.pop();
      return { ...p, name: short.join("").trim() + "…", alias: true };
    });
    if (grouped) {
      const other = rows.slice(directCount);
      shown.push({
        index: "∑", name: `Остальные (${other.length})`, group: true, paint: total.owing > directCount ? "637B80" : "DCE6E4",
        amount: other.reduce((s, p) => s + p.amount, 0), months: other.reduce((s, p) => s + p.months, 0)
      });
    }
    sheets.push(sheet("Диаграммы", shown, true, true));
  }
  return writeXlsx(sheets, styles, precise);
}
