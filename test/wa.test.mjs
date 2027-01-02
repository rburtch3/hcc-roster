import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { waNumber, waBody, waCfgOf, waLoadCfg, waStart, waContinue, handleWaHook, handleWaAdmin, istDate, addDays, waHookApply, waCfgPatch, waVia, waText, waClaim, waDone, waSeen, waQueueTest, bridgeAuth,
  momentKey, momentMs, waMoments, waDueGroup, waTickRun, waRulePut, waRuleLabel, WA_TPL_TEXT, renderTpl, LATE_MS, appLink } from "../src/wa.js";

// Same contract as RosterStore: values are copied in and out, like real storage.
function mem(state) {
  const items = {}, copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  return {
    get: async () => ({ rev: 1, data: JSON.stringify(state) }),
    getItem: async (k) => (k in items ? copy(items[k]) : null),
    putItem: async (k, v) => { items[k] = copy(v); },
    putItems: async (o) => { for (const k of Object.keys(o)) items[k] = copy(o[k]); },
    getItems: async (keys) => Object.fromEntries(keys.filter((k) => k in items).map((k) => [k, copy(items[k])])),
    listKeys: async (prefix, { start, end, limit } = {}) => Object.keys(items).filter((k) => k.startsWith(prefix) && (!start || k >= start) && (!end || k < end)).sort().slice(0, limit || Infinity),
    deleteKeys: async (keys) => { for (const k of keys) delete items[k]; },
    items,
  };
}
const ENV = { WA_TOKEN: "tok", WA_PHONE_ID: "123", WA_APP_SECRET: "sec", WA_VERIFY_TOKEN: "vt", APP_URL: "https://roster.test" };
const BR = { WA_BRIDGE_TOKEN: "bt", APP_URL: "https://roster.test" };
// Wednesday 2 Dec 2026, 08:00 in India; Saturday 5 Dec, 19:30
const WED = Date.UTC(2026, 11, 2, 2, 30), SAT = Date.UTC(2026, 11, 5, 14, 0), MIN = 60e3, H = 3600e3;
const T0 = WED - 7 * 864e5; // when the settings were upgraded, well before the tests' moments
const WK = "2026-12-02T08:00", SK = "2026-12-05T19:30";
const slot = (id, sid, person, team, role, status = "confirmed") => ({ id, sid, person, team, role, status });
function roster() {
  return {
    cfg: { services: { "Wed PM": { name: "Wednesday Evening", call: "7:00 PM", time: "7:30 PM" }, "Sun AM": { name: "Sunday Morning", call: "9:30 AM", time: "10:00 AM" }, "Sun PM": { name: "Sunday Evening", call: "6:00 PM", time: "7:00 PM" } } },
    services: [{ id: "w", date: "2026-12-02", svc: "Wed PM", published: true }, { id: "a", date: "2026-12-06", svc: "Sun AM", published: true }, { id: "p", date: "2026-12-06", svc: "Sun PM", published: true },
      { id: "d", date: "2026-12-06", svc: "Sun PM", published: false }, { id: "c", date: "2026-12-05", svc: "Sat Cleanup", published: true }],
    slots: [slot("1", "w", "Ann", "Worship", "Singer"), slot("2", "w", "Bo", "Media", "Camera"), slot("3", "w", "Cy", "Ushers", "Door", "declined"), slot("4", "w", null, "Ushers", "Door", "open"),
      slot("5", "a", "Ann", "Worship", "Singer"), slot("6", "p", "Ann", "Worship", "Guitar"), slot("7", "d", "Bo", "Media", "Camera"), slot("8", "c", "Dee", "Cleanup", "Cleanup"), slot("9", "a", "Eve", "Kids", "Teacher")],
    settingsBy: { Eve: { wa: false } },
  };
}
const CONTACTS = { Ann: { phone: "098480 12345" }, Bo: { whatsapp: "+91 99887 76655", phone: "9000000000" }, Dee: { phone: "9000000001" }, Eve: { phone: "9000000002" }, Fay: { phone: "9000000003" }, Gus: { phone: "9000000004" }, Hal: { phone: "9000000005" } };
const R = (id, svcs, when, more = {}) => ({ id, name: "", on: true, svcs, teams: [], when, since: T0, onSince: T0, ...more });
const day = (before, at) => ({ type: "day", before, at });

async function setup({ st = roster(), saved = { on: true }, ct = CONTACTS, rules = [] } = {}) {
  const s = mem(st); await s.putItem("contacts", ct);
  const cfg = waCfgOf(saved, st, T0); cfg.rules.push(...rules); await s.putItem("waCfg", cfg);
  return s;
}
const cfgNow = (s) => waCfgOf(s.items.waCfg);
const groupAt = (st, cfg, key, force = false) => waMoments(st, cfg, momentMs(key) - 1, momentMs(key) + 1, { force }).find((g) => g.key === key);
const dueAt = (st, cfg, key, log = {}, now = momentMs(key), ct = CONTACTS) => waDueGroup(st, ct, cfg, groupAt(st, cfg, key), log, "https://roster.test", now, { env: ENV });
const okFetch = (calls) => async (u, o) => { calls.push(JSON.parse(o.body)); return new Response(JSON.stringify({ messages: [{ id: "wamid." + calls.length }] }), { status: 200 }); };
const noFetch = async () => { throw new Error("must not send"); };
const tick = (s, now, fetchFn, env = ENV) => waTickRun(s, env, now, { fetchFn });
const api = async (s, method, path, body, now, fetchFn, env = ENV) => { const r = await handleWaAdmin(new Request("https://x" + path, { method, body: body === undefined ? undefined : JSON.stringify(body) }), s, env, { now, fetchFn }); return { s: r.status, j: await r.json() }; };

/* ---------- basics ---------- */

test("phone numbers become WhatsApp numbers; anything else is refused", () => {
  assert.equal(waNumber("98480 12345"), "919848012345");
  assert.equal(waNumber("098480 12345"), "919848012345");
  assert.equal(waNumber("+91 98480-12345"), "919848012345");
  assert.equal(waNumber("919848012345"), "919848012345");
  assert.equal(waNumber("+1 (650) 555-1234"), "16505551234");
  assert.equal(waNumber("+91 098765 43210"), "919876543210");
  assert.equal(waNumber("+91 (0) 98765 43210"), "919876543210");
  assert.equal(waNumber("12345"), "");
  assert.equal(waNumber("5848012345"), "");
  assert.equal(waNumber(""), "");
});

test("send moments are India time on the quarter hour", () => {
  assert.equal(istDate(WED), "2026-12-02");
  assert.equal(istDate(Date.UTC(2026, 11, 5, 18, 31)), "2026-12-06"); // Saturday 18:31 UTC is already Sunday in India
  assert.equal(momentKey(WED), WK); assert.equal(momentKey(SAT), SK);
  assert.equal(momentMs(SK), SAT); assert.equal(LATE_MS, 2 * H);
});

/* ---------- migration ---------- */

test("migration: the old Wednesday and Saturday settings become two rules, exactly as they sent", async () => {
  const c = waCfgOf({ on: true, cap: 80, via: "cloud" }, roster(), T0);
  assert.equal(c.v, 2); assert.deepEqual([c.on, c.cap, c.via, c.wed, c.sat], [true, 80, "cloud", ["Wed PM"], ["Sun AM", "Sun PM"]]);
  assert.deepEqual(c.rules, [
    { id: "wed", name: "Wednesday evening", on: true, svcs: ["Wed PM"], teams: [], when: { type: "day", before: 0, at: "08:00" }, since: T0, onSince: T0 },
    { id: "sat", name: "Sunday services", on: true, svcs: ["Sun AM", "Sun PM"], teams: [], when: { type: "day", before: 1, at: "19:30" }, since: T0, onSince: T0 }]);
  // Saturday Cleanup on the Saturday list: the same day, 19:30
  const x = waCfgOf({ sat: ["Sat Cleanup", "Sun AM", "Sun PM"] }, roster(), T0);
  assert.deepEqual(x.rules.map((r) => [r.id, r.name, r.svcs, r.when.before, r.when.at, r.on]), [["wed", "Wednesday evening", ["Wed PM"], 0, "08:00", true], ["sat", "Sunday services", ["Sun AM", "Sun PM"], 1, "19:30", true], ["sat0", "", ["Sat Cleanup"], 0, "19:30", true]]);
  // an empty list: that rule is off, with its usual services
  const e = waCfgOf({ wed: [] }, roster(), T0); assert.deepEqual([e.rules[0].id, e.rules[0].on, e.rules[0].svcs], ["wed", false, ["Wed PM"]]);
  // a service the old run never reached (its "day" in Service times is Friday) is kept, off, for the owner to check
  const st = roster(); st.cfg.services["Fri PM"] = { name: "Friday Prayer", day: "Friday", time: "7:00 PM" };
  const f = waCfgOf({ wed: ["Wed PM", "Fri PM"] }, st, T0).rules.find((r) => r.svcs.includes("Fri PM"));
  assert.deepEqual([f.id, f.on, f.name, f.when.before], ["wedx2", false, "Check: never sent before", 2]);
  // saved once, inside the store; a later load keeps the first since
  const s = mem(roster()); await s.putItem("waCfg", { on: true });
  await waLoadCfg(s, { now: T0 }); await waLoadCfg(s, { now: T0 + H });
  assert.equal(s.items.waCfg.v, 2); assert.equal(s.items.waCfg.rules[0].since, T0); assert.deepEqual(s.items.waCfg.wed, ["Wed PM"]);
});

/* ---------- moments ---------- */

test("moments: day before, same day, hours before arrive; after the arrive time, before since and off are never planned", () => {
  const st = roster(), cfg = waCfgOf({ on: true }, st, T0);
  const sat = waMoments(st, cfg, SAT - 1, SAT + 1);
  assert.deepEqual(sat.map((g) => [g.key, g.rules, g.pairs.map((p) => p.sid)]), [[SK, ["sat"], ["a", "p"]]]); // the unpublished copy "d" is left out
  assert.deepEqual(waMoments(st, cfg, WED - 1, WED + 1).map((g) => g.key), [WK]);
  const rules = [R("early", ["Sun AM"], { type: "arrive", hours: 3 }), R("late", ["Sun AM"], day(0, "10:00")), R("off", ["Sun PM"], day(0, "08:00"), { on: false }), R("new", ["Sun PM"], day(0, "09:00"), { since: SAT + 864e5 })];
  const all = waMoments(st, { ...cfg, rules }, SAT, SAT + 2 * 864e5).map((g) => g.key);
  assert.deepEqual(all, ["2026-12-06T06:30"]); // 3 hours before the 9:30 AM call; 10:00 is after it; off; before since
  // a week-before reminder is seen from a week ahead (the service dates scanned reach past the window's end)
  const wk = { ...cfg, rules: [R("wk", ["Sun AM"], day(7, "19:30"))] }, st2 = roster(); st2.services.push({ id: "a13", date: "2026-12-13", svc: "Sun AM" });
  assert.deepEqual(waMoments(st2, wk, SAT + 864e5 - 1, SAT + 864e5 + 1).map((g) => g.pairs[0].date), ["2026-12-13"]);
  // "All services" includes a service no list names
  assert.deepEqual(waMoments(st, { ...cfg, rules: [R("all", ["*"], day(0, "08:00"))] }, SAT - 12 * H, SAT).map((g) => g.pairs.map((p) => p.svc)), [["Sat Cleanup"]]);
  assert.equal(waRuleLabel(R("x", ["Sun AM"], day(1, "19:30"))), "Day before, 7:30 PM");
  assert.equal(waRuleLabel(R("x", ["Sun AM"], { type: "arrive", hours: 1 })), "1 hour before arrive");
});

