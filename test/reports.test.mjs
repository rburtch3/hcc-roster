import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Reports (HYD-181): serves per person, scheduled vs came, no-shows and close to burnout, worked out in the page from
// the services, spots and attendance it already has. The rule is run from public/index.html on its own.
function rule() {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* ---------- reports rule ---------- */"), b = html.indexOf("/* ---------- end of the reports rule ---------- */", a);
  assert.ok(a > 0 && b > a, "reports rule block found");
  const ctx = {}; vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return ctx;
}
const R = rule();
const plain = (x) => JSON.parse(JSON.stringify(x));
const TODAY = "2026-12-17";
const sv = (id, date, more = {}) => ({ id, date, svc: "Sun AM", published: true, ...more });
const sl = (sid, team, role, person, status = "confirmed") => ({ id: sid + team + role, sid, team, role, person, status });
const services = [
  sv("a", "2026-10-04"), sv("b", "2026-11-01"), sv("c", "2026-11-29"), sv("d", "2026-12-06"), sv("e", "2026-12-13"),
  sv("f", "2026-12-20"), /* coming up */
  sv("x", "2026-12-10", { canceled: true }), sv("y", "2026-11-15", { published: false }),
];
const slots = [
  sl("a", "Media", "Sound", "Ana"), sl("b", "Media", "Sound", "Ana"), sl("c", "Media", "Sound", "Ana"), sl("d", "Media", "Sound", "Ana"),
  sl("e", "Media", "Sound", "Ana"), sl("e", "Media", "Lights", "Ana"), /* two spots, one serve */
  sl("f", "Media", "Sound", "Ana"),
  sl("x", "Media", "Sound", "Ana"), sl("y", "Media", "Sound", "Ana"), /* cancelled, draft: don't count */
  sl("a", "Welcome", "Greeter", "Bob"), sl("d", "Welcome", "Greeter", "Bob"), sl("e", "Welcome", "Greeter", "Bob", "declined"),
  sl("c", "Welcome", "Greeter", null, "open"), sl("c", "Kids", "Nursery", "Cam"),
];
const attend = { "a|Ana": "Came", "b|Ana": "Late", "c|Ana": "No-show", "d|Ana": "Sick", "a|Bob": "Called off", "d|Bob": "Came" };
const calc = (o = {}) => plain(R.rptCalc({ services, slots, attend, from: "2026-09-17", to: "2026-12-31", today: TODAY, teams: null, ...o }));

test("scheduled vs came: one serve per person per service; cancelled, draft, declined and open don't count", () => {
  const d = calc(), ana = d.people.find((p) => p.name === "Ana"), bob = d.people.find((p) => p.name === "Bob");
  assert.deepEqual(d.people.map((p) => p.name), ["Ana", "Bob", "Cam"]);
  assert.equal(ana.sched, 6); assert.equal(ana.upcoming, 1);
  assert.equal(ana.came, 2); assert.equal(ana.late, 1); assert.equal(ana.noshow, 1); assert.equal(ana.off, 1); assert.equal(ana.unmarked, 1);
  assert.equal(ana.rate, 50); /* came 2 of 4 marked; the coming-up and unmarked serves are left out */
  assert.equal(bob.sched, 2); assert.equal(bob.off, 1); assert.equal(bob.came, 1); assert.equal(bob.rate, 50);
  const cam = d.people.find((p) => p.name === "Cam"); assert.equal(cam.unmarked, 1); assert.equal(cam.rate, null);
  assert.equal(d.total.sched, 9); assert.equal(d.total.noshow, 1); assert.equal(d.total.came, 3);
});

