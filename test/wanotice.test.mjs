import { test } from "node:test";
import assert from "node:assert/strict";
import { waCfgOf, waMoments, waDueGroup, momentMs } from "../src/wa.js";
import { noticeTexts, waNotice } from "../src/wanotice.js";

// HYD-194 (Dec 16): no reminder to someone blocked out that day or for a cancelled service; admins and leaders are told.
const WED = Date.UTC(2026, 11, 2, 2, 30), T0 = WED - 7 * 864e5;
const WK = "2026-12-02T08:00", SK = "2026-12-05T19:30";
const slot = (id, sid, person, team, role, status = "confirmed") => ({ id, sid, person, team, role, status });
function roster() {
  return {
    cfg: { services: { "Wed PM": { name: "Wednesday Evening", call: "7:00 PM", time: "7:30 PM" }, "Sun AM": { name: "Sunday Morning", call: "9:30 AM", time: "10:00 AM" }, "Sun PM": { name: "Sunday Evening", call: "6:00 PM", time: "7:00 PM" } },
      leaders: { Worship: "Lee", Media: "Max" } },
    services: [{ id: "w", date: "2026-12-02", svc: "Wed PM", published: true }, { id: "a", date: "2026-12-06", svc: "Sun AM", published: true }, { id: "p", date: "2026-12-06", svc: "Sun PM", published: true }],
    slots: [slot("1", "w", "Ann", "Worship", "Singer"), slot("2", "w", "Bo", "Media", "Camera"), slot("5", "a", "Ann", "Worship", "Singer"), slot("6", "p", "Ann", "Worship", "Guitar"), slot("7", "p", "Bo", "Media", "Camera")],
    blockouts: {},
  };
}
const CONTACTS = { Ann: { phone: "9000000001" }, Bo: { phone: "9000000002" }, Lee: { phone: "9000000010" }, Max: { phone: "9000000011" }, Pat: { email: "pat@church.test", phone: "9000000020" } };
const due = (st, key) => { const cfg = waCfgOf({}, st, T0), g = waMoments(st, cfg, momentMs(key) - 1, momentMs(key) + 1).find((x) => x.key === key); return waDueGroup(st, CONTACTS, cfg, g, {}, "https://roster.test", momentMs(key), {}); };

test("someone blocked out that day gets no reminder; the others still do", () => {
  const st = roster(); st.blockouts.Bo = [{ fromIso: "2026-12-01", toIso: "2026-12-03" }];
  const r = due(st, WK);
  assert.deepEqual(r.items.map((i) => i.name), ["Ann"]);
  assert.deepEqual(r.skipped, [{ name: "Bo", why: "away (blockout)" }]);
  st.blockouts.Bo = [{ fromIso: "2026-12-04" }]; /* a single other day */
  assert.deepEqual(due(st, WK).items.map((i) => i.name), ["Ann", "Bo"]);
});

test("a cancelled service gets no reminders; the person's other service still does", () => {
  const st = roster(); st.services.find((s) => s.id === "p").canceled = true;
  const r = due(st, SK);
  assert.deepEqual(r.items.map((i) => i.name), ["Ann"]);
  assert.deepEqual(r.items[0].params.slice(2), ["Sunday Morning: Singer, Worship | Please arrive 9:30 AM, starts 10:00 AM"]);
  assert.deepEqual(r.skipped, [{ name: "Bo", why: "service cancelled" }]);
  /* blocked out on Sunday: nothing for Ann either */
  st.blockouts.Ann = [{ fromIso: "2026-12-06" }];
  assert.deepEqual(due(st, SK).items, []);
});

const RUN = { id: "m:x:1", via: "cloud", done: 5, skipped: [{ name: "Bo", why: "no number" }, { name: "Cy", why: "sent already" }] };
const LOG = { "k:Ann": { run: "m:x:1", name: "Ann", status: "sent", covers: [["sat", "2026-12-06", "Sun AM"], ["sat", "2026-12-06", "Sun PM"]] }, "k:Old": { run: "m:old", name: "Old", status: "sent", covers: [["sat", "2026-12-06", "Sun AM"]] } };

test("the notice: totals for admins, each leader their own team, nothing when nothing was sent", () => {
  const t = noticeTexts(RUN, LOG, roster());
  assert.equal(t.admin, "reminders went out for Sunday Morning (Sun 6 Dec), Sunday Evening (Sun 6 Dec): 1 sent, 1 not sent (Bo: no number)");
  assert.deepEqual(t.leaders, {
    Lee: "reminders went out to Worship for Sunday Morning (Sun 6 Dec), Sunday Evening (Sun 6 Dec): 1 sent",
    Max: "reminders went out to Media for Sunday Morning (Sun 6 Dec), Sunday Evening (Sun 6 Dec): 0 sent, 1 not sent (Bo: no number)" });
  assert.equal(noticeTexts({ ...RUN, id: "m:none" }, LOG, roster()), null);
});

function mem(state, items = {}) {
  const copy = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
  return { items, get: async () => ({ rev: 1, data: JSON.stringify(state) }), getItem: async (k) => copy(items[k]), putItem: async (k, v) => { items[k] = copy(v); } };
}
const ENV = { WA_TOKEN: "tok", WA_PHONE_ID: "123" };

test("waNotice: one message to the admin and one per leader, once; a leader who is the admin gets one", async () => {
  const calls = [], fetchFn = async (u, o) => { calls.push(JSON.parse(o.body)); return new Response(JSON.stringify({ messages: [{ id: "w" + calls.length }] }), { status: 200 }); };
  const s = mem(roster(), { waRun: RUN, waLog: LOG, contacts: CONTACTS, admins: ["pat@church.test"], alertTpl: { status: "APPROVED" } });
  const e = await waNotice(s, ENV, { now: 10, fetchFn });
  assert.deepEqual(calls.map((c) => [c.to, c.template.name, c.template.components[0].parameters[0].text.slice(0, 30)]), [
    ["919000000020", "roster_alert", "reminders went out for Sunday "], ["919000000010", "roster_alert", "reminders went out to Worship "], ["919000000011", "roster_alert", "reminders went out to Media fo"]]);
  assert.deepEqual(e.to.map((x) => [x.name, x.ok]), [["Pat", true], ["Lee", true], ["Max", true]]);
  assert.equal(s.items.waNotices.length, 1); assert.equal(s.items.waRun.noticed, 10);
  assert.equal(await waNotice(s, ENV, { now: 11, fetchFn }), null); assert.equal(calls.length, 3); /* once */
  /* Lee is the admin too: one message */
  const calls2 = [], f2 = async (u, o) => { calls2.push(JSON.parse(o.body)); return new Response("{}", { status: 200 }); };
  const ct = { ...CONTACTS, Lee: { email: "pat@church.test", phone: "9000000010" } };
  const s2 = mem(roster(), { waRun: RUN, waLog: LOG, contacts: ct, admins: ["pat@church.test"], alertTpl: { status: "APPROVED" } });
  await waNotice(s2, ENV, { now: 10, fetchFn: f2 });
  assert.deepEqual(calls2.map((c) => c.to), ["919000000010", "919000000011"]);
  /* template not approved: nothing sent, the reason kept */
  const s3 = mem(roster(), { waRun: RUN, waLog: LOG, contacts: CONTACTS, admins: ["pat@church.test"], alertTpl: { status: "PENDING" } });
  const e3 = await waNotice(s3, ENV, { now: 10, fetchFn: async () => { throw new Error("must not send"); } });
  assert.match(e3.why, /pending, not approved yet/);
});
