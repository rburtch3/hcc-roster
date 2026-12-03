// GET /api/numbers: who the WhatsApp reminders can reach (Dec 3, owner: "finish the phone numbers").
// Every number here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { waReach, waNumber } from "../src/wa.js";

const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  // every local module the Worker imports, whatever it is called
  .replace(/ from "\.\/([\w-]+\.js)"/g, (_, f) => " from " + JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const { makeSession } = await import("../src/hub.js");
const { handleNumbers } = await import("data:text/javascript," + encodeURIComponent(src));

// Same contract as RosterStore.
function mem() {
  let rev = 0, v = null; const kv = {};
  return {
    get: async () => ({ rev, data: v }),
    put: async (base, text) => (base !== rev ? { ok: false, rev, data: v } : ((v = text), (rev += 1), { ok: true, rev })),
    getItem: async (k) => kv[k] ?? null, putItem: async (k, val) => { kv[k] = val; },
  };
}
const env = { HUB_PROJECT_ID: "p", SESSION_SECRET: "test-secret" };
const ADMIN = await makeSession("test-secret", { sub: "u-admin", name: "Office", role: "member", email: "info@hyderabadchristiancenter.com" });
const sess = (sub) => makeSession("test-secret", { sub, name: sub, role: "member" });
const ck = (c) => (c ? { cookie: "roster_session=" + c } : {});
// Thursday 3 Dec 2026, noon in India
const NOW = Date.parse("2026-12-03T12:00:00+05:30");
const get = (s, c, now = NOW) => handleNumbers(new Request("https://x/api/numbers", { headers: ck(c) }), s, env, now);

const ROSTER = {
  cfg: { pool: { Ushers: ["Ann Example", "Bob Sample", "Dev Demo"], Media: ["Cara Test", "Eve Mock"] }, leaders: { Ushers: "Lee Lead", Media: "Mo Lead" }, people: ["Pat Nobody"] },
  services: [
    { id: "s1", date: "2026-12-06", svc: "Sun AM", published: true },
    { id: "s2", date: "2026-12-13", svc: "Sun AM", published: true },
    { id: "s3", date: "2026-12-16", svc: "Wed PM", published: true },
    { id: "s4", date: "2026-12-17", svc: "Wed PM", published: true }, // 15th day: outside the 14
    { id: "s5", date: "2026-12-02", svc: "Wed PM", published: true }, // yesterday
    { id: "s6", date: "2026-12-09", svc: "Wed PM", published: false }, // never published
  ],
  slots: [
    { id: "a", sid: "s1", team: "Ushers", role: "Door", person: "Ann Example", status: "confirmed" },
    { id: "a2", sid: "s2", team: "Ushers", role: "Door", person: "Ann Example", status: "pending" },
    { id: "b", sid: "s1", team: "Ushers", role: "Aisle", person: "Bob Sample", status: "declined" },
    { id: "c", sid: "s3", team: "Media", role: "Sound", person: "Cara Test", status: "confirmed" },
    { id: "d", sid: "s2", team: "Ushers", role: "Aisle", person: "Dev Demo", status: "confirmed", dirty: true },
    { id: "e", sid: "s4", team: "Media", role: "Lights", person: "Eve Mock", status: "confirmed" },
    { id: "e2", sid: "s5", team: "Media", role: "Lights", person: "Eve Mock", status: "confirmed" },
    { id: "e3", sid: "s6", team: "Media", role: "Lights", person: "Eve Mock", status: "confirmed" },
    { id: "o", sid: "s1", team: "Media", role: "Camera", person: "", status: "open" },
  ],
  settingsBy: { "Bob Sample": { wa: false }, "Cara Test": { wa: true } },
};
const CONTACTS = {
  "Ann Example": { email: "ann@example.com" },             // no number
  "Bob Sample": { phone: "9000000002" },                    // turned off
  "Cara Test": { phone: "12345" },                          // not usable
  "Dev Demo": { phone: "+91 90000 00004" },                 // ok
  "Eve Mock": { phone: "12", whatsapp: "90000 00005" },     // ok by the WhatsApp number
  "Lee Lead": { whatsapp: "040 0000 0000" },                // a landline: not usable
};
async function store() {
  const s = mem();
  await s.put(0, JSON.stringify(ROSTER));
  await s.putItem("contacts", structuredClone(CONTACTS));
  await s.putItem("hubLinks", { "u-lee": "Lee Lead", "u-ann": "Ann Example" });
  return s;
}
const byName = (j) => Object.fromEntries(j.people.map((p) => [p.name, p]));

test("waReach: the reminders' own rule, turned off first", () => {
  assert.equal(waReach(undefined, undefined), "none");
  assert.equal(waReach({ email: "a@b.c" }), "none");
  assert.equal(waReach({ phone: "" , whatsapp: "" }), "none");
  assert.equal(waReach({ phone: "9000000001" }), "ok");
  assert.equal(waReach({ phone: "+91 90000 00001" }), "ok");
  assert.equal(waReach({ phone: "12345" }), "bad");
  assert.equal(waReach({ phone: "12345", whatsapp: "9000000001" }), "ok");
  assert.equal(waReach({ phone: "9000000001" }, { wa: false }), "off");
  assert.equal(waReach({}, { wa: false }), "off");
  assert.equal(waReach({ phone: "9000000001" }, { wa: true }), "ok");
  // the same answer as the number the sender would use
  for (const raw of ["9000000001", "09000000001", "+44 7700 900006", "40 0000 0000", "5000000000", "x"]) assert.equal(waReach({ phone: raw }) === "ok", !!waNumber(raw), raw);
});

test("signed out, volunteers and wrong methods are refused", async () => {
  const s = await store();
  assert.equal((await get(s)).status, 403);
  assert.equal((await get(s, await sess("u-ann"))).status, 403); // Ann is a volunteer
  assert.equal((await get(s, await sess("u-nobody"))).status, 403);
  const post = await handleNumbers(new Request("https://x/api/numbers", { method: "POST", headers: ck(ADMIN) }), s, env, NOW);
  assert.equal(post.status, 405);
});

test("admin: everyone, a status each, and published serves in the next 14 days", async () => {
  const s = await store(), r = await get(s, ADMIN);
  assert.equal(r.status, 200);
  const j = await r.json(), p = byName(j);
  assert.deepEqual([j.from, j.to], ["2026-12-03", "2026-12-16"]);
  assert.deepEqual(j.people.map((x) => x.name), ["Ann Example", "Bob Sample", "Cara Test", "Dev Demo", "Eve Mock", "Lee Lead", "Mo Lead", "Pat Nobody"]);
  assert.deepEqual(Object.fromEntries(j.people.map((x) => [x.name, x.status])),
    { "Ann Example": "none", "Bob Sample": "off", "Cara Test": "bad", "Dev Demo": "ok", "Eve Mock": "ok", "Lee Lead": "bad", "Mo Lead": "none", "Pat Nobody": "none" });
  // both of Ann's serves, in date order; declined, open, draft, past, unpublished and day-15 serves are not counted
  assert.deepEqual(p["Ann Example"].serving, [{ date: "2026-12-06", svc: "Sun AM", team: "Ushers", role: "Door" }, { date: "2026-12-13", svc: "Sun AM", team: "Ushers", role: "Door" }]);
  assert.deepEqual(p["Bob Sample"].serving, []);
  assert.deepEqual(p["Cara Test"].serving, [{ date: "2026-12-16", svc: "Wed PM", team: "Media", role: "Sound" }]);
  assert.deepEqual(p["Dev Demo"].serving, []);
  assert.deepEqual(p["Eve Mock"].serving, []);
  // no phone numbers or emails in the answer
  const text = JSON.stringify(j);
  for (const v of ["9000000002", "12345", "00004", "00005", "example.com", "0000 0000"]) assert.equal(text.includes(v), false, v);
});

test("a team leader sees only the teams they lead", async () => {
  const s = await store(), r = await get(s, await sess("u-lee"));
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.people.map((x) => x.name), ["Ann Example", "Bob Sample", "Dev Demo", "Lee Lead"]);
  assert.deepEqual(byName(j)["Ann Example"].serving.map((x) => x.team), ["Ushers", "Ushers"]);
});

