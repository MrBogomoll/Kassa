// Standalone OOXML writer for the offline WebView. No remote scripts or native Office dependency.
const xlsxEncoder = new TextEncoder();
const xlsxXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const xlsxNamespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const xlsxRel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export function xlsxEscape(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replace(/_x[0-9a-f]{4}_/gi, match => "_x005F_" + match.slice(1))
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function xlsxColumn(n) {
  let name = "";
  while (n > 0) {
    n--;
    name = String.fromCharCode(65 + n % 26) + name;
    n = Math.floor(n / 26);
  }
  return name;
}

// Only the third slot can provide a formula. Literal user text stays an
// inline string even when it starts with "=" or "+". Excel stores a
// calculated text result (including the empty string) as t="str".
function xlsxCell([value, style = "body", formula], ref, styles) {
  if (!styles.has(style)) throw new Error("Неизвестный стиль ячейки " + ref);
  const start = `<c r="${ref}" s="${styles.get(style)}"`;
  if (value == null) return start + "/>";
  const expression = formula ? `<f>${xlsxEscape(formula)}</f>` : "";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Проверь сумму в отчёте.");
    return start + `>${expression}<v>${value}</v></c>`;
  }
  if (formula) return start + ` t="str">${expression}<v>${xlsxEscape(value)}</v></c>`;
  return start + ` t="inlineStr"><is><t xml:space="preserve">${xlsxEscape(value)}</t></is></c>`;
}

