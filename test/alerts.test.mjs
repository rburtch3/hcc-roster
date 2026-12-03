import { test } from "node:test";
import assert from "node:assert/strict";
import { alertNote, alertOk, alertCheck, alertTest, alertDeliver, alertWatch, alertGate, alertParam, alertText, alertBody, alertPeople, waProblems, kindOf,
  alertTplCreate, alertTplRead, alertTplBody, handleAlerts, ALERT_TPL_TEXT, LIMITS } from "../src/alerts.js";
import * as auth from "../src/auth.js";
import { resetHubKeys } from "../src/hub.js";

// Same contract as RosterStore: values are copied in and out, like real storage. writes counts every write.
function mem(init = {}) {
  const items = {}, copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), w = { n: 0, keys: [] };
  for (const k of Object.keys(init)) items[k] = copy(init[k]);
  return {
    get: async () => ({ rev: 1, data: null }),
    getItem: async (k) => (k in items ? copy(items[k]) : null),
    putItem: async (k, v) => { w.n++; w.keys.push(k); items[k] = copy(v); },
    getItems: async (keys) => Object.fromEntries(keys.filter((k) => k in items).map((k) => [k, copy(items[k])])),
    items, w,
  };
}
const ENV = { WA_TOKEN: "tok", WA_PHONE_ID: "555" };
// test numbers only: 90000 0000x
const ADMINS = ["info@hyderabadchristiancenter.com", "9000000002", "nobody@x.com"];
const CONTACTS = { Office: { email: "info@hyderabadchristiancenter.com", phone: "9000000001" }, Ravi: { phone: "+91 90000 00002" } };
const T = Date.UTC(2026, 11, 3, 6, 0), MIN = 60e3, H = 3600e3;
function sends(calls) { return async (u, o) => { calls.push({ u, body: JSON.parse(o.body) }); return new Response(JSON.stringify({ messages: [{ id: "wamid." + calls.length }] }), { status: 200 }); }; }
const noFetch = async () => { throw new Error("must not call Meta"); };
const setup = (more = {}) => mem({ admins: ADMINS, contacts: CONTACTS, alertCfg: { on: true, to: ["info@hyderabadchristiancenter.com"] }, alertTpl: { status: "APPROVED" }, ...more });
const params = (calls) => calls.map((c) => c.body.template.components[0].parameters[0].text);

/* ---------- each detector ---------- */

test("heartbeat: not run for over 45 minutes opens once; fresh again sends fixed", async () => {
  const s = setup({ waTickAt: T - 30 * MIN }), calls = [];
  let r = await alertCheck(s, ENV, { now: T, fetchFn: sends(calls) }); assert.deepEqual(r.open, []); assert.equal(calls.length, 0);
  r = await alertCheck(s, ENV, { now: T + 20 * MIN, fetchFn: sends(calls) }); // 50 minutes
  assert.deepEqual(r.open, ["heartbeat"]); assert.equal(calls.length, 1);
  assert.equal(params(calls)[0], "the reminder clock has not run for 50 minutes");
  assert.equal(calls[0].body.template.name, "roster_alert"); assert.equal(calls[0].body.to, "919000000001");
  await s.putItem("waTickAt", T + 60 * MIN);
  r = await alertCheck(s, ENV, { now: T + 61 * MIN, fetchFn: sends(calls) });
  assert.deepEqual(r.open, []); assert.equal(params(calls)[1], "fixed: the reminder clock is running again");
  assert.deepEqual(s.items.alerts.map((a) => [a.kind, a.fixed, a.status]), [["heartbeat", true, "sent"], ["heartbeat", false, "sent"]]);
});

