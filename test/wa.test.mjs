import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { waNumber, waDue, waBody, waCfgOf, waStart, waContinue, handleWaHook, handleWaAdmin, istDate, runDay, WA_CRON, waHookApply, waCfgPatch, waVia, waText, waClaim, waDone, waSeen, waQueueTest, bridgeAuth } from "../src/wa.js";

function mem(state) {
  const items = {};
  return { get: async () => ({ rev: 1, data: JSON.stringify(state) }), getItem: async (k) => items[k] ?? null, putItem: async (k, v) => { items[k] = JSON.parse(JSON.stringify(v)); }, items };
}
const ENV = { WA_TOKEN: "tok", WA_PHONE_ID: "123", WA_APP_SECRET: "sec", WA_VERIFY_TOKEN: "vt", APP_URL: "https://roster.test" };
// Wednesday 2 Dec 2026, 08:00 in India
const WED = Date.UTC(2026, 11, 2, 2, 30), SAT = Date.UTC(2026, 11, 5, 14, 0);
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
const CONTACTS = { Ann: { phone: "098480 12345" }, Bo: { whatsapp: "+91 99887 76655", phone: "9000000000" }, Dee: { phone: "9000000001" }, Eve: { phone: "9000000002" } };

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

test("the timer's two times are Wednesday 08:00 and Saturday 19:30 in India", () => {
  assert.deepEqual(WA_CRON, { "30 2 * * 3": "wed", "0 14 * * 6": "sat" });
  assert.equal(istDate(WED), "2026-12-02");
  assert.equal(istDate(Date.UTC(2026, 11, 5, 18, 31)), "2026-12-06"); // Saturday 18:31 UTC is already Sunday in India
  assert.deepEqual([runDay("wed", "2026-11-30"), runDay("wed", "2026-12-02"), runDay("sat", "2026-12-02"), runDay("sat", "2026-12-06")], ["2026-12-02", "2026-12-02", "2026-12-05", "2026-12-12"]);
});

test("an admin's send-now on a Monday sends the coming Wednesday's", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS);
  const run = await waStart(s, ENV, "wed", { now: WED - 2 * 864e5, force: true, day: runDay("wed", "2026-11-30") });
  assert.deepEqual(run.pending.map((i) => [i.name, i.params[1]]), [["Ann", "on Wednesday 2 Dec"], ["Bo", "on Wednesday 2 Dec"]]);
});

test("Wednesday run: who serves tonight, published only, not declined or open, no number skipped", () => {
  const r = waDue(roster(), CONTACTS, waCfgOf({}), "wed", "2026-12-02", {}, "https://roster.test");
  assert.deepEqual(r.items.map((i) => [i.name, i.to]), [["Ann", "919848012345"], ["Bo", "919988776655"]]);
  assert.deepEqual(r.items[0].params, ["Ann", "today (Wednesday 2 Dec)", "Wednesday Evening: Singer, Worship | Please arrive 7:00 PM, starts 7:30 PM"]);
  assert.equal(r.skipped.length, 0);
});

test("Saturday run: one message per person for Sunday morning and evening; drafts, other services and switched-off people left out", () => {
  const r = waDue(roster(), CONTACTS, waCfgOf({}), "sat", "2026-12-05", {}, "");
  assert.deepEqual(r.items.map((i) => i.name), ["Ann"]);
  assert.equal(r.items[0].params[1], "tomorrow (Sunday 6 Dec)");
  assert.deepEqual(r.items[0].params.slice(2), ["Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM", "Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM"]);
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Eve", "turned off"]]);
  // Saturday Cleanup only when the admin adds it to the Saturday run
  const c = waDue(roster(), CONTACTS, waCfgOf({ sat: ["Sat Cleanup", "Sun AM", "Sun PM"] }), "sat", "2026-12-05", {}, "");
  assert.deepEqual(c.items.map((i) => [i.name, i.params[1]]), [["Ann", "tomorrow (Sunday 6 Dec)"], ["Dee", "today (Saturday 5 Dec)"]]);
});

test("no number, an unusable number and already sent are skipped with a reason", () => {
  const ct = { ...CONTACTS, Ann: {}, Bo: { phone: "12" } };
  let r = waDue(roster(), ct, waCfgOf({}), "wed", "2026-12-02", {}, "");
  assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Ann", "no number"], ["Bo", "number not usable"]]);
  r = waDue(roster(), CONTACTS, waCfgOf({}), "wed", "2026-12-02", { "wed:2026-12-02:Ann": { status: "delivered" }, "wed:2026-12-02:Bo": { status: "failed" } }, "");
  assert.deepEqual([r.items.map((i) => i.name), r.skipped.map((s) => s.why)], [["Bo"], ["sent already"]]);
});

