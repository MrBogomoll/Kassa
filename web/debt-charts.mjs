import { money, totals } from "./model.mjs";
import { localRosterDate, membershipAtDate } from "./membership.mjs";

const debtPalette = ["#158e77", "#517fc1", "#dfa145", "#9275b8", "#cf6a60", "#439bac", "#c65888",
  "#839842", "#675fb4", "#b57342", "#4b7284", "#996058", "#52a865", "#957842", "#3884a0",
  "#9a619e", "#8d8655", "#527ca4", "#db8158", "#3d958f"];
const debtNumbers = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const debtPercent = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1 });
const debtReports = new WeakMap();

// Use the very same settled rows as participant history. In particular,
// restricting the year must not undo credit applied from a later year.
export function debtReport(state, year = "all", now = new Date()) {
  const date = localRosterDate(now);
  const { byPerson } = totals(state, undefined, now);
  const people = [];
  for (const [id, person] of state.people) {
    if (!membershipAtDate(person, date).active) continue;
    let amount = 0, months = 0;
    for (const row of byPerson.get(id)?.history ?? []) {
      if (row.remaining <= 0 || (year !== "all" && !row.key.startsWith(year + "-"))) continue;
      amount += row.remaining;
      months++;
    }
    people.push({ id, name: person.name, amount, months, color: debtPalette[people.length % debtPalette.length] });
  }
  return { people, year, period: year === "all" ? "За всё время" : year + " год", asOf: date.split("-").reverse().join(".") };
}

export function displayedDebtReport(button) {
  return debtReports.get(button);
}

function debtDuration(n) {
  if (!n) return "Без долга";
  const form = n % 100 >= 11 && n % 100 <= 14 ? "месяцев" : n % 10 === 1 ? "месяц" :
    n % 10 >= 2 && n % 10 <= 4 ? "месяца" : "месяцев";
  return "Долг за " + n + " " + form;
}