/* ---------- who gets what ---------- */

test("Wednesday: who serves tonight, published only, not declined or open, no number skipped", () => {
  const st = roster(), r = dueAt(st, waCfgOf({}, st, T0), WK);
  assert.deepEqual(r.items.map((i) => [i.key, i.to]), [[WK + ":Ann", "919848012345"], [WK + ":Bo", "919988776655"]]);
  assert.deepEqual(r.items[0].params, ["Ann", "today (Wednesday 2 Dec)", "Wednesday Evening: Singer, Worship | Please arrive 7:00 PM, starts 7:30 PM"]);
  assert.equal(r.items[0].tpl, "serve_reminder"); assert.deepEqual(r.items[0].covers, [["wed", "2026-12-02", "Wed PM"]]);
  assert.equal(r.skipped.length, 0);
});

test("Saturday: one message per person for Sunday morning and evening; drafts and switched-off people left out", () => {
  const st = roster(), r = dueAt(st, waCfgOf({}, st, T0), SK);
  assert.deepEqual(r.items.map((i) => i.name), ["Ann"]);
  assert.equal(r.items[0].params[1], "tomorrow (Sunday 6 Dec)"); assert.equal(r.items[0].tpl, "serve_reminder_3");
  assert.deepEqual(r.items[0].params.slice(2), ["Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM", "Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM"]);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Eve", "turned off"]]);
});

test("merge: two rules at one moment give one message per person, one line, covering both", () => {
  const st = roster(), cfg = waCfgOf({}, st, T0); cfg.rules.push(R("media", ["Wed PM"], day(0, "08:00"), { teams: ["Media"] }));
  const r = dueAt(st, cfg, WK);
  assert.deepEqual(r.items.map((i) => [i.name, i.serves.length, i.covers]), [["Ann", 1, [["wed", "2026-12-02", "Wed PM"]]], ["Bo", 1, [["wed", "2026-12-02", "Wed PM"], ["media", "2026-12-02", "Wed PM"]]]]);
});

test("filters: a team-only rule leaves other teams out; a change not yet published is listed as skipped", () => {
  const st = roster(), cfg = waCfgOf({}, st, T0); cfg.rules = [R("media", ["Wed PM"], day(0, "08:00"), { teams: ["Media"] })];
  assert.deepEqual(dueAt(st, cfg, WK).items.map((i) => i.name), ["Bo"]);
  const st2 = roster(); st2.slots.find((x) => x.id === "2").dirty = true;
  const r = dueAt(st2, waCfgOf({}, st2, T0), WK);
  assert.deepEqual(r.items.map((i) => i.name), ["Ann"]); assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Bo", "not published yet"]]);
});

test("no number, an unusable number and already sent are skipped with a reason; old log keys count as sent", () => {
  const st = roster(), cfg = waCfgOf({}, st, T0);
  let r = dueAt(st, cfg, WK, {}, WED, { ...CONTACTS, Ann: {}, Bo: { phone: "12" } });
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Ann", "no number"], ["Bo", "number not usable"]]);
  // the old code's keys: "wed:D:name" covers rule wed on D and D+1; failed doesn't count
  r = dueAt(st, cfg, WK, { "wed:2026-12-02:Ann": { name: "Ann", status: "delivered" }, "wed:2026-12-02:Bo": { name: "Bo", status: "failed" } });
  assert.deepEqual([r.items.map((i) => i.name), r.skipped.map((s) => s.why)], [["Bo"], ["sent already"]]);
  r = dueAt(st, cfg, SK, { "sat:2026-12-06:Ann": { name: "Ann", status: "delivered" } });
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Ann", "sent already"], ["Eve", "turned off"]]);
  // the Saturday run's key held the first serve date: Saturday Cleanup on the 5th covered Sunday the 6th too
  const c2 = waCfgOf({ sat: ["Sat Cleanup", "Sun AM", "Sun PM"] }, st, T0);
  assert.equal(dueAt(st, c2, SK, { "sat:2026-12-05:Ann": { name: "Ann", status: "sent" } }).skipped[0].why, "sent already");
});

test("a message covering more than one date puts the short date in front of each line", () => {
  const st = roster(); st.services.push({ id: "c12", date: "2026-12-12", svc: "Sat Cleanup", published: true }); st.slots.push(slot("12", "c12", "Ann", "Cleanup", "Cleaner"));
  const cfg = waCfgOf({}, st, T0); cfg.rules.push(R("wk", ["Sat Cleanup"], day(7, "19:30")));
  const it = dueAt(st, cfg, SK).items[0];
  assert.deepEqual(it.params, ["Ann", "tomorrow (Sunday 6 Dec) and on Saturday 12 Dec", "Sun 6 Dec · Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM",
    "Sun 6 Dec · Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM · Sat 12 Dec · Sat Cleanup: Cleaner, Cleanup"]);
});

test("two spots at one service share a line; a time with no arrive time says Starts", () => {
  const st = { services: [{ id: "w1", date: "2026-12-02", svc: "Wed PM" }], cfg: { services: { "Wed PM": { name: "Wednesday Evening", time: "8:00 PM" } } },
    slots: [{ sid: "w1", person: "Ann", role: "Worship Lead", team: "Song Service" }, { sid: "w1", person: "Ann", role: "Door Unlock", team: "Facilities" }] };
  const it = dueAt(st, waCfgOf({}, roster(), T0), WK, {}, WED, { Ann: { phone: "9848012345" } }).items[0];
  assert.deepEqual(it.params.slice(2), ["Wednesday Evening: Worship Lead, Song Service & Door Unlock, Facilities | Starts 8:00 PM"]);
  assert.equal(waBody(it.to, it.params, ENV).template.name, "serve_reminder");
});

test("the Cloud API request is an approved template with flat text parameters; the stored text matches", () => {
  const b = waBody("919848012345", ["Ann", "today", "a\nb\tc   d"], ENV);
  assert.equal(b.type, "template"); assert.equal(b.template.name, "serve_reminder"); assert.equal(b.template.language.code, "en");
  assert.equal(waBody("1", ["Ann", "today", "x", "y"], ENV).template.name, "serve_reminder_3");
  assert.equal(waBody("1", ["Ann", "today", "x", "y"], { ...ENV, WA_TEMPLATE_2: "two" }).template.name, "two");
  assert.deepEqual(b.template.components[0].parameters.map((p) => p.text), ["Ann", "today", "a b c d"]);
  assert.equal(waBody("1", [], { ...ENV, WA_LANG: "en_US" }).template.language.code, "en_US");
  assert.equal(renderTpl(["Ann", "today", "x"]), "Hi Ann, this is HCC Roster with a reminder.\nYou're serving today:\nx\nTo see more details or ask for cover, tap below.");
});

test("Roster's copy of the two template bodies is the same as docs/whatsapp-setup.md step 5", () => {
  const md = readFileSync(new URL("../docs/whatsapp-setup.md", import.meta.url), "utf8");
  const body = (name) => { const m = md.match(new RegExp("\\*\\*`" + name + "`\\*\\*, body exactly:\\s*```\\n([\\s\\S]*?)\\n\\s*```")); return m[1].split("\n").map((l) => l.trim()).join("\n"); };
  assert.equal(WA_TPL_TEXT.one, body("serve_reminder")); assert.equal(WA_TPL_TEXT.two, body("serve_reminder_3"));
});

/* ---------- runs and sending ---------- */

test("a run sends each person once, in batches, and never twice", async () => {
  const st = roster(); for (let i = 0; i < 25; i++) st.slots.push(slot("x" + i, "w", "P" + i, "Kids", "Helper"));
  const ct = { ...CONTACTS }; for (let i = 0; i < 25; i++) ct["P" + i] = { phone: "98480" + String(10000 + i) };
  const s = await setup({ st, ct, saved: {} }), g = groupAt(st, cfgNow(s), WK);
  const calls = [], fetchFn = async (u, o) => { calls.push([u, JSON.parse(o.body)]); return new Response(JSON.stringify({ messages: [{ id: "wamid." + calls.length }] }), { status: 200 }); };
  assert.deepEqual(await waStart(s, ENV, { group: g, now: WED }), { skippedRun: "off" });
  await waCfgPatch(s, { on: true }, T0);
  assert.equal((await waStart(s, {}, { group: g, now: WED })).skippedRun, "not set up: WA_BRIDGE_TOKEN (Baileys bridge) or WA_TOKEN and WA_PHONE_ID (Cloud API)");
  const run = await waStart(s, ENV, { group: g, now: WED }); assert.equal(run.pending.length, 27); assert.equal(run.id, "m:" + WK + ":" + WED);
  assert.equal((await waStart(s, ENV, { group: g, now: WED + 1000 })).skippedRun, "a run is still sending");
  assert.deepEqual(await waContinue(s, ENV, { now: WED, fetchFn }), { more: true });
  assert.equal(calls.length, 20);
  assert.match(calls[0][0], /^https:\/\/graph\.facebook\.com\/v27\.0\/123\/messages$/);
  assert.deepEqual(await waContinue(s, ENV, { now: WED, fetchFn }), { more: false, finished: true });
  assert.equal(calls.length, 27); assert.equal(s.items.waRuns[0].sent, 27);
  // a second run of the same moment sends nobody again
  const again = await waStart(s, ENV, { group: g, now: WED + H }); assert.equal(again.pending.length, 0);
  assert.equal(again.skipped.filter((x) => x.why === "sent already").length, 27);
});

test("a run left by the old code at deploy still sends its people (items without covers)", async () => {
  const s = await setup();
  await s.putItem("waRun", { id: "sat:2026-12-05:1", kind: "sat", today: "2026-12-05", at: SAT, by: "schedule", via: "cloud", sent: 0, failed: 0, skipped: [],
    pending: [{ key: "sat:2026-12-06:Ann", name: "Ann", to: "919848012345", dates: ["2026-12-06"], cutoff: Date.UTC(2026, 11, 6, 4, 0), serves: ["x"], params: ["Ann", "tomorrow (Sunday 6 Dec)", "x"] }] });
  const calls = []; await waContinue(s, ENV, { now: SAT + MIN, fetchFn: okFetch(calls) });
  assert.equal(calls.length, 1); assert.equal(s.items.waLog["sat:2026-12-06:Ann"].status, "sent"); assert.equal(s.items.waRuns[0].sent, 1);
});

