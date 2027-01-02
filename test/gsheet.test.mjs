import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as gs from "../src/gsheet.js";

// The roster from a Google Sheet (Jan 3). Google is a small stand-in that keeps tabs and answers like the Sheets API.
const NOW = Date.UTC(2027, 0, 3, 6), ID = "sheet_".padEnd(44, "x");
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const pem = "-----BEGIN PRIVATE KEY-----\n" + Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64") + "\n-----END PRIVATE KEY-----\n";
const env = { GOOGLE_SHEETS_KEY: JSON.stringify({ client_email: "robot@x.iam.gserviceaccount.com", private_key: pem }) };
const slot = (d, svc, team, role, k, person) => ({ id: `${d}|${svc}|${team}|${role}|${k}`, sid: d + "|" + svc, team, role, person: person || null, status: person ? "confirmed" : "open", dirty: false });
const state = () => ({ cfg: { services: { "Sun AM": {} }, people: ["Ann", "Bob Ray", "Cy"], pool: { Welcome: ["Bob Ray", "Ann"] }, roles: { Welcome: { "Sun AM": ["Greeter", "Greeter"] } } },
  services: ["2026-12-27", "2027-01-10", "2027-01-17"].map((d) => ({ id: d + "|Sun AM", date: d, svc: "Sun AM", published: true })),
  slots: [slot("2026-12-27", "Sun AM", "Welcome", "Greeter", 0, "Ann"), slot("2027-01-10", "Sun AM", "Welcome", "Greeter", 0, "Ann"), slot("2027-01-10", "Sun AM", "Welcome", "Greeter", 1),
    slot("2027-01-17", "Sun AM", "Welcome", "Greeter", 0, "=Cy"), slot("2027-01-17", "Sun AM", "Welcome", "Greeter", 1, "Bob Ray"), slot("2027-01-17", "Sun AM", "Media", "Sound", 0)] });
function setup(shared = true) {
  gs.resetToken();
  const kv = {}, st = state(), tabs = new Map([["My notes", { id: 0, v: [["keep me"]] }]]); let n = 1;
  const store = { get: async () => ({ rev: 1, data: JSON.stringify(st) }), getItem: async (k) => kv[k] ?? null, putItem: async (k, v) => { kv[k] = JSON.parse(JSON.stringify(v)); } };
  const ok = (b, status = 200) => new Response(JSON.stringify(b), { status });
  const fetchFn = async (u, o = {}) => {
    u = String(u); if (u.includes("oauth2")) return ok({ access_token: "t", expires_in: 3600 });
    if (!shared) return ok({ error: { message: "no" } }, 403);
    if (u.includes(":batchUpdate")) { for (const r of JSON.parse(o.body).requests) {
        if (r.addSheet) tabs.set(r.addSheet.properties.title, { id: n++, v: [] });
        if (r.updateCells) { const t = [...tabs.values()].find((x) => x.id === r.updateCells.range.sheetId); t.v = r.updateCells.rows.map((w) => w.values.map((c) => (c.userEnteredValue ? c.userEnteredValue.stringValue : ""))); } } return ok({}); }
    if (u.includes("values:batchGet")) return ok({ valueRanges: new URL(u).searchParams.getAll("ranges").map((r) => ({ values: tabs.get(r.slice(1, -1)).v.map((w) => { w = w.slice(); while (w.length && !w.at(-1)) w.pop(); return w; }) })) });
    return ok({ properties: { title: "Jan roster" }, sheets: [...tabs].map(([title, t]) => ({ properties: { title, sheetId: t.id, gridProperties: { rowCount: 1000, columnCount: 26 } } })) });
  };
  const call = async (op, body) => { const url = new URL("https://x/api/gsheet" + (op ? "/" + op : "")); const r = await gs.handleGsheet(new Request(url, op ? { method: "POST", body: JSON.stringify(body || {}) } : {}), env, store, url, { now: NOW, fetchFn }); return { s: r.status, j: await r.json() }; };
  return { st, kv, tabs, call, T: () => tabs.get("Roster Sun AM").v };
}
async function filled() { const x = setup(); await x.call("connect", { url: `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0` }); const r = await x.call("fill"); assert.equal(r.s, 200); return x; }

test("the sheet gets one tab per service, from today on, and the other tabs are left alone", async () => {
  const x = await filled();
  assert.deepEqual(x.T(), [["Team", "Role", "Sun 10 Jan 2027", "Sun 17 Jan 2027"], ["Welcome", "Greeter 1", "Ann", "=Cy"], ["Welcome", "Greeter 2", "", "Bob Ray"], ["Media", "Sound", "—", ""]]);
  assert.deepEqual(x.tabs.get("My notes").v, [["keep me"]]);
  const r = await x.call("check"); assert.deepEqual([r.j.changes, r.j.problems], [[], []]);
});

