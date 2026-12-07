import { moveMonth, normalizeTerms, todayMonth, validMembershipDate } from "./model.mjs";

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