test("the heartbeat: sends at the time, never twice, even when a rule's time moves; another rule for the same service does send", async () => {
  const s = await setup(), calls = [], f = okFetch(calls);
  const r1 = await tick(s, SAT, f); assert.equal(r1.started.length, 1); assert.equal(calls.length, 1); assert.equal(calls[0].to, "919848012345");
  assert.equal(s.items.waTickAt, SAT); assert.equal(s.items.waRuns[0].by, "schedule"); assert.deepEqual(s.items.waRuns[0].ruleNames, ["Sunday services"]);
  assert.deepEqual((await tick(s, SAT + 15 * MIN, f)).started, []); assert.equal(calls.length, 1);
  // the owner moves Sunday services to 21:00 after it went out: nobody gets it again
  const sat = cfgNow(s).rules.find((r) => r.id === "sat");
  assert.equal((await waRulePut(s, { rule: { ...sat, when: day(1, "21:00") } }, { now: SAT + 20 * MIN })).ok, true);
  await waRulePut(s, { rule: { name: "Morning only", svcs: ["Sun AM"], teams: [], when: day(1, "21:15"), on: true } }, { now: SAT + 20 * MIN });
  await tick(s, SAT + 90 * MIN, f); assert.equal(calls.length, 1);
  assert.deepEqual(s.items.waRuns[0].skipped.map((x) => [x.name, x.why]), [["Ann", "sent already"], ["Eve", "turned off"]]);
  // a second reminder for Sunday Morning is a different reminder, sent on purpose
  await tick(s, SAT + 105 * MIN, f); assert.equal(calls.length, 2); assert.equal(calls[1].template.components[0].parameters[2].text, "Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM");
});

test("send now, then the scheduled time: only someone added since gets it", async () => {
  const st = roster(), s = await setup({ st }), calls = [], f = okFetch(calls);
  const r = await api(s, "POST", "/api/wa/run", { moment: SK }, SAT - 270 * MIN, f);
  assert.deepEqual(r.j, { ok: true, via: "cloud", total: 1, sent: 1, failed: 0, unknown: 0, left: 0, skipped: 1 });
  assert.equal(calls[0].template.components[0].parameters[1].text, "tomorrow (Sunday 6 Dec)");
  st.slots.push(slot("f1", "p", "Fay", "Media", "Sound")); // added at 16:00
  await tick(s, SAT, f);
  // the send-now was early, so the scheduled run is a normal one (Ann: sent already); after it, ticks are catch-ups
  assert.deepEqual(calls.map((c) => c.to), ["919848012345", "919000000003"]); assert.equal(s.items.waRuns[0].by, "schedule");
  assert.equal(s.items.waFired[SK].early, undefined);
  await tick(s, SAT + 15 * MIN, f); assert.equal(calls.length, 2); assert.equal(s.items.waRuns.length, 2); // nothing new: no empty rows
});

test("an admin's send-now on a Monday sends the coming Wednesday's, worded from Monday", async () => {
  const s = await setup({ saved: {} }), calls = [];
  await api(s, "POST", "/api/wa/run", { moment: WK }, WED - 2 * 864e5, okFetch(calls));
  assert.deepEqual(calls.map((c) => c.template.components[0].parameters[1].text), ["on Wednesday 2 Dec", "on Wednesday 2 Dec"]);
  assert.deepEqual((await api(s, "POST", "/api/wa/run", { moment: "2026-12-09T08:00" }, WED)).j, { error: "That reminder isn't coming up." });
});

test("the old { kind } send-now sends the next moment of that rule", async () => {
  const s = await setup({ saved: {} }), calls = [];
  const r = await api(s, "POST", "/api/wa/run", { kind: "wed" }, WED - 864e5, okFetch(calls));
  assert.equal(r.s, 200); assert.equal(r.j.sent, 2); assert.equal(s.items.waRuns[0].moment, WK);
  assert.equal((await api(s, "POST", "/api/wa/run", { kind: "nope" }, WED - 864e5)).s, 400);
});

test("delete a rule and make it again: nobody is sent twice", async () => {
  const s = await setup(), calls = [], f = okFetch(calls);
  await tick(s, SAT, f); assert.equal(calls.length, 1);
  assert.deepEqual((await waRulePut(s, { id: "sat", remove: true }, { now: SAT + 10 * MIN })).cfg.rules.map((r) => r.id), ["wed"]);
  assert.deepEqual(s.items.waCfg.tombs.map((t) => t.id), ["sat"]); assert.deepEqual(s.items.waCfg.sat, []);
  await waRulePut(s, { rule: { name: "Sunday again", svcs: ["Sun AM", "Sun PM"], teams: [], when: day(1, "20:00"), on: true } }, { now: SAT + 10 * MIN });
  await tick(s, SAT + 30 * MIN, f); assert.equal(calls.length, 1);
  assert.deepEqual(s.items.waRuns[0].skipped.map((x) => x.why), ["sent already", "turned off"]);
});

test("switching on (all reminders, one rule, or a way to send) never sends what fell due while off, and shows nothing as missed", async () => {
  const s = await setup({ saved: {} }), calls = [], f = okFetch(calls);
  assert.deepEqual(await tick(s, SAT, f), { off: true });
  await api(s, "PUT", "/api/wa", { cfg: { on: true } }, SAT + 30 * MIN);
  await tick(s, SAT + 30 * MIN, f); await tick(s, SAT + 3 * H, f);
  assert.equal(calls.length, 0); assert.equal((s.items.waRuns || []).length, 0);
  // one rule switched off and on again
  const s2 = await setup(), sat = cfgNow(s2).rules.find((r) => r.id === "sat");
  await waRulePut(s2, { rule: { ...sat, on: false } }, { now: SAT - H }); await waRulePut(s2, { rule: { ...sat, on: true } }, { now: SAT + 30 * MIN });
  await tick(s2, SAT + 30 * MIN, f); assert.equal(calls.length, 0);
  // Cloud API set up again after a time without it
  const s3 = await setup();
  assert.deepEqual(await tick(s3, SAT - H, f, {}), { off: true }); await tick(s3, SAT + 10 * MIN, f);
  assert.equal(calls.length, 0); assert.equal(s3.items.waCfg.onSince, SAT + 10 * MIN);
});

test("a moment the clock missed by more than 2 hours: a Missed row, nobody is sent anything, and only once", async () => {
  const s = await setup(), calls = [];
  await tick(s, SAT + 3 * H, okFetch(calls)); await tick(s, SAT + 3 * H + 15 * MIN, okFetch(calls));
  assert.equal(calls.length, 0);
  assert.deepEqual(s.items.waRuns.map((r) => [r.id, r.by, r.moment, r.sent, r.ruleNames]), [["x:" + SK, "missed", SK, 0, ["Sunday services"]]]);
  assert.equal(s.items.waFired[SK].missed, true);
});

test("catch-up: published late within 2 hours goes out; never after the arrive time", async () => {
  const st = roster(), E = Date.UTC(2026, 11, 6, 3, 0); // Sunday 08:30, one hour before the 9:30 arrive time
  const s = await setup({ st, rules: [R("early", ["Sun AM"], { type: "arrive", hours: 1 })] });
  s.items.waCfg.rules.find((r) => r.id === "sat").on = false;
  const calls = [], f = okFetch(calls);
  await tick(s, E, f); assert.deepEqual(calls.map((c) => c.to), ["919848012345"]);
  st.slots.push(slot("h", "a", "Hal", "Media", "Sound")); await tick(s, E + 30 * MIN, f);
  assert.deepEqual(calls.map((c) => c.to), ["919848012345", "919000000005"]); assert.equal(s.items.waRuns[0].by, "catchup");
  st.slots.push(slot("g", "a", "Gus", "Media", "Lights")); await tick(s, E + 75 * MIN, f); // 9:45: Gus's arrive time has passed
  assert.equal(calls.length, 2); assert.equal(s.items.waRuns.length, 2);
});

test("two moments due together: the first runs, and the alarm after it ends starts the second (an older moment never blocks)", async () => {
  const s = await setup({ rules: [R("clean", ["Sat Cleanup"], day(0, "19:45"))] }), calls = [], f = okFetch(calls);
  await tick(s, SAT + 15 * MIN, f); assert.deepEqual(calls.map((c) => c.to), ["919848012345"]);
  await tick(s, SAT + 16 * MIN, f); assert.deepEqual(calls.map((c) => c.to), ["919848012345", "919000000001"]);
  await tick(s, SAT + 30 * MIN, f); assert.equal(calls.length, 2);
});

test("a tick pumps a Cloud API run in progress; a bridge run is never sent by the Cloud API", async () => {
  const st = roster(); for (let i = 0; i < 25; i++) st.slots.push(slot("x" + i, "w", "P" + i, "Kids", "Helper"));
  const ct = { ...CONTACTS }; for (let i = 0; i < 25; i++) ct["P" + i] = { phone: "98480" + String(10000 + i) };
  const s = await setup({ st, ct }), calls = [];
  await tick(s, WED, okFetch(calls)); assert.equal(calls.length, 20);
  assert.deepEqual(await tick(s, WED + 15 * MIN, okFetch(calls)), { pumped: s.items.waRun.id }); assert.equal(calls.length, 27);
  const b = await setup();
  await tick(b, WED, noFetch, BR); assert.equal(b.items.waRun.via, "bridge"); assert.equal(b.items.waRun.pending.length, 2);
  assert.deepEqual(await tick(b, WED + 15 * MIN, noFetch, BR), { waiting: "bridge" });
  assert.deepEqual(await waContinue(b, ENV, { now: WED + 16 * MIN, fetchFn: noFetch }), { more: false }); // critique 18
  // every reminder in it past its arrive time: closed by the tick
  await tick(b, Date.UTC(2026, 11, 2, 13, 31), noFetch, BR);
  assert.equal(b.items.waRun.pending.length, 0); assert.deepEqual(b.items.waRuns[0].skipped.map((x) => x.why), ["too late: the bridge was off", "too late: the bridge was off"]);
});

test("cutoff: nothing goes out after the arrive time; a later service still does, with the day worded at send time", async () => {
  const s = await setup(), calls = [];
  await waStart(s, ENV, { group: groupAt(roster(), cfgNow(s), WK), now: WED });
  await waContinue(s, ENV, { now: Date.UTC(2026, 11, 2, 13, 31), fetchFn: okFetch(calls) });
  assert.equal(calls.length, 0); assert.deepEqual(s.items.waRuns[0].skipped.map((x) => x.why), ["too late", "too late"]);
  const s2 = await setup();
  await waStart(s2, ENV, { group: groupAt(roster(), cfgNow(s2), SK), now: SAT });
  await waContinue(s2, ENV, { now: Date.UTC(2026, 11, 6, 4, 30), fetchFn: okFetch(calls) }); // Sunday 10:00: the morning has started
  assert.deepEqual(calls[0].template.components[0].parameters.map((p) => p.text), ["Ann", "today (Sunday 6 Dec)", "Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM"]);
  assert.equal(calls[0].template.name, "serve_reminder"); assert.deepEqual(s2.items.waLog[SK + ":Ann"].covers, [["sat", "2026-12-06", "Sun PM"]]);
});

test("the limit counts every run of a moment: catch-up never gets around it", async () => {
  const st = roster(); st.slots.push(slot("f1", "p", "Fay", "Media", "Sound"));
  const s = await setup({ st, saved: { on: true, cap: 1 } }), calls = [], f = okFetch(calls);
  await tick(s, SAT, f); assert.equal(calls.length, 1); assert.deepEqual(s.items.waRuns[0].skipped.map((x) => x.why), ["turned off", "over the limit of 1"]);
  await tick(s, SAT + 15 * MIN, f); await tick(s, SAT + 30 * MIN, f); assert.equal(calls.length, 1); assert.equal(s.items.waRuns.length, 1);
});