test("the Cloud API request is an approved template with flat text parameters", () => {
  const b = waBody("919848012345", ["Ann", "today", "a\nb\tc   d"], ENV);
  assert.equal(b.type, "template"); assert.equal(b.template.name, "serve_reminder_1"); assert.equal(b.template.language.code, "en");
  assert.equal(waBody("1", ["Ann", "today", "x", "y"], ENV).template.name, "serve_reminder_2");
  assert.equal(waBody("1", ["Ann", "today", "x", "y"], { ...ENV, WA_TEMPLATE_2: "two" }).template.name, "two");
  assert.deepEqual(b.template.components[0].parameters.map((p) => p.text), ["Ann", "today", "a b c d"]);
  assert.equal(waBody("1", [], { ...ENV, WA_TEMPLATE: "x", WA_LANG: "en_US" }).template.language.code, "en_US");
});

test("a run sends each person once, in batches, and never twice", async () => {
  const st = roster(); for (let i = 0; i < 25; i++) st.slots.push(slot("x" + i, "w", "P" + i, "Kids", "Helper"));
  const ct = { ...CONTACTS }; for (let i = 0; i < 25; i++) ct["P" + i] = { phone: "98480" + String(10000 + i) };
  const s = mem(st); await s.putItem("contacts", ct);
  const calls = []; const fetchFn = async (u, o) => { calls.push([u, JSON.parse(o.body)]); return new Response(JSON.stringify({ messages: [{ id: "wamid." + calls.length }] }), { status: 200 }); };
  assert.deepEqual(await waStart(s, ENV, "wed", { now: WED }), { skippedRun: "off" });
  await s.putItem("waCfg", { on: true });
  assert.equal((await waStart(s, {}, "wed", { now: WED })).skippedRun, "not set up: WA_BRIDGE_TOKEN (Baileys bridge) or WA_TOKEN and WA_PHONE_ID (Cloud API)");
  const run = await waStart(s, ENV, "wed", { now: WED }); assert.equal(run.pending.length, 27);
  assert.equal((await waStart(s, ENV, "wed", { now: WED + 1000 })).skippedRun, "a run is still sending");
  assert.deepEqual(await waContinue(s, ENV, { now: WED, fetchFn }), { more: true });
  assert.equal(calls.length, 20);
  assert.match(calls[0][0], /^https:\/\/graph\.facebook\.com\/v27\.0\/123\/messages$/);
  assert.deepEqual(await waContinue(s, ENV, { now: WED, fetchFn }), { more: false });
  assert.equal(calls.length, 27);
  assert.equal(s.items.waRuns[0].sent, 27);
  // a second run the same day sends nobody again
  const again = await waStart(s, ENV, "wed", { now: WED + 3600e3 }); assert.equal(again.pending.length, 0);
  assert.equal(again.skipped.filter((x) => x.why === "sent already").length, 27);
});

test("a failed send is logged with Meta's reason and tried again by the next run", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  let n = 0; const fetchFn = async () => (++n === 1 ? new Response(JSON.stringify({ error: { code: 132001, message: "Template name does not exist in the translation" } }), { status: 404 }) : new Response(JSON.stringify({ messages: [{ id: "wamid.ok" + n }] }), { status: 200 }));
  await waStart(s, ENV, "wed", { now: WED }); await waContinue(s, ENV, { now: WED, fetchFn });
  assert.deepEqual([s.items.waLog["wed:2026-12-02:Ann"].status, s.items.waLog["wed:2026-12-02:Ann"].code], ["failed", 132001]);
  assert.equal(s.items.waRuns[0].failed, 1);
  const r = await waStart(s, ENV, "wed", { now: WED + 60e3 }); assert.deepEqual(r.pending.map((i) => i.name), ["Ann"]);
});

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

