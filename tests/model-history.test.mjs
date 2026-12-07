import assert from "node:assert/strict";
import test from "node:test";
import { activeTerm, backupText, change, collectEvents, ledger, normalizeTerms, readBackup, totals, validMembershipDate } from "../web/model.mjs";

const month = "2026-03", role = "cat-" + "a".repeat(32);
const person = { name: "Участник", terms: [{ from: month, to: null, role }] };
const paid = { person: "p", month, paid: 50000, waived: false, note: "" };
const source = digit => ({ digest: digit.repeat(64) });
const add = (events, ...row) => collectEvents(events, [change(ledger(events), ...row)]);
const event = (type, key, value, prior = []) => change(ledger(prior), type, key, value);

function withRecords() {
  let list = [];
  for (const row of [
    ["category", role, { name: "Новая" }],
    ["categoryRate", role + "@" + month, { category: role, month, amount: 70000 }],
    ["month", month, {}], ["person", "p", person], ["payment", "p@" + month, paid],
    ["expense", "e", { month, amount: 12345, note: "" }], ["source", "excel", source("1")],
    ["setting", "collectionStartDay", { day: 14 }], ["rate", month, { senior: 100000, junior: 50000 }]
  ]) list = add(list, ...row);
  return list;
}

test("all entity kinds can be cleared, round-tripped, and restored", () => {
  const keys = withRecords(), s = ledger(keys);
  const cleared = collectEvents(keys, keys.map(v => change(s, v.type, v.key, null)));
  assert.equal(ledger(cleared).orderedMonths.length, 0);
  assert.equal(ledger(cleared).people.length, 0);
  assert.equal(totals(ledger(cleared)).balance, 0);
  assert.equal(JSON.parse(backupText(keys)).schema, 1);
  assert.equal(JSON.parse(backupText(cleared)).schema, 2);
  assert.deepEqual(readBackup(backupText(cleared)), cleared);
  const restored = collectEvents(cleared, keys.map(v => change(ledger(cleared), v.type, v.key, v.value)));
  assert.deepEqual([...ledger(restored).items.payment], [...s.items.payment]);
  assert.equal(totals(ledger(restored)).balance, 37655);
});

test("typed keys on tombstones are validated; historical references require a real prior record", () => {
  for (const [type,key] of [["month","not-a-month"],["rate","2026-13"],["category","made-up"],["categoryRate","senior@no"],["payment","@2026-01"],["source","other"],["setting","another"]]) {
    assert.throws(() => event(type,key,null));
  }
  assert.throws(() => collectEvents([event("month",month,{}),event("person","p",null),event("payment","p@"+month,paid)]));
  assert.doesNotThrow(() => event("payment","p@q@"+month,null));
});

test("concurrent live references preserve the last real parent and accounting; no synthetic events are written", () => {
  const list = withRecords(), s=ledger(list);
  const cleared = collectEvents(list, [
    change(s,"person","p",null), change(s,"month",month,null), change(s,"category",role,null)
  ]);
  const merged=ledger(cleared), result=totals(merged,undefined,new Date(2026,3,20));
  assert.equal(result.received,50000); assert.equal(result.spent,12345); assert.equal(result.remaining,20000);
  assert.equal(merged.categories.get(role).name,"Новая");
  assert.equal(merged.groups.get("person/p")[0].value,null);
  assert.equal(merged.items.person.get("p").name,person.name);
  const clearDependents=collectEvents(cleared,[
    change(merged,"categoryRate",role+"@"+month,null),change(merged,"expense","e",null),change(merged,"payment","p@"+month,null)
  ]);
  assert.equal(ledger(clearDependents).items.person.size,0);
  assert.equal(ledger(clearDependents).items.month.size,0);
  assert.equal(ledger(clearDependents).categories.has(role),false);
});

test("Excel source changes must descend from an undo and active books must agree", () => {
  const a=add([],"source","excel",source("a"));
  const undone=add(a,"source","excel",null);
  const b=add(undone,"source","excel",source("b"));
  assert.deepEqual(ledger(b).items.source.get("excel"),source("b"));
  assert.deepEqual(readBackup(backupText(b)),b);
  assert.throws(() => add(a,"source","excel",source("b")));
  assert.throws(() => collectEvents(undone,[event("source","excel",source("b"))]));
  assert.doesNotThrow(() => collectEvents(b,[event("source","excel",source("b"))]));
  const c=add(undone,"source","excel",source("c"));
  assert.throws(() => collectEvents(b,c));
  assert.throws(() => collectEvents(b,[event("source","excel",source("a"),a)]));
});

test("membership dates are optional, round trip literally and validate actual days, billing and adjacent stays", () => {
  const stay=(from,to,extra={})=>({from,to,role:"junior",...extra});
  assert.deepEqual(normalizeTerms([stay(month,null)]),[stay(month,null)]);
  assert.equal(validMembershipDate("2028-02-29"),true);
  for(const date of ["1900-02-29","2027-02-29","2026-02-30","2026-12-00","2026-4-10","2200-01-01"])assert.equal(validMembershipDate(date),false);
  const first=stay(month,month,{joinedOn:"2026-03-03",leftOn:"2026-03-04"});
  const next=stay(month,"2026-04",{joinedOn:"2026-03-04",leftOn:"2026-03-30"});
  assert.deepEqual(normalizeTerms([next,first]),[first,next]);
  assert.equal(activeTerm({terms:[first,next]},month),next);
  assert.doesNotThrow(()=>normalizeTerms([stay(month,"2026-04",{leftOn:"2026-04-04"})]));
  for(const t of [
    stay(month,month),stay(month,month,{joinedOn:"2026-03-10",leftOn:"2026-03-09"}),
    stay(month,"2026-04",{leftOn:"2026-02-10"}),stay(month,"2026-04",{leftOn:"2026-05-01"}),
    stay(month,null,{leftOn:"2026-03-10"}),stay(month,null,{joinedOn:"2026-02-28"})
  ])assert.throws(()=>normalizeTerms([t]));
  assert.throws(()=>normalizeTerms([stay(month,"2026-04",{leftOn:"2026-04-10"}),stay("2026-04",null,{joinedOn:"2026-04-02"})]));
  const events=add([],"person","p",{name:"Даты",terms:[first,next]});
  const data=backupText(events);
  assert.equal(JSON.parse(data).schema,3); assert.deepEqual(readBackup(data),events);
  const undone=add(events,"person","p",null);
  assert.equal(JSON.parse(backupText(undone)).schema,3);
  assert.deepEqual(readBackup(backupText(undone)),undone);
});