test("names typed in the sheet are listed: filled, changed and deleted, any case; rows and dates may be moved", async () => {
  const x = await filled(), v = x.T();
  v[2][2] = " bob  ray"; v[2][3] = ""; v[1][2] = "Cy"; v[3][3] = "Ann";
  v.splice(1, 3, v[3], v[2], v[1]); v.forEach((r) => r.splice(2, 2, r[3], r[2]));
  const { j } = await x.call("check"), got = Object.fromEntries(j.changes.map((c) => [c.slot, [c.from, c.to, c.conflict]]));
  assert.deepEqual(got, { "2027-01-10|Sun AM|Welcome|Greeter|1": ["", "Bob Ray", false], "2027-01-10|Sun AM|Welcome|Greeter|0": ["Ann", "Cy", false], "2027-01-17|Sun AM|Welcome|Greeter|1": ["Bob Ray", "", false], "2027-01-17|Sun AM|Media|Sound|0": ["", "Ann", false] });
  assert.deepEqual(j.problems, []);
});

test("a change made in Roster is never undone by an old sheet; a spot changed in both is marked", async () => {
  const x = await filled();
  x.st.slots[1].person = "Cy"; // Roster only
  Object.assign(x.st.slots[2], { person: "Cy", status: "confirmed" }); x.T()[2][2] = "Ann"; // both
  const { j } = await x.call("check");
  assert.deepEqual(j.changes.map((c) => [c.slot, c.from, c.to, c.conflict]), [["2027-01-10|Sun AM|Welcome|Greeter|1", "Cy", "Ann", true]]);
});

test("an unknown name, a name where there is no spot, a missing row and a removed spot are said, not brought in", async () => {
  const x = await filled(), v = x.T();
  v[2][2] = "Annn"; v[3][2] = "Ann"; v.splice(1, 1); x.st.slots = x.st.slots.filter((s) => s.role !== "Sound"); v[2][3] = "Ann";
  const { j } = await x.call("check"); assert.deepEqual(j.changes, []);
  const all = j.problems.join("\n"); assert.match(all, /no one called “Annn”/); assert.match(all, /not on a spot Roster knows/); assert.match(all, /greeter 1.*missing/); assert.match(all, /removed in Roster/);
});

test("a deleted tab or date changes nothing in Roster", async () => {
  const x = await filled(); x.T().forEach((r) => r.splice(2, 1));
  let r = await x.call("check"); assert.deepEqual(r.j.changes, []); assert.match(r.j.problems.join(), /10 Jan 2027 is missing/);
  x.tabs.delete("Roster Sun AM"); r = await x.call("check"); assert.deepEqual(r.j.changes, []); assert.match(r.j.problems.join(), /not in the sheet any more/);
});

test("filling again asks first when the sheet has names Roster doesn't", async () => {
  const x = await filled(); x.T()[2][2] = "Bob Ray";
  const r = await x.call("fill"); assert.deepEqual([r.s, r.j.pending], [409, 1]); assert.equal(x.T()[2][2], "Bob Ray");
  assert.equal((await x.call("fill", { force: true })).s, 200); assert.equal(x.T()[2][2], "");
});

test("connect: a wrong link, a sheet that isn't shared, and no key each say what to do; the key is never sent out", async () => {
  const x = setup(false);
  assert.equal((await x.call("connect", { url: "https://example.com" })).s, 400);
  const r = await x.call("connect", { url: ID }); assert.equal(r.s, 403); assert.match(r.j.error, /Share it with robot@x/); assert.equal(x.kv.gsCfg, undefined);
  const g = await x.call(""); assert.equal(g.j.ready, true); assert.doesNotMatch(JSON.stringify(g.j), /PRIVATE KEY/);
  const url = new URL("https://x/api/gsheet"), none = await (await gs.handleGsheet(new Request(url), {}, { getItem: async () => null }, url)).json(); assert.equal(none.ready, false);
});

test("the Worker answers /api/gsheet to admins only", async () => {
  const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8").replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
    .replace(/"\.\/([\w-]+\.js)"/g, (m, f) => JSON.stringify(new URL("../src/" + f, import.meta.url).href));
  const { default: w } = await import("data:text/javascript," + encodeURIComponent(src)), { makeSession } = await import("../src/hub.js");
  const E = { SESSION_SECRET: "s", ROSTER: { idFromName: () => 1, get: () => ({ getItem: async () => null, putItem: async () => {} }) } };
  const go = async (c) => (await w.fetch(new Request("https://x/api/gsheet", { headers: c ? { cookie: "roster_session=" + await makeSession("s", c) } : {} }), E)).status;
  assert.equal(await go(null), 403); assert.equal(await go({ sub: "v", name: "V", role: "member" }), 403);
  assert.equal(await go({ sub: "a", name: "A", role: "member", email: "info@hyderabadchristiancenter.com" }), 200);
});