test("a leader's people serving on another team: only their own team's serves", async () => {
  const s = await store(), d = structuredClone(ROSTER);
  d.slots.push({ id: "x", sid: "s1", team: "Media", role: "Camera", person: "Ann Example", status: "confirmed" });
  await s.put(1, JSON.stringify(d));
  const lee = byName(await (await get(s, await sess("u-lee"))).json()), adm = byName(await (await get(s, ADMIN)).json());
  assert.deepEqual(lee["Ann Example"].serving.map((x) => x.team), ["Ushers", "Ushers"]);
  assert.deepEqual(adm["Ann Example"].serving.map((x) => x.team).sort(), ["Media", "Ushers", "Ushers"]);
});

test("adding a usable number, or turning WhatsApp off, changes the status at once", async () => {
  const s = await store();
  const c = await s.getItem("contacts"); c["Ann Example"].phone = "90000 00001"; c["Cara Test"].phone = "+91 90000 00003"; await s.putItem("contacts", c);
  let p = byName(await (await get(s, ADMIN)).json());
  assert.equal(p["Ann Example"].status, "ok");
  assert.equal(p["Cara Test"].status, "ok");
  const d = structuredClone(ROSTER); d.settingsBy["Ann Example"] = { wa: false }; await s.put(1, JSON.stringify(d));
  p = byName(await (await get(s, ADMIN)).json());
  assert.equal(p["Ann Example"].status, "off");
});

test("India time decides today: late on the 2nd in UTC is already the 3rd", async () => {
  const s = await store(), j = await (await get(s, ADMIN, Date.parse("2026-12-02T20:00:00Z"))).json();
  assert.deepEqual([j.from, j.to], ["2026-12-03", "2026-12-16"]);
});

test("an empty store answers an admin with no one", async () => {
  const s = mem(), r = await get(s, ADMIN);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).people, []);
});
