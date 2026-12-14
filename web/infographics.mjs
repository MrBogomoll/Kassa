import { categoryName, labelMonth, money, monthDetails, moveMonth } from "./model.mjs";
import { localRosterDate } from "./membership.mjs";
import { debtReport, mountDebtCharts } from "./debt-charts.mjs";

const infMonthName = new Intl.DateTimeFormat("ru-RU", { month: "short", timeZone: "UTC" });
const infAxisFormat = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 2 });
const infPercentFormat = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1 });

function infEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function infData(state, year, now) {
  const years = [...new Set(state.orderedMonths.map(key => key.slice(0, 4)))].reverse();
  if (!years.length) return { years };
  const selected = year === "all" || years.includes(year) ? year : years[0];
  const keys = selected === "all" ? state.orderedMonths : state.orderedMonths.filter(key => key.startsWith(selected + "-"));
  const first = keys[0];
  const last = keys.at(-1);
  const multiYear = first.slice(0, 4) !== last.slice(0, 4);
  let initialBalance = 0;
  for (const key of state.orderedMonths) {
    if (key >= first) break;
    for (const entry of state.payments.get(key)?.values() ?? []) initialBalance += entry.paid;
    for (const entry of state.expenses.get(key) ?? []) initialBalance -= entry.amount;
  }
  let balance = initialBalance;
  const monthly = [];
  const summary = { received: 0, spent: 0, expected: 0, remaining: 0 };
  const categories = new Map();
  for (let key = first; key <= last; key = moveMonth(key, 1)) {
    const month = state.items.month.has(key) ? monthDetails(state, key, now) : null;
    if (month) {
      balance += month.received - month.spent;
      for (const field of Object.keys(summary)) summary[field] += month[field];
      for (const person of month.people) {
        const role = person.role || "";
        const item = categories.get(role) || { name: categoryName(state, role), received: 0, expected: 0, covered: 0, remaining: 0 };
        item.received += person.paid;
        item.expected += person.due;
        item.covered += person.covered;
        item.remaining += person.remaining;
        categories.set(role, item);
      }
    }
    monthly.push({
      key,
      label: labelMonth(key),
      short: infMonthName.format(new Date(key + "-01T00:00:00Z")).replace(/\.$/, ""),
      received: month?.received ?? 0, spent: month?.spent ?? 0,
      open: Boolean(month),
      balance
    });
  }

  return { years, selected, monthly, multiYear, initialBalance, balance,
    categories: [...categories.values()].sort((a, b) => b.expected - a.expected || a.name.localeCompare(b.name, "ru")),
    ...summary };
}

function infScale(minimum, maximum) {
  if (minimum === maximum) return { low: minimum, high: minimum + 100, marks: [minimum] };
  const approx = (maximum - minimum) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(approx));
  const step = Math.max(100, magnitude * [1, 2, 2.5, 5, 10].find(value => value >= approx / magnitude));
  const low = Math.floor(minimum / step) * step;
  const high = Math.ceil(maximum / step) * step;
  const marks = Array.from({ length: Math.round((high - low) / step) + 1 }, (_mark, i) => low + i * step);
  return { low, high, marks };
}

function infPlot(scale, contents, months, kind) {
  const labels = [];
  const grid = [];
  for (const value of scale.marks) {
    const top = (scale.high - value) / (scale.high - scale.low) * 100;
    labels.push(`<span style="top:${top}%">${infAxisFormat.format(value / 100)}</span>`);
    grid.push(`<div class="info-tick${value === 0 ? " info-zero" : ""}" style="top:${top}%"></div>`);
  }
  const isBalance = kind === "balance";
  const values = months.map(month => isBalance ? [month.balance, month.open] : [month.received, month.spent, month.open]);
  const keyboard = isBalance ? `tabindex="0" role="slider" aria-label="Остаток кассы по месяцам" aria-valuemin="1" aria-valuemax="${months.length}"
    aria-valuenow="1" aria-valuetext="${infEscape(months[0].label + ", " + money(months[0].balance))}"` : "";
  return `<div class="info-plot-layout"><div class="info-axis-labels" aria-hidden="true">${labels.join("")}</div>
    <div class="info-frame" data-chart="${kind}" data-first="${months[0].key}" data-series='${JSON.stringify(values)}'
      data-low="${scale.low}" data-high="${scale.high}" ${keyboard}>
      <div class="info-ticks" aria-hidden="true">${grid.join("")}</div>${contents}
      <span class="info-cursor-rule" aria-hidden="true" hidden>${isBalance ? '<i></i>' : ''}</span></div></div>`;
}