test("delivery receipts update the log; messages people send change nothing and get no reply", async () => {
  const s = mem(roster()); await s.putItem("waLog", { "wed:2026-12-02:Ann": { day: "2026-12-02", name: "Ann", status: "sent", id: "wamid.A", at: 1 } });
  const v = (value) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value }] }] });
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "delivered" }] }));
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "sent" }] })); // late "sent" doesn't undo "delivered"
  assert.equal(s.items.waLog["wed:2026-12-02:Ann"].status, "delivered");
  await hook(s, v({ statuses: [{ id: "wamid.A", status: "failed", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "Receiver is incapable" } }] }] }));
  assert.deepEqual([s.items.waLog["wed:2026-12-02:Ann"].status, s.items.waLog["wed:2026-12-02:Ann"].code, s.items.waLog["wed:2026-12-02:Ann"].error], ["failed", 131026, "Receiver is incapable"]);
  const sent = []; const fetchFn = async (u, o) => { sent.push(JSON.parse(o.body)); return new Response('{"messages":[{"id":"r"}]}', { status: 200 }); };
  const r = await hook(s, v({ messages: [{ from: "919848012345", id: "m1", type: "text", text: { body: "STOP" } }] }), undefined, fetchFn);
  assert.equal(r.status, 200); assert.equal(sent.length, 0); assert.equal(s.items.waOptOut, undefined);
});

test("the admin view shows what is missing, the next runs and who is skipped", async () => {
  const s = mem(roster()); await s.putItem("contacts", { ...CONTACTS, Ann: {} });
  const r = await (await handleWaAdmin(new Request("https://x/api/wa"), s, { WA_TOKEN: "t" }, { now: WED - 3 * 864e5 })).json();
  assert.deepEqual(r.missing, ["WA_BRIDGE_TOKEN (Baileys bridge) or WA_TOKEN and WA_PHONE_ID (Cloud API)"]); assert.equal(r.cfg.on, false);
  assert.equal(r.wed.day, "2026-12-02"); assert.deepEqual(r.wed.items.map((i) => i.name), ["Bo"]); assert.deepEqual(r.wed.skipped, [{ name: "Ann", why: "no number" }]);
  assert.equal(r.sat.day, "2026-12-05");
  const put = await handleWaAdmin(new Request("https://x/api/wa", { method: "PUT", body: JSON.stringify({ cfg: { on: true, sat: ["Sun AM"] } }) }), s, ENV);
  assert.deepEqual((await put.json()).cfg, { on: true, wed: ["Wed PM"], sat: ["Sun AM"], cap: 150, via: "" });
});

test("a change not yet published is not reminded; the person is listed as skipped", () => {
  const st = roster(); st.slots.find((x) => x.id === "2").dirty = true;
  const r = waDue(st, CONTACTS, waCfgOf({}), "wed", "2026-12-02", {}, "");
  assert.deepEqual(r.items.map((i) => i.name), ["Ann"]); assert.deepEqual(r.skipped.map((s) => [s.name, s.why]), [["Bo", "not published yet"]]);
});

test("no connection or Meta busy: tried again a minute later, up to three times; a hard failure is not", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  let n = 0; const fetchFn = async (u, o) => { n++; const to = JSON.parse(o.body).to; if (to === "919848012345") throw new Error("down"); return new Response(JSON.stringify({ error: { code: 131026, message: "x", error_data: { details: "Receiver is incapable of receiving this message" } } }), { status: 400 }); };
  await waStart(s, ENV, "wed", { now: WED });
  assert.deepEqual(await waContinue(s, ENV, { now: WED, fetchFn }), { more: true });
  assert.equal(s.items.waLog["wed:2026-12-02:Bo"].error, "Receiver is incapable of receiving this message"); // hard failure: logged at once
  assert.equal(s.items.waLog["wed:2026-12-02:Ann"], undefined); // network: waiting to try again
  assert.deepEqual(await waContinue(s, ENV, { now: WED + 60e3, fetchFn }), { more: true });
  assert.deepEqual(await waContinue(s, ENV, { now: WED + 120e3, fetchFn }), { more: false });
  assert.deepEqual([s.items.waLog["wed:2026-12-02:Ann"].status, s.items.waLog["wed:2026-12-02:Ann"].tries], ["failed", 3]);
  assert.equal(n, 4);
});

test("while one batch is sending, a second call waits instead of sending the same people", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  let release; const gate = new Promise((r) => { release = r; }); let n = 0;
  const fetchFn = async () => { n++; await gate; return new Response(JSON.stringify({ messages: [{ id: "wamid." + n }] }), { status: 200 }); };
  await waStart(s, ENV, "wed", { now: WED });
  const first = waContinue(s, ENV, { now: WED, fetchFn });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await waContinue(s, ENV, { now: WED + 1000, fetchFn }), { more: true });
  release(); await first; assert.equal(n, 2);
});