test("a failed send is logged with Meta's reason; catch-up doesn't send it again, send now does", async () => {
  const s = await setup(); let n = 0;
  const fetchFn = async () => (++n === 1 ? new Response(JSON.stringify({ error: { code: 132001, message: "Template name does not exist in the translation" } }), { status: 404 }) : new Response(JSON.stringify({ messages: [{ id: "wamid.ok" + n }] }), { status: 200 }));
  await tick(s, SAT, fetchFn);
  assert.deepEqual([s.items.waLog[SK + ":Ann"].status, s.items.waLog[SK + ":Ann"].code], ["failed", 132001]); assert.equal(s.items.waRuns[0].failed, 1);
  await tick(s, SAT + 15 * MIN, fetchFn); assert.equal(n, 1);
  await api(s, "POST", "/api/wa/run", { moment: SK }, SAT + 20 * MIN, fetchFn); assert.equal(n, 2); assert.equal(s.items.waLog[SK + ":Ann"].status, "sent");
});

test("no answer from Meta: marked Not sure and never sent again automatically; Meta busy: tried again a minute later, up to three times", async () => {
  const s = await setup(); let n = 0;
  const fetchFn = async (u, o) => { n++; const to = JSON.parse(o.body).to; if (to === "919848012345") throw new Error("timeout"); return new Response(JSON.stringify({ error: { code: 131000, message: "Something went wrong" } }), { status: 500 }); };
  await waStart(s, ENV, { group: groupAt(roster(), cfgNow(s), WK), now: WED });
  assert.deepEqual(await waContinue(s, ENV, { now: WED, fetchFn }), { more: true });
  assert.deepEqual([s.items.waLog[WK + ":Ann"].status, s.items.waLog[WK + ":Ann"].code], ["unknown", "network"]);
  assert.equal(s.items.waLog[WK + ":Bo"], undefined); // Meta busy: waiting to try again
  assert.deepEqual(await waContinue(s, ENV, { now: WED + 60e3, fetchFn }), { more: true });
  assert.deepEqual(await waContinue(s, ENV, { now: WED + 120e3, fetchFn }), { more: false, finished: true });
  assert.deepEqual([s.items.waLog[WK + ":Bo"].status, s.items.waLog[WK + ":Bo"].tries], ["failed", 3]);
  assert.equal(n, 4); assert.deepEqual([s.items.waRuns[0].unknown, s.items.waRuns[0].failed], [1, 1]);
  assert.equal(s.items["waMsg:" + WK + ":Bo"].attempts.length, 3);
  // "unknown" counts as sent: the next tick's catch-up leaves Ann alone
  await tick(s, WED + 15 * MIN, fetchFn); assert.equal(n, 4);
});

test("crash guard: a message left pending (Roster stopped mid-send) becomes Not sure and is not sent again", async () => {
  const s = await setup(), calls = [];
  await waStart(s, ENV, { group: groupAt(roster(), cfgNow(s), WK), now: WED });
  await s.putItem("waMsg:" + WK + ":Ann", { via: "cloud", run: s.items.waRun.id, tpl: "serve_reminder", params: ["Ann"], pending: true, attempts: [] });
  await waContinue(s, ENV, { now: WED + MIN, fetchFn: okFetch(calls) });
  assert.deepEqual(calls.map((c) => c.to), ["919988776655"]);
  assert.deepEqual([s.items.waLog[WK + ":Ann"].status, s.items.waLog[WK + ":Ann"].error], ["unknown", "Roster stopped while sending"]);
  assert.deepEqual([s.items["waMsg:" + WK + ":Ann"].pending, s.items["waMsg:" + WK + ":Ann"].attempts[0].code], [false, "unknown"]);
  assert.equal(dueAt(roster(), cfgNow(s), WK, s.items.waLog).skipped.find((x) => x.name === "Ann").why, "sent already");
});

test("while one batch is sending, a second call waits instead of sending the same people", async () => {
  const s = await setup();
  let release; const gate = new Promise((r) => { release = r; }); let n = 0;
  const fetchFn = async () => { n++; await gate; return new Response(JSON.stringify({ messages: [{ id: "wamid." + n }] }), { status: 200 }); };
  await waStart(s, ENV, { group: groupAt(roster(), cfgNow(s), WK), now: WED });
  const first = waContinue(s, ENV, { now: WED, fetchFn });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await waContinue(s, ENV, { now: WED + 1000, fetchFn }), { more: true });
  release(); await first; assert.equal(n, 2);
});

test("a delivery receipt arriving while a batch is sending is kept", async () => {
  const s = await setup();
  let n = 0; const fetchFn = async () => { n++; if (n === 2) await waHookApply(s, [{ id: "wamid.1", status: "read", timestamp: "1764800000" }]); return new Response(JSON.stringify({ messages: [{ id: "wamid." + n }] }), { status: 200 }); };
  await waStart(s, ENV, { group: groupAt(roster(), cfgNow(s), WK), now: WED }); await waContinue(s, ENV, { now: WED, fetchFn });
  assert.deepEqual([s.items.waLog[WK + ":Ann"].status, s.items.waLog[WK + ":Bo"].status], ["read", "sent"]);
  assert.equal(s.items["waMsg:" + WK + ":Ann"].t.read, 1764800000000);
});

/* ---------- drill-down ---------- */

test("the exact message is kept: values, template and text as sent; Past sends and the message sheet read it", async () => {
  const st = roster(); st.slots.push(slot("b2", "a", "Bo", "Media", "Camera"));
  const s = await setup({ st }), calls = [];
  const fetchFn = async (u, o) => { const b = JSON.parse(o.body); calls.push(b); return b.to === "919988776655" ? new Response(JSON.stringify({ error: { code: 131026, message: "x", error_data: { details: "Receiver is incapable of receiving this message" } } }), { status: 400 }) : new Response('{"messages":[{"id":"wamid.A"}]}', { status: 200 }); };
  await tick(s, SAT, fetchFn);
  const m = s.items["waMsg:" + SK + ":Ann"], body = calls.find((c) => c.to === "919848012345");
  assert.deepEqual(m.params, body.template.components[0].parameters.map((p) => p.text)); assert.equal(m.tpl, body.template.name);
  assert.equal(m.text, "Hi Ann, this is HCC Roster with a reminder.\nYou're serving tomorrow (Sunday 6 Dec):\nSunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM\nSunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM\nTo see more details or ask for cover, tap below.");
  const near = (t) => t >= SAT && t < SAT + 5000; // the clock moves on while sending
  assert.deepEqual([m.pending, m.ok, m.id, near(m.t.sent), m.button.url], [false, true, "wamid.A", true, "https://roster.hyderabadchristiancenter.com"]);
  const bo = s.items["waMsg:" + SK + ":Bo"]; assert.deepEqual([bo.ok, bo.code, bo.attempts.length, near(bo.t.failed)], [false, 131026, 1, true]);
  const id = s.items.waRuns[0].id, p = await api(s, "GET", "/api/wa/past?id=" + encodeURIComponent(id), undefined, SAT + MIN);
  assert.equal(p.s, 200); assert.equal(p.j.legacy, false); assert.equal(p.j.run.id, id);
  assert.deepEqual(p.j.messages.map((x) => [x.key, x.name, x.to, x.status, x.serves, x.tpl]), [[SK + ":Ann", "Ann", "919848012345", "sent", ["Sunday Morning", "Sunday Evening"], "serve_reminder_3"], [SK + ":Bo", "Bo", "919988776655", "failed", ["Sunday Morning"], "serve_reminder"]]);
  assert.deepEqual(p.j.skipped, [{ name: "Eve", why: "turned off" }]); assert.equal(p.j.canRetry, 1);
  const q = await api(s, "GET", "/api/wa/msg?key=" + encodeURIComponent(SK + ":Ann"), undefined, SAT);
  assert.equal(q.j.entry.status, "sent"); assert.equal(q.j.msg.text, m.text); assert.equal(q.j.status, "sent");
  assert.deepEqual((await api(s, "GET", "/api/wa/msg?key=nope", undefined, SAT)).j, { entry: null, msg: null, status: null });
  assert.equal((await api(s, "GET", "/api/wa/past?id=nope", undefined, SAT)).s, 404);
});

test("an old Wednesday/Saturday send drills down from the log alone", async () => {
  const s = await setup();
  await s.putItem("waRuns", [{ id: "sat:2026-11-28:1", kind: "sat", today: "2026-11-28", at: 1, done: 2, by: "schedule", via: "cloud", sent: 1, failed: 0, skipped: [] }]);
  await s.putItem("waLog", { "sat:2026-11-29:Ann": { day: "2026-11-28", name: "Ann", to: "919848012345", run: "sat:2026-11-28:1", at: 1, status: "read", id: "w" } });
  const p = (await api(s, "GET", "/api/wa/past?id=sat:2026-11-28:1", undefined, SAT)).j;
  assert.equal(p.legacy, true); assert.deepEqual(p.messages.map((x) => [x.name, x.status, x.tpl]), [["Ann", "read", ""]]); assert.equal(p.canRetry, 0);
});

test("send again to the failed: a new attempt, the failure stays on record, and only before the arrive time", async () => {
  const s = await setup(); let n = 0;
  const fetchFn = async () => (++n === 1 ? new Response(JSON.stringify({ error: { code: 132001, message: "Template missing" } }), { status: 404 }) : new Response(JSON.stringify({ messages: [{ id: "wamid.ok" }] }), { status: 200 }));
  await tick(s, SAT, fetchFn); const first = s.items.waRuns[0].id;
  const r = await api(s, "POST", "/api/wa/retry", { run: first }, SAT + 30 * MIN, fetchFn);
  assert.deepEqual(r.j, { ok: true, via: "cloud", total: 1, sent: 1, failed: 0, unknown: 0, left: 0, skipped: 0 });
  assert.equal(s.items.waRuns[0].by, "retry"); assert.match(s.items.waRuns[0].id, /^r:/);
  const m = s.items["waMsg:" + SK + ":Ann"]; assert.deepEqual(m.attempts.map((a) => [a.ok, a.code, a.run]), [[false, 132001, first], [true, "", s.items.waRuns[0].id]]);
  assert.equal(m.run, first);
  const p1 = (await api(s, "GET", "/api/wa/past?id=" + first, undefined, SAT + 31 * MIN)).j;
  assert.deepEqual(p1.messages.map((x) => [x.name, x.status, x.code]), [["Ann", "failed", 132001]]); assert.equal(p1.canRetry, 0);
  const p2 = (await api(s, "GET", "/api/wa/past?id=" + s.items.waRuns[0].id, undefined, SAT + 31 * MIN)).j;
  assert.deepEqual(p2.messages.map((x) => [x.name, x.status]), [["Ann", "sent"]]);
  assert.deepEqual((await api(s, "POST", "/api/wa/retry", { run: first }, SAT + 32 * MIN, fetchFn)).j, { error: "Nobody to send again to." });
  // after the arrive time: nobody
  const s2 = await setup(); let k = 0; await tick(s2, SAT, async () => (++k, new Response('{"error":{"code":132001}}', { status: 404 })));
  assert.equal((await api(s2, "POST", "/api/wa/retry", { run: s2.items.waRuns[0].id }, Date.UTC(2026, 11, 6, 12, 31), fetchFn)).s, 400);
});

