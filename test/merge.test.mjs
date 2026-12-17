import { test } from "node:test";
import assert from "node:assert/strict";
// Merging duplicate people (Dec 17, src/merge.js). Made-up names and numbers only.
import { mergeDeep, joinKeep, planGroup, mergeState, mergeItems, mergeOnce } from "../src/merge.js";

const roster = () => ({
  cfg: {
    people: ["Ann Lee", "Ann", "ANN LEE", "Bo", "Cy"],
    pool: { Media: ["Ann Lee", "Bo"], Kids: ["Ann", "Cy"], Welcome: ["Ann", "Ann Lee"] },
    leaders: { Kids: "Ann", Media: "Bo" },
    skills: { Kids: { Ann: ["Teacher"] }, Welcome: { "Ann Lee": ["Greeter"], Ann: ["Door"] } },
    roles: { Kids: { "Sun AM": ["Teacher"] } },
  },
  services: [{ id: "s1", date: "2026-12-20" }, { id: "s2", date: "2026-12-27" }],
  slots: [{ id: "a", sid: "s1", team: "Kids", role: "Teacher", person: "Ann", status: "confirmed" },
    { id: "b", sid: "s2", team: "Media", role: "Sound", person: "Bo", status: "confirmed" }],
  requests: [{ id: "r1", slot: "a", from: "Ann", kind: "cant", state: "pending" }],
  blockouts: { Ann: ["2026-12-27"], "Ann Lee": ["2027-01-03"] },
  settingsBy: { "Ann Lee": { wa: true }, Ann: { wa: false, cal: true } },
  attend: { "s0|Ann": "came" },
  notifs: [{ t: "You're on", to: ["Ann", "Bo"] }],
  levels: { Ann: "assistant" },
});

test("mergeDeep: names, keys and lists move to the kept name; the kept person's own values win", () => {
  const d = mergeState(roster(), "Ann Lee", ["Ann", "ANN LEE"]);
  assert.deepEqual(d.cfg.people, ["Ann Lee", "Bo", "Cy"]);
  assert.deepEqual(d.cfg.pool, { Media: ["Ann Lee", "Bo"], Kids: ["Ann Lee", "Cy"], Welcome: ["Ann Lee"] });
  assert.deepEqual(d.cfg.leaders, { Kids: "Ann Lee", Media: "Bo" });
  assert.deepEqual(d.cfg.skills, { Kids: { "Ann Lee": ["Teacher"] }, Welcome: { "Ann Lee": ["Greeter", "Door"] } });
  assert.equal(d.slots[0].person, "Ann Lee"); assert.equal(d.requests[0].from, "Ann Lee");
  assert.deepEqual(d.blockouts, { "Ann Lee": ["2027-01-03", "2026-12-27"] });
  assert.deepEqual(d.settingsBy, { "Ann Lee": { wa: true, cal: true } });
  assert.deepEqual(d.notifs[0].to, ["Ann Lee", "Bo"]);
  assert.deepEqual(d.levels, { "Ann Lee": "assistant" });
  assert.deepEqual(d.attend, { "s0|Ann": "came" }, "attendance keys are by slot and name: none for these in the real data");
  assert.deepEqual(mergeDeep(d, "Ann", "Ann Lee"), d, "running it again changes nothing");
  assert.deepEqual(joinKeep({ a: 1, b: { c: 1 } }, { a: 2, b: { d: 2 }, e: 3 }), { a: 1, b: { c: 1, d: 2 }, e: 3 });
});

test("side items: an empty phone is filled from a duplicate; two different numbers keep the kept person's and say so", () => {
  const items = { contacts: { "Ann Lee": { email: "a@x.test" }, Ann: { phone: "90000 00111" }, Bo: { phone: "1" } },
    hubLinks: { u1: "Ann Lee", u2: "Ann" }, photos: { Ann: "data:x" }, interests: { Ann: { teams: ["Kids"] } } };
  const r = mergeItems(items, "Ann Lee", ["Ann"]);
  assert.deepEqual(r.items.contacts, { "Ann Lee": { email: "a@x.test", phone: "90000 00111" }, Bo: { phone: "1" } });
  assert.deepEqual(r.items.hubLinks, { u1: "Ann Lee", u2: "Ann Lee" });
  assert.deepEqual(r.items.photos, { "Ann Lee": "data:x" });
  assert.deepEqual(r.items.interests, { "Ann Lee": { teams: ["Kids"] } });
  assert.deepEqual(r.notes, []);
  const two = mergeItems({ contacts: { "Ann Lee": { phone: "90000 00222" }, Ann: { phone: "90000 00111" } } }, "Ann Lee", ["Ann"]);
  assert.deepEqual(two.items.contacts, { "Ann Lee": { phone: "90000 00222" } });
  assert.deepEqual(two.notes, ["Ann Lee: kept phone …222, Ann's …111 dropped"]);
});