function infCursorTip() {
  return '<aside class="info-cursor-tip" hidden><strong></strong><div class="info-cursor-values"></div>' +
    '<button type="button" class="button compact" data-action="jump" hidden>Открыть месяц</button></aside>';
}

// #main persists while filters and navigation replace the chart elements inside it.
export function attachChartCursors(main) {
  if (main.hasAttribute("data-chart-cursors")) return;
  main.setAttribute("data-chart-cursors", "");
  const seriesByFrame = new WeakMap();
  let active, lastPointer, drag, finishedDrag = false;
  const frameAt = target => target?.closest?.(".info-frame[data-chart]");
  const barAt = target => target?.closest?.(".info-group");

  function series(frame) {
    if (!seriesByFrame.has(frame)) seriesByFrame.set(frame, JSON.parse(frame.dataset.series));
    return seriesByFrame.get(frame);
  }
  function dismiss() {
    if (!active) return;
    active.rule.hidden = active.tip.hidden = true;
    active = null;
  }
  function pointAt(frame, clientX, box = frame.getBoundingClientRect()) {
    return Math.floor((clientX - box.left) / Math.max(1, box.width) * series(frame).length);
  }
  function barIndex(bar) {
    return Array.prototype.indexOf.call(bar.parentNode.children, bar);
  }
  function show(frame, index, pinned = false) {
    const rows = series(frame);
    index = Math.max(0, Math.min(index, rows.length - 1));
    if (active?.frame === frame && active.index === index && active.pinned === pinned) return;
    if (active?.frame !== frame) dismiss();
    const panel = frame.closest(".info-cursor-chart");
    const tip = panel.querySelector(".info-cursor-tip");
    const rule = frame.querySelector(".info-cursor-rule");
    const row = rows[index];
    const key = moveMonth(frame.dataset.first, index);
    const fraction = (index + 0.5) / rows.length;
    const isBalance = frame.dataset.chart === "balance";
    const high = Number(frame.dataset.high), low = Number(frame.dataset.low);
    const pointY = isBalance ? (high - row[0]) / (high - low) : 0;
    rule.style.left = (fraction * 100) + "%";
    rule.style.setProperty("--info-point-y", (pointY * 100) + "%");
    rule.hidden = false;
    const month = labelMonth(key);
    const lines = isBalance ? ["Остаток " + money(row[0])] :
      ["Собрано " + money(row[0]), "Потрачено " + money(row[1])];
    if (!row.at(-1)) lines.push("Месяц не открыт");
    if (isBalance) {
      frame.setAttribute("aria-valuenow", String(index + 1));
      frame.setAttribute("aria-valuetext", month + ", " + lines.join(", "));
    }
    tip.querySelector("strong").textContent = month;
    tip.querySelector(".info-cursor-values").replaceChildren(...lines.map(text => {
      const span = document.createElement("span");
      span.textContent = text;
      return span;
    }));
    const jump = tip.querySelector("button");
    jump.hidden = !pinned;
    jump.dataset.key = key;
    tip.hidden = false;
    const bounds = frame.getBoundingClientRect(), panelBox = panel.getBoundingClientRect();
    const x = bounds.left + bounds.width * fraction - panelBox.left;
    const y = bounds.top + bounds.height * pointY - panelBox.top;
    const tipWidth = tip.offsetWidth, tipHeight = tip.offsetHeight;
    const left = x + tipWidth + 10 <= panel.clientWidth - 6 ? x + 10 : x - tipWidth - 10;
    const top = isBalance && pointY > 0.5 ? y - tipHeight - 8 : y + 8;
    tip.style.left = Math.max(6, Math.min(left, panel.clientWidth - tipWidth - 6)) + "px";
    tip.style.top = Math.max(5, Math.min(top, panel.clientHeight - tipHeight - 5)) + "px";
    active = {frame, tip, rule, index, pinned};
  }
  main.addEventListener("pointermove", event => {
    if (drag?.id === event.pointerId) {
      if (!drag.moving) {
        const dx = Math.abs(event.clientX - drag.x), dy = Math.abs(event.clientY - drag.y);
        if (Math.max(dx, dy) < 5) return;
        if (dy > dx) { drag = null; return; }
        drag.moving = true;
      }
      show(drag.frame, pointAt(drag.frame, event.clientX, drag.bounds), true);
      return;
    }
    const frame = frameAt(event.target);
    if (frame && event.pointerType !== "touch") show(frame, pointAt(frame, event.clientX));
  });
  main.addEventListener("pointerout", event => {
    if (active && !active.pinned && frameAt(event.target) === active.frame && frameAt(event.relatedTarget) !== active.frame) dismiss();
  });
  main.addEventListener("pointerdown", event => {
    lastPointer = event.pointerType;
    finishedDrag = false;
    const frame = frameAt(event.target);
    if (!event.isPrimary) { drag = null; return; }
    if (frame?.dataset.chart === "balance" && event.button === 0) {
      drag = { frame, id: event.pointerId, x: event.clientX, y: event.clientY,
        bounds: frame.getBoundingClientRect(), moving: false };
      frame.setPointerCapture(event.pointerId);
    } else if (!frame && !event.target.closest(".info-cursor-tip")) dismiss();
  });
  main.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    finishedDrag = drag.moving;
    if (finishedDrag) show(drag.frame, pointAt(drag.frame, event.clientX, drag.bounds), true);
    drag = null;
  });
  const cancelDrag = event => {
    if (drag?.id === event.pointerId) drag = null;
  };
  main.addEventListener("pointercancel", cancelDrag);
  main.addEventListener("lostpointercapture", cancelDrag);
  main.addEventListener("click", event => {
    const frame = frameAt(event.target);
    if (!frame || event.detail === 0) return;
    const touch = (event.pointerType || lastPointer) === "touch";
    if (touch) {
      // A tap inspects a bar without losing the chart; the bubble has its own month link.
      event.stopPropagation();
      const bar = barAt(event.target);
      show(frame, bar ? barIndex(bar) : pointAt(frame, event.clientX), true);
    } else if (frame.dataset.chart === "balance") {
      show(frame, pointAt(frame, event.clientX), finishedDrag);
    }
  }, true);
  main.addEventListener("focusin", event => {
    const frame = frameAt(event.target);
    if (!frame) return;
    const bar = barAt(event.target);
    show(frame, bar ? barIndex(bar) : Number(frame.getAttribute("aria-valuenow")) - 1);
  });
  main.addEventListener("focusout", event => {
    if (active && !active.pinned && frameAt(event.target) === active.frame && !frameAt(event.relatedTarget)) dismiss();
  });
  main.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && active) { dismiss(); return; }
    const frame = frameAt(event.target);
    if (!frame || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const last = series(frame).length - 1, bar = barAt(event.target);
    const current = bar ? barIndex(bar) : Number(frame.getAttribute("aria-valuenow")) - 1;
    const index = event.key === "Home" ? 0 : event.key === "End" ? last :
      Math.max(0, Math.min(last, current + (event.key === "ArrowRight" ? 1 : -1)));
    if (bar) bar.parentNode.children[index].focus();
    show(frame, index);
  });
  // Coordinates were measured for this scroll position and viewport.
  main.addEventListener("scroll", event => {
    if (active && event.target instanceof Element && event.target.matches(".info-flow-plot")) dismiss();
  }, true);
  new MutationObserver(() => {
    if (active && !main.contains(active.frame)) dismiss();
    if (drag && !main.contains(drag.frame)) drag = null;
  }).observe(main, {childList: true});
  window.addEventListener("resize", dismiss);
}