function debtEscape(s) {
  return s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function debtDetails(extra = "") {
  return `<div class="kd-detail ${extra}"><div class="kd-who"><span class="kd-face" aria-hidden="true"></span>
    <b></b></div><strong class="kd-rub"></strong><span class="kd-months"></span></div>`;
}

function debtSeries(people, metric, title) {
  const rows = [...people].sort((a, b) => b[metric] - a[metric]);
  const total = rows.reduce((sum, p) => sum + p[metric], 0);
  const rub = metric === "amount";
  const max = rows[0][metric] / (rub ? 100 : 1);
  const rough = max / 5 || 1;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find(n => n * magnitude >= rough) * magnitude;
  const tickStep = rub ? Math.max(0.01, step) : Math.max(1, step);
  const count = Math.ceil(max / tickStep);
  const ceiling = count * tickStep || 1;
  const divisor = rub && max >= 1000000 ? 1000000 : rub && max >= 1000 ? 1000 : 1;
  const unit = !rub ? "шт." : divisor === 1 ? "₽" : divisor === 1000 ? "тыс. ₽" : "млн ₽";
  const format = value => value && value / divisor < 0.005 ? "<0,01" : debtNumbers.format(value / divisor);
  const values = rows.map(p => p[metric] / (rub ? 100 : 1));
  const ticks = Array.from({ length: count + 1 }, (_, i) => format(i * tickStep));
  const labels = values.map(format);
  return { rows, metric, title, total, ticks, labels, values, ceiling, unit };
}

// Each pair of centred labels shares the space between neighbouring bars.
// Count decimal separators as half a digit. Reserve the right edge for the last label.
function debtBarSpacing(labels) {
  const widths = labels.map(label => label.length - (label.includes(",") ? 0.5 : 0));
  return widths.reduce((gap, width, i) =>
    Math.max(gap, (width + (widths[i + 1] ?? width)) / 2), 0);
}

function debtBarChart({ rows, metric, ticks, labels, values, ceiling, unit }) {
  const lines = ticks.map((label, i) => `<div class="kd-line" style="bottom:${100 * i / (ticks.length - 1 || 1)}%"><span>${debtEscape(label)}</span></div>`);
  const bars = rows.map((p, i) => {
    const label = debtEscape(p.name);
    return `<button type="button" class="kd-bar" data-id="${p.id}" style="--kd-color:${p.color};--kd-value:${100 * values[i] / ceiling}%"
      aria-label="${label}, ${money(p.amount)}, ${debtDuration(p.months)}" aria-pressed="false">
      <span class="kd-name">${label}</span><span class="kd-fill"></span><span class="kd-num">${debtEscape(labels[i])}</span></button>`;
  });
  return `<div class="kd-bars" role="group" aria-label="Все участники, ${metric === "amount" ? "долг в рублях" : "незакрытые взносы"}"><h4>Все участники · ${unit}</h4>
    <div class="table-scroll kd-scroll"><div class="kd-plot">
    <div class="kd-scale" aria-hidden="true">${lines.join("")}</div><div class="kd-columns">${bars.join("")}</div>
    </div></div></div>`;
}

function debtPart(n, total) {
  return n > 0 && n / total < 0.0005 ? "<0,1 %" : debtPercent.format(n / total);
}

function debtRing(rows, metric, total) {
  const title = metric === "amount" ? "Доля в общей сумме долга" : "Доля незакрытых взносов";
  if (!total) return `<div class="kd-breakdown"><h4>${title}</h4><div class="empty">Все взносы закрыты</div></div>`;
  const point = (r, a) => (100 + Math.sin(a) * r) + " " + (100 - Math.cos(a) * r);
  const arcs = [], keys = [];
  let start = 0;
  for (const p of rows) {
    if (!p[metric]) continue;
    const span = 2 * Math.PI * p[metric] / total;
    const gap = Math.min(0.01, span * 0.05, (2 * Math.PI - span) / 4);
    const a = start + gap, b = start + span - gap;
    const large = b - a > Math.PI ? 1 : 0;
    const path = `M${point(92, a)} A92 92 0 ${large} 1 ${point(92, b)} L${point(58, b)} A58 58 0 ${large} 0 ${point(58, a)} Z`;
    const mark = `data-id="${p.id}" style="--kd-color:${p.color}"`;
    arcs.push(p[metric] === total
      ? `<circle focusable="false" class="kd-slice kd-whole" ${mark} cx="100" cy="100" r="75" stroke-width="34"/>`
      : `<path focusable="false" class="kd-slice" ${mark} d="${path}"/>`);
    const name = debtEscape(p.name), part = debtEscape(debtPart(p[metric], total));
    keys.push(`<button type="button" class="kd-key" ${mark} aria-pressed="false"
      aria-label="${name}, ${part}, ${money(p.amount)}, ${debtDuration(p.months)}">
      <span class="kd-dot"></span><span>${name}</span><span>${part}</span></button>`);
    start += span;
  }
  return `<div class="kd-breakdown"><h4>${title}</h4>${debtDetails("kd-mobile")}
    <div class="kd-circle-row"><div class="kd-donut"><svg viewBox="0 0 200 200" focusable="false" aria-hidden="true">${arcs.join("")}</svg>
    <div class="kd-middle"><b></b><span></span></div></div><div class="kd-keys table-scroll">${keys.join("")}</div></div></div>`;
}

function debtPanel(series) {
  const { rows, metric, title, total } = series;
  return `<section class="panel" data-metric="${metric}" data-total="${total}">
    <div class="kd-title"><h3>${title}</h3><strong>${metric === "amount" ? money(total) : total}</strong></div>
    ${debtDetails()}<div class="kd-charts">${debtBarChart(series)}${debtRing(rows, metric, total)}</div></section>`;
}

export function mountDebtCharts(root, report) {
  const { people, period } = report;
  const debtors = people.filter(p => p.amount > 0);
  if (!people.length) {
    root.innerHTML = '<div class="panel"><h2>Долги по взносам</h2><p>Сейчас в составе нет участников.</p></div>';
    return;
  }
  const series = [debtSeries(people, "amount", "Сумма задолженности"), debtSeries(people, "months", "Незакрытые взносы")];
  const axis = Math.max(...series.flatMap(s => s.ticks.map(t => t.length))) * 8 + 14;
  root.style.setProperty("--kd-axis", Math.max(axis, 28) + "px");
  root.style.setProperty("--kd-spacing", Math.max(...series.map(s => debtBarSpacing(s.labels))) + "ch");
  root.style.setProperty("--kd-count", people.length);
  root.innerHTML = `<header class="kd-heading">
    <div class="eyebrow">Графики</div>
    <h2>Долги по взносам</h2>
    <button class="button primary kd-export" type="button" data-action="export-debts-xlsx"
      aria-label="Экспорт в Excel" title="Сохранить отчёт по долгам для печати">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>
      </svg><span><span class="kd-extra">Экспорт в </span>Excel</span>
    </button>
    <p>${debtEscape(period)} · В составе ${people.length} · С долгом ${debtors.length}</p></header>
    ${series.map(debtPanel).join("")}`;
  debtReports.set(root.querySelector('[data-action="export-debts-xlsx"]'), report);
  const byId = new Map(people.map(person => [person.id, { person, marks: [] }]));
  for (const el of root.querySelectorAll("[data-id]")) byId.get(el.dataset.id).marks.push(el);
  const details = root.querySelectorAll(".kd-detail");
  const centers = root.querySelectorAll(".kd-middle");
  function highlight(entry, active) {
    for (const el of entry.marks) {
      if (el.matches("button")) el.setAttribute("aria-pressed", String(active));
      else el.classList.toggle("kd-on", active);
    }
  }
  function choose(id) {
    if (root.dataset.selected === id || !byId.has(id)) return;
    const previous = byId.get(root.dataset.selected);
    if (previous) highlight(previous, false);
    root.dataset.selected = id;
    const entry = byId.get(id), p = entry.person;
    highlight(entry, true);
    for (const box of details) {
      box.querySelector(".kd-face").textContent = p.name.trim().split(/\s+/).slice(0, 2).map(s => Array.from(s)[0]).join("").toUpperCase();
      box.querySelector("b").textContent = p.name;
      box.querySelector(".kd-rub").textContent = money(p.amount);
      box.querySelector(".kd-months").textContent = debtDuration(p.months);
    }
    for (const center of centers) {
      const { metric, total } = center.closest("section").dataset;
      center.querySelector("b").textContent = p.amount ? debtPart(p[metric], Number(total)) : debtors.length;
      center.querySelector("span").textContent = p.amount ? p.name : "с долгом";
    }
  }
  function selectMark(event) {
    const mark = event.target.closest("[data-id]");
    if (mark) choose(mark.dataset.id);
  }
  // Let the browser hit-test sectors and cancel taps on scroll. Keyboard users
  // select the same sectors through the adjacent legend buttons.
  root.addEventListener("pointerover", e => { if (e.pointerType !== "touch") selectMark(e); });
  root.addEventListener("focusin", selectMark);
  root.addEventListener("click", selectMark);
  choose(people.reduce((a, b) => a.amount >= b.amount ? a : b).id);
}
