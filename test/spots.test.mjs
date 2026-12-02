import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Add spot / Remove this spot (Dec 2): what the server keeps when a team leader adds or removes a spot on one service.
// handleState runs on a plain in-memory store; the Durable Object import is stubbed and the local imports point at src/.
const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/([\w-]+\.js)"/g, (m, f) => JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const { makeSession } = await import("../src/hub.js");
const { handleState } = await import("data:text/javascript," + encodeURIComponent(src));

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
const ck = (c) => ({ cookie: "roster_session=" + c });
const put = (s, rev, data, c) => handleState(new Request("https://x/api/state", { method: "PUT", body: JSON.stringify({ rev, data }), headers: ck(c) }), s, env);
const get = async (s) => (await (await handleState(new Request("https://x/api/state", { headers: ck(ADMIN) }), s, env)).json()).data;
// a spot id: `${sid}|${team}|${role}|${k}` (the app ends a new spot's id in a made-up code, "n..."; the server does not read it)
const spot = (sid, team, role, k, person = null) => ({ id: `${sid}|${team}|${role}|${k}`, sid, team, role, person, status: person ? "confirmed" : "open", dirty: true });

async function setup() {
  const s = mem();
  await s.putItem("hubLinks", { "u-hem": "Hemanth", "u-ana": "Ana" });
  await put(s, 0, {
    services: [{ id: "2099-01-04|Sun AM", date: "2099-01-04", svc: "Sun AM", published: true }],
    cfg: { leaders: { Welcome: "Hemanth", Ushers: "Hemanth" }, roles: { Welcome: { "Sun AM": ["Greeter"] }, Media: { "Sun AM": ["Sound"] } },
      pool: { Welcome: ["Hemanth", "Ana"], Media: ["Ana"] } },
    feat: {}, requests: [],
    slots: [{ ...spot("2099-01-04|Sun AM", "Welcome", "Greeter", 0, "Ana"), dirty: false }, { ...spot("2099-01-04|Sun AM", "Media", "Sound", 0), dirty: false }],
  }, ADMIN);
  return { s, hem: await sess("u-hem"), ana: await sess("u-ana") };
}
const ids = (d) => d.slots.map((x) => x.id);
const SID = "2099-01-04|Sun AM";

test("a team leader adds a spot to their own team on one service: it is kept, roles stay as they were", async () => {
  const { s, hem } = await setup();
  const d = await get(s);
  d.slots.splice(1, 0, spot(SID, "Welcome", "Greeter", 1), spot(SID, "Welcome", "Door host", 0)); // a 2nd Greeter, and a one-off position
  const r = await (await put(s, 1, d, hem)).json();
  assert.equal(r.held, undefined);
  const got = await get(s);
  assert.deepEqual(ids(got), [`${SID}|Welcome|Greeter|0`, `${SID}|Welcome|Greeter|1`, `${SID}|Welcome|Door host|0`, `${SID}|Media|Sound|0`]);
  assert.deepEqual(got.cfg.roles.Welcome, { "Sun AM": ["Greeter"] });
});

test("a team leader cannot add a spot to another team, or to a service that is not there", async () => {
  const { s, hem } = await setup();
  const d = await get(s);
  d.slots.push(spot(SID, "Media", "Sound", 1), spot("2099-02-01|Sun AM", "Welcome", "Greeter", 0));
  const r = await (await put(s, 1, d, hem)).json();
  assert.equal(r.held, 2);
  assert.deepEqual(ids(await get(s)), [`${SID}|Welcome|Greeter|0`, `${SID}|Media|Sound|0`]);
});

test("a team leader removes an open spot on their team; another team's spot comes back in place", async () => {
  const { s, hem } = await setup();
  let d = await get(s); d.slots.splice(1, 0, spot(SID, "Welcome", "Greeter", 1));
  await put(s, 1, d, hem);
  d = await get(s); d.slots = d.slots.filter((x) => x.id !== `${SID}|Welcome|Greeter|1`);
  let r = await (await put(s, 2, d, hem)).json(); assert.equal(r.held, undefined);
  assert.deepEqual(ids(await get(s)), [`${SID}|Welcome|Greeter|0`, `${SID}|Media|Sound|0`]);
  d = await get(s); d.slots = d.slots.filter((x) => x.team !== "Media");
  r = await (await put(s, 3, d, hem)).json(); assert.equal(r.held, 1);
  assert.deepEqual(ids(await get(s)), [`${SID}|Welcome|Greeter|0`, `${SID}|Media|Sound|0`]);
});

test("a team leader cannot remove a filled spot, even on their own team", async () => {
  const { s, hem } = await setup();
  const d = await get(s); d.slots = d.slots.filter((x) => x.id !== `${SID}|Welcome|Greeter|0`); // Ana's
  const r = await (await put(s, 1, d, hem)).json(); assert.equal(r.held, 1);
  const got = await get(s);
  assert.deepEqual(ids(got), [`${SID}|Welcome|Greeter|0`, `${SID}|Media|Sound|0`]);
  assert.equal(got.slots[0].person, "Ana");
});

test("a team leader cannot change positions (every service): only an admin can", async () => {
  const { s, hem } = await setup();
  let d = await get(s); d.cfg.roles.Welcome["Sun AM"] = ["Greeter", "Crafted"];
  await put(s, 1, d, hem);
  assert.deepEqual((await get(s)).cfg.roles.Welcome, { "Sun AM": ["Greeter"] });
  d = await get(s); d.cfg.roles.Welcome["Sun AM"] = ["Greeter", "Door host"];
  await put(s, 2, d, ADMIN);
  assert.deepEqual((await get(s)).cfg.roles.Welcome, { "Sun AM": ["Greeter", "Door host"] });
});

test("a team leader cannot move their team's spot onto another team", async () => {
  const { s, hem } = await setup();
  const d = await get(s); d.slots[0].team = "Media";
  const r = await (await put(s, 1, d, hem)).json(); assert.equal(r.held, 1);
  assert.equal((await get(s)).slots[0].team, "Welcome");
});

test("a volunteer adds or removes no spot; an admin adds and removes any", async () => {
  const { s, ana } = await setup();
  let d = await get(s); d.slots.push(spot(SID, "Welcome", "Greeter", 1)); d.slots = d.slots.filter((x) => x.team !== "Media");
  let r = await (await put(s, 1, d, ana)).json(); assert.equal(r.held, 2);
  assert.deepEqual(ids(await get(s)), [`${SID}|Welcome|Greeter|0`, `${SID}|Media|Sound|0`]);
  d = await get(s); d.slots.push(spot(SID, "Media", "Lights", 0)); d.slots = d.slots.filter((x) => x.id !== `${SID}|Media|Sound|0`);
  r = await (await put(s, 2, d, ADMIN)).json(); assert.equal(r.held, undefined);
  assert.deepEqual(ids(await get(s)), [`${SID}|Welcome|Greeter|0`, `${SID}|Media|Lights|0`]);
});