test("a delivery receipt arriving while a batch is sending is kept", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  let n = 0; const fetchFn = async () => { n++; if (n === 2) await waHookApply(s, [{ id: "wamid.1", status: "read" }]); return new Response(JSON.stringify({ messages: [{ id: "wamid." + n }] }), { status: 200 }); };
  await waStart(s, ENV, "wed", { now: WED }); await waContinue(s, ENV, { now: WED, fetchFn });
  assert.deepEqual([s.items.waLog["wed:2026-12-02:Ann"].status, s.items.waLog["wed:2026-12-02:Bo"].status], ["read", "sent"]);
});

test("two quick settings changes don't undo each other", async () => {
  const s = mem(roster());
  await Promise.all([waCfgPatch(s, { wed: [] }), waCfgPatch(s, { on: true })]);
  const c = waCfgOf(s.items.waCfg); assert.equal(c.on, true);
});

const BR = { WA_BRIDGE_TOKEN: "bt", APP_URL: "https://roster.test" };
test("which way reminders go: the bridge for testing, the Cloud API once it is set up, or the admin's choice", () => {
  assert.equal(waVia(BR, waCfgOf({})), "bridge");
  assert.equal(waVia(ENV, waCfgOf({})), "cloud");
  assert.equal(waVia({ ...ENV, ...BR }, waCfgOf({})), "cloud");
  assert.equal(waVia({ ...ENV, ...BR }, waCfgOf({ via: "bridge" })), "bridge");
  assert.equal(waVia({}, waCfgOf({ via: "bridge" })), "");
});

test("the bridge's message is plain text with each serve on its own line", () => {
  const it = waDue(roster(), CONTACTS, waCfgOf({}), "sat", "2026-12-05", {}, "https://roster.test").items[0];
  assert.equal(waText(it), "Hi Ann, this is HCC Roster with a reminder.\nYou're serving tomorrow (Sunday 6 Dec):\n• Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM\n• Sunday Evening: Guitar, Worship | Please arrive 6:00 PM, starts 7:00 PM\n\nSee more details or ask for cover: https://roster.test");
});

test("bridge run: the run waits for the bridge, which collects each reminder once, and reports how it went", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  const run = await waStart(s, BR, "wed", { now: WED }); assert.equal(run.via, "bridge"); assert.equal(run.pending.length, 2);
  const a = await waClaim(s, { max: 1, now: WED }); assert.deepEqual(a.map((x) => [x.key, x.to]), [["wed:2026-12-02:Ann", "919848012345"]]); assert.match(a[0].text, /^Hi Ann, this is HCC Roster/);
  const b = await waClaim(s, { max: 5, now: WED + 1000 }); assert.deepEqual(b.map((x) => x.key), ["wed:2026-12-02:Bo"]); // Ann is out with the first caller
  assert.deepEqual(await waClaim(s, { max: 5, now: WED + 2000 }), []);
  await waDone(s, { key: "wed:2026-12-02:Ann", ok: true, id: "3EB0X" }, WED + 3000);
  assert.deepEqual([s.items.waLog["wed:2026-12-02:Ann"].status, s.items.waLog["wed:2026-12-02:Ann"].id], ["sent", "3EB0X"]);
  // Bo's caller went quiet: after 10 minutes Bo is handed out again, and nobody else
  assert.deepEqual((await waClaim(s, { max: 5, now: WED + 11 * 60e3 })).map((x) => x.key), ["wed:2026-12-02:Bo"]);
  await waDone(s, { key: "wed:2026-12-02:Bo", ok: false, error: "not on WhatsApp" }, WED + 12 * 60e3);
  assert.deepEqual([s.items.waLog["wed:2026-12-02:Bo"].status, s.items.waLog["wed:2026-12-02:Bo"].error], ["failed", "not on WhatsApp"]);
  assert.equal(s.items.waRun.pending.length, 0); assert.deepEqual([s.items.waRuns[0].sent, s.items.waRuns[0].failed, s.items.waRuns[0].via], [1, 1, "bridge"]);
  assert.deepEqual(await waDone(s, { key: "wed:2026-12-02:Bo", ok: true }), { ok: true, stale: true }); // a late report changes nothing
});