test("a group that looks like two people (different numbers, both on one service) is left alone", () => {
  const st = roster(); st.slots.push({ id: "c", sid: "s1", team: "Welcome", role: "Greeter", person: "Ann Lee", status: "confirmed" });
  const p = planGroup(st, { "Ann Lee": { phone: "90000 00222" }, Ann: { phone: "90000 00111" } }, "Ann Lee", ["Ann"]);
  assert.match(p.skip, /different phone numbers \(…222, …111\) and both on s1/);
  assert.equal(planGroup(st, { Ann: { phone: "90000 00111" } }, "Ann Lee", ["Ann"]).skip, "", "one number: the same person");
  assert.equal(planGroup(roster(), {}, "Ann Lee", ["Nobody"]).skip, "no duplicates on the roster");
});

function mem(state, items = {}) {
  let rev = 1, v = JSON.stringify(state); const kv = { ...items };
  return { kv, get: async () => ({ rev, data: v }),
    put: async (base, text) => (base !== rev ? { ok: false, rev } : ((v = text), (rev += 1), { ok: true, rev })),
    getItem: async (k) => kv[k] ?? null, putItem: async (k, val) => { kv[k] = val; },
    putItems: async (o) => Object.assign(kv, o), state: () => JSON.parse(v) };
}
const GROUPS = [{ keep: "Ann Lee", dups: ["Ann", "ANN LEE"] }, { keep: "Cy Dee", dups: ["Cy"] }];

test("mergeOnce: backup first, merges, reports what moved, and runs only once", async () => {
  const s = mem(roster(), { contacts: { Ann: { phone: "90000 00111" } }, hubLinks: { u1: "Ann Lee" } });
  let backups = 0;
  const r = await mergeOnce(s, GROUPS, "merged", async () => { backups++; return { ok: true }; }, 5);
  assert.equal(backups, 1);
  assert.deepEqual(r.groups[0].merged, ["Ann", "ANN LEE"]);
  assert.deepEqual(r.groups[0].moved, ["Ann: 1 spots, teams Kids, Welcome, leads Kids, phone …111", "ANN LEE: 0 spots"]);
  assert.deepEqual(r.groups[1].merged, ["Cy"], "a kept name not on the roster yet: the duplicate is renamed to it");
  const st = s.state();
  assert.deepEqual(st.cfg.people, ["Ann Lee", "Bo", "Cy Dee"]);
  assert.equal(st.cfg.leaders.Kids, "Ann Lee");
  assert.deepEqual(s.kv.contacts, { "Ann Lee": { phone: "90000 00111" } });
  assert.deepEqual(s.kv.merged, r);
  assert.equal(await mergeOnce(s, GROUPS, "merged", async () => { backups++; return { ok: true }; }), null);
  assert.equal(backups, 1);
});

test("mergeOnce: no backup, nothing written (and it tries again next time)", async () => {
  const s = mem(roster(), { contacts: { Ann: { phone: "1" } } }), before = JSON.stringify(s.state());
  await assert.rejects(mergeOnce(s, GROUPS, "merged", async () => ({ ok: false, error: "KV down" })), /backup failed, nothing merged: KV down/);
  assert.equal(JSON.stringify(s.state()), before);
  assert.deepEqual(s.kv.contacts, { Ann: { phone: "1" } });
  assert.equal(s.kv.merged, undefined);
});

test("mergeOnce: someone saved at that moment: nothing written, tried again next time", async () => {
  const s = mem(roster()); const put = s.put; s.put = async () => ({ ok: false, rev: 9 });
  assert.equal(await mergeOnce(s, GROUPS, "merged", async () => ({ ok: true })), null);
  assert.equal(s.kv.merged, undefined); s.put = put;
  assert.ok(await mergeOnce(s, GROUPS, "merged", async () => ({ ok: true })));
});