test("test send: Test in place of the name, the next reminder's lines, kept like a send; at most 5 test rows, apart from real ones", async () => {
  const s = await setup(), calls = [];
  const r = await api(s, "POST", "/api/wa/test", { to: "98480 99999" }, SAT - H, okFetch(calls));
  assert.equal(r.s, 200); assert.equal(r.j.ok, true);
  assert.deepEqual(calls[0].template.components[0].parameters.map((p) => p.text), ["Test", "tomorrow (Sunday 6 Dec)", "Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM", "Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM"]);
  const key = "test:" + (SAT - H);
  assert.equal(s.items["waMsg:" + key].text.split("\n")[0], "Hi Test, this is HCC Roster with a reminder.");
  assert.deepEqual([s.items.waLog[key].name, s.items.waLog[key].status], ["Test", "sent"]);
  assert.deepEqual([s.items.waRuns[0].kind, s.items.waRuns[0].by, s.items.waRuns[0].sent], ["test", "test", 1]);
  const p = (await api(s, "GET", "/api/wa/past?id=" + key, undefined, SAT)).j; assert.deepEqual(p.messages.map((x) => [x.name, x.status]), [["Test", "sent"]]);
  await tick(s, SAT, okFetch(calls));
  for (let i = 1; i <= 6; i++) await api(s, "POST", "/api/wa/test", { to: "98480 99999" }, SAT + i * MIN, okFetch(calls));
  const g = (await api(s, "GET", "/api/wa", undefined, SAT + 10 * MIN)).j;
  assert.equal(g.testRuns.length, 5); assert.deepEqual(g.runs.map((x) => x.kind), ["rule"]);
  assert.equal((await api(s, "POST", "/api/wa/test", { to: "12" }, SAT)).s, 400);
  assert.equal((await api(await setup(), "POST", "/api/wa/test", { to: "98480 99999" }, SAT, okFetch(calls), {})).s, 503);
});

/* ---------- webhook ---------- */

const sign = (body) => "sha256=" + createHmac("sha256", ENV.WA_APP_SECRET).update(body).digest("hex");
const hook = (s, body, sig = sign(body), fetchFn) => handleWaHook(new Request("https://x/api/wa/hook", { method: "POST", body, headers: { "x-hub-signature-256": sig } }), s, ENV, fetchFn);

test("Meta's webhook: the one-time check, and calls that aren't signed by Meta are refused", async () => {
  const s = mem(roster());
  const ok = await handleWaHook(new Request("https://x/api/wa/hook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42"), s, ENV);
  assert.equal(ok.status, 200); assert.equal(await ok.text(), "42");
  assert.equal((await handleWaHook(new Request("https://x/api/wa/hook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42"), s, ENV)).status, 403);
  assert.equal((await hook(s, "{}", "sha256=00")).status, 401);
  assert.equal((await hook(s, "{}", "")).status, 401);
});

test("delivery receipts: status never goes back, failed wins with its code, and each time is kept on the message", async () => {
  const s = mem(roster()), k = SK + ":Ann";
  await s.putItem("waLog", { [k]: { day: "2026-12-05", name: "Ann", status: "sent", id: "wamid.A", at: 1 } });
  await s.putItem("waMsg:" + k, { ok: true, id: "wamid.A", t: { sent: 5 }, attempts: [] });
  const v = (value) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value }] }] });
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "delivered", timestamp: "1764943300" }] }));
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "read", timestamp: "1764943400" }] }));
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "sent", timestamp: "1764943200" }] })); // a late "sent" doesn't undo "read"
  assert.equal(s.items.waLog[k].status, "read");
  assert.deepEqual(s.items["waMsg:" + k].t, { sent: 5, delivered: 1764943300000, read: 1764943400000 });
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "failed", timestamp: "1764943500", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "Receiver is incapable" } }] }] }));
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "delivered", timestamp: "1764943600" }] }));
  assert.deepEqual([s.items.waLog[k].status, s.items.waLog[k].code, s.items.waLog[k].error], ["failed", 131026, "Receiver is incapable"]);
  assert.deepEqual([s.items["waMsg:" + k].t.failed, s.items["waMsg:" + k].code], [1764943500000, 131026]);
  const sent = []; const fetchFn = async (u, o) => { sent.push(JSON.parse(o.body)); return new Response('{"messages":[{"id":"r"}]}', { status: 200 }); };
  const r = await hook(s, v({ messages: [{ from: "919848012345", id: "m1", type: "text", text: { body: "STOP" } }] }), undefined, fetchFn);
  assert.equal(r.status, 200); assert.equal(sent.length, 0); assert.equal(s.items.waOptOut, undefined);
});

/* ---------- rules API and the admin screen ---------- */

test("rules API: checks, the limit of 10, since on timing changes only, delete, and the wed/sat mirror", async () => {
  const s = await setup(), post = (b, now = SAT - 10 * H) => api(s, "POST", "/api/wa/rule", b, now);
  assert.deepEqual((await post({ rule: { svcs: [], when: day(1, "19:30") } })).j, { error: "Pick at least one service." });
  assert.deepEqual((await post({ rule: { svcs: ["Sun AM"], when: day(1, "22:15") } })).j, { error: "Pick a time between 6:00 AM and 10:00 PM." });
  assert.equal((await post({ rule: { svcs: ["Sun AM"], when: day(1, "05:45") } })).s, 400);
  assert.equal((await post({ rule: { svcs: ["Sun AM"], when: day(1, "19:20") } })).s, 400);
  const sat = cfgNow(s).rules.find((r) => r.id === "sat");
  let r = await post({ rule: { ...sat, name: "Sunday" } }); assert.equal(r.j.rule.since, T0); assert.equal(r.j.rule.name, "Sunday");
  r = await post({ rule: { ...sat, svcs: ["Sun AM"] } }, SAT - 9 * H); assert.equal(r.j.rule.since, SAT - 9 * H);
  assert.deepEqual(s.items.waCfg.sat, ["Sun AM"]); assert.deepEqual(Object.keys(r.j.cfg).sort(), ["cap", "gap", "on", "rules", "via"]);
  for (let i = 0; i < 8; i++) assert.equal((await post({ rule: { svcs: ["*"], when: { type: "arrive", hours: i + 1 } } }, SAT - 8 * H + i)).s, 200);
  assert.equal(cfgNow(s).rules.length, 10);
  assert.deepEqual((await post({ rule: { svcs: ["*"], when: day(1, "19:30") } })).j, { error: "You can have up to 10 reminders." });
  const n = await post({ id: "sat", remove: true }); assert.equal(n.j.ok, true); assert.equal(n.j.cfg.rules.length, 9); assert.deepEqual(s.items.waCfg.sat, []);
  // PUT changes the switch and the way they go out, never the rules
  const put = await api(s, "PUT", "/api/wa", { cfg: { on: false, via: "cloud", rules: [] } }, SAT);
  assert.deepEqual([put.j.cfg.on, put.j.cfg.via, put.j.cfg.rules.length], [false, "cloud", 9]);
});

test("two quick settings changes don't undo each other", async () => {
  const s = mem(roster());
  await Promise.all([waCfgPatch(s, { cap: 20 }), waCfgPatch(s, { on: true })]);
  assert.equal(waCfgOf(s.items.waCfg).on, true);
});

