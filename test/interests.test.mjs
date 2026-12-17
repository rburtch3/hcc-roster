import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Areas of interest (HYD-182): the teams each person would like to serve on, data.interestsBy = { name: { teams, note, skipped, at } }.
// The server keeps each person's interests their own (an admin changes anyone's); the rules the page uses are run from
// public/index.html on their own.
const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/([\w-]+\.js)"/g, (m, f) => JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const { makeSession } = await import("../src/hub.js");
const { handleState, cleanInterests } = await import("data:text/javascript," + encodeURIComponent(src));
const { removeFromState } = await import("../src/remove.js");
const { renameDeep } = await import("../src/rename.js");

function rule() {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* ---------- interests rule ---------- */"), b = html.indexOf("/* ---------- end of the interests rule ---------- */", a);
  assert.ok(a > 0 && b > a, "interests rule block found");
  const ctx = {}; vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return ctx;
}
const R = rule();
const TEAMS = ["Media", "Welcome", "Kids"];

test("asked once: only a signed-in person with nothing saved (a skip counts as saved)", () => {
  assert.equal(R.intAsk({}, "Ana", true, TEAMS), true);
  assert.equal(R.intAsk(undefined, "Ana", true, TEAMS), true);
  assert.equal(R.intAsk({ Ana: { teams: [], skipped: true } }, "Ana", true, TEAMS), false);
  assert.equal(R.intAsk({ Ana: { teams: ["Kids"] } }, "Ana", true, TEAMS), false);
  assert.equal(R.intAsk({}, "", true, TEAMS), false, "no Roster name yet");
  assert.equal(R.intAsk({}, "Ana", false, TEAMS), false, "not signed in as Ana");
  assert.equal(R.intAsk({}, "Ana", true, []), false, "no teams to pick");
});

test("interested, not on team yet: people who picked the team and aren't on it or leading it", () => {
  const all = { Ana: { teams: ["Media", "Kids"] }, Bob: { teams: ["Media"] }, Cy: { teams: ["Media"] }, Dee: { teams: ["Gone"] }, Eve: { teams: [], skipped: true } };
  assert.deepEqual([...R.intWaitingIn(all, ["Bob"], "Cy", "Media", TEAMS)], ["Ana"]);
  assert.deepEqual([...R.intWaitingIn(all, [], "", "Kids", TEAMS)], ["Ana"]);
  assert.deepEqual([...R.intWaitingIn(all, [], "", "Welcome", TEAMS)], []);
  assert.deepEqual([...R.intWants(all, "Dee", TEAMS)], [], "a team that no longer exists doesn't count");
});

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

async function setup() {
  const s = mem();
  await s.putItem("hubLinks", { "u-hem": "Hemanth", "u-ana": "Ana", "u-bob": "Bob" });
  await put(s, 0, {
    services: [], requests: [], slots: [],
    cfg: { leaders: { Media: "Hemanth" }, roles: { Media: { "Sun AM": ["Sound"] }, Kids: { "Sun AM": ["Teacher"] } }, pool: { Media: ["Bob"], Kids: [] } },
    interestsBy: { Bob: { teams: ["Kids"], at: "2026-12-01" } },
  }, ADMIN);
  return { s, hem: await sess("u-hem"), ana: await sess("u-ana"), bob: await sess("u-bob") };
}

test("a volunteer saves their own interests and their skip", async () => {
  const { s, ana } = await setup();
  let d = await get(s); d.interestsBy.Ana = { teams: ["Media", "Kids"], note: "I play drums", at: "2026-12-17" };
  assert.equal((await put(s, 1, d, ana)).status, 200);
  assert.deepEqual((await get(s)).interestsBy.Ana, { teams: ["Media", "Kids"], note: "I play drums", at: "2026-12-17" });
  d = await get(s); d.interestsBy.Ana = { teams: [], skipped: true, at: "2026-12-17" };
  assert.equal((await put(s, 2, d, ana)).status, 200);
  assert.deepEqual((await get(s)).interestsBy.Ana, { teams: [], skipped: true, at: "2026-12-17" });
});

test("a volunteer can't change or remove someone else's interests", async () => {
  const { s, ana } = await setup();
  const d = await get(s); d.interestsBy.Bob = { teams: ["Media"] }; d.interestsBy.Hemanth = { teams: ["Kids"] };
  assert.equal((await put(s, 1, d, ana)).status, 200);
  assert.deepEqual((await get(s)).interestsBy, { Bob: { teams: ["Kids"], at: "2026-12-01" } });
  const d2 = await get(s); delete d2.interestsBy;
  assert.equal((await put(s, 2, d2, ana)).status, 200);
  assert.deepEqual((await get(s)).interestsBy, { Bob: { teams: ["Kids"], at: "2026-12-01" } });
});

test("a team leader can't change a volunteer's interests, but adds them to their own team", async () => {
  const { s, hem } = await setup();
  const d = await get(s); d.interestsBy.Bob = { teams: [] }; d.cfg.pool.Media.push("Ana"); d.cfg.pool.Kids.push("Bob");
  assert.equal((await put(s, 1, d, hem)).status, 200);
  const after = await get(s);
  assert.deepEqual(after.interestsBy.Bob, { teams: ["Kids"], at: "2026-12-01" });
  assert.deepEqual(after.cfg.pool, { Media: ["Bob", "Ana"], Kids: [] }, "Media is Hemanth's; Kids is not");
});

test("an admin changes anyone's interests", async () => {
  const { s } = await setup();
  const d = await get(s); d.interestsBy.Bob = { teams: ["Media", "Kids"], note: "x" }; d.interestsBy.Ana = { teams: ["Kids"] };
  assert.equal((await put(s, 1, d, ADMIN)).status, 200);
  assert.deepEqual((await get(s)).interestsBy, { Bob: { teams: ["Media", "Kids"], note: "x" }, Ana: { teams: ["Kids"] } });
});

test("saves are tidied: team names only, a short note, a skip only when nothing is picked", () => {
  assert.deepEqual(cleanInterests(null), {});
  assert.deepEqual(cleanInterests({ A: "x", B: [1], C: { teams: ["Kids", "Kids", 5, "", { a: 1 }], note: "  hi\n there ", skipped: true, at: "2026-12-17", extra: 1 } }),
    { C: { teams: ["Kids"], note: "hi there", at: "2026-12-17" } });
  assert.equal(cleanInterests({ A: { note: "n".repeat(500) } }).A.note.length, 300);
  assert.deepEqual(cleanInterests({ A: { skipped: true, at: "bad" } }), { A: { teams: [], skipped: true } });
});

test("removing a person drops their interests; renaming carries them over", () => {
  const st = { cfg: { pool: { Kids: [] } }, slots: [], interestsBy: { Ana: { teams: ["Kids"] }, Bob: { teams: [] } } };
  assert.deepEqual(removeFromState(st, "Ana", "2099-01-01").data.interestsBy, { Bob: { teams: [] } });
  assert.deepEqual(renameDeep(st, "Ana", "Anna").interestsBy, { Anna: { teams: ["Kids"] }, Bob: { teams: [] } });
});
