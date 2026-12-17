import { test } from "node:test";
import assert from "node:assert/strict";
import { gapPlan, gapText, gapTick, gapDate, gapLink, gapCfgOf, gapView } from "../src/gapalert.js";
import { waCfgOf, waCfgPatch } from "../src/wa.js";

// HYD-179 (Dec 17): leaders hear about empty spots a set number of days before a service.
// 10:00 AM India time on Thursday 17 Dec 2026 (04:30 UTC); 3 days later is Sunday 20 Dec.
const IST = 330 * 60000, at = (iso, h, m = 0) => Date.parse(iso + "T00:00:00Z") + (h * 60 + m) * 60000 - IST;
const NOW = at("2026-12-17", 10);
const slot = (sid, team, role, person = "", status = person ? "confirmed" : "open") => ({ id: sid + "|" + team + "|" + role + "|" + Math.random(), sid, team, role, person, status });
function roster() {
  return {
    cfg: { services: { "Sun AM": { name: "Sunday Morning" }, "Sun PM": { name: "Sunday Evening" }, "Wed PM": { name: "Wednesday Evening" } },
      leaders: { Media: "Max", Worship: "Lee", Ushers: "Max", Kids: "Kay" }, pool: { Media: ["Max", "Bo"], Worship: ["Lee", "Ann"], Ushers: ["Max"], Kids: ["Kay"] } },
    services: [{ id: "2026-12-20|Sun AM", date: "2026-12-20", svc: "Sun AM", published: true }, { id: "2026-12-20|Sun PM", date: "2026-12-20", svc: "Sun PM", published: true },
      { id: "2026-12-23|Wed PM", date: "2026-12-23", svc: "Wed PM", published: true }, { id: "2026-12-19|Sat", date: "2026-12-19", svc: "Sat", published: true }],
    slots: [slot("2026-12-20|Sun AM", "Media", "Sound"), slot("2026-12-20|Sun AM", "Media", "Lights"), slot("2026-12-20|Sun AM", "Media", "Camera", "Bo"),
      slot("2026-12-20|Sun AM", "Ushers", "Usher"), slot("2026-12-20|Sun AM", "Ushers", "Usher"), slot("2026-12-20|Sun AM", "Worship", "Singer", "Ann", "declined"),
      slot("2026-12-20|Sun AM", "Kids", "Nursery", "Kay"),
      slot("2026-12-20|Sun PM", "Worship", "Guitar", "Ann"), slot("2026-12-23|Wed PM", "Media", "Sound"), slot("2026-12-19|Sat", "Media", "Sound")],
    blockouts: { Max: [{ fromIso: "2026-12-01", toIso: "2026-12-31" }] }, /* blockouts don't matter for leaders */
  };
}
const CONTACTS = { Max: { phone: "9000000011" }, Lee: { phone: "9000000010" }, Kay: { phone: "9000000012" } };
const ENV = { WA_TOKEN: "tok", WA_PHONE_ID: "123", APP_URL: "https://roster.hyderabadchristiancenter.com" };
const CFG = { on: true, gap: { on: true, days: 3 } };
function mem(state, items = {}) {
  const copy = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  return { items, get: async () => ({ rev: 1, data: JSON.stringify(state) }), getItem: async (k) => copy(items[k] ?? null), putItem: async (k, v) => { items[k] = copy(v); } };
}
function meta(fail = () => false) {
  const calls = [];
  const fetchFn = async (u, o) => { const b = JSON.parse(o.body); calls.push(b);
    return fail(b) ? new Response(JSON.stringify({ error: { code: 131000, message: "busy" } }), { status: 500 }) : new Response(JSON.stringify({ messages: [{ id: "w" + calls.length }] }), { status: 200 }); };
  return { calls, fetchFn };
}
const textOf = (c) => c.template.components[0].parameters[0].text;

test("the day math: exactly N days from today in India, across midnight", () => {
  assert.equal(gapDate(NOW, 3), "2026-12-20");
  assert.equal(gapDate(at("2026-12-17", 0, 10), 3), "2026-12-20"); /* 00:10 India is still the 16th in UTC */
  assert.equal(gapDate(at("2026-12-16", 23, 50), 3), "2026-12-19");
  assert.equal(gapDate(at("2026-12-29", 10), 3), "2027-01-01");
  const p = gapPlan(roster(), 3, NOW);
  assert.deepEqual(p.map((x) => x.sid), ["2026-12-20|Sun AM"]); /* not Sat 19 (2 days), not Wed 23 (6 days); Sun PM is full */
  assert.deepEqual(gapPlan(roster(), 6, NOW).map((x) => x.sid), ["2026-12-23|Wed PM"]);
});

