import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Areas of interest (HYD-182): the teams each person would like to serve on, { name: { teams, note, skipped, at } }.
// Kept private (Dec 17) in their own item "interests" and served by /api/interests, like phone numbers; the rules the page uses are run from
// public/index.html on their own.
const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/([\w-]+\.js)"/g, (m, f) => JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const { makeSession } = await import("../src/hub.js");
const { handleState, cleanInterests } = await import("data:text/javascript," + encodeURIComponent(src));
const { removeFromState } = await import("../src/remove.js");
const { renameDeep } = await import("../src/rename.js");
const { handleInterests, moveInterestsOnce } = await import("../src/interests.js");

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
  // saved the way it was before Dec 17, with the interests in the roster
  await s.put(0, JSON.stringify({
    services: [], requests: [], slots: [],
    cfg: { leaders: { Media: "Hemanth" }, roles: { Media: { "Sun AM": ["Sound"] }, Kids: { "Sun AM": ["Teacher"] } }, pool: { Media: ["Bob"], Kids: [] } },
    interestsBy: { Bob: { teams: ["Kids"], at: "2026-12-01" } },
  }));
  await moveInterestsOnce(s);
  return { s, hem: await sess("u-hem"), ana: await sess("u-ana"), bob: await sess("u-bob") };
}

const { removeFromItems } = await import("../src/remove.js");
const api = async (s, method, c, body) => { const r = await handleInterests(new Request("https://x/api/interests", { method, headers: c ? ck(c) : {}, body: body ? JSON.stringify(body) : undefined }), s, env); return { status: r.status, j: await r.json().catch(() => null) }; };
const publicState = async (s) => (await (await handleState(new Request("https://x/api/state"), s, env)).json()).data;

