import { change, ledger, moveMonth, normalizeTerms, todayMonth, totals, validMembershipDate } from "./model.mjs";

export function localRosterDate(now = new Date()) {
  return todayMonth(now) + "-" + String(now.getDate()).padStart(2, "0");
}

export function rosterDayInMonth(month, day) {
  const [year, number] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return month + "-" + String(Math.min(last, day)).padStart(2, "0");
}

function termStartDay(term) { return term.joinedOn || term.from + "-01"; }
function termEndDay(term) { return term.leftOn || (term.to && term.to + "-01"); }

export function membershipAtDate(person, date) {
  let active, previous, next;
  for (const term of person.terms) {
    if (termStartDay(term) > date) { next = term; break; }
    const end = termEndDay(term);
    if (!end || date < end) active = term;
    else previous = term;
  }
  return { active, previous, next };
}

export function leaveMembership(person, term, date, chargeExitMonth) {
  if (!validMembershipDate(date)) throw new Error("Укажи дату выхода.");
  const index = person.terms.indexOf(term);
  if (index < 0 || date < termStartDay(term)) throw new Error("Выход не может быть раньше вступления в состав.");
  const next = person.terms[index + 1];
  if (next && date > termStartDay(next)) throw new Error("Дата выхода позже начала следующего периода участия.");
  const month = date.slice(0, 7);
  const to = chargeExitMonth && next?.from !== month ? moveMonth(month, 1) : month;
  const terms = person.terms.map(entry => entry === term ? { ...term, leftOn: date, to } : entry);
  return { ...person, terms: normalizeTerms(terms) };
}

export function planMembershipExit(state, records, id, term, date, chargeExitMonth, writeOff, now = new Date()) {
  const person = state.items.person.get(id);
  const value = leaveMembership(person, term, date, chargeExitMonth);
  const additions = [change(state, "person", id, value)];
  const previousKey = id + "@" + term.leftOn;
  const previous = state.items.debtRelief.get(previousKey);
  const key = id + "@" + date;
  const removal = previous ? [change(state, "debtRelief", previousKey, null)] : [];
  const exitMonth = date.slice(0, 7);
  const next = person.terms[person.terms.indexOf(term) + 1];
  const chargeMonth = chargeExitMonth && next?.from !== exitMonth;
  const sameExit = previous && previousKey === key && term.to === (chargeMonth ? moveMonth(exitMonth, 1) : exitMonth);
  let months;
  if (writeOff && sameExit) months = previous.months;
  else {
    const through = chargeMonth ? exitMonth : moveMonth(exitMonth, -1);
    const preview = ledger([...records, additions[0], ...removal]);
    const history = totals(preview, undefined, now).byPerson.get(id)?.history || [];
    months = history.filter(row => row.key <= through && row.remaining > 0)
      .map(row => ({ month: row.key, amount: row.remaining }));
  }
  if (!writeOff || key !== previousKey || !months.length) additions.push(...removal);
  if (writeOff && months.length) additions.push(change(state, "debtRelief", key, { person: id, date, months }));
  return { additions, amount: months.reduce((sum, entry) => sum + entry.amount, 0) };
}

export function returnMembership(person, date, role) {
  if (!validMembershipDate(date)) throw new Error("Укажи дату возвращения.");
  const { active, previous, next } = membershipAtDate(person, date);
  if (active) throw new Error("В эту дату участник уже в составе.");
  const from = date.slice(0, 7);
  // The returning role owns the entire month's single contribution.
  const terms = person.terms.map(term => term === previous && term.to > from ? { ...term, to: from } : term);
  const joined = { from, joinedOn: date, role, to: next?.from || null };
  if (next?.joinedOn) joined.leftOn = next.joinedOn;
  terms.push(joined);
  return { ...person, terms: normalizeTerms(terms) };
}
