import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Position skills (HYD-180): which positions each person can do on a team, cfg.skills = { team: { person: [position] } }.
// The server keeps who may change them; the rule the picker and Auto-fill use is run from public/index.html on its own.
const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/([\w-]+\.js)"/g, (m, f) => JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const { makeSession } = await import("../src/hub.js");
const { handleState } = await import("data:text/javascript," + encodeURIComponent(src));
const { removeFromState } = await import("../src/remove.js");
const { renameDeep } = await import("../src/rename.js");

function rule() {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* ---------- skills rule ---------- */"), b = html.indexOf("/* ---------- end of the skills rule ---------- */", a);
  assert.ok(a > 0 && b > a, "skills rule block found");
  const ctx = {}; vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return ctx;
}
const R = rule();
const MEDIA = ["ProPresenter", "Sound", "Lights"];

test("nothing ticked: offered for every position on the team (as before skills)", () => {
  assert.equal(R.skillOk({}, "Media", "Ana", "Sound", MEDIA), true);
  assert.equal(R.skillOk(undefined, "Media", "Ana", "ProPresenter", MEDIA), true);
  assert.equal(R.skillOk({ Media: { Bob: ["Sound"] } }, "Media", "Ana", "ProPresenter", MEDIA), true);
  assert.equal(R.skillOk({ Media: { Ana: [] } }, "Media", "Ana", "Lights", MEDIA), true);
});

test("something ticked: only those positions on that team; other teams are not touched", () => {
  const sk = { Media: { Ana: ["Sound"] } };
  assert.equal(R.skillOk(sk, "Media", "Ana", "Sound", MEDIA), true);
  assert.equal(R.skillOk(sk, "Media", "Ana", "ProPresenter", MEDIA), false);
  assert.equal(R.skillOk(sk, "Welcome", "Ana", "Greeter", ["Greeter"]), true);
});

test("a ticked position the team no longer has doesn't count", () => {
  const sk = { Media: { Ana: ["Camera"] } };
  assert.equal(R.skillOk(sk, "Media", "Ana", "Sound", MEDIA), true);
  assert.deepEqual([...R.skillList({ Media: { Ana: ["Camera", "Sound"] } }, "Media", "Ana", MEDIA)], ["Sound"]);
  assert.equal(R.skillOk({ Media: { Ana: ["Camera", "Sound"] } }, "Media", "Ana", "Lights", MEDIA), false);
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
  await s.putItem("hubLinks", { "u-hem": "Hemanth", "u-ana": "Ana" });
  await put(s, 0, {
    services: [], requests: [], slots: [],
    cfg: { leaders: { Media: "Hemanth" }, roles: { Media: { "Sun AM": MEDIA }, Welcome: { "Sun AM": ["Greeter"] } },
      pool: { Media: ["Ana", "Bob"], Welcome: ["Ana"] }, skills: { Welcome: { Ana: ["Greeter"] } } },
  }, ADMIN);
  return { s, hem: await sess("u-hem"), ana: await sess("u-ana") };
}

test("an admin sets anyone's skills", async () => {
  const { s } = await setup();
  const d = await get(s); d.cfg.skills = { Media: { Bob: ["Sound"] }, Welcome: {} };
  assert.equal((await put(s, 1, d, ADMIN)).status, 200);
  assert.deepEqual((await get(s)).cfg.skills, { Media: { Bob: ["Sound"] }, Welcome: {} });
});

test("a team leader sets skills on their own team only; another team's are put back", async () => {
  const { s, hem } = await setup();
  const d = await get(s); d.cfg.skills = { Media: { Ana: ["Sound", "Lights"] }, Welcome: { Ana: ["Greeter", "Usher"] } };
  assert.equal((await put(s, 1, d, hem)).status, 200);
  assert.deepEqual((await get(s)).cfg.skills, { Media: { Ana: ["Sound", "Lights"] }, Welcome: { Ana: ["Greeter"] } });
});

test("a volunteer can't change skills, not even their own", async () => {
  const { s, ana } = await setup();
  const d = await get(s); d.cfg.skills = { Media: { Ana: ["ProPresenter"] } };
  assert.equal((await put(s, 1, d, ana)).status, 200);
  assert.deepEqual((await get(s)).cfg.skills, { Welcome: { Ana: ["Greeter"] } });
});

test("removing a person drops their skills; renaming carries them over", () => {
  const st = { cfg: { pool: { Media: ["Ana", "Bob"] }, skills: { Media: { Ana: ["Sound"], Bob: ["Lights"] } } }, slots: [] };
  assert.deepEqual(removeFromState(st, "Ana", "2099-01-01").data.cfg.skills, { Media: { Bob: ["Lights"] } });
  assert.deepEqual(renameDeep(st, "Ana", "Anna").cfg.skills, { Media: { Anna: ["Sound"], Bob: ["Lights"] } });
});
