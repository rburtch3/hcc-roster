import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Role job cards (HYD-178): cfg.cards = { team: { position: { tasks, time, why, files: [{ label, url }] } } }.
// The server keeps who may change them and keeps only text and http(s) links; the page tidies the same way.
const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/([\w-]+\.js)"/g, (m, f) => JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const { makeSession } = await import("../src/hub.js");
const { handleState } = await import("data:text/javascript," + encodeURIComponent(src));
const { cleanCards, cleanCard, linkOk } = await import("../src/cards.js");

function rule() {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* ---------- job card rule ---------- */"), b = html.indexOf("/* ---------- end of the job card rule ---------- */", a);
  assert.ok(a > 0 && b > a, "job card rule block found");
  const ctx = {}; vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return ctx;
}
const R = rule();
const plain = (v) => JSON.parse(JSON.stringify(v));

test("only http and https links count", () => {
  for (const f of [linkOk, R.jcLinkOk]) {
    assert.equal(f("https://drive.google.com/x"), true);
    assert.equal(f("http://example.org/a?b=1"), true);
    assert.equal(f("javascript:alert(1)"), false);
    assert.equal(f("data:text/html,<b>x</b>"), false);
    assert.equal(f('https://x.org/"onmouseover="x'), false);
    assert.equal(f("ftp://x.org/f"), false);
    assert.equal(f(""), false);
  }
});

test("a card is tidied: trimmed, empty parts dropped, bad links dropped, nothing left is null", () => {
  const raw = { tasks: "  Mics on\r\nLine check  ", time: "  Arrive 8:30,\n soundcheck 8:45 ", why: "", files: [
    { label: " Setlist ", url: " https://drive.google.com/s " }, { label: "Bad", url: "javascript:alert(1)" }, { url: "https://x.org/n" }, "junk"] };
  const want = { tasks: "Mics on\nLine check", time: "Arrive 8:30, soundcheck 8:45",
    files: [{ label: "Setlist", url: "https://drive.google.com/s" }, { label: "https://x.org/n", url: "https://x.org/n" }] };
  assert.deepEqual(cleanCard(raw), want);
  assert.deepEqual(plain(R.jcClean(raw)), want); // the page and the server agree
  assert.equal(cleanCard({ tasks: "  ", files: [{ url: "javascript:x" }] }), null);
  assert.equal(R.jcClean({ tasks: "  " }), null);
  assert.equal(cleanCard("text"), null);
  assert.deepEqual(cleanCards({ Media: { Sound: { why: " " } }, Welcome: "x", Kids: { Teacher: { why: "Faith" } } }), { Kids: { Teacher: { why: "Faith" } } });
});

test("the page reads links one per line, name then link, and tasks one per line", () => {
  assert.deepEqual(plain(R.jcParseFiles("Setlist https://drive.google.com/a\nhttps://x.org/b\n- Chords: https://x.org/c -\nno link here")),
    [{ label: "Setlist", url: "https://drive.google.com/a" }, { label: "", url: "https://x.org/b" }, { label: "Chords", url: "https://x.org/c" }]);
  assert.deepEqual(plain(R.jcTasks("- Mics on\n\n2. Line check\n• Pray with the band ")), ["Mics on", "Line check", "Pray with the band"]);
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
const WELCOME = { Welcome: { Greeter: { why: "First smile people see" } } };

async function setup() {
  const s = mem();
  await s.putItem("hubLinks", { "u-hem": "Hemanth", "u-ana": "Ana" });
  await put(s, 0, {
    services: [], requests: [], slots: [],
    cfg: { leaders: { Media: "Hemanth" }, roles: { Media: { "Sun AM": ["Sound"] }, Welcome: { "Sun AM": ["Greeter"] } },
      pool: { Media: ["Ana"], Welcome: ["Ana"] }, cards: WELCOME },
  }, ADMIN);
  return { s, hem: await sess("u-hem"), ana: await sess("u-ana") };
}

test("an admin writes any team's job card; bad links are dropped on save", async () => {
  const { s } = await setup();
  const d = await get(s);
  d.cfg.cards = { Media: { Sound: { tasks: "Mics on", files: [{ label: "x", url: "javascript:alert(1)" }, { label: "Plot", url: "https://x.org/p" }] } }, Welcome: {} };
  assert.equal((await put(s, 1, d, ADMIN)).status, 200);
  assert.deepEqual((await get(s)).cfg.cards, { Media: { Sound: { tasks: "Mics on", files: [{ label: "Plot", url: "https://x.org/p" }] } } });
});

test("a team leader writes their own team's cards only; another team's are put back", async () => {
  const { s, hem } = await setup();
  const d = await get(s);
  d.cfg.cards = { Media: { Sound: { time: "Arrive 8:30" } }, Welcome: { Greeter: { why: "Changed by Hemanth" } } };
  assert.equal((await put(s, 1, d, hem)).status, 200);
  assert.deepEqual((await get(s)).cfg.cards, { Media: { Sound: { time: "Arrive 8:30" } }, ...WELCOME });
});

test("a volunteer can't change a job card", async () => {
  const { s, ana } = await setup();
  const d = await get(s);
  d.cfg.cards = { Media: { Sound: { why: "Ana's" } } };
  assert.equal((await put(s, 1, d, ana)).status, 200);
  assert.deepEqual((await get(s)).cfg.cards, WELCOME);
});

test("taking every card away leaves no cards", async () => {
  const { s } = await setup();
  const d = await get(s); d.cfg.cards = { Welcome: { Greeter: { why: "" } } };
  assert.equal((await put(s, 1, d, ADMIN)).status, 200);
  assert.equal("cards" in (await get(s)).cfg, false);
});