test("WhatsApp: a send with failures opens; the key broken (190) opens its own alert; a good send fixes both", async () => {
  const s = setup(), calls = [], run = { id: "m:1", kind: "rule", by: "schedule", done: T - H, sent: 38, failed: 2, unknown: 0 };
  await s.putItem("waRuns", [run]);
  await s.putItem("waLog", { a: { run: "m:1", name: "Ann", status: "failed", code: 131026, error: "Message undeliverable", at: T - H }, b: { run: "m:1", name: "Bo", status: "sent", at: T - H - MIN } });
  let r = await alertCheck(s, ENV, { now: T, full: true, fetchFn: sends(calls) });
  assert.deepEqual(r.open, ["whatsapp"]); assert.equal(params(calls)[0], "2 of 40 WhatsApp reminders failed (Message undeliverable)");
  // the light check (from requests) leaves the WhatsApp side alone
  assert.equal((await alertCheck(s, ENV, { now: T + MIN, fetchFn: noFetch })).open.length, 1);
  await s.putItem("waLog", { ...s.items.waLog, t: { run: "test:1", name: "Test", status: "failed", code: 190, error: "Error validating access token: Session has expired", at: T + 2 * MIN } });
  r = await alertCheck(s, ENV, { now: T + 3 * MIN, full: true, fetchFn: sends(calls) });
  assert.deepEqual(r.open.sort(), ["wakey", "whatsapp"]); assert.match(params(calls)[1], /^the WhatsApp key or account has a problem \(Meta 190: Error validating access token/);
  await s.putItem("waRuns", [{ ...run, id: "m:2", done: T + 10 * MIN, sent: 40, failed: 0 }, run]);
  await s.putItem("waLog", { ...s.items.waLog, c: { run: "m:2", name: "Cy", status: "delivered", at: T + 10 * MIN } });
  r = await alertCheck(s, ENV, { now: T + 11 * MIN, full: true, fetchFn: sends(calls) });
  assert.deepEqual(r.open, []); assert.deepEqual(params(calls).slice(2).sort(), ["fixed: WhatsApp reminders are sending again", "fixed: the WhatsApp key works again"]);
  assert.deepEqual(waProblems([], {}, T).whatsapp, { broken: false, quiet: true });
});

test("saving: more than 3 failures in 15 minutes opens; 3, or 4 spread out, do not", async () => {
  const s = setup(), calls = [], f = sends(calls);
  for (let i = 0; i < 3; i++) await alertNote(s, ENV, "save", "PUT /api/state: HTTP 500", { now: T + i * MIN, fetchFn: f });
  assert.equal(calls.length, 0);
  const r = await alertNote(s, ENV, "save", "PUT /api/state: HTTP 500", { now: T + 4 * MIN, fetchFn: f });
  assert.deepEqual(r.open, ["save"]); assert.equal(params(calls)[0], "saving failed 4 times in 15 minutes");
  const t = setup(), c2 = [];
  for (let i = 0; i < 4; i++) await alertNote(t, ENV, "save", "x", { now: T + i * 6 * MIN, fetchFn: sends(c2) });
  assert.equal(c2.length, 0); assert.equal(t.items.alertState.kinds.save.open, undefined);
});

test("sign-in: more than 3 failures in 15 minutes opens; a sign-in that works plus 15 quiet minutes sends fixed", async () => {
  const s = setup(), calls = [], f = sends(calls);
  for (let i = 0; i < LIMITS.signin + 1; i++) await alertNote(s, ENV, "signin", "/auth/signin: HTTP 503", { now: T + i * MIN, fetchFn: f });
  assert.equal(params(calls)[0], "sign-in failed 4 times in 15 minutes");
  // quiet, but no sign-in has worked yet: still open
  assert.deepEqual((await alertCheck(s, ENV, { now: T + 30 * MIN, fetchFn: f })).open, ["signin"]);
  await alertOk(s, ENV, "signin", { now: T + 31 * MIN, fetchFn: f });
  assert.equal(params(calls)[1], "fixed: sign-in works again");
  assert.equal(calls.length, 2);
});

test("errors: more than 5 in 15 minutes opens; 15 quiet minutes closes it with fixed", async () => {
  const s = setup(), calls = [], f = sends(calls);
  for (let i = 0; i < 5; i++) await alertNote(s, ENV, "crash", "/api/x: boom", { now: T + i * MIN, fetchFn: f });
  assert.equal(calls.length, 0);
  await alertNote(s, ENV, "crash", "/api/x: boom", { now: T + 5 * MIN, fetchFn: f });
  assert.equal(params(calls)[0], "Roster had 6 errors in 15 minutes");
  assert.deepEqual((await alertCheck(s, ENV, { now: T + 10 * MIN, fetchFn: f })).open, ["crash"]);
  assert.deepEqual((await alertCheck(s, ENV, { now: T + 21 * MIN, fetchFn: f })).open, []);
  assert.equal(params(calls)[1], "fixed: the errors have stopped");
});

test("backup: none yet is no alert; failed or over 26 hours old opens; a good one sends fixed", async () => {
  const s = setup(), calls = [], f = sends(calls);
  assert.deepEqual((await alertCheck(s, ENV, { now: T, fetchFn: f })).open, []);
  await s.putItem("backupLast", { at: T - H, ok: false, error: "the backup store (KV binding BACKUPS) isn't set up" });
  assert.deepEqual((await alertCheck(s, ENV, { now: T, fetchFn: f })).open, ["backup"]);
  assert.match(params(calls)[0], /^the nightly backup failed \(the backup store/);
  const t = setup({ backupLast: { at: T - 27 * H, ok: true, error: "" } }), c2 = [];
  await alertCheck(t, ENV, { now: T, fetchFn: sends(c2) }); assert.equal(params(c2)[0], "no nightly backup for 27 hours");
  await s.putItem("backupLast", { at: T + H, ok: true, error: "" });
  await alertCheck(s, ENV, { now: T + H + MIN, fetchFn: f }); assert.equal(params(calls)[1], "fixed: the nightly backup ran");
});

/* ---------- rules ---------- */

test("each kind is sent at most once every 6 hours while it stays broken", async () => {
  const s = setup({ waTickAt: T - 2 * H }), calls = [], f = sends(calls);
  for (let m = 0; m < 6 * 60; m += 15) await alertCheck(s, ENV, { now: T + m * MIN, fetchFn: f });
  assert.equal(calls.length, 1);
  await alertCheck(s, ENV, { now: T + 6 * H, fetchFn: f });
  assert.equal(calls.length, 2); assert.match(params(calls)[1], /still not fixed$/);
  // saving: errors going on after the first message don't send again within 6 hours; after 6 hours, once more
  const t = setup(), c2 = [];
  for (let i = 0; i < 115; i++) await alertNote(t, ENV, "save", "x", { now: T + i * 3 * MIN, fetchFn: sends(c2) });
  assert.equal(c2.length, 1);
  for (let i = 115; i < 130; i++) await alertNote(t, ENV, "save", "x", { now: T + i * 3 * MIN, fetchFn: sends(c2) });
  assert.equal(c2.length, 2);
});

test("the recovery message uses the same template, as fixed: ...", async () => {
  const s = setup({ waTickAt: T - H }), calls = [];
  await alertCheck(s, ENV, { now: T, fetchFn: sends(calls) }); await s.putItem("waTickAt", T);
  await alertCheck(s, ENV, { now: T + MIN, fetchFn: sends(calls) });
  assert.equal(calls[1].body.template.name, "roster_alert"); assert.equal(params(calls)[1], "fixed: the reminder clock is running again");
  assert.equal(alertText(params(calls)[1]), "Roster alert: fixed: the reminder clock is running again. Open Roster to check.");
});

test("no write on the happy path: a good check writes nothing, and a good request calls nothing", async () => {
  const s = setup({ waTickAt: T - 10 * MIN, backupLast: { at: T - H, ok: true } });
  await alertCheck(s, ENV, { now: T, full: true, fetchFn: noFetch });
  assert.equal(s.w.n, 0);
  let rpc = 0; const env = { ROSTER: { idFromName: () => "id", get: () => new Proxy({}, { get: () => () => { rpc++; return Promise.resolve({ open: [] }); } }) } };
  const ok = () => new Response("ok"), waits = [], ctx = { waitUntil: (p) => waits.push(p) };
  for (const [m, p] of [["GET", "/api/state"], ["PUT", "/api/state"], ["POST", "/auth/signin"], ["GET", "/"]]) await alertWatch(new Request("https://x" + p, { method: m }), env, ctx, ok, { now: T, gate: () => false });
  assert.equal(rpc, 0); assert.equal(waits.length, 0);
});

test("the request watch: an uncaught error answers 500 and counts; a failed save counts as saving; the check runs every 5 minutes", async () => {
  const notes = [], env = { ROSTER: { idFromName: () => "id", get: () => ({ alertNote: async (k, d) => { notes.push([k, d]); return { open: [] }; }, alertCheck: async () => { notes.push(["check"]); return { open: [] }; } }) } };
  const ctx = { waitUntil: (p) => p };
  const r = await alertWatch(new Request("https://x/api/state", { method: "PUT" }), env, ctx, () => { throw new Error("boom"); }, { now: T, gate: () => false });
  assert.equal(r.status, 500); await new Promise((ok) => setTimeout(ok, 0));
  assert.deepEqual(notes, [["crash", "/api/state: boom"], ["save", "/api/state: boom"]]);
  await alertWatch(new Request("https://x/auth/signin", { method: "POST" }), env, ctx, () => new Response("{}", { status: 503 }), { now: T, gate: () => false });
  await new Promise((ok) => setTimeout(ok, 0)); assert.deepEqual(notes[2], ["signin", "/auth/signin: HTTP 503"]);
  alertGate(0, true); assert.equal(alertGate(T), true); assert.equal(alertGate(T + 4 * MIN), false); assert.equal(alertGate(T + 5 * MIN), true);
  assert.equal(kindOf("GET", "/api/state"), ""); assert.equal(kindOf("GET", "/__/auth/handler"), "signin");
});

test("the template parameter has no new lines, tabs or end full stop, and stays short", () => {
  const p = alertParam("saving failed\n4 times\tin  15 minutes.\r\n");
  assert.equal(p, "saving failed 4 times in 15 minutes"); assert.doesNotMatch(p, /[\r\n\t]| {2,}/);
  assert.ok(alertParam("x".repeat(500)).length <= 200);
  const b = alertBody("919000000001", "line one\nline two", ENV);
  assert.doesNotMatch(b.template.components[0].parameters[0].text, /\n/);
  assert.equal(b.template.components[0].parameters.length, 1); assert.equal(b.template.language.code, "en");
  assert.equal(ALERT_TPL_TEXT, "Roster alert: {{1}}. Open Roster to check."); assert.doesNotMatch(ALERT_TPL_TEXT, /\n/);
  assert.deepEqual(alertTplBody(ENV), { name: "roster_alert", language: "en", category: "UTILITY", components: [{ type: "BODY", text: ALERT_TPL_TEXT, example: { body_text: [["saving failed 4 times in 15 minutes"]] } }] });
});

/* ---------- who gets them, and when they don't go ---------- */

test("recipients: admins with a usable WhatsApp number, by the reminders' rule", () => {
  const p = alertPeople(ADMINS, CONTACTS);
  assert.deepEqual(p.map((x) => [x.id, x.name, x.usable, x.tail]), [["info@hyderabadchristiancenter.com", "Office", true, "0001"], ["9000000002", "Ravi", true, "0002"], ["nobody@x.com", "nobody@x.com", false, ""]]);
});

test("not sent: off, nobody picked, or the template not approved yet; the banner list still has it", async () => {
  for (const [more, why] of [[{ alertCfg: { on: false, to: ["9000000002"] } }, /off/], [{ alertCfg: { on: true, to: ["nobody@x.com"] } }, /Nobody/], [{ alertTpl: { status: "PENDING" } }, /pending, not approved/]]) {
    const s = setup({ waTickAt: T - H, ...more });
    const r = await alertCheck(s, ENV, { now: T, fetchFn: noFetch });
    assert.deepEqual(r.open, ["heartbeat"]); assert.equal(s.items.alerts[0].status, "not sent"); assert.match(s.items.alerts[0].why, why);
  }
  // a test goes even while off and pending, so Meta's own answer shows
  const s = setup({ alertCfg: { on: false, to: ["9000000002"] }, alertTpl: { status: "PENDING" } }), calls = [];
  const e = await alertTest(s, ENV, { now: T, fetchFn: sends(calls) }); assert.equal(e.status, "sent"); assert.equal(calls[0].body.to, "919000000002");
  const bad = async () => new Response(JSON.stringify({ error: { code: 132001, message: "Template name does not exist in the translation" } }), { status: 404 });
  const f = await alertDeliver(s, ENV, { kind: "test", msg: "x" }, { now: T + 1, fetchFn: bad, test: true });
  assert.equal(f.status, "failed"); assert.match(f.why, /132001/);
  assert.equal(s.items.alerts.length, 2);
});

test("alerts list keeps the last 100", async () => {
  const s = setup();
  for (let i = 0; i < 105; i++) await alertTest(s, ENV, { now: T + i, fetchFn: sends([]) });
  assert.equal(s.items.alerts.length, 100); assert.equal(s.items.alerts[0].at, T + 104);
});

/* ---------- the template through Meta ---------- */

function graph(log, { tpl = null, create = { id: "t1", status: "PENDING" } } = {}) {
  return async (u, o = {}) => {
    const path = u.replace(/^https:\/\/graph\.facebook\.com\/v27\.0\//, ""), m = o.method || "GET"; log.push(m + " " + path);
    const ok = (j) => new Response(JSON.stringify(j), { status: 200 });
    if (path.startsWith("debug_token")) return ok({ data: { granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: ["W1", "W2"] }, { scope: "whatsapp_business_management", target_ids: ["W2"] }] } });
    if (path === "W1/phone_numbers?fields=id") return ok({ data: [{ id: "999" }] });
    if (path === "W2/phone_numbers?fields=id") return ok({ data: [{ id: "555" }] });
    if (path === "W2/message_templates" && m === "POST") { if (create.error) return new Response(JSON.stringify({ error: create.error }), { status: 400 }); tpl = { name: "roster_alert", language: "en", status: create.status }; return ok(create); }
    if (path.startsWith("W2/message_templates?name=roster_alert")) return ok({ data: tpl ? [tpl] : [] });
    return new Response(JSON.stringify({ error: { code: 100, message: "no such path " + path } }), { status: 400 });
  };
}
test("template: finds the WhatsApp Business Account from the token, creates roster_alert, reads its status", async () => {
  const s = setup({ alertTpl: null }), log = [];
  let t = await alertTplRead(s, ENV, { now: T, fetchFn: graph(log) }); assert.equal(t.status, "NONE"); assert.equal(t.waba, "W2");
  t = await alertTplCreate(s, ENV, { now: T, fetchFn: graph(log) });
  assert.equal(t.status, "PENDING"); assert.ok(log.includes("POST W2/message_templates"));
  const denied = await alertTplCreate(setup({ alertTpl: null }), ENV, { now: T, fetchFn: graph([], { create: { error: { code: 200, message: "(#200) Permissions error" } } }) });
  assert.match(denied.error, /Meta said: \(#200\) Permissions error \(200\)/);
  const r = await handleAlerts(new Request("https://x/api/alerts?fresh=1"), s, ENV, { now: T, fetchFn: graph([], { tpl: { name: "roster_alert", language: "en", status: "APPROVED" } }) });
  const j = await r.json(); assert.equal(j.template.status, "APPROVED"); assert.equal(j.people.length, 3); assert.equal(j.people[0].number, undefined);
});

test("settings: only admins on the list can be picked", async () => {
  const s = setup(), put = (b) => handleAlerts(new Request("https://x/api/alerts", { method: "PUT", body: JSON.stringify(b) }), s, ENV, { now: T });
  const j = await (await put({ on: false, to: ["9000000002", "stranger@x.com"] })).json();
  assert.deepEqual(j.cfg, { on: false, to: ["9000000002"] });
});

/* ---------- sign-in: Roster's own failure is a 503 the alerts count; a bad token stays 401 ---------- */

test("sign-in answers 503 when Google's keys can't be loaded", async () => {
  resetHubKeys();
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: "k1" })).toString("base64url"), body = Buffer.from("{}").toString("base64url");
  const failing = async () => new Response("down", { status: 500 });
  const store = { getItem: async () => null, putItem: async () => {} };
  const r = await auth.handleSignIn(new Request("https://x/auth/signin", { method: "POST", body: JSON.stringify({ idToken: head + "." + body + ".c2ln" }) }), { HUB_PROJECT_ID: "p", SESSION_SECRET: "s" }, store, failing);
  assert.equal(r.status, 503); assert.equal(kindOf("POST", "/auth/signin"), "signin");
  resetHubKeys();
});