function infMetric(label, amount, hint, featured = false) {
  return `<div class="metric${featured ? " feature" : ""}"><span>${label}</span><strong>${money(amount)}</strong><small>${hint}</small></div>`;
}

function infLegend(style, label) {
  return `<span><i class="info-mark ${style}" aria-hidden="true"></i>${label}</span>`;
}

function infMonthlyTable(months) {
  return `<div class="table-scroll">
    <table class="list-table">
      <thead><tr><th scope="col">Месяц</th><th scope="col" class="numeric">Собрано</th>
      <th scope="col" class="numeric">Потрачено</th><th scope="col" class="numeric">Остаток</th></tr></thead>
      <tbody>${[...months].reverse().map(month => `<tr><th scope="row">${infEscape(month.label)}</th>
        <td class="numeric">${money(month.received)}</td><td class="numeric">${money(month.spent)}</td>
        <td class="numeric">${money(month.balance)}</td></tr>`).join("")}</tbody>
    </table></div>`;
}

function infFlow(data) {
  const largest = Math.max(0, ...data.monthly.map(month => Math.max(month.received, month.spent)));
  const scale = infScale(0, largest);
  const column = (value, variant) => `<i class="info-column ${variant}${value === 0 ? " is-zero" : ""}"
    style="height:${value / scale.high * 100}%"></i>`;
  const groups = data.monthly.map(month => {
    const label = month.open ? month.label + ", собрано " + money(month.received) + ", потрачено " + money(month.spent) :
      month.label + ", месяц не открыт";
    const bars = month.open ? column(month.received, "info-paid") + column(month.spent, "info-spent") :
      '<i class="info-missing"></i>';
    return `<button type="button" class="info-group" data-action="jump" data-key="${month.key}"
      aria-label="${infEscape(label)}"><span class="info-bar-pair" aria-hidden="true">${bars}</span>
      <span class="info-month-label" aria-hidden="true">${infEscape(month.short)}${data.multiYear ? `<small>${month.key.slice(0, 4)}</small>` : ""}</span></button>`;
  }).join("");

  return `<section class="panel info-flow info-cursor-chart"><div class="info-panel-head"><div><h2>Поступления и расходы</h2>
      <p>По месяцам, ₽</p></div><div class="info-legend">${infLegend("info-paid", "Собрано")}
      ${infLegend("info-spent", "Потрачено")}</div></div>
    ${largest ? "" : '<p class="info-explanation">За выбранный период движений по кассе нет.</p>'}
    <div class="info-plot info-flow-plot${data.multiYear ? " info-multiyear" : ""}" style="--infographic-columns:${data.monthly.length}">
      ${infPlot(scale, `<div class="info-groups">${groups}</div>`, data.monthly, "flow")}
    </div>${infCursorTip()}<details class="info-table-details"><summary>Суммы по месяцам</summary></details></section>`;
}