function* xlsxWorksheet(sheet, styles, rules) {
  const { widths, freezeRows, freezeColumns = 0, filter, rows, validations = [] } = sheet;
  const last = xlsxColumn(widths.length + 1);
  yield xlsxXml + `<worksheet xmlns="${xlsxNamespace}"><sheetPr><tabColor rgb="FF${sheet.tabColor}"/><pageSetUpPr fitToPage="1"/></sheetPr>`;
  yield '<sheetViews><sheetView showGridLines="0" workbookViewId="0">';
  if (freezeRows) {
    yield `<pane xSplit="${freezeColumns}" ySplit="${freezeRows}" topLeftCell="${xlsxColumn(freezeColumns + 1)}${freezeRows + 1}" activePane="${freezeColumns ? "bottomRight" : "bottomLeft"}" state="frozen"/>`;
  }
  yield '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="14"/><cols>';
  yield [2.71, ...widths].map((w, i) => `<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join("");
  yield "</cols><sheetData>";
  for (const [r, cells, height = 14] of rows()) {
    if (r > 1048576) throw new Error("В отчёте больше строк, чем помещается на лист Excel.");
    yield `<row r="${r}" ht="${height}" customHeight="1">`;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i]) yield xlsxCell(cells[i], xlsxColumn(i + 2) + r, styles);
    }
    yield "</row>";
  }
  yield "</sheetData>";
  if (filter) yield `<autoFilter ref="B${filter[0]}:${last}${filter[1]}"/>`;
  if (sheet.merges?.length) {
    yield `<mergeCells count="${sheet.merges.length}">`;
    for (const ref of sheet.merges) yield `<mergeCell ref="${xlsxEscape(ref)}"/>`;
    yield "</mergeCells>";
  }
  for (const [i, { range, formula, dxfId }] of rules.entries()) {
    yield `<conditionalFormatting sqref="${xlsxEscape(range)}"><cfRule type="expression" dxfId="${dxfId}" priority="${i + 1}" stopIfTrue="1"><formula>${xlsxEscape(formula)}</formula></cfRule></conditionalFormatting>`;
  }
  if (validations.length) {
    yield `<dataValidations count="${validations.length}">`;
    for (const { range, type, min, max, message = "Проверь введённое значение." } of validations) {
      yield `<dataValidation type="${type}" operator="between" allowBlank="1" showErrorMessage="1" errorStyle="stop" errorTitle="Неверное значение" error="${xlsxEscape(message)}" sqref="${xlsxEscape(range)}">` +
        `<formula1>${xlsxEscape(min)}</formula1><formula2>${xlsxEscape(max)}</formula2></dataValidation>`;
    }
    yield "</dataValidations>";
  }
  if (sheet.portrait) yield '<printOptions horizontalCentered="1"/>';
  yield '<pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0.1" footer="0.1"/>';
  yield `<pageSetup paperSize="9" orientation="${sheet.portrait ? "portrait" : "landscape"}" fitToWidth="${sheet.repeatColumns ? 0 : 1}" fitToHeight="${sheet.singlePage ? 1 : 0}"/>`;
  if (sheet.charts?.length) yield `<drawing xmlns:r="${xlsxRel}" r:id="rId1"/>`;
  yield "</worksheet>";
}

// Drawings use zero-based addresses. The report supplies ordinary one-based
// row/column coordinates for the top left and the exclusive bottom right.
function xlsxDrawing(charts) {
  const ns = "http://schemas.openxmlformats.org/drawingml/2006";
  const anchor = ([col, row]) => `<xdr:col>${col-1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row-1}</xdr:row><xdr:rowOff>0</xdr:rowOff>`;
  return xlsxXml + `<xdr:wsDr xmlns:xdr="${ns}/spreadsheetDrawing" xmlns:a="${ns}/main" xmlns:r="${xlsxRel}" xmlns:c="${ns}/chart">` +
    charts.map(({ from, to, name }, i) => `<xdr:twoCellAnchor>
      <xdr:from>${anchor(from)}</xdr:from><xdr:to>${anchor(to)}</xdr:to>
      <xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i+2}" name="${xlsxEscape(name)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic><a:graphicData uri="${ns}/chart"><c:chart r:id="rId${i+1}"/></a:graphicData></a:graphic>
      </xdr:graphicFrame><xdr:clientData fPrintsWithSheet="1"/></xdr:twoCellAnchor>`).join("") + "</xdr:wsDr>";
}

// Keep inserted rows, theme colors and new cells consistent with the exported report.
function xlsxTheme() {
  const palette = { dk1: "172F32", lt1: "FFFFFF", dk2: "123C38", lt2: "F2F7F6",
    accent1: "096F60", accent2: "497C98", accent3: "B56A43", accent4: "82BDB2",
    accent5: "874911", accent6: "A72D23", hlink: "245D89", folHlink: "714780" };
  const colors = Object.entries(palette).map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join("");
  const font = '<a:latin typeface="Helvetica Neue"/><a:ea typeface=""/><a:cs typeface=""/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const lines = [6350, 12700, 19050].map(w => `<a:ln w="${w}">${fill}<a:prstDash val="solid"/></a:ln>`).join("");
  const effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
  return xlsxXml + `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Касса"><a:themeElements>
    <a:clrScheme name="Касса">${colors}</a:clrScheme>
    <a:fontScheme name="Касса"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>
    <a:fmtScheme name="Касса"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${lines}</a:lnStyleLst>
    <a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme>
    </a:themeElements></a:theme>`;
}

function xlsxBorder({ grid, top, left, line }) {
  const edge = (side, strong) => {
    if (strong) return `<${side} style="medium"><color rgb="FF39958B"/></${side}>`;
    if (line && side === "bottom") return '<bottom style="thin"><color rgb="FF82BDB2"/></bottom>';
    return grid ? `<${side} style="thin"><color rgb="FFD0DEDB"/></${side}>` : "";
  };
  return "<border>" + edge("left", left) + edge("right") + edge("top", top) + edge("bottom") + "</border>";
}

function xlsxDifferential({ fill, color, bold }) {
  const font = color || bold ? "<font>" + (bold ? "<b/>" : "") + (color ? `<color rgb="FF${color}"/>` : "") + "</font>" : "";
  const background = fill ? `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor rgb="FF${fill}"/></patternFill></fill>` : "";
  return `<dxf>${font}${background}</dxf>`;
}

function xlsxStyles(definitions, precise, dxfs) {
  const fonts = [], fills = ["none", "gray125"], borders = [];
  const index = (list, key) => {
    const found = list.indexOf(key);
    return found < 0 ? list.push(key) - 1 : found;
  };
  const formats = Object.values(definitions).map(style => {
    const { color, bold, italic, size = 10, fill, align = "left", format = 0, indent = 0, wrap } = style;
    const font = index(fonts, `<font>${bold ? "<b/>" : ""}${italic ? "<i/>" : ""}<sz val="${size}"/><color rgb="FF${color || "172F32"}"/><name val="Helvetica Neue"/></font>`);
    const background = fill ? index(fills, fill) : 0;
    const border = index(borders, xlsxBorder(style));
    return `<xf numFmtId="${format}" fontId="${font}" fillId="${background}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyNumberFormat="1"><alignment horizontal="${align}" vertical="center" indent="${indent}" wrapText="${wrap ? 1 : 0}"/></xf>`;
  });
  const currency = '#,##0' + (precise ? '.00' : '') + ' "₽"';
  const signed = `${currency};"−"${currency};0 "₽"`;
  return xlsxXml + `<styleSheet xmlns="${xlsxNamespace}">
    <numFmts count="5"><numFmt numFmtId="164" formatCode="${xlsxEscape(currency)}"/><numFmt numFmtId="165" formatCode="mm&quot;.&quot;yyyy"/>
      <numFmt numFmtId="166" formatCode="${xlsxEscape(signed)}"/><numFmt numFmtId="167" formatCode="dd&quot;.&quot;mm&quot;.&quot;yyyy"/>
      <numFmt numFmtId="168" formatCode="[$-419]mmmm yyyy"/></numFmts>
    <fonts count="${fonts.length}">${fonts.join("")}</fonts>
    <fills count="${fills.length}">${fills.map((value, i) => i < 2 ? `<fill><patternFill patternType="${value}"/></fill>` :
      `<fill><patternFill patternType="solid"><fgColor rgb="FF${value}"/><bgColor indexed="64"/></patternFill></fill>`).join("")}</fills>
    <borders count="${borders.length}">${borders.join("")}</borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${formats.length}">${formats.join("")}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    <dxfs count="${dxfs.length}">${dxfs.join("")}</dxfs></styleSheet>`;
}