test("preview: the next send, the exact text, who is left out, and warnings", async () => {
  const s = await setup(), pv = (b, now = SAT - 10 * H) => api(s, "POST", "/api/wa/preview", b, now).then((r) => r.j);
  let r = await pv({ rule: { svcs: ["Sun AM"], teams: ["Media"], when: day(1, "19:30") } });
  assert.deepEqual(r.next, { moment: SK, at: SAT }); assert.deepEqual(r.mergedWith, ["Sunday services"]);
  assert.ok(r.warnings.includes("Goes out with Sunday services at the same time: one message each."));
  assert.equal(r.items[0].text.split("\n")[1], "You're serving tomorrow (Sunday 6 Dec):"); assert.deepEqual(r.skipped, [{ name: "Eve", why: "turned off" }]);
  r = await pv({ rule: { svcs: ["Sun AM"], when: day(0, "10:00") } });
  assert.equal(r.next, null); assert.ok(r.warnings.includes("Sunday Morning: 10:00 AM is after its arrive time (9:30 AM), so nobody gets it."));
  r = await pv({ rule: { svcs: ["Sun AM"], when: day(1, "21:45") } });
  assert.ok(r.warnings.includes("Before 7 AM or after 9:30 PM. People may be asleep."));
  assert.ok(r.warnings.includes("Sunday Morning also has Sunday services: some people get 2 reminders."));
  const st = roster(); st.cfg.services["Sat Cleanup"] = { name: "Cleanup" };
  const s2 = await setup({ st });
  assert.ok((await api(s2, "POST", "/api/wa/preview", { rule: { svcs: ["Sat Cleanup"], when: { type: "arrive", hours: 2 } } }, SAT - 10 * H)).j.warnings.includes("Cleanup has no arrive time, so it can't use Hours before arrive."));
  // this week's time already passed: said, and it can be sent now with the passed moment
  r = await pv({ rule: { svcs: ["Sun AM"], when: day(1, "20:00") } }, SAT + H);
  assert.ok(r.warnings.some((w) => /^This week's time has passed\./.test(w)));
  const calls = []; await api(s, "POST", "/api/wa/rule", { rule: { svcs: ["Sun AM"], when: day(1, "20:00") } }, SAT + H);
  assert.equal((await api(s, "POST", "/api/wa/run", { moment: "2026-12-05T20:00" }, SAT + H + MIN, okFetch(calls))).j.sent, 1);
  // by moment
  r = await pv({ moment: SK }); assert.deepEqual(r.items.map((i) => [i.key, i.tpl]), [[SK + ":Ann", "serve_reminder_3"]]); assert.deepEqual(r.mergedWith, ["Sunday services"]);
  assert.equal((await api(s, "POST", "/api/wa/preview", {}, SAT)).s, 400);
});

test("the admin view: rules with their next send, coming up, services no reminder covers, the week's count, the clock", async () => {
  const s = await setup({ ct: { ...CONTACTS, Ann: {} } }), now = Date.UTC(2026, 11, 1, 6, 0);
  const r = (await api(s, "GET", "/api/wa", undefined, now, undefined, { WA_TOKEN: "t" })).j;
  assert.deepEqual(r.missing, ["WA_BRIDGE_TOKEN (Baileys bridge) or WA_TOKEN and WA_PHONE_ID (Cloud API)"]); assert.equal(r.cfg.on, true); assert.equal(r.tick, null);
  assert.deepEqual(r.rules.map((x) => [x.id, x.label, x.svcLabel, x.teamLabel, x.next && x.next.moment, x.next && x.next.people, x.next && x.next.notGetting]),
    [["wed", "Same day, 8:00 AM", "Wednesday Evening", "All teams", WK, 1, 1], ["sat", "Day before, 7:30 PM", "Sunday Morning, Sunday Evening", "All teams", SK, 0, 2]]);
  assert.deepEqual(r.upcoming.map((u) => [u.moment, u.ruleNames, u.svcLabels, u.people]), [[WK, ["Wednesday evening"], ["Wednesday Evening"], 1], [SK, ["Sunday services"], ["Sunday Morning", "Sunday Evening"], 0]]);
  assert.deepEqual(r.uncovered, [{ date: "2026-12-05", svc: "Sat Cleanup", label: "Sat Cleanup" }]);
  assert.deepEqual(r.week, { messages: 1, rupees: 0 }); assert.deepEqual([r.runs, r.testRuns, r.run], [[], [], null]);
  assert.equal(r.template, "serve_reminder and serve_reminder_3");
  // "All services" covers every service, new ones included
  await waRulePut(s, { rule: { svcs: ["*"], when: day(0, "08:00") } }, { now });
  assert.deepEqual((await api(s, "GET", "/api/wa", undefined, now)).j.uncovered, []);
  await tick(s, now, noFetch); assert.equal((await api(s, "GET", "/api/wa", undefined, now)).j.tick, now);
});

/* ---------- rollback ---------- */

// The old code's check (Nov 30), enough to see whom it would send again after a rollback.
function oldSentAlready(state, cfg, kind, today, log) {
  const days = [today, addDays(today, 1)], sv = {}; for (const s of state.services) if (s.published !== false && days.includes(s.date) && cfg[kind].includes(s.svc)) sv[s.id] = s;
  const by = {}; for (const x of state.slots) { const s = sv[x.sid]; if (!s || !x.person || x.status === "declined" || x.status === "open" || x.dirty) continue; (by[x.person] = by[x.person] || []).push(s.date); }
  return Object.keys(by).filter((n) => { const k = kind + ":" + by[n].sort()[0] + ":" + n; return log[k] && log[k].status !== "failed"; });
}
test("rollback guard: a send for rule sat also writes the old key, so the old code would skip that person", async () => {
  const s = await setup(), calls = [];
  await tick(s, SAT, okFetch(calls));
  assert.deepEqual(s.items.waLog["sat:2026-12-06:Ann"], { day: "2026-12-05", name: "Ann", status: "sent", alias: SK + ":Ann" });
  assert.deepEqual(oldSentAlready(roster(), s.items.waCfg, "sat", "2026-12-05", s.items.waLog), ["Ann"]);
  // alias entries are not messages: never listed, never matched by receipts
  const p = (await api(s, "GET", "/api/wa/past?id=" + s.items.waRuns[0].id, undefined, SAT)).j; assert.deepEqual(p.messages.map((x) => x.key), [SK + ":Ann"]);
});

/* ---------- review fixes (Dec 1) ---------- */

test("deploy just before a send: the heartbeat that upgrades the settings at 19:30:03 still sends the 19:30 reminder", async () => {
  const old = { on: true, wed: ["Wed PM"], sat: ["Sun AM", "Sun PM"], cap: 150 };
  // the tests' store (no waCfgGet): upgraded inside the tick
  const a = mem(roster()); await a.putItem("contacts", CONTACTS); await a.putItem("waCfg", old);
  const calls = []; await tick(a, SAT + 3000, okFetch(calls));
  assert.deepEqual(calls.map((c) => c.to), ["919848012345"]); assert.equal(a.items.waCfg.rules[1].since, SAT);
  // the Durable Object's way: waCfgGet gets the heartbeat's own time
  const b = mem(roster()); await b.putItem("contacts", CONTACTS); await b.putItem("waCfg", old);
  b.waCfgGet = (now) => waLoadCfg(b, { now });
  const c2 = []; await tick(b, SAT + 300, okFetch(c2)); assert.equal(c2.length, 1);
  // a way to send set up again: on time it sends that quarter hour's moment; 10 minutes late it doesn't (critique 8)
  const s = await setup(), c3 = [];
  await tick(s, SAT - H, okFetch(c3), {}); await tick(s, SAT + 20e3, okFetch(c3)); assert.equal(c3.length, 1);
});

test("a bridge run waiting for the bridge closes when the admin switches to the Cloud API, or after 6 hours; it never holds up other reminders", async () => {
  const both = { ...ENV, ...BR }, E = Date.UTC(2026, 11, 6, 1, 0); // Sunday 06:30, 3 hours before the 9:30 arrive time
  const s = await setup({ saved: { on: true, via: "bridge" }, rules: [R("early", ["Sun AM"], { type: "arrive", hours: 3 })] }), calls = [], f = okFetch(calls);
  await tick(s, SAT, f, both); assert.equal(s.items.waRun.via, "bridge"); assert.equal(calls.length, 0);
  assert.deepEqual(await tick(s, SAT + 15 * MIN, f, both), { waiting: "bridge" });
  await waCfgPatch(s, { via: "cloud" }, SAT + 20 * MIN);
  // the bridge run is closed with a record, and Ann (never sent) is caught up through the Cloud API
  await tick(s, SAT + 30 * MIN, f, both);
  assert.deepEqual(s.items.waRuns.find((r) => r.via === "bridge").skipped.map((x) => [x.name, x.why]), [["Eve", "turned off"], ["Ann", "not sent: the bridge was off"]]);
  assert.deepEqual(calls.map((c) => c.to), ["919848012345"]);
  await tick(s, E, f, both); assert.equal(calls.length, 2); // the Sunday morning reminder goes out on time
  // bridge only, and the bridge stays off: closed after 6 hours, so the next reminder starts
  const b = await setup({ rules: [R("early", ["Sun AM"], { type: "arrive", hours: 3 })] });
  await tick(b, SAT, noFetch, BR); const first = b.items.waRun.id;
  assert.deepEqual(await tick(b, SAT + 5 * H, noFetch, BR), { waiting: "bridge" });
  await tick(b, SAT + 6 * H, noFetch, BR);
  assert.deepEqual(b.items.waRuns.find((r) => r.id === first).skipped.map((x) => x.why), ["turned off", "not sent: the bridge was off"]);
  await tick(b, E, noFetch, BR); assert.notEqual(b.items.waRun.id, first); assert.equal(b.items.waRun.moment, "2026-12-06T06:30");
  // send now is not blocked by a bridge run once the admin has switched to the Cloud API
  const n = await setup({ saved: { on: true, via: "bridge" } }); await tick(n, SAT, noFetch, both);
  await waCfgPatch(n, { via: "cloud" }, SAT + MIN);
  const r = await api(n, "POST", "/api/wa/run", { moment: SK }, SAT + 2 * MIN, okFetch([]), both); assert.equal(r.j.sent, 1);
});

test("an old Saturday key covers only the services the old Saturday run had: a service added to rule sat later still goes out", async () => {
  const st = roster(); st.cfg.services["Sun Youth"] = { name: "Youth", call: "4:00 PM", time: "4:30 PM" };
  st.services.push({ id: "y", date: "2026-12-06", svc: "Sun Youth", published: true }); st.slots.push(slot("y1", "y", "Ann", "Youth", "Leader"));
  const s = mem(st); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  await waLoadCfg(s, { now: T0 }); assert.deepEqual(s.items.waCfg.legacy, { wed: ["Wed PM"], sat: ["Sun AM", "Sun PM"] });
  const sat = cfgNow(s).rules.find((r) => r.id === "sat");
  await waRulePut(s, { rule: { ...sat, svcs: ["Sun AM", "Sun PM", "Sun Youth"] } }, { now: SAT - H }); await waCfgPatch(s, { cap: 100 }, SAT - H);
  assert.deepEqual(s.items.waCfg.legacy.sat, ["Sun AM", "Sun PM"]); // kept through rule and settings saves
  const log = { "sat:2026-12-06:Ann": { day: "2026-12-03", name: "Ann", status: "sent", run: "sat:2026-12-03:1" } }; // the old code's send-now on Thursday
  const d = dueAt(st, cfgNow(s), SK, log);
  assert.deepEqual(d.items.map((i) => [i.name, i.serves, i.covers]), [["Ann", ["Youth: Leader, Youth | Please arrive 4:00 PM, starts 4:30 PM"], [["sat", "2026-12-06", "Sun Youth"]]]]);
});

test("an admin's early send-now that failed for someone: the scheduled send tries them again", async () => {
  const s = await setup(); let n = 0;
  const fetchFn = async () => (++n === 1 ? new Response(JSON.stringify({ error: { code: 132001, message: "Template name does not exist" } }), { status: 404 }) : new Response(JSON.stringify({ messages: [{ id: "wamid.ok" + n }] }), { status: 200 }));
  const r = await api(s, "POST", "/api/wa/run", { moment: SK }, SAT - 270 * MIN, fetchFn); assert.equal(r.j.failed, 1);
  assert.equal(s.items.waFired[SK].early, true);
  await tick(s, SAT, fetchFn); assert.equal(n, 2); assert.equal(s.items.waLog[SK + ":Ann"].status, "sent"); assert.equal(s.items.waRuns[0].by, "schedule");
  await tick(s, SAT + 15 * MIN, fetchFn); assert.equal(n, 2);
  // a send-now after the time is not early: later ticks are catch-ups that leave a failure alone
  const s2 = await setup(); let m = 0; const fail = async () => { m++; return new Response(JSON.stringify({ error: { code: 132001, message: "x" } }), { status: 404 }); };
  await api(s2, "POST", "/api/wa/run", { moment: SK }, SAT + MIN, fail); assert.equal(s2.items.waFired[SK].early, undefined);
  await tick(s2, SAT + 15 * MIN, fail); assert.equal(m, 1);
});

test("rollback and forward again mid-send: a person the old code sent at this moment (no covers) is not sent again", async () => {
  const s = await setup(), calls = [];
  await s.putItem("waFired", { [SK]: { run: "m:" + SK + ":1", at: SAT } });
  await s.putItem("waLog", { [SK + ":Ann"]: { day: "2026-12-05", name: "Ann", to: "919848012345", run: "m:" + SK + ":1", at: SAT + MIN, status: "sent", id: "wamid.old", tries: 1 } });
  await tick(s, SAT + 15 * MIN, okFetch(calls)); assert.equal(calls.length, 0);
  const d = dueAt(roster(), cfgNow(s), SK, s.items.waLog); assert.deepEqual([d.items.length, d.skipped.find((x) => x.name === "Ann").why], [0, "sent already"]);
});

test("the Durable Object: a run that finishes in one batch sets the alarm, so the next moment due starts a minute later", async () => {
  const items = new Map(), copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))); let alarm = null;
  items.set("state", JSON.stringify(roster())); items.set("rev", 1); items.set("contacts", CONTACTS);
  const cfg = waCfgOf({ on: true }, roster(), T0); items.set("waCfg", cfg);
  const storage = { get: async (k) => (Array.isArray(k) ? new Map(k.filter((x) => items.has(x)).map((x) => [x, copy(items.get(x))])) : copy(items.get(k))),
    put: async (k, v) => { if (typeof k === "object") for (const [a, b] of Object.entries(k)) items.set(a, copy(b)); else items.set(k, copy(v)); },
    list: async ({ prefix }) => new Map([...items.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => [k, copy(items.get(k))])),
    delete: async (keys) => { for (const k of [].concat(keys)) items.delete(k); },
    setAlarm: async (t) => { alarm = t; }, deleteAlarm: async () => { alarm = null; } };
  const ro = Object.create(worker.RosterStore.prototype); ro.ctx = { storage }; ro.env = ENV;
  const real = globalThis.fetch, calls = []; globalThis.fetch = okFetch(calls);
  try { await ro.waTick(SAT); } finally { globalThis.fetch = real; }
  assert.equal(items.get("waRun").pending.length, 0); assert.ok(alarm, "alarm set after the run finished");
});