function infBalance(data) {
  const scale = infScale(Math.min(0, ...data.monthly.map(month => month.balance)),
    Math.max(0, ...data.monthly.map(month => month.balance)));
  const y = value => (scale.high - value) / (scale.high - scale.low) * 100;
  const points = data.monthly.map((month, i) => [(i + 0.5) / data.monthly.length * 100, y(month.balance)]);
  points.unshift([0, points[0][1]]);
  points.push([100, points.at(-1)[1]]);
  const line = points.map(([x, py]) => x + "," + py).join(" ");
  const label = month => data.multiYear ? month.short + " " + month.key.slice(0, 4) : month.short;
  const labels = `<div class="info-end-labels"><span>${infEscape(label(data.monthly[0]))}</span>
    ${data.monthly.length > 1 ? `<span>${infEscape(label(data.monthly.at(-1)))}</span>` : ""}</div>`;
  const graph = `<svg class="info-balance-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <polygon class="info-area" points="${line} 100,${y(0)} 0,${y(0)}"/>
    <polyline class="info-line" points="${line}" vector-effect="non-scaling-stroke" />
    </svg>`;

  return `<section class="panel info-cursor-chart"><div class="info-panel-head"><div><h2>Остаток кассы</h2>
    <p>На конец каждого месяца</p></div></div><div class="info-balance-values">
    <div><small>На начало периода</small><strong>${money(data.initialBalance)}</strong></div>
    <div><small>На конец периода</small><strong>${money(data.balance)}</strong></div>
    </div><div class="info-plot info-balance-plot">
    ${infPlot(scale, graph + labels, data.monthly, "balance")}</div>${infCursorTip()}</section>`;
}