// ZIP (32-bit) with CRC-32. Compress chunks as they are generated rather
// than retaining an entire uncompressed payment history in memory.
const xlsxCrcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function xlsxZipHeader(size, fields) {
  const view = new DataView(new ArrayBuffer(size));
  for (const [offset, value, wide] of fields) {
    if (wide) view.setUint32(offset, value, true);
    else view.setUint16(offset, value, true);
  }
  return new Uint8Array(view.buffer);
}

function* xlsxChunks(fragments) {
  let text = "";
  for (const part of fragments) {
    text += part;
    if (text.length >= 65536) {
      yield xlsxEncoder.encode(text);
      text = "";
    }
  }
  if (text) yield xlsxEncoder.encode(text);
}

async function xlsxZip(files) {
  const entries = [], directory = [];
  let offset = 0, directoryLength = 0;
  for (const [path, content] of files) {
    const name = xlsxEncoder.encode(path);
    let compressor;
    try { compressor = new CompressionStream("deflate-raw"); } catch { /* Older WebViews can store uncompressed entries. */ }
    const chunks = xlsxChunks(typeof content === "string" ? [content] : content);
    let crc = -1, length = 0;
    const source = new ReadableStream({
      pull(controller) {
        const { done, value } = chunks.next();
        if (done) return controller.close();
        for (const byte of value) crc = xlsxCrcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
        length += value.length;
        controller.enqueue(value);
      }
    });
    const data = await new Response(compressor ? source.pipeThrough(compressor) : source).blob();
    const local = xlsxZipHeader(30, [[0, 0x04034b50, true], [4, 20], [8, compressor ? 8 : 0], [12, 33],
      [14, ~crc, true], [18, data.size, true], [22, length, true], [26, name.length]]);
    const central = xlsxZipHeader(46, [[0, 0x02014b50, true], [4, 20], [42, offset, true]]);
    central.set(local.subarray(4), 6);
    entries.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.size;
    directoryLength += central.length + name.length;
    if (offset > 16 * 1024 * 1024) throw new Error("Размер книги Excel превышает 16 МБ.");
  }
  const end = xlsxZipHeader(22, [[0, 0x06054b50, true], [8, files.length], [10, files.length],
    [12, directoryLength, true], [16, offset, true]]);
  return new Uint8Array(await new Blob([...entries, ...directory, end]).arrayBuffer());
}