test("Past sends and the message sheet agree: a bridge message not reported yet is waiting, a lost answer is Not sure", async () => {
  const s = await setup();
  await api(s, "POST", "/api/wa/test", { to: "98480 99999" }, SAT - H, noFetch, BR);
  const key = "test:" + (SAT - H), q = await api(s, "GET", "/api/wa/msg?key=" + encodeURIComponent(key), undefined, SAT - H, noFetch, BR);
  assert.equal(q.j.status, "waiting");
  assert.equal((await api(s, "GET", "/api/wa/past?id=" + encodeURIComponent(key), undefined, SAT - H, noFetch, BR)).j.messages[0].status, "waiting");
  // a reminder handed to the bridge and not reported yet
  const b = await setup(); await tick(b, SAT, noFetch, BR); await waClaim(b, { now: SAT + MIN });
  const p = await api(b, "GET", "/api/wa/past?id=" + encodeURIComponent(b.items.waRun.id), undefined, SAT + MIN, noFetch, BR);
  assert.deepEqual(p.j.messages.map((m) => [m.name, m.status]), [["Ann", "waiting"]]);
  // a network error past the log's 21 days: still Not sure in the sheet
  const c = await setup(); await c.putItem("waMsg:" + SK + ":Ann", { via: "cloud", name: "Ann", ok: false, code: "network", error: "fetch failed", t: {}, attempts: [{ at: SAT, ok: false, code: "network" }] });
  assert.equal((await api(c, "GET", "/api/wa/msg?key=" + encodeURIComponent(SK + ":Ann"), undefined, SAT)).j.status, "unknown");
});

test("after a send-now the moment stays in Coming up and says how many have it already", async () => {
  const s = await setup();
  await api(s, "POST", "/api/wa/run", { moment: SK }, SAT - 270 * MIN, okFetch([]));
  const u = (await api(s, "GET", "/api/wa", undefined, SAT - 260 * MIN)).j.upcoming.find((x) => x.moment === SK);
  assert.deepEqual([u.people, u.sentAlready, u.notGetting], [0, 1, 1]);
});

/* ---------- the Baileys bridge ---------- */

test("which way reminders go: the bridge for testing, the Cloud API once it is set up, or the admin's choice", () => {
  assert.equal(waVia(BR, waCfgOf({})), "bridge");
  assert.equal(waVia(ENV, waCfgOf({})), "cloud");
  assert.equal(waVia({ ...ENV, ...BR }, waCfgOf({})), "cloud");
  assert.equal(waVia({ ...ENV, ...BR }, waCfgOf({ via: "bridge" })), "bridge");
  assert.equal(waVia({}, waCfgOf({ via: "bridge" })), "");
});

test("the bridge's message is plain text with each serve on its own line", () => {
  const it = dueAt(roster(), waCfgOf({}, roster(), T0), SK).items[0];
  assert.equal(waText(it, SAT), "Hi Ann, this is HCC Roster with a reminder.\nYou're serving tomorrow (Sunday 6 Dec):\n• Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM\n• Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM\n\nSee more details or ask for cover: https://roster.test");
});

test("bridge run: the run waits for the bridge, which collects each reminder once, and reports how it went", async () => {
  const s = await setup();
  const run = await waStart(s, BR, { group: groupAt(roster(), cfgNow(s), WK), now: WED }); assert.equal(run.via, "bridge"); assert.equal(run.pending.length, 2);
  const a = await waClaim(s, { max: 1, now: WED }); assert.deepEqual(a.map((x) => [x.key, x.to]), [[WK + ":Ann", "919848012345"]]); assert.match(a[0].text, /^Hi Ann, this is HCC Roster/);
  assert.deepEqual([s.items["waMsg:" + WK + ":Ann"].via, s.items["waMsg:" + WK + ":Ann"].text], ["bridge", a[0].text]);
  const b = await waClaim(s, { max: 5, now: WED + 1000 }); assert.deepEqual(b.map((x) => x.key), [WK + ":Bo"]); // Ann is out with the first caller
  assert.deepEqual(await waClaim(s, { max: 5, now: WED + 2000 }), []);
  await waDone(s, { key: WK + ":Ann", ok: true, id: "3EB0X" }, WED + 3000);
  assert.deepEqual([s.items.waLog[WK + ":Ann"].status, s.items.waLog[WK + ":Ann"].id, s.items.waLog[WK + ":Ann"].covers], ["sent", "3EB0X", [["wed", "2026-12-02", "Wed PM"]]]);
  assert.deepEqual([s.items["waMsg:" + WK + ":Ann"].ok, s.items["waMsg:" + WK + ":Ann"].t.sent], [true, WED + 3000]);
  assert.equal(s.items.waLog["wed:2026-12-02:Ann"].alias, WK + ":Ann");
  // Bo's caller went quiet: after 10 minutes Bo is handed out again, and nobody else
  assert.deepEqual((await waClaim(s, { max: 5, now: WED + 11 * 60e3 })).map((x) => x.key), [WK + ":Bo"]);
  await waDone(s, { key: WK + ":Bo", ok: false, error: "not on WhatsApp" }, WED + 12 * 60e3);
  assert.deepEqual([s.items.waLog[WK + ":Bo"].status, s.items.waLog[WK + ":Bo"].error], ["failed", "not on WhatsApp"]);
  assert.equal(s.items.waRun.pending.length, 0); assert.deepEqual([s.items.waRuns[0].sent, s.items.waRuns[0].failed, s.items.waRuns[0].via], [1, 1, "bridge"]);
  assert.deepEqual(await waDone(s, { key: WK + ":Bo", ok: true }), { ok: true, stale: true }); // a late report changes nothing
});

test("bridge: a reminder whose service has passed is dropped, not sent late", async () => {
  const s = await setup();
  await waStart(s, BR, { group: groupAt(roster(), cfgNow(s), WK), now: WED });
  assert.deepEqual(await waClaim(s, { now: WED + 864e5 }), []);
  assert.deepEqual(s.items.waRun.skipped.map((x) => x.why), ["too late: the bridge was off", "too late: the bridge was off"]);
});

test("bridge: a test goes out first, and the token guards every bridge call", async () => {
  const s = mem(roster()); await waQueueTest(s, "919848012345", "hello", WED);
  const c = await waClaim(s, { now: WED }); assert.deepEqual(c.map((x) => [x.to, x.text]), [["919848012345", "hello"]]);
  await waDone(s, { key: c[0].key, ok: true, id: "T1" }, WED); assert.deepEqual(s.items.waTests, []); assert.equal(s.items.waLog[c[0].key].name, "Test");
  await waSeen(s, { connected: true, me: "919000000000:5@s.whatsapp.net" }, WED); assert.equal(s.items.waBridge.connected, true);
  const rq = (h) => new Request("https://x/api/wa/bridge/claim", { method: "POST", headers: h });
  assert.equal(bridgeAuth(rq({ authorization: "Bearer bt" }), BR), true);
  assert.equal(bridgeAuth(rq({ authorization: "Bearer no" }), BR), false);
  assert.equal(bridgeAuth(rq({}), BR), false);
  assert.equal(bridgeAuth(rq({ authorization: "Bearer " }), {}), false);
});

test("bridge: a test send through the admin screen is queued and kept like a send", async () => {
  const s = await setup();
  const r = await api(s, "POST", "/api/wa/test", { to: "98480 99999" }, SAT - H, noFetch, BR);
  assert.deepEqual(r.j, { ok: true, queued: true });
  const c = await waClaim(s, { now: SAT - H }); assert.equal(c[0].text, s.items["waMsg:" + c[0].key].text); assert.match(c[0].text, /^Hi Test,/);
  await waDone(s, { key: c[0].key, ok: true, id: "T1" }, SAT - H + MIN);
  assert.deepEqual([s.items.waRuns[0].kind, s.items.waRuns[0].sent], ["test", 1]); assert.equal(s.items["waMsg:" + c[0].key].t.sent, SAT - H + MIN);
});