function infContribution(data) {
  const settled = Math.max(0, data.expected - data.remaining);
  const portion = data.expected ? settled / data.expected : 0;
  const center = data.expected ? infPercentFormat.format(portion) : "—";
  return `<section class="panel"><div class="info-panel-head"><div><h2>Сбор взносов</h2>
    <p>Начислено ${money(data.expected)} за выбранный период</p></div></div>
    <div class="info-contribution"><div class="info-donut${data.expected ? "" : " info-no-dues"}" style="--info-share:${portion * 100}%"
      aria-hidden="true"><div><strong>${center}</strong><small>${data.expected ? "зачтено по плану" : "нет начислений"}</small></div></div>
      <div class="info-contribution-values">
        <div>${infLegend("info-paid", "Зачтено во взносы")}<strong>${money(settled)}</strong></div>
        <div>${infLegend("info-pending", "Осталось собрать")}<strong>${money(data.remaining)}</strong></div>
      </div></div>
    <p class="info-explanation">${data.expected
      ? "Учтены платежи, которые на сегодня покрывают взносы за выбранный период. Их могли внести и в другом месяце."
      : data.received ? "Деньги уже поступили в кассу. За выбранный период взносов к оплате пока нет."
      : "За этот период начислений нет."}</p></section>`;
}

function infCategories(categories) {
  const rows = categories.filter(item => item.expected > 0 || item.received > 0);
  if (!rows.length) return "";
  return `<section class="panel info-categories"><div class="info-panel-head"><div><h2>Взносы по категориям</h2>
    <p>За выбранный период</p></div></div><div class="info-category-list">${rows.map(item => {
      const portion = item.expected ? item.covered / item.expected : 0;
      const progress = item.expected ? `<progress class="info-category-progress" value="${item.covered}"
        max="${item.expected}" aria-label="${infEscape(item.name + ", зачтено " + infPercentFormat.format(portion))}"></progress>` : "";
      return `<div class="info-category-row"><div class="info-category-amounts"><strong>${infEscape(item.name)}</strong>
        <span>Поступило в кассу ${money(item.received)}</span>
        <span>Зачтено во взносы ${money(item.covered)} · Осталось ${money(item.remaining)}</span></div>${progress}</div>`;
    }).join("")}</div></section>`;
}

function infographicMarkup(data) {
  const chooser = data.years.length ? `<label class="info-year"><span>Период</span>
      <select id="infographics-year" aria-label="Период инфографики"><option value="all"${data.selected === "all" ? " selected" : ""}>За всё время</option>${data.years.map(option =>
        `<option value="${option}"${option === data.selected ? " selected" : ""}>${option}</option>`).join("")}
      </select></label>` : "";
  const header = `<header class="heading info-heading"><div><h1>Инфографика</h1>
    <p>Движение денег и выполнение плана взносов</p></div><div class="heading-control">${chooser}</div></header>`;

  if (!data.years.length) return header + '<section class="panel empty">Открой месяц или импортируй книгу, чтобы увидеть графики.</section>';

  const range = data.selected === "all" ? "За всё время" : "За " + data.selected + " год";
  return header + `<div class="metrics info-metrics">${infMetric("Собрано", data.received, range)}
    ${infMetric("Потрачено", data.spent, range)}
    ${infMetric("Остаток", data.balance, "На конец показанного периода", true)}</div>
    <div class="info-charts">${infFlow(data)}${infBalance(data)}${infContribution(data)}${infCategories(data.categories)}</div>
    <div class="debt-charts"></div>`;
}

// Roster membership can change on any day, even within a collection cycle.
const chartViews = new WeakMap();
export function prepareInfographics(state, year, notice, now = new Date()) {
  const date = localRosterDate(now);
  let view = chartViews.get(state);
  if (!view || view.year !== year || view.date !== date) {
    const data = infData(state, year, now);
    const fragment = document.createElement("template");
    fragment.innerHTML = notice + infographicMarkup(data);
    const debts = fragment.content.querySelector(".debt-charts");
    if (debts) mountDebtCharts(debts, debtReport(state, data.selected, now));
    const details = fragment.content.querySelector(".info-table-details");
    function expandTable() {
      if (!details.open) return;
      details.insertAdjacentHTML("beforeend", infMonthlyTable(data.monthly.filter(month => month.open)));
      details.removeEventListener("toggle", expandTable);
    }
    details?.addEventListener("toggle", expandTable);
    view = { year, date, nodes: [...fragment.content.children], picker: fragment.content.querySelector(".info-year select") };
    chartViews.set(state, view);
  }
  return view;
}

export function mountInfographics(target, state, year, notice) {
  const view = prepareInfographics(state, year, notice);
  // An inert swipe preview temporarily strips IDs. Restore the live year selector.
  if (view.picker) view.picker.id = "infographics-year";
  if (view.nodes[0].parentNode !== target) target.replaceChildren(...view.nodes);
}