test("the setting: on with 3 days unless changed; days 1 to 14", () => {
  assert.deepEqual(gapCfgOf(undefined), { on: true, days: 3 });
  assert.deepEqual(gapCfgOf({ on: false, days: 14 }), { on: false, days: 14 });
  assert.deepEqual(gapCfgOf({ days: 0 }), { on: true, days: 3 });
  assert.deepEqual(gapCfgOf({ days: 15 }), { on: true, days: 3 });
  assert.deepEqual(gapCfgOf({ days: "5" }), { on: true, days: 5 });
  assert.deepEqual(waCfgOf({ v: 2, rules: [] }).gap, { on: true, days: 3 });
});

test("saving the setting keeps the rest of the WhatsApp settings", async () => {
  const s = mem({}, { waCfg: waCfgOf({ v: 2, on: true, rules: [], cap: 99 }) });
  let c = await waCfgPatch(s, { gap: { days: 7 } }, NOW);
  assert.deepEqual([c.on, c.cap, c.gap], [true, 99, { on: true, days: 7 }]);
  c = await waCfgPatch(s, { gap: { on: false } }, NOW);
  assert.deepEqual(c.gap, { on: false, days: 7 });
  c = await waCfgPatch(s, { gap: { days: 40 } }, NOW);
  assert.deepEqual(c.gap, { on: false, days: 3 });
});

test("draft and cancelled services never trigger; full teams send nothing", () => {
  const st = roster(); st.services[0].published = false;
  assert.deepEqual(gapPlan(st, 3, NOW), []);
  const st2 = roster(); st2.services[0].canceled = true;
  assert.deepEqual(gapPlan(st2, 3, NOW), []);
  const p = gapPlan(roster(), 3, NOW)[0];
  assert.deepEqual(p.teams, { Media: ["Sound", "Lights"], Ushers: ["Usher", "Usher"], Worship: ["Singer"] }); /* Kids is full; a declined spot is empty */
});

test("one message per leader per service, listing every team they lead there", () => {
  const p = gapPlan(roster(), 3, NOW)[0];
  assert.deepEqual(p.leaders, [{ name: "Lee", teams: ["Worship"] }, { name: "Max", teams: ["Media", "Ushers"] }]);
  const link = gapLink(ENV, p);
  assert.equal(link, "https://hcc-roster.flat-glade-359b.workers.dev/admin/sched?day=2026-12-20&svc=2026-12-20%7CSun%20AM");
  assert.equal(gapText(p, ["Media", "Ushers"], link), "Sunday Morning, Sun 20 Dec: Media still needs Sound, Lights; Ushers still needs Usher (2). Fill them: " + link);
});