test("bridge: a reminder whose service has passed is dropped, not sent late", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  await waStart(s, BR, "wed", { now: WED });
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

test("bridge: the day is worded when it is sent, and nothing goes out after the arrive time", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  await waStart(s, BR, "sat", { now: SAT });
  const sun1am = Date.UTC(2026, 11, 5, 18, 35); // Sunday 00:05 in India
  const a = await waClaim(s, { max: 1, now: sun1am }); assert.match(a[0].text, /You're serving today \(Sunday 6 Dec\)/);
  // Ann's lease runs out after her 9:30 AM arrive time: dropped, not sent late
  assert.deepEqual(await waClaim(s, { now: Date.UTC(2026, 11, 6, 4, 1) }), []);
  assert.deepEqual(s.items.waRun.skipped.slice(-1), [{ name: "Ann", why: "too late: the bridge was off" }]);
});

test("bridge: a send reported after the reminder was dropped is still logged", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  await waStart(s, BR, "wed", { now: WED });
  const cut = Date.UTC(2026, 11, 2, 13, 30); // Wednesday 19:00 in India, Ann's arrive time
  const a = await waClaim(s, { max: 1, now: cut - 60e3 });
  await waClaim(s, { now: cut + 11 * 60e3 }); // lease over, past the arrive time: dropped
  assert.deepEqual(await waDone(s, { key: a[0].key, ok: true, id: "X1" }, cut + 12 * 60e3), { ok: true, late: true });
  assert.deepEqual([s.items.waLog[a[0].key].status, s.items.waLog[a[0].key].id], ["sent", "X1"]);
});

test("an unfinished run is closed with a record before the next; a run with nobody shows in Past runs", async () => {
  const s = mem(roster()); await s.putItem("contacts", CONTACTS); await s.putItem("waCfg", { on: true });
  await waStart(s, BR, "sat", { now: SAT });
  await waStart(s, BR, "wed", { now: SAT + 4 * 864e5 }); // the bridge never came: next Wednesday's run
  const sat = s.items.waRuns.find((r) => r.kind === "sat"); assert.deepEqual(sat.skipped.map((x) => [x.name, x.why]), [["Eve", "turned off"], ["Ann", "not sent: the bridge was off"]]);
  const s2 = mem({ services: [], slots: [] }); await s2.putItem("waCfg", { on: true });
  await waStart(s2, BR, "wed", { now: WED }); assert.equal(s2.items.waRuns.length, 1); assert.ok(s2.items.waRun.done);
});

test("queuing tests never pushes out one the bridge is sending", async () => {
  const s = mem(roster()); await waQueueTest(s, "919848012345", "first", WED);
  const c = await waClaim(s, { max: 1, now: WED });
  for (let i = 1; i <= 12; i++) await waQueueTest(s, "919848012345", "t" + i, WED + i);
  assert.ok(s.items.waTests.some((x) => x.key === c[0].key)); assert.equal(s.items.waTests.length, 10);
});

test("links in reminders use the short church address (a redirect that keeps no paths); workers.dev gets the schedule page", async () => {
  const { appLink } = await import("../src/wa.js");
  assert.equal(appLink("https://roster.hyderabadchristiancenter.com"), "https://roster.hyderabadchristiancenter.com");
  assert.equal(appLink("https://hcc-roster.flat-glade-359b.workers.dev"), "https://hcc-roster.flat-glade-359b.workers.dev/vol/sched");
  assert.equal(appLink(""), "https://roster.hyderabadchristiancenter.com");
});

test("two spots at one service share a line; a time with no arrive time says Starts", () => {
  const svc = (sid, date, svc) => ({ id: sid, date, svc });
  const st = { services: [svc("w1", "2026-12-02", "Wed PM")], cfg: { services: { "Wed PM": { name: "Wednesday Evening", time: "8:00 PM" } } },
    slots: [{ sid: "w1", person: "Ann", role: "Worship Lead", team: "Song Service" }, { sid: "w1", person: "Ann", role: "Door Unlock", team: "Facilities" }] };
  const it = waDue(st, { Ann: { phone: "9848012345" } }, waCfgOf({}), "wed", "2026-12-02").items[0];
  assert.deepEqual(it.params.slice(2), ["Wednesday Evening: Worship Lead, Song Service & Door Unlock, Facilities | Starts 8:00 PM"]);
  assert.equal(waBody(it.to, it.params, ENV).template.name, "serve_reminder_1");
});