function xlsxDefinedNames(sheet, i) {
  const prefix = "'" + sheet.name.replaceAll("'", "''") + "'!";
  const parts = [];
  const define = (name, ref) => `<definedName name="_xlnm.Print_${name}" localSheetId="${i}">${xlsxEscape(ref)}</definedName>`;
  if (sheet.freezeRows) parts.push(prefix + "$1:$" + sheet.freezeRows);
  if (sheet.repeatColumns) parts.push(prefix + "$B:$" + sheet.repeatColumns);
  let names = parts.length ? define("Titles", parts.join(",")) : "";
  if (sheet.printArea) {
    const absolute = sheet.printArea.replace(/([A-Z]+)([0-9]+)/g, (_, col, row) => "$" + col + "$" + row);
    names += define("Area", prefix + absolute);
  }
  for (const [name, ref] of Object.entries(sheet.namedRanges || {})) {
    names += `<definedName name="${xlsxEscape(name)}">${xlsxEscape(prefix + ref)}</definedName>`;
  }
  return names;
}

export async function writeXlsx(sheets, definitions, precise) {
  const styles = new Map(Object.keys(definitions).map((name, i) => [name, i]));
  // Differential styles are workbook-wide. Priorities restart on each sheet.
  const dxfs = [];
  const rules = sheets.map(({ conditional = [] }) => conditional.map(rule => {
    const dxf = xlsxDifferential(rule);
    const id = dxfs.indexOf(dxf);
    return { ...rule, dxfId: id < 0 ? dxfs.push(dxf) - 1 : id };
  }));
  const rels = items => xlsxXml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    items.map(([kind, path], i) => `<Relationship Id="rId${i+1}" Type="${xlsxRel}/${kind}" Target="${path}"/>`).join("") + "</Relationships>";
  const paths = sheets.map((_, i) => "worksheets/sheet" + (i + 1) + ".xml");
  const parts = [["workbook.xml", "sheet.main"], ["styles.xml", "styles"], ...paths.map(path => [path, "worksheet"])];
  const drawings = [], drawingTypes = [];
  let chartId = 0;
  for (const [i, { charts }] of sheets.entries()) {
    if (!charts?.length) continue;
    const file = `drawing${i+1}.xml`;
    drawings.push([`xl/worksheets/_rels/sheet${i+1}.xml.rels`, rels([["drawing", "../drawings/" + file]])],
      ["xl/drawings/" + file, xlsxDrawing(charts)]);
    drawingTypes.push(["drawings/" + file, "drawing"]);
    const links = charts.map(({ xml }) => {
      const path = `charts/chart${++chartId}.xml`;
      drawings.push(["xl/" + path, xml]);
      drawingTypes.push([path, "drawingml.chart"]);
      return ["chart", "../" + path];
    });
    drawings.push(["xl/drawings/_rels/" + file + ".rels", rels(links)]);
  }
  const types = xlsxXml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    drawingTypes.map(([path, kind]) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.${kind}+xml"/>`).join("") +
    parts.map(([path, kind]) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${kind}+xml"/>`).join("") + "</Types>";
  const definedNames = sheets.map(xlsxDefinedNames).join("");
  const book = xlsxXml + `<workbook xmlns="${xlsxNamespace}" xmlns:r="${xlsxRel}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
    sheets.map((s, i) => `<sheet name="${xlsxEscape(s.name)}" sheetId="${i+1}"${s.hidden ? ' state="hidden"' : ''} r:id="rId${i+1}"/>`).join("") +
    `</sheets><definedNames>${definedNames}</definedNames><calcPr calcId="191029" calcMode="autoNoTable" iterate="1" iterateCount="100" iterateDelta="0.001"/></workbook>`;
  return xlsxZip([
    ["[Content_Types].xml", types], ["_rels/.rels", rels([["officeDocument", "xl/workbook.xml"]])],
    ["xl/workbook.xml", book], ["xl/_rels/workbook.xml.rels", rels([...paths.map(p => ["worksheet", p]), ["styles", "styles.xml"], ["theme", "theme/theme1.xml"]])],
    ["xl/theme/theme1.xml", xlsxTheme()],
    ["xl/styles.xml", xlsxStyles(definitions, precise, dxfs)],
    ...sheets.map((sheet, i) => ["xl/" + paths[i], xlsxWorksheet(sheet, styles, rules[i])]),
    ...drawings
  ]);
}