test("gapTick sends once per leader, never twice, and skips a leader with no number", async () => {
  const st = roster(); st.cfg.leaders.Worship = "Nora"; st.cfg.pool.Worship.push("Nora"); /* Nora has no number */
  const s = mem(st, { contacts: CONTACTS }), m = meta();
  const r = await gapTick(s, ENV, CFG, { now: NOW, fetchFn: m.fetchFn });
  assert.deepEqual(r, { sent: 1, skipped: 1 });
  assert.deepEqual(m.calls.map((c) => [c.to, c.template.name]), [["919000000011", "roster_alert"]]);
  assert.match(textOf(m.calls[0]), /^Sunday Morning, Sun 20 Dec: Media still needs Sound, Lights; Ushers still needs Usher \(2\)\. Fill them: https:\/\//);
  assert.deepEqual(s.items.gapLog[0].skipped, [{ name: "Nora", why: "no number" }]);
  assert.deepEqual(Object.keys(s.items.gapSent).sort(), ["2026-12-20|Sun AM|Media", "2026-12-20|Sun AM|Ushers", "2026-12-20|Sun AM|Worship"]);
  /* the next heartbeats send nothing */
  for (const t of [NOW + 15 * 60e3, NOW + 3 * 3600e3]) assert.deepEqual(await gapTick(s, ENV, CFG, { now: t, fetchFn: m.fetchFn }), { sent: 0, skipped: 0 });
  assert.equal(m.calls.length, 1);
  /* a spot that empties later the same day, on a team already told: still nothing */
  st.slots.find((x) => x.team === "Media" && x.role === "Camera").person = "";
  assert.deepEqual(await gapTick(mem(st, s.items), ENV, CFG, { now: NOW + 4 * 3600e3, fetchFn: m.fetchFn }), { sent: 0, skipped: 0 });
});

test("a failed send is tried again on the next heartbeat, up to 3 tries", async () => {
  const s = mem(roster(), { contacts: CONTACTS }), m = meta((b) => b.to === "919000000010");
  for (let i = 0; i < 5; i++) await gapTick(s, ENV, CFG, { now: NOW + i * 15 * 60e3, fetchFn: m.fetchFn });
  assert.deepEqual(m.calls.map((c) => c.to), ["919000000010", "919000000011", "919000000010", "919000000010"]);
  assert.equal(s.items.gapSent["2026-12-20|Sun AM|Worship"].done, true);
});

test("off switches: gap alerts off, Send reminders off, not set up, template not approved, night time", async () => {
  const must = { fetchFn: async () => { throw new Error("must not send"); } };
  const s = () => mem(roster(), { contacts: CONTACTS });
  assert.deepEqual(await gapTick(s(), ENV, { on: true, gap: { on: false, days: 3 } }, { now: NOW, ...must }), { off: "Gap alerts are off" });
  assert.deepEqual(await gapTick(s(), ENV, { on: false, gap: { on: true } }, { now: NOW, ...must }), { off: "Send reminders is off" });
  assert.deepEqual(await gapTick(s(), {}, CFG, { now: NOW, ...must }), { off: "WhatsApp isn't set up" });
  assert.deepEqual(await gapTick(mem(roster(), { contacts: CONTACTS, alertTpl: { status: "PENDING" } }), ENV, CFG, { now: NOW, ...must }), { off: "The roster_alert template is not approved" });
  assert.deepEqual(await gapTick(s(), ENV, CFG, { now: at("2026-12-17", 8, 45), ...must }), { off: "Outside 9:00 AM to 9:30 PM" });
  assert.deepEqual(await gapTick(s(), ENV, CFG, { now: at("2026-12-17", 21, 45), ...must }), { off: "Outside 9:00 AM to 9:30 PM" });
  /* nothing was marked: when it is switched on, it still goes out */
  const s2 = s(), m = meta();
  await gapTick(s2, ENV, { on: true, gap: { on: false } }, { now: NOW, ...must });
  assert.equal(s2.items.gapSent, undefined);
  assert.equal((await gapTick(s2, ENV, CFG, { now: NOW, fetchFn: m.fetchFn })).sent, 2);
});

test("a leader who turned WhatsApp off is skipped; another heartbeat at the same time waits", async () => {
  const st = roster(); st.settingsBy = { Lee: { wa: false } };
  const s = mem(st, { contacts: CONTACTS }), m = meta();
  assert.deepEqual(await gapTick(s, ENV, CFG, { now: NOW, fetchFn: m.fetchFn }), { sent: 1, skipped: 1 });
  assert.deepEqual(s.items.gapLog[0].skipped, [{ name: "Lee", why: "turned off" }]);
  const s2 = mem(roster(), { contacts: CONTACTS, gapBusy: NOW - 30e3 });
  assert.deepEqual(await gapTick(s2, ENV, CFG, { now: NOW, fetchFn: m.fetchFn }), { off: "busy" });
});

test("gapView: the setting, what is due and the last sends", async () => {
  const s = mem(roster(), { contacts: CONTACTS });
  let v = await gapView(s, ENV, CFG, roster(), NOW);
  assert.deepEqual([v.on, v.days, v.why, v.date], [true, 3, "", "2026-12-20"]);
  assert.deepEqual(v.due, [{ date: "2026-12-20", label: "Sunday Morning", teams: 3, leaders: ["Lee", "Max"] }]);
  await gapTick(s, ENV, CFG, { now: NOW, fetchFn: meta().fetchFn });
  v = await gapView(s, ENV, CFG, roster(), NOW);
  assert.deepEqual(v.due, []);
  assert.deepEqual(v.recent[0].to, [{ name: "Lee", ok: true }, { name: "Max", ok: true }]);
});