test("kept private (Dec 17): the roster anyone can read never has them", async () => {
  const { s, ana } = await setup();
  // setup saved interestsBy in the roster (as before Dec 17): the heartbeat moved them out
  assert.equal("interestsBy" in JSON.parse((await s.get()).data), false);
  assert.deepEqual(await s.getItem("interests"), { Bob: { teams: ["Kids"], at: "2026-12-01" } });
  assert.equal("interestsBy" in (await publicState(s)), false, "not signed in");
  assert.equal("interestsBy" in (await get(s)), false, "not even an admin gets them with the roster");
  // a save that loses a race gets the latest roster back: still without them
  const r = await put(s, 0, { slots: [] }, ana); assert.equal(r.status, 409); assert.equal("interestsBy" in (await r.json()).data, false);
});
test("old roster data still holding them: hidden at once, moved once by the heartbeat or by the next save", async () => {
  const s2 = mem(); await s2.put(0, JSON.stringify({ slots: [], cfg: {}, interestsBy: { Cy: { teams: ["Kids"] } } }));
  assert.equal((await put(s2, 1, { slots: [], cfg: {} }, ADMIN)).status, 200);
  assert.deepEqual(await s2.getItem("interests"), { Cy: { teams: ["Kids"] } });
  const s = mem();
  await s.put(0, JSON.stringify({ slots: [], cfg: {}, interestsBy: { Ana: { teams: ["Kids"], note: "drums" } } }));
  assert.equal("interestsBy" in (await publicState(s)), false);
  assert.equal(await moveInterestsOnce(s), true);
  assert.deepEqual(await s.getItem("interests"), { Ana: { teams: ["Kids"], note: "drums" } });
  assert.equal("interestsBy" in JSON.parse((await s.get()).data), false);
  assert.equal(await moveInterestsOnce(s), false, "once");
});
test("/api/interests: admins and team leaders see everyone's, a volunteer only theirs, nobody signed out", async () => {
  const { s, hem, ana, bob } = await setup();
  assert.equal((await api(s, "GET")).status, 403);
  assert.deepEqual((await api(s, "GET", ADMIN)).j.interests, { Bob: { teams: ["Kids"], at: "2026-12-01" } });
  assert.deepEqual((await api(s, "GET", hem)).j.interests, { Bob: { teams: ["Kids"], at: "2026-12-01" } }, "Hemanth leads Media");
  assert.deepEqual((await api(s, "GET", ana)).j.interests, {});
  assert.deepEqual((await api(s, "GET", bob)).j.interests, { Bob: { teams: ["Kids"], at: "2026-12-01" } });
});
test("a volunteer saves their own interests and skip, and can't change anyone else's", async () => {
  const { s, ana, hem } = await setup();
  assert.equal((await api(s, "PUT", ana, { name: "Ana", entry: { teams: ["Media", "Kids"], note: " I play  drums", at: "2026-12-17" } })).status, 200);
  assert.deepEqual((await api(s, "GET", ana)).j.interests, { Ana: { teams: ["Media", "Kids"], note: "I play drums", at: "2026-12-17" } });
  assert.equal((await api(s, "PUT", ana, { name: "Ana", entry: { teams: [], skipped: true, at: "2026-12-17" } })).status, 200);
  assert.deepEqual((await api(s, "GET", ana)).j.interests.Ana, { teams: [], skipped: true, at: "2026-12-17" });
  assert.equal((await api(s, "PUT", ana, { name: "Bob", entry: { teams: ["Media"] } })).status, 403);
  assert.equal((await api(s, "PUT", hem, { name: "Bob", entry: null })).status, 403, "a team leader sees, an admin changes");
  assert.deepEqual((await api(s, "GET", ADMIN)).j.interests.Bob, { teams: ["Kids"], at: "2026-12-01" });
});
test("an admin changes or clears anyone's interests", async () => {
  const { s } = await setup();
  assert.equal((await api(s, "PUT", ADMIN, { name: "Ana", entry: { teams: ["Kids"] } })).status, 200);
  assert.equal((await api(s, "PUT", ADMIN, { name: "Bob", entry: null })).status, 200);
  assert.deepEqual((await api(s, "GET", ADMIN)).j.interests, { Ana: { teams: ["Kids"] } });
});
test("a page from before the move: only the person's own first pick is kept", async () => {
  const { s, ana } = await setup();
  let d = await get(s); d.interestsBy = { Ana: { teams: ["Media"] }, Bob: { teams: [] } };
  assert.equal((await put(s, 2, d, ana)).status, 200);
  d = await get(s); d.interestsBy = { Ana: { teams: ["Kids"] } };
  assert.equal((await put(s, 3, d, ana)).status, 200);
  assert.deepEqual(await s.getItem("interests"), { Bob: { teams: ["Kids"], at: "2026-12-01" }, Ana: { teams: ["Media"] } });
  assert.equal("interestsBy" in JSON.parse((await s.get()).data), false);
});
test("a team leader still adds an interested person to their own team", async () => {
  const { s, hem } = await setup();
  const d = await get(s); d.cfg.pool.Media.push("Ana"); d.cfg.pool.Kids.push("Bob");
  assert.equal((await put(s, 2, d, hem)).status, 200);
  assert.deepEqual((await get(s)).cfg.pool, { Media: ["Bob", "Ana"], Kids: [] }, "Media is Hemanth's; Kids is not");
});
test("saves are tidied: team names only, a short note, a skip only when nothing is picked", () => {
  assert.deepEqual(cleanInterests(null), {});
  assert.deepEqual(cleanInterests({ A: "x", B: [1], C: { teams: ["Kids", "Kids", 5, "", { a: 1 }], note: "  hi\n there ", skipped: true, at: "2026-12-17", extra: 1 } }),
    { C: { teams: ["Kids"], note: "hi there", at: "2026-12-17" } });
  assert.equal(cleanInterests({ A: { note: "n".repeat(500) } }).A.note.length, 300);
  assert.deepEqual(cleanInterests({ A: { skipped: true, at: "bad" } }), { A: { teams: [], skipped: true } });
});

test("removing a person drops their interests; renaming carries them over", () => {
  const items = { interests: { Ana: { teams: ["Kids"] }, Bob: { teams: [] } } };
  assert.deepEqual(removeFromItems(items, "Ana").interests, { Bob: { teams: [] } });
  assert.deepEqual(renameDeep(items.interests, "Ana", "Anna"), { Anna: { teams: ["Kids"] }, Bob: { teams: [] } });
});