test("serves per month, and the date range", () => {
  const d = calc();
  assert.deepEqual(d.months, ["2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(d.people[0].months, { "2026-10": 1, "2026-11": 2, "2026-12": 3 });
  const dec = calc({ from: "2026-12-01", to: "2026-12-31" });
  assert.equal(dec.people.find((p) => p.name === "Ana").sched, 3);
  assert.equal(dec.people.some((p) => p.name === "Cam"), false);
  assert.deepEqual(plain(R.rptMonths("2026-11-05", "2027-02-01")), ["2026-11", "2026-12", "2027-01", "2027-02"]);
});

test("team filter: a leader sees only their teams", () => {
  const d = calc({ teams: ["Welcome"] });
  assert.deepEqual(d.people.map((p) => p.name), ["Bob"]);
  assert.equal(calc({ teams: ["Media", "Kids"] }).people.length, 2);
});

test("close to burnout: in the last 4 weeks, served 3+ of the weeks and 1.5x the average; no-shows, sick, called off don't count", () => {
  const weekly = ["2026-11-22", "2026-11-29", "2026-12-06", "2026-12-13"].map((d, i) => sv("w" + i, d));
  const s2 = [sl("w0", "Media", "Sound", "Ana"), sl("w1", "Media", "Sound", "Ana"), sl("w2", "Media", "Sound", "Ana"), sl("w3", "Media", "Sound", "Ana"),
    sl("w1", "Kids", "Nursery", "Cam"), sl("w2", "Kids", "Nursery", "Cam"), sl("w3", "Kids", "Nursery", "Cam"),
    sl("w1", "Welcome", "Greeter", "Bob"), sl("w2", "Welcome", "Greeter", "Bob"), sl("w3", "Welcome", "Greeter", "Bob"),
    sl("w3", "Kids", "Helper", "Dee"), sl("w3", "Media", "Lights", "Eve"), sl("w3", "Welcome", "Door", "Fay")];
  /* Ana 4 serves in 4 weeks, Cam 3 in 3, Bob 2 in 2 (a no-show), Dee, Eve, Fay 1 each: average 2, so 3 or more */
  const b = plain(R.rptCalc({ services: weekly, slots: s2, attend: { "w1|Bob": "No-show" }, from: "2026-11-01", to: "2026-12-31", today: TODAY, teams: null })).burnout;
  assert.deepEqual(b, { avg: 2, people: [{ name: "Ana", weeks: 4, serves: 4 }, { name: "Cam", weeks: 3, serves: 3 }] });
  /* serving every week like everyone else isn't "much more than others" */
  const same = plain(R.rptBurnout(["2026-11-22", "2026-11-29", "2026-12-06"].flatMap((d) => ["Ana", "Bob"].map((p) => ({ sid: d, date: d, p }))), {}, TODAY));
  assert.deepEqual(same, { avg: 3, people: [] });
  /* many serves in one or two weeks isn't it either */
  const burst = plain(R.rptBurnout([1, 2, 3, 4].map((i) => ({ sid: "s" + i, date: "2026-12-13", p: "Ana" })).concat([{ sid: "s9", date: "2026-12-13", p: "Bob" }]), {}, TODAY));
  assert.deepEqual(burst.people, []);
  /* a serve more than 4 weeks back, or today/later, isn't counted */
  const b2 = plain(R.rptBurnout([{ sid: "o", date: "2026-11-18", p: "Old" }, { sid: "t", date: TODAY, p: "Old" }, { sid: "u", date: "2026-12-01", p: "Old" }], {}, TODAY));
  assert.deepEqual(b2.people, []);
});

test("date presets", () => {
  assert.deepEqual(plain(R.rptRange("month", "2026-12-17")), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(plain(R.rptRange("month", "2026-02-10")), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(plain(R.rptRange("year", "2026-12-17")), { from: "2026-01-01", to: "2026-12-31" });
  assert.deepEqual(plain(R.rptRange("3m", "2026-12-17")), { from: "2026-09-17", to: "2026-12-17" });
  assert.deepEqual(plain(R.rptRange("3m", "2026-02-15")), { from: "2025-11-15", to: "2026-02-15" });
  assert.deepEqual(plain(R.rptRange("3m", "2026-05-31")), { from: "2026-02-28", to: "2026-05-31" });
});

test("CSV: a header, one line per person, quotes and no formulas", () => {
  const csv = R.rptCsv([{ name: 'Ana "A", Jr', sched: 2, upcoming: 0, came: 1, late: 0, noshow: 1, off: 0, unmarked: 0, rate: 50 }, { name: "=SUM(A1)", sched: 1, upcoming: 1, came: 0, late: 0, noshow: 0, off: 0, unmarked: 0, rate: null }]).split("\r\n");
  assert.equal(csv[0], "Name,Scheduled,Coming up,Came,Late,No-show,Sick or called off,Not marked,Came rate");
  assert.equal(csv[1], '"Ana ""A"", Jr",2,0,1,0,1,0,0,50%');
  assert.equal(csv[2], "'=SUM(A1),1,1,0,0,0,0,0,");
});