test("bridge: the day is worded when it is sent; a service whose arrive time has passed drops off the message", async () => {
  const s = await setup();
  await waStart(s, BR, { group: groupAt(roster(), cfgNow(s), SK), now: SAT });
  const sun1am = Date.UTC(2026, 11, 5, 18, 35); // Sunday 00:05 in India
  const a = await waClaim(s, { max: 1, now: sun1am }); assert.match(a[0].text, /You're serving today \(Sunday 6 Dec\)/);
  // Ann's lease runs out after her 9:30 AM arrive time: handed out again for the evening only
  const b = await waClaim(s, { now: Date.UTC(2026, 11, 6, 4, 41) }); assert.equal(b.length, 1);
  assert.doesNotMatch(b[0].text, /Sunday Morning/); assert.match(b[0].text, /• Sunday Evening: Guitar/);
  // past the evening's arrive time too: dropped, not sent late
  assert.deepEqual(await waClaim(s, { now: Date.UTC(2026, 11, 6, 12, 41) }), []);
  assert.deepEqual(s.items.waRun.skipped.slice(-1), [{ name: "Ann", why: "too late: the bridge was off" }]);
});

test("bridge: a send reported after the reminder was dropped is still logged", async () => {
  const s = await setup();
  await waStart(s, BR, { group: groupAt(roster(), cfgNow(s), WK), now: WED });
  const cut = Date.UTC(2026, 11, 2, 13, 30); // Wednesday 19:00 in India, Ann's arrive time
  const a = await waClaim(s, { max: 1, now: cut - 60e3 });
  await waClaim(s, { now: cut + 11 * 60e3 }); // lease over, past the arrive time: dropped
  assert.deepEqual(await waDone(s, { key: a[0].key, ok: true, id: "X1" }, cut + 12 * 60e3), { ok: true, late: true });
  assert.deepEqual([s.items.waLog[a[0].key].status, s.items.waLog[a[0].key].id], ["sent", "X1"]);
});

test("an unfinished run is closed with a record before the next; a run with nobody shows in Past sends", async () => {
  const s = await setup(), g = groupAt(roster(), cfgNow(s), SK);
  await waStart(s, BR, { group: g, now: SAT });
  await waStart(s, BR, { group: g, now: SAT + 7 * H }); // the bridge never came
  const first = s.items.waRuns.find((r) => r.id === "m:" + SK + ":" + SAT);
  assert.deepEqual(first.skipped.map((x) => [x.name, x.why]), [["Eve", "turned off"], ["Ann", "not sent: the bridge was off"]]);
  const s2 = mem({ services: [], slots: [] }); await s2.putItem("waCfg", waCfgOf({ on: true }, {}, T0));
  await waStart(s2, BR, { group: { key: WK, at: WED, pairs: [], rules: ["wed"] }, now: WED }); assert.equal(s2.items.waRuns.length, 1); assert.ok(s2.items.waRun.done);
});

test("queuing tests never pushes out one the bridge is sending", async () => {
  const s = mem(roster()); await waQueueTest(s, "919848012345", "first", WED);
  const c = await waClaim(s, { max: 1, now: WED });
  for (let i = 1; i <= 12; i++) await waQueueTest(s, "919848012345", "t" + i, WED + i);
  assert.ok(s.items.waTests.some((x) => x.key === c[0].key)); assert.equal(s.items.waTests.length, 10);
});

test("links in reminders use the short church address (a redirect that keeps no paths); workers.dev gets the schedule page", () => {
  assert.equal(appLink("https://roster.hyderabadchristiancenter.com"), "https://roster.hyderabadchristiancenter.com");
  assert.equal(appLink("https://hcc-roster.flat-glade-359b.workers.dev"), "https://hcc-roster.flat-glade-359b.workers.dev/vol/sched");
  assert.equal(appLink(""), "https://roster.hyderabadchristiancenter.com");
});

/* ---------- pruning ---------- */

test("pruning: log after 21 days, message records after 60, fired moments after 14, Past sends capped at 50 (+5 tests)", async () => {
  const s = await setup(), old = (d) => istDate(SAT - d * 864e5);
  await s.putItem("waLog", { a: { day: old(22), name: "X", status: "sent" }, b: { day: old(20), name: "Y", status: "sent" } });
  await s.putItems({ ["waMsg:" + old(61) + "T08:00:X"]: {}, ["waMsg:" + old(59) + "T08:00:Y"]: {}, ["waMsg:test:" + (SAT - 61 * 864e5)]: {}, ["waMsg:test:" + (SAT - 864e5)]: {}, ["waMsg:sat:" + old(61) + ":Z"]: {} });
  await s.putItem("waFired", { [old(15) + "T08:00"]: { run: "x", at: 1 }, [old(13) + "T08:00"]: { run: "y", at: 2 } });
  await s.putItem("waRuns", [...Array.from({ length: 60 }, (_, i) => ({ id: "r" + i, kind: "rule" })), ...Array.from({ length: 7 }, (_, i) => ({ id: "t" + i, kind: "test" }))]);
  await tick(s, SAT, okFetch([]));
  assert.deepEqual(Object.keys(s.items.waLog).filter((k) => k.length === 1), ["b"]);
  assert.deepEqual(Object.keys(s.items).filter((k) => k.startsWith("waMsg:") && !k.startsWith("waMsg:" + SK)).sort(), ["waMsg:" + old(59) + "T08:00:Y", "waMsg:test:" + (SAT - 864e5)]);
  assert.deepEqual(Object.keys(s.items.waFired).sort(), [old(13) + "T08:00", SK]);
  assert.equal(s.items.waRuns.filter((r) => r.kind !== "test").length, 50); assert.equal(s.items.waRuns.filter((r) => r.kind === "test").length, 5);
});

/* ---------- the Worker ---------- */

const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/(sevenshifts|hub|hubpeople|auth|rename|remove|cards|interests|suggest|gsheet|addsvc|phonefill|merge|extend|wanotice|gapalert|wa|backup|alerts)\.js"/g, (m, n) => JSON.stringify(new URL("../src/" + n + ".js", import.meta.url).href));
const worker = await import("data:text/javascript," + encodeURIComponent(src));

test("the Worker loads; every cron string (old or new) is a heartbeat; WhatsApp admin routes are for admins only", async () => {
  const ticks = [], waits = [], stub = { waTick: async (n) => { ticks.push(n); return { started: [] }; } };
  const env = { ...ENV, HUB_PROJECT_ID: "p", SESSION_SECRET: "s", ROSTER: { idFromName: () => "hcc", get: () => stub } };
  for (const cron of ["*/15 * * * *", "30 2 * * 3", "0 14 * * 6"]) await worker.default.scheduled({ cron }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits); assert.equal(ticks.length, 3);
  const s = mem(roster()), env2 = { ...env, ROSTER: { idFromName: () => "hcc", get: () => s } };
  for (const [m, p] of [["POST", "/api/wa/rule"], ["GET", "/api/wa"], ["GET", "/api/wa/past?id=x"], ["POST", "/api/wa/retry"]]) {
    assert.equal((await worker.default.fetch(new Request("https://x" + p, { method: m, body: m === "POST" ? "{}" : undefined }), env2)).status, 403);
  }
  assert.equal(typeof worker.RosterStore.prototype.waTick, "function");
  for (const k of ["putItems", "getItems", "listKeys", "deleteKeys", "waRulePut", "waRunMoment", "waRetry", "waTest", "waCfgGet"]) assert.equal(typeof worker.RosterStore.prototype[k], "function", k);
});

/* ---------- the admin screens (public/index.html, the v2 layer), run with stand-ins for the app's helpers ---------- */

import vm from "node:vm";
function uiLayer() {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* ---------- WhatsApp reminders v2 (Dec 1)"), b = html.indexOf("Promise.all([load(), loadMe()])", a);
  const toasts = [], posts = [], loads = [], DOW3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const esc = (t) => String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const ctx = { ADMIN_ONLY: {}, screenOk: () => true, WA_WHY: {}, WA_RUNS: {}, SCREENS: { "admin:more": () => ({}), notifSettings: () => ({}) }, SHEETS: {}, A: { sheet: () => {} },
    document: { createElement: () => ({}), head: { appendChild() {} }, addEventListener() {}, getElementById: () => null, activeElement: null, body: { appendChild() {} } },
    esc, header: (t) => "<header>" + esc(t) + "</header>", row: () => "", toast: (t) => toasts.push(t), render: Object.assign(() => {}, { same: false }), S: { stack: [], sheet: null }, app: { contains: () => false },
    dShort: (iso) => { const d = new Date(iso + "T00:00:00Z"); return DOW3[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON3[d.getUTCMonth()]; },
    fmtMins: (m) => ((Math.floor(m / 60) % 12) || 12) + ":" + String(m % 60).padStart(2, "0") + " " + (m < 720 ? "AM" : "PM"), waWhen: (ms) => "at " + ms,
    everyone: () => [], SVC: {}, POOL: {}, TODAY: "2026-12-01", isoAdd: addDays, minsOf: () => 0, loadWa: (x) => loads.push(x), WAD: null, waBusy: false,
    postJ: (u, b) => new Promise((res) => posts.push({ u, b, res })), setTimeout, clearTimeout, console };
  vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return { ctx, toasts, posts, loads };
}
const tick0 = () => new Promise((r) => setTimeout(r, 0));

test("message sheet: a long failure reason sits under its label; the status is the server's; a bridge message has no button", () => {
  const { ctx } = uiLayer(), why = "Recipient phone number not in allowed list";
  ctx.WAM["k1"] = { entry: { name: "Paul", to: "919000000009", status: "failed", error: why, code: 131030 }, status: "failed",
    msg: { via: "cloud", tpl: "serve_reminder", text: "Hi Paul", button: { label: "See More Details", url: "https://x" }, params: ["Paul"], ok: false, t: {},
      attempts: [{ at: 1, ok: false, code: 131030, error: why }, { at: 2, ok: false, code: "network", error: "fetch failed" }] } };
  const out = ctx.SHEETS.waMsg({ id: "k1" });
  assert.match(out, /<div class="t">Failed<\/div><div class="s">Recipient phone number not in allowed list \(131030\)<\/div>/);
  assert.doesNotMatch(out, /wa-r">Recipient|wa-r">Failed/);
  assert.match(out, /Not sure: WhatsApp didn't answer/); assert.doesNotMatch(out, /fetch failed/);
  assert.doesNotMatch(out, /<div class="t">Sent<\/div>/); // a failed message has no Sent time
  ctx.WAM["k2"] = { entry: null, status: "waiting", msg: { via: "bridge", text: "Hi Ann\nSee more details: https://x", button: null, ok: false, t: {}, attempts: [] } };
  const w = ctx.SHEETS.waMsg({ id: "k2" });
  assert.match(w, /chip c-mut">Waiting/); assert.doesNotMatch(w, /Failed/); assert.doesNotMatch(w, /wa-btn/);
});

test("Past send: counts come from the send's summary, and a send whose details were deleted says so", () => {
  const { ctx } = uiLayer();
  ctx.WAP["r1"] = { run: { id: "r1", kind: "rule", moment: "2026-10-03T19:30", ruleNames: ["Sunday services"], by: "schedule", via: "cloud", sent: 32, failed: 1, unknown: 0, at: 1 }, messages: [], skipped: [], legacy: false, canRetry: 0 };
  const b = ctx.SCREENS.waPast({ id: "r1" }).body;
  assert.match(b, /32 sent/); assert.match(b, /1 failed/); assert.match(b, /Details are kept for 60 days/); assert.doesNotMatch(b, /Nobody was sent this/);
  ctx.WAP["r2"] = { run: { id: "r2", kind: "rule", moment: "2026-12-05T19:30", ruleNames: ["x"], by: "schedule", via: "cloud", sent: 0, failed: 0, unknown: 1, at: 1 },
    messages: [{ key: "k", name: "Ann", to: "919848012345", status: "unknown", code: "network", error: "The operation was aborted due to timeout", serves: [] }], skipped: [], legacy: false, canRetry: 0 };
  const c = ctx.SCREENS.waPast({ id: "r2" }).body; assert.match(c, /WhatsApp didn't answer/); assert.doesNotMatch(c, /aborted/);
});

test("Past sends: a send by hand shows when it went and which moment it was for; Coming up says who has it already", () => {
  const { ctx } = uiLayer(), at = Date.UTC(2026, 11, 1, 9, 40); // Tue 1 Dec 3:10 PM in India
  const r = { id: "m:1", kind: "rule", moment: "2026-12-05T19:30", by: "admin", at, ruleNames: ["Sunday services"], sent: 1 };
  assert.equal(ctx.waRunWhen(r), "Tue 1 Dec · 3:10 PM"); assert.equal(ctx.waRunFor(r), "For Sat 5 Dec · 7:30 PM");
  assert.equal(ctx.waRunWhen({ ...r, by: "schedule" }), "Sat 5 Dec · 7:30 PM"); assert.equal(ctx.waRunFor({ ...r, by: "schedule" }), "");
  assert.match(ctx.waRunRow(r), /For Sat 5 Dec · 7:30 PM/);
  assert.equal(ctx.waCount({ people: 0, sentAlready: 1 }), "Sent already to 1 person"); assert.equal(ctx.waCount({ people: 3, sentAlready: 2 }), "3 people · 2 sent already");
});

test("Coming up detail opened from its address while the list failed to load: a Try again, not a crash", () => {
  const { ctx } = uiLayer(); ctx.WAD = { error: true }; ctx.WAN["2026-12-05T19:30"] = { next: { moment: "2026-12-05T19:30" }, items: [], skipped: [] };
  assert.match(ctx.SCREENS.waNext({ id: "2026-12-05T19:30" }).body, /Couldn't load this/);
});

test("editor preview: an answer for a draft that has since lost its services is ignored", async () => {
  const { ctx, posts } = uiLayer(); ctx.WAD = { cfg: { rules: [] } };
  const st = ctx.WAR["new"] = { d: { name: "", on: true, svcs: ["Sun AM"], teams: [], when: { type: "day", before: 1, at: "19:30" } }, pv: null, busy: false, err: "" };
  ctx.waPrev("new"); assert.equal(posts.length, 1);
  st.d.svcs = []; ctx.waPrev("new");
  posts[0].res({ s: 200, j: { next: { moment: "2026-12-05T19:30" }, items: [], skipped: [], warnings: ["Before 7 AM or after 9:30 PM. People may be asleep."], mergedWith: [] } }); await tick0();
  assert.equal(st.pv, null);
});

test("send now and send again say how many are not sure; a failed test send refreshes the list", async () => {
  const { ctx, toasts, posts, loads } = uiLayer(); ctx.WAD = { cfg: { rules: [] } };
  ctx.A.waRun({ id: "2026-12-05T19:30" }); posts[0].res({ s: 200, j: { ok: true, via: "cloud", total: 1, sent: 0, failed: 0, unknown: 1, left: 0 } }); await tick0();
  assert.equal(toasts.pop(), "Sending: 0 sent, 1 not sure.");
  ctx.A.waRetryGo({ id: "m:1" }); posts[1].res({ s: 200, j: { ok: true, sent: 0, failed: 0, unknown: 1, left: 0 } }); await tick0();
  assert.equal(toasts.pop(), "Sending again: 0 sent, 1 not sure.");
  ctx.document.getElementById = () => ({ value: "98480 12345" }); const n = loads.length;
  ctx.A.waTest(); posts[2].res({ s: 502, j: { ok: false, code: 131030, error: "not allowed" } }); await tick0();
  assert.equal(loads.length, n + 1);
});
