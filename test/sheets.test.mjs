import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { saKey, saJwt, googleToken, resetSheetToken, serialToIso, isoToSerial, colName, norm, normVal, matchRow, mapTab, bookTabs, decide, vetValue, applyEdits,
  peopleIndex, sheetOp, handleSheet, protectionsFor, editorsOf, SHEET_CRON, SHEET_NAMED_ITEMS } from "../src/sheets.js";
import { renameDeep, handleRename } from "../src/rename.js";
import { makeSession } from "../src/hub.js";

/* ---------- a fake Google (token endpoint + Sheets v4), the same as scratchpad h/gsheet-stub.mjs ---------- */

const SHEET_ID = "1EurMUiLd2psZQgiEMoxImnNgFv7eFlw5cZgK_lMByFc";
const clone = (v) => JSON.parse(JSON.stringify(v));
const resp = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function letters(s) { let c = 0; for (const ch of s) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; }
function parseRange(r) {
  const m = /^(?:'((?:[^']|'')*)'|([^!]+))!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(r);
  return { tab: m[1] != null ? m[1].replace(/''/g, "'") : m[2], r0: +m[4] - 1, c0: letters(m[3]), r1: m[6] ? +m[6] - 1 : +m[4] - 1, c1: m[5] ? letters(m[5]) : letters(m[3]) };
}
function fakeGoogle(tabs, { id = SHEET_ID, title = "HCC Roster" } = {}) {
  const book = { title, sheets: tabs.map((t) => ({ sheetId: t.sheetId, title: t.title, hidden: false, rowCount: t.rowCount || 1000, colCount: t.colCount || 26, values: clone(t.values || []), notes: {} })), protections: [], formats: [], nextProt: 101 };
  const calls = [], fails = [];
  const tab = (k) => book.sheets.find((s) => s.sheetId === k || s.title === k);
  const read = (sh, g) => {
    const out = [];
    for (let r = g.r0; r <= Math.min(g.r1, sh.values.length - 1); r++) {
      const row = (sh.values[r] || []).slice(g.c0, g.c1 + 1); while (row.length && (row[row.length - 1] === "" || row[row.length - 1] == null)) row.pop(); out.push(row);
    }
    while (out.length && !out[out.length - 1].length) out.pop();
    return out;
  };
  const set = (sh, r, c, v) => { while (sh.values.length <= r) sh.values.push([]); const row = sh.values[r]; while (row.length <= c) row.push(""); row[c] = v; };
  async function fetchFn(url, init = {}) {
    const u = new URL(url), method = init.method || "GET";
    calls.push({ method, path: u.pathname, search: u.search, body: init.body ? (u.pathname.endsWith("/token") ? String(init.body) : JSON.parse(init.body)) : null });
    const f = fails.find((x) => x.times > 0 && (!x.match || x.match.test(u.pathname + u.search)));
    if (f) { f.times--; return resp(f.status, f.body || { error: { message: "nope" } }); }
    if (u.pathname.endsWith("/token")) {
      const p = new URLSearchParams(String(init.body));
      if (p.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer" || (p.get("assertion") || "").split(".").length !== 3) return resp(400, { error: "invalid_grant" });
      return resp(200, { access_token: "tok" + calls.length, expires_in: 3600, token_type: "Bearer" });
    }
    if (!/^Bearer \S+/.test((init.headers || {}).authorization || "")) return resp(401, { error: { message: "no token" } });
    const m = /\/spreadsheets\/([^/:]+)(.*)$/.exec(u.pathname);
    if (!m || decodeURIComponent(m[1]) !== id) return resp(404, { error: { message: "Requested entity was not found." } });
    const rest = m[2];
    // spreadsheets.get with ranges: the notes in them (the only grid data Roster asks for)
    if (rest === "" && method === "GET" && u.searchParams.getAll("ranges").length) return resp(200, { sheets: u.searchParams.getAll("ranges").map((r) => { const g = parseRange(r), sh = tab(g.tab), rowData = [];
      for (let i = g.r0; i <= g.r1; i++) { const values = []; for (let j = g.c0; j <= g.c1; j++) { const n = sh.notes[colName(j) + (i + 1)]; values.push(n ? { note: n } : {}); } rowData.push({ values }); }
      return { properties: { title: sh.title }, data: [{ startRow: g.r0, startColumn: g.c0, rowData }] }; }) });
    if (rest === "" && method === "GET") return resp(200, { properties: { title: book.title }, sheets: book.sheets.map((s) => ({ properties: { sheetId: s.sheetId, title: s.title, hidden: s.hidden, gridProperties: { rowCount: s.rowCount, columnCount: s.colCount } },
      ...(book.protections.some((p) => p.range.sheetId === s.sheetId) ? { protectedRanges: book.protections.filter((p) => p.range.sheetId === s.sheetId) } : {}) })) });
    // UNFORMATTED_VALUE works out a simple "=C1+7" (enough for date headers); FORMULA gives the formula as typed
    const calc = (sh, v) => { const m = typeof v === "string" && /^=([A-Z]+)(\d+)\+(\d+)$/.exec(v); if (!m) return v; const r = calc(sh, (sh.values[+m[2] - 1] || [])[letters(m[1])]); return typeof r === "number" ? r + +m[3] : v; };
    if (rest === "/values:batchGet") return resp(200, { valueRanges: u.searchParams.getAll("ranges").map((r) => { const g = parseRange(r), sh = tab(g.tab), raw = u.searchParams.get("valueRenderOption") === "UNFORMATTED_VALUE";
      const vals = sh ? read(sh, g).map((row) => (raw ? row.map((v) => calc(sh, v)) : row)) : []; return { range: r, majorDimension: "ROWS", ...(vals.length ? { values: vals } : {}) }; }) });
    if (rest === "/values:batchGetByDataFilter") { const b = JSON.parse(init.body); return resp(200, { valueRanges: b.dataFilters.map((d) => { const g = d.gridRange, sh = tab(g.sheetId); return { valueRange: { values: read(sh, { r0: g.startRowIndex, r1: g.endRowIndex - 1, c0: g.startColumnIndex, c1: g.endColumnIndex - 1 }) } }; }) }); }
    if (rest === "/values:batchUpdate") { const b = JSON.parse(init.body); for (const d of b.data) { const g = parseRange(d.range), sh = tab(g.tab); d.values.forEach((row, i) => row.forEach((v, j) => set(sh, g.r0 + i, g.c0 + j, v))); } return resp(200, {}); }
    if (rest === ":batchUpdate") {
      const replies = [], reqs = JSON.parse(init.body).requests;
      // one batch is all or nothing, as in Google: a protection that isn't there fails the whole batch
      const gone = reqs.find((q) => q.deleteProtectedRange && !book.protections.some((p) => p.protectedRangeId === q.deleteProtectedRange.protectedRangeId));
      if (gone) return resp(400, { error: { message: "Invalid requests[" + reqs.indexOf(gone) + "].deleteProtectedRange: No protected range with id: " + gone.deleteProtectedRange.protectedRangeId } });
      for (const q of reqs) {
        const k = Object.keys(q)[0], v = q[k];
        if (k === "duplicateSheet") { const s = tab(v.sourceSheetId); book.sheets.splice(v.insertSheetIndex, 0, { ...clone(s), sheetId: v.newSheetId, title: v.newSheetName }); replies.push({ duplicateSheet: { properties: { sheetId: v.newSheetId } } }); continue; }
        if (k === "updateSheetProperties") { Object.assign(tab(v.properties.sheetId), { hidden: v.properties.hidden }); replies.push({}); continue; }
        if (k === "appendDimension") { const s = tab(v.sheetId); if (v.dimension === "COLUMNS") s.colCount += v.length; else s.rowCount += v.length; replies.push({}); continue; }
        if (k === "copyPaste") { book.formats.push(v); replies.push({}); continue; }
        if (k === "addProtectedRange") { const p = { ...clone(v.protectedRange), protectedRangeId: book.nextProt++ }; book.protections.push(p); replies.push({ addProtectedRange: { protectedRange: p } }); continue; }
        if (k === "deleteProtectedRange") { book.protections = book.protections.filter((p) => p.protectedRangeId !== v.protectedRangeId); replies.push({}); continue; }
        if (k === "updateCells") {
          const s = tab(v.range.sheetId), r = v.range.startRowIndex, c = v.range.startColumnIndex, cell = v.rows[0].values[0], fl = v.fields.split(",");
          if (c >= s.colCount || r >= s.rowCount) return resp(400, { error: { message: "Range exceeds grid limits" } });
          if (fl.includes("userEnteredValue")) { const e = cell.userEnteredValue || {}; set(s, r, c, "stringValue" in e ? e.stringValue : "numberValue" in e ? e.numberValue : ""); }
          if (fl.includes("note")) { const a = colName(c) + (r + 1); if (cell.note) s.notes[a] = cell.note; else delete s.notes[a]; }
          replies.push({}); continue;
        }
        return resp(400, { error: { message: "unknown request " + k } });
      }
      return resp(200, { spreadsheetId: id, replies });
    }
    return resp(404, { error: { message: "no route" } });
  }
  return { fetchFn, book, calls, fails, tab, cell: (t, a) => { const g = parseRange("'" + t + "'!" + a); return (tab(t).values[g.r0] || [])[g.c0]; }, put: (t, a, v) => { const g = parseRange("'" + t + "'!" + a); set(tab(t), g.r0, g.c0, v); } };
}

/* ---------- the roster (the real Oct 2026 copy, as seedReal in public/index.html makes it) and the sheet laid out like the owner's ---------- */

const D = JSON.parse(readFileSync(new URL("../public/roster-data.json", import.meta.url), "utf8"));
function seedReal(D) {
  const order = Object.keys(D.services), byId = {}, services = [], slots = [], count = {};
  D.schedule.forEach((r) => { const id = r[0] + "|" + r[1]; if (!byId[id]) { byId[id] = { id, date: r[0], svc: r[1], published: true }; services.push(byId[id]); } });
  services.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : order.indexOf(a.svc) - order.indexOf(b.svc)));
  const add = (sv, team, role, person) => { const key = sv.id + "|" + team + "|" + role; count[key] = (count[key] || 0) + 1; slots.push({ id: key + "|" + (count[key] - 1), sid: sv.id, team, role, person: person || null, status: person ? "confirmed" : "open", dirty: false }); };
  const rows = {}; D.schedule.forEach((r) => { const k = r[0] + "|" + r[1]; (rows[k] = rows[k] || []).push(r); });
  services.forEach((sv) => {
    const have = {};
    (rows[sv.id] || []).forEach((r) => { add(sv, r[2], r[3], r[4]); have[r[2] + "|" + r[3]] = (have[r[2] + "|" + r[3]] || 0) + 1; });
    Object.keys(D.roles).forEach((team) => { const need = {}; (D.roles[team][sv.svc] || []).forEach((role) => { need[role] = (need[role] || 0) + 1; }); Object.keys(need).forEach((role) => { for (let i = have[team + "|" + role] || 0; i < need[role]; i++) add(sv, team, role, null); }); });
  });
  return { cfg: { services: D.services, roles: D.roles, pool: D.pool, leaders: D.leaders, people: D.people }, services, slots, requests: [], notifs: [], blockouts: {}, regularBy: {} };
}
const SUN_AM_ROWS = [["Song Service", "Worship Lead"], ["", "Guitar 1"], ["", "Guitar 2"], ["", "Singer 1"], ["", "Singer 2"], ["", "Keyboard"], ["", "Drums"], ["  Bharat", "Bass"],
  ["Media", "ProPresenter"], ["", "Lights"], ["", "Sound"], ["", "Camera/Video"], ["", "Audio Recording"], ["", "Reels"],
  ["Welcome", "Greeter 1"], ["", "Greeter 2"], ["", "Visitor Bags"], ["Welcome", "Usher (Offering) 1"], ["", "Usher (Offering) 2"], ["", "Usher (Offering) 3"],
  ["Accounting", "Usher Report 1"], ["", "Usher Report 2"], ["Altar Workers", "Altar Worker (Men) 1"], ["", "Altar Worker (Men) 2"], ["", "Altar Worker (Women) 1"], ["", "Altar Worker (Women) 2"],
  ["Kids", "Nursery (0-3)"], ["", "Children's Church (3-11) 1"], ["", "Children's Church (3-11) 2"], ["Facilities", "Door Unlock"]];
const sundays = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(from) + i * 7 * 864e5).toISOString().slice(0, 10));
const SUN_DATES = sundays("2026-10-25", 16); // to 2027-02-07, one past Roster's last
/** A grid tab holding Roster's names, filled the way the owner's sheet is. */
function gridValues(st, svc, rowsSpec, dates) {
  const values = [["Team", "Role", ...dates.map(isoToSerial)]];
  const roles = new Map(); for (const [t, by] of Object.entries(st.cfg.roles)) for (const r of by[svc] || []) { if (!roles.has(t)) roles.set(t, new Set()); roles.get(t).add(r); }
  let team = "";
  for (const [a, b] of rowsSpec) {
    if (a.trim() && st.cfg.roles[a.trim()]) team = a.trim();
    const m = matchRow(roles, team, b), row = [a, b];
    dates.forEach((d) => {
      const x = m && st.slots.filter((s) => s.sid === d + "|" + svc && s.team === m.team && s.role === m.role)[m.n];
      row.push(x && x.person && x.status !== "open" && x.status !== "declined" ? x.person : "");
    });
    while (row.length > 2 && row[row.length - 1] === "") row.pop(); // ragged, as Google returns it
    values.push(row);
  }
  return values;
}
function cleanupValues(st) {
  const v = [["HCC Clean Up Roster"], ["Whatever you do, work at it with all your heart"], ["Colossians 3:23"], [], ["Saturday", "Clean Up Team"]];
  for (const s of st.services.filter((s) => s.svc === "Sat Cleanup")) v.push([isoToSerial(s.date), st.slots.filter((x) => x.sid === s.id && x.person).map((x) => x.person).join(" & ")]);
  return v;
}
function setup({ st = seedReal(D) } = {}) {
  const g = fakeGoogle([
    { sheetId: 0, title: "Sun AM", values: gridValues(st, "Sun AM", SUN_AM_ROWS, SUN_DATES), rowCount: 40, colCount: 18 },
    { sheetId: 201, title: "Sun PM", values: gridValues(st, "Sun PM", [["Song Service", "Worship Lead"], ["", "Singer 1"], ["", "Singer 2"], ["", "Guitar"], ["", "Keyboard"], ["", "Drums"], ["Media", "ProPresenter"], ["", "Sound"]], SUN_DATES), rowCount: 30, colCount: 18 },
    { sheetId: 203, title: "Cleanup", values: cleanupValues(st), rowCount: 30, colCount: 4 },
    { sheetId: 204, title: "People", values: [["Name", "Phone"], ["Mona", "9000000001"]] },
    { sheetId: 205, title: "Status", values: [["x"]] },
  ]);
  return { st, g, s: mem(st) };
}

// Same contract as RosterStore.
function mem(state) {
  let rev = 1, text = JSON.stringify(state); const items = {};
  return {
    get: async () => ({ rev, data: text }),
    put: async (base, t) => (base !== rev ? { ok: false, rev, data: text } : ((text = t), (rev += 1), { ok: true, rev })),
    getItem: async (k) => (k in items ? clone(items[k]) : null),
    putItem: async (k, v) => { items[k] = clone(v); },
    putItems: async (o) => { for (const k of Object.keys(o)) items[k] = clone(o[k]); },
    getItems: async (keys) => Object.fromEntries(keys.filter((k) => k in items).map((k) => [k, clone(items[k])])),
    deleteKeys: async (keys) => { for (const k of keys) delete items[k]; },
    state: () => JSON.parse(text), rev: () => rev, items,
  };
}

const NOW = Date.UTC(2026, 11, 1, 6, 0); // Tue 1 Dec 2026, 11:30 in India
let KEY_JSON, PUBLIC_KEY;
{
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const der = Buffer.from(await crypto.subtle.exportKey("pkcs8", kp.privateKey)).toString("base64");
  KEY_JSON = JSON.stringify({ type: "service_account", client_email: "roster-sheets@test-project.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\n" + der.match(/.{1,64}/g).join("\n") + "\n-----END PRIVATE KEY-----\n" });
  PUBLIC_KEY = kp.publicKey;
}
const ENV = () => ({ GOOGLE_SA_KEY: KEY_JSON });
const op = (s, g, name, args = {}, now = NOW) => sheetOp(s, ENV(), name, { by: "Ryan", ...args }, { now, fetchFn: g.fetchFn });
const slot = (st, id) => st.slots.find((x) => x.id === id);
const writesOf = (g) => g.calls.filter((c) => c.method === "POST" && !c.path.endsWith("/token"));
async function connect(s, g, now = NOW) { resetSheetToken(); const r = await op(s, g, "connect", { url: "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/edit?usp=sharing" }, now); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; }
async function twoWay(s, g, now = NOW) { await connect(s, g, now); const r = await op(s, g, "put", { mode: "twoway", confirm: true, rosterWinsRest: true }, now); assert.equal(r.status, 200, JSON.stringify(r.body)); g.calls.length = 0; }
const SID = "2026-12-06|Sun AM";

/* ---------- key, JWT, token ---------- */

test("the JWT is RS256 with the spreadsheets scope only, signed by the key; the token is cached until 5 minutes before it ends", async () => {
  const sa = saKey(ENV());
  assert.equal(sa.email, "roster-sheets@test-project.iam.gserviceaccount.com");
  const jwt = await saJwt(sa, 1764560000), [h, c, sig] = jwt.split(".");
  const dec = (x) => JSON.parse(Buffer.from(x, "base64url").toString());
  assert.deepEqual(dec(h), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(dec(c), { iss: sa.email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: 1764560000, exp: 1764563600 });
  assert.ok(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", PUBLIC_KEY, Buffer.from(sig, "base64url"), new TextEncoder().encode(h + "." + c)));
  resetSheetToken();
  const s = mem({}), g = fakeGoogle([]);
  const t1 = await googleToken(s, ENV(), sa, { now: NOW, fetchFn: g.fetchFn });
  assert.equal(await googleToken(s, ENV(), sa, { now: NOW + 50 * 60e3, fetchFn: g.fetchFn }), t1);
  resetSheetToken(); // a new isolate: the store's copy is used
  assert.equal(await googleToken(s, ENV(), sa, { now: NOW + 50 * 60e3, fetchFn: g.fetchFn }), t1);
  assert.equal(g.calls.length, 1);
  assert.notEqual(await googleToken(s, ENV(), sa, { now: NOW + 56 * 60e3, fetchFn: g.fetchFn }), t1);
  assert.equal(g.calls.length, 2);
  assert.equal(new URLSearchParams(g.calls[0].body).get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
});

test("no key or a broken key: not ready, and nothing is fetched", async () => {
  for (const env of [{}, { GOOGLE_SA_KEY: "{" }, { GOOGLE_SA_KEY: JSON.stringify({ client_email: "x@y" }) }]) assert.equal(saKey(env), null);
  const { s, g } = setup();
  const v = await sheetOp(s, {}, "view", {}, { now: NOW, fetchFn: g.fetchFn });
  assert.equal(v.ready, false); assert.deepEqual(v.missing, ["GOOGLE_SA_KEY"]); assert.equal(v.saEmail, "");
  await s.putItem("sheetCfg", { id: SHEET_ID, mode: "twoway" });
  const r = await sheetOp(s, {}, "cron", {}, { now: NOW, fetchFn: g.fetchFn });
  assert.equal(r.skipped, "key"); assert.equal(g.calls.length, 0);
});

/* ---------- reading the owner's layout ---------- */

test("dates are Sheets serial numbers", () => {
  assert.equal(serialToIso(46320), "2026-10-25"); assert.equal(isoToSerial("2026-10-25"), 46320); assert.equal(serialToIso(25569), "1970-01-01");
  assert.equal(colName(0), "A"); assert.equal(colName(25), "Z"); assert.equal(colName(26), "AA");
  assert.equal(norm(" Mona  K "), "mona k"); assert.equal(normVal("Prasanna &  deepak", true), normVal("Deepak & Prasanna", true)); assert.equal(normVal("-"), "");
});

test("rows: the team's first row names it, a leader's note isn't a team, Welcome's ushers are Roster's Ushers, Guitar 1 is its own role", () => {
  const { st } = setup(), g = setup().g;
  const meta = { sheets: g.book.sheets.map((x) => ({ properties: { sheetId: x.sheetId, title: x.title, gridProperties: { rowCount: x.rowCount, columnCount: x.colCount } } })) };
  const tabs = bookTabs(meta, st);
  assert.deepEqual(tabs.synced.map((t) => [t.name, t.kind, t.svc]), [["Sun AM", "grid", "Sun AM"], ["Sun PM", "grid", "Sun PM"], ["Cleanup", "cleanup", "Sat Cleanup"]]);
  assert.deepEqual(tabs.notSynced, ["People", "Status"]);
  const m = mapTab(tabs.synced[0], g.tab("Sun AM").values, st, "2026-12-01");
  const at = (a) => m.cells.find((c) => c.key === "Sun AM!" + a);
  // column D is 2026-11-01 (past: never read); column I is 2026-12-06
  assert.equal(m.cells.some((c) => c.date < "2026-12-01"), false);
  assert.equal(at("I3").id, SID + "|Song Service|Guitar 1|0");
  assert.equal(at("I6").id, SID + "|Song Service|Singer|1");
  assert.equal(at("I9").id, SID + "|Song Service|Bass|0"); // "  Bharat" in column A: still Song Service
  assert.equal(at("I19").id, SID + "|Ushers|Usher (Offering)|0"); // sheet "Welcome" + Usher (Offering) 1
  assert.equal(at("I21"), undefined); // Usher (Offering) 3: Roster has two
  assert.equal(at("I22"), undefined); // Accounting rows: not in Roster
  assert.equal(at("I2").raw, "Bharat");
  const texts = m.unmatched.map((u) => u.text);
  assert.ok(texts.includes("Accounting · Usher Report 1: not in Roster"));
  assert.ok(texts.includes("No service in Roster on Sun 7 Feb"));
  assert.ok(texts.includes("Not in the sheet: Ushers Usher (Door) (Sunday Morning)"));
  assert.equal(texts.some((t) => /Bharat/.test(t)), false);
  // ragged rows: a short row's later dates are blank, not missing
  const bass = m.cells.filter((c) => c.role === "Bass"); assert.equal(bass.length, 9); assert.ok(bass.every((c) => (c.raw ?? "") === ""));
  // Cleanup: "Deepak & Prasanna" covers the service's two spots
  const cl = mapTab(tabs.synced[2], g.tab("Cleanup").values, st, "2026-12-01");
  assert.equal(cl.cells[0].date, "2026-12-05"); assert.equal(cl.cells[0].ids.split(",").length, 2); assert.equal(cl.cells[0].cell, "B11"); assert.equal(cl.cells[0].joined, true);
  assert.equal(matchRow(new Map([["Media", new Set(["Sound"])]]), "Media", "Sound 2").n, 1);
  assert.equal(matchRow(new Map([["Media", new Set(["Sound"])], ["Kids", new Set(["Sound"])]]), "Welcome", "Sound"), null); // two teams: no guess
});

test("the 3-way rule: Roster wins a true conflict, and no agreed value means Roster's", () => {
  assert.equal(decide("mona", "mona", undefined), "same");
  assert.equal(decide("gracie", "mona", "gracie"), "out");
  assert.equal(decide("navya", "mona", "mona"), "in");
  assert.equal(decide("navya", "nirmal", "mona"), "conflict");
  assert.equal(decide("", "mona", undefined), "out");
  // no agreed value: a name is never written over (an admin settles two names; an open spot takes the sheet's)
  assert.equal(decide("navya", "mona", undefined), "diff");
  assert.equal(decide("navya", "", undefined), "in");
});

test("names: exact spelling from Roster, unknown and formula refused, outside the team warned, a request blocks", () => {
  const st = seedReal(D), idx = peopleIndex(st, { h1: { name: "Sudha", status: "removed" } });
  const cell = { ids: SID + "|Media|Sound|0", joined: false, team: "Media" };
  assert.deepEqual(vetValue(" nirmal ", cell, st, idx, new Set()), { ok: true, persons: ["Nirmal"], warn: "" });
  assert.equal(vetValue("Deepk", cell, st, idx, new Set()).code, "unknown");
  assert.equal(vetValue("=A1", cell, st, idx, new Set()).code, "formula");
  assert.equal(vetValue("Sudha", cell, st, idx, new Set()).code, "unknown"); // removed in HCC Hub
  assert.match(vetValue("Angel", cell, st, idx, new Set()).warn, /Angel doesn't usually serve on Media/);
  assert.equal(vetValue("Nirmal", cell, st, idx, new Set([SID + "|Media|Sound|0"])).code, "request");
  assert.deepEqual(vetValue("", cell, st, idx, new Set()).persons, [null]);
  const two = { ids: "a,b", joined: true, team: "" };
  assert.equal(vetValue("Mona & Paul & Deepak", two, { ...st, slots: [] }, idx, new Set()).code, "many");
  const st2 = { cfg: { people: ["Mona", "mona"] } };
  assert.equal(vetValue("MONA", cell, st2, peopleIndex(st2), new Set()).code, "unknown");
  const s3 = { slots: [{ id: "x", person: "Mona", status: "confirmed", dirty: false }] };
  assert.deepEqual(applyEdits(s3, [{ cell: { ids: "x" }, persons: [null] }]), [{ slotId: "x", before: { person: "Mona", status: "confirmed", dirty: false }, after: { person: null, status: "open" } }]);
  assert.deepEqual(s3.slots[0], { id: "x", person: null, status: "open", dirty: true });
});

/* ---------- compare only ---------- */

test("connect: compare only reads, lists the differences, and writes nothing anywhere", async () => {
  const { s, g } = setup();
  g.put("Sun AM", "I5", "Mona K"); // Singer 1 on 6 Dec: Roster has Mona; the sheet a person Roster doesn't know
  g.put("Sun AM", "I12", "Navya"); // Media Sound: Roster has Nirmal
  g.put("Sun AM", "D12", "Navya"); // 1 Nov: past, never read
  const rev = s.rev(), body = await connect(s, g);
  assert.deepEqual(body.found, ["Sun AM", "Sun PM", "Cleanup"]); assert.deepEqual(body.notSynced, ["People", "Status"]); assert.equal(body.title, "HCC Roster");
  assert.equal(body.diffs, 2);
  assert.equal(writesOf(g).length, 0); assert.equal(s.rev(), rev);
  const v = await op(s, g, "view");
  assert.equal(v.sheet.mode, "compare"); assert.equal(v.saEmail, "roster-sheets@test-project.iam.gserviceaccount.com");
  const d = v.diffs.find((x) => x.cell === "I12");
  assert.deepEqual({ sheet: d.sheet, app: d.app, team: d.team, label: d.label, date: d.date, canUseSheet: d.canUseSheet }, { sheet: "Navya", app: "Nirmal", team: "Media", label: "Sound", date: "2026-12-06", canUseSheet: true });
  assert.equal(d.key, "Sun AM!I12"); assert.equal(d.id, undefined);
  const bad = v.diffs.find((x) => x.cell === "I5"); assert.equal(bad.canUseSheet, false); assert.match(bad.why, /isn't anyone in Roster/);
  assert.deepEqual(v.sheet.tabs.map((t) => [t.name, t.first, t.last]), [["Sun AM", "2026-10-25", "2027-02-07"], ["Sun PM", "2026-10-25", "2027-02-07"], ["Cleanup", "2026-10-31", "2027-01-30"]]);
  assert.ok(v.unmatched.some((u) => u.text === "Accounting · Usher Report 1: not in Roster"));
  // a second connect is refused; a bad link too
  assert.equal((await op(s, g, "connect", { url: "https://docs.google.com/spreadsheets/d/" + SHEET_ID })).status, 409);
  assert.equal((await op(mem({}), g, "connect", { url: "https://example.com/x" })).status, 400);
});

test("connect: a sheet not shared with Roster gives the share message", async () => {
  const { s, g } = setup(); resetSheetToken();
  const r = await op(s, g, "connect", { url: "https://docs.google.com/spreadsheets/d/1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/edit" });
  assert.equal(r.status, 403); assert.equal(r.body.error, "Share the sheet with roster-sheets@test-project.iam.gserviceaccount.com as Editor, then try again.");
});

test("settle a difference: Use sheet makes a draft (not published, nobody told); Use Roster writes the cell after a hidden backup", async () => {
  const { s, g } = setup();
  g.put("Sun AM", "I12", "Navya"); g.put("Sun AM", "I13", "Mona");
  await connect(s, g);
  const pub = s.state().services.find((x) => x.id === SID).published;
  let r = await op(s, g, "resolve", { key: "Sun AM!I12", use: "sheet" });
  assert.equal(r.status, 200); assert.equal(r.body.imported, 1); assert.equal(r.body.wrote, 0);
  const st = s.state(), x = slot(st, SID + "|Media|Sound|0");
  assert.deepEqual({ person: x.person, status: x.status, dirty: x.dirty }, { person: "Navya", status: "confirmed", dirty: true });
  assert.equal(st.services.find((v) => v.id === SID).published, pub); assert.deepEqual(st.notifs, []);
  assert.equal(writesOf(g).length, 0);
  r = await op(s, g, "resolve", { key: "Sun AM!I13", use: "roster" });
  assert.equal(r.body.wrote, 1);
  const req = writesOf(g)[0].body.requests;
  assert.deepEqual(Object.keys(req[0]), ["duplicateSheet"]); assert.equal(req[0].duplicateSheet.newSheetName, "Roster backup Sun AM 2026-12-01");
  assert.deepEqual(req[1].updateSheetProperties.properties.hidden, true);
  assert.deepEqual(req[2].updateCells.rows[0].values[0], { userEnteredValue: { stringValue: "Varun" } }); assert.equal(req[2].updateCells.fields, "userEnteredValue");
  assert.equal(g.cell("Sun AM", "I13"), "Varun");
  assert.equal(g.tab("Roster backup Sun AM 2026-12-01").cell === undefined, true); assert.equal(g.tab("Roster backup Sun AM 2026-12-01").values[12][8], "Mona"); // the backup holds the old value
  const v = await op(s, g, "view"); assert.equal(v.diffs.length, 0); assert.deepEqual(v.drafts, [{ sid: SID, date: "2026-12-06", svc: "Sun AM", svcName: "Sunday Morning", n: 1 }]);
  // a second write to the same tab makes no second backup
  g.put("Sun AM", "I14", "Mona"); await op(s, g, "sync"); g.calls.length = 0;
  await op(s, g, "resolve", { key: "Sun AM!I14", use: "roster" });
  assert.equal(writesOf(g)[0].body.requests.some((q) => q.duplicateSheet), false);
});

test("settle all: Use sheet for all skips what can't come in; a value changed since is not settled blind", async () => {
  const { s, g } = setup();
  g.put("Sun AM", "I12", "Navya"); g.put("Sun AM", "J12", "Deepk");
  await connect(s, g);
  assert.equal((await op(s, g, "resolve", { all: "sheet" })).status, 400);
  g.put("Sun AM", "I12", "Varun"); // changed after the admin looked
  const r = await op(s, g, "resolve", { all: "sheet", confirm: true });
  assert.equal(r.body.imported, 0); assert.deepEqual(r.body.skipped, [{ key: "Sun AM!I12", why: "Changed in the sheet since. Look again." }]);
  const v = await op(s, g, "view"); assert.deepEqual(v.diffs.map((d) => [d.cell, d.sheet]).sort(), [["I12", "Varun"], ["J12", "Deepk"]]);
});

/* ---------- two-way ---------- */

test("two-way needs the differences settled, or Roster wins the rest", async () => {
  const { s, g } = setup();
  g.put("Sun AM", "I12", "Navya");
  await connect(s, g);
  assert.equal((await op(s, g, "put", { mode: "twoway" })).status, 400);
  const r = await op(s, g, "put", { mode: "twoway", confirm: true });
  assert.equal(r.status, 409); assert.equal(r.body.diffs, 1); assert.match(r.body.error, /Settle the 1 difference first/);
  const ok = await op(s, g, "put", { mode: "twoway", confirm: true, rosterWinsRest: true });
  assert.equal(ok.status, 200); assert.equal(ok.body.mode, "twoway"); assert.equal(ok.body.wrote, 1);
  assert.equal(g.cell("Sun AM", "I12"), "Nirmal");
});

test("two-way: a sheet edit becomes a draft; a Roster edit goes into the sheet; both on one cell: Roster wins with a note", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  const rev = s.rev();
  g.put("Sun AM", "I12", "navya "); // sheet edit
  let st = s.state(); slot(st, SID + "|Media|Lights|0").person = "Varun"; slot(st, SID + "|Media|Lights|0").dirty = true; await s.put(s.rev(), JSON.stringify(st)); // Roster edit
  let r = await op(s, g, "sync");
  assert.equal(r.ok, true); assert.equal(r.imported, 1); assert.equal(r.wrote, 1); assert.equal(s.rev(), rev + 2);
  st = s.state();
  assert.deepEqual([slot(st, SID + "|Media|Sound|0").person, slot(st, SID + "|Media|Sound|0").dirty], ["Navya", true]);
  assert.equal(g.cell("Sun AM", "I11"), "Varun");
  assert.equal(g.calls.filter((c) => c.path.endsWith("/values:batchGet")).length, 2); // the read, then the recheck before writing
  // nothing changed: one read, no write
  g.calls.length = 0; r = await op(s, g, "sync");
  assert.equal(r.imported + r.wrote, 0); assert.equal(writesOf(g).length, 0); assert.equal(g.calls.filter((c) => c.path.endsWith("/values:batchGet")).length, 1);
  // conflict: both changed the same spot
  g.put("Sun AM", "I13", "Joshua"); st = s.state(); slot(st, SID + "|Media|Camera/Video|0").person = "Nishal"; await s.put(s.rev(), JSON.stringify(st));
  r = await op(s, g, "sync");
  assert.equal(r.conflicts, 1); assert.equal(g.cell("Sun AM", "I13"), "Nishal"); assert.equal(slot(s.state(), SID + "|Media|Camera/Video|0").person, "Nishal");
  assert.match(g.tab("Sun AM").notes.I13, /^Roster: Sheet said "Joshua"\. Roster kept "Nishal"/);
  const v = await op(s, g, "view"), iss = v.issues.find((i) => i.kind === "conflict");
  assert.equal(iss.key, "Sun AM!I13"); assert.equal(iss.canUseSheet, true);
  // Use sheet value: Joshua comes in as a draft and goes back into the cell; the note goes
  const u = await op(s, g, "issue", { key: "Sun AM!I13", action: "useSheet" });
  assert.equal(u.body.result, "applied"); assert.equal(slot(s.state(), SID + "|Media|Camera/Video|0").person, "Joshua");
  assert.equal(g.cell("Sun AM", "I13"), "Joshua"); assert.equal(g.tab("Sun AM").notes.I13, undefined);
});

test("two-way: an unknown name or a formula is refused with a note, once; fixing it brings it in; outside the team is a warning", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  g.put("Sun AM", "I12", "Deepk"); g.put("Sun AM", "J12", "=A1"); g.put("Sun AM", "K12", "Angel");
  let r = await op(s, g, "sync");
  assert.equal(r.refused, 2); assert.equal(r.imported, 1); assert.equal(r.warned, 1);
  assert.equal(slot(s.state(), SID + "|Media|Sound|0").person, "Nirmal"); // nothing imported
  assert.equal(g.cell("Sun AM", "I12"), "Deepk"); // the typed value stays, with a note
  assert.match(g.tab("Sun AM").notes.I12, /"Deepk" isn't anyone in Roster/); assert.match(g.tab("Sun AM").notes.J12, /Formulas aren't read/);
  assert.match(g.tab("Sun AM").notes.K12, /Angel doesn't usually serve on Media/);
  g.calls.length = 0; r = await op(s, g, "sync");
  assert.equal(r.refused, 0); assert.equal(writesOf(g).length, 0); // notes unchanged: nothing rewritten
  g.put("Sun AM", "I12", "Jayanth");
  r = await op(s, g, "sync");
  assert.equal(r.imported, 1); assert.equal(slot(s.state(), SID + "|Media|Sound|0").person, "Jayanth"); assert.equal(g.tab("Sun AM").notes.I12, undefined);
  const v = await op(s, g, "view"); assert.deepEqual(v.issues.map((i) => i.kind).sort(), ["refused", "warn"]);
  assert.equal((await op(s, g, "issue", { key: "Sun AM!K12", action: "dismiss" })).body.result, "dismissed");
  await op(s, g, "sync"); assert.equal(g.tab("Sun AM").notes.K12, undefined);
  // OK on a refused name that is still in the sheet: it stays off the list, its note goes, and the next syncs don't refuse it again
  assert.equal((await op(s, g, "issue", { key: "Sun AM!J12", action: "dismiss" })).body.result, "dismissed");
  r = await op(s, g, "sync"); assert.equal(r.refused, 0); assert.equal(g.tab("Sun AM").notes.J12, undefined);
  r = await op(s, g, "sync"); assert.equal(r.refused, 0); assert.equal((await op(s, g, "view")).issues.length, 0);
  // a new value there is looked at afresh
  g.put("Sun AM", "J12", "Nobodyxyz"); r = await op(s, g, "sync"); assert.equal(r.refused, 1); assert.match(g.tab("Sun AM").notes.J12, /"Nobodyxyz" isn't anyone/);
});

test("two-way: a cleared cell opens the spot; Cleanup's two names fill its two spots", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  g.put("Sun AM", "I2", "");
  const row = g.tab("Cleanup").values.findIndex((r) => r[0] === isoToSerial("2026-12-05"));
  g.tab("Cleanup").values[row][1] = "Mona & paul";
  const r = await op(s, g, "sync");
  assert.equal(r.imported, 2);
  const st = s.state();
  assert.deepEqual([slot(st, SID + "|Song Service|Worship Lead|0").person, slot(st, SID + "|Song Service|Worship Lead|0").status], [null, "open"]);
  assert.deepEqual(st.slots.filter((x) => x.sid === "2026-12-05|Sat Cleanup").map((x) => [x.person, x.dirty]), [["Mona", true], ["Paul", true]]);
});

test("mass-change guard: a big paste is held; Bring in imports it, Ignore puts Roster's names back", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  const rows = g.tab("Sun AM").values;
  for (let r = 10; r <= 15; r++) for (let c = 8; c <= 11; c++) rows[r - 1][c] = "Mona"; // 24 Media cells, 6 Dec to 27 Dec
  const rev = s.rev();
  let r = await op(s, g, "sync");
  assert.equal(r.held, 24); assert.equal(r.imported, 0); assert.equal(s.rev(), rev);
  let v = await op(s, g, "view"); assert.equal(v.held.n, 24); assert.equal(v.held.text, "Big change from the sheet (24 cells). Check it.");
  r = await op(s, g, "held", { action: "bring" });
  assert.equal(r.body.imported, 24); assert.equal(slot(s.state(), SID + "|Media|Sound|0").person, "Mona");
  assert.equal((await op(s, g, "view")).held, null);
  // again, ignored this time
  for (let r2 = 10; r2 <= 15; r2++) for (let c = 8; c <= 11; c++) rows[r2 - 1][c] = "Paul";
  await op(s, g, "sync");
  r = await op(s, g, "held", { action: "ignore" });
  assert.equal(r.body.wrote, 24); assert.equal(g.cell("Sun AM", "I12"), "Mona"); assert.equal(slot(s.state(), SID + "|Media|Sound|0").person, "Mona");
  assert.equal((await op(s, g, "held", { action: "bring" })).status, 400);
});

test("two-way adds a date column at the right end for a Roster service after the sheet's last date", async () => {
  const st = seedReal(D);
  st.services.push({ id: "2027-02-14|Sun AM", date: "2027-02-14", svc: "Sun AM", published: true });
  st.slots.push({ id: "2027-02-14|Sun AM|Media|Sound|0", sid: "2027-02-14|Sun AM", team: "Media", role: "Sound", person: "Nirmal", status: "confirmed", dirty: false });
  const { s, g } = setup({ st }); await twoWay(s, g);
  const r = await op(s, g, "sync");
  assert.equal(r.ok, true);
  const q = writesOf(g)[0].body.requests;
  assert.deepEqual(q.find((x) => x.appendDimension).appendDimension, { sheetId: 0, dimension: "COLUMNS", length: 1 });
  assert.equal(q.find((x) => x.copyPaste).copyPaste.pasteType, "PASTE_FORMAT");
  assert.equal(g.cell("Sun AM", "S1"), isoToSerial("2027-02-14")); assert.equal(g.cell("Sun AM", "S12"), "Nirmal");
  assert.ok(q.findIndex((x) => x.appendDimension) < q.findIndex((x) => x.updateCells && x.updateCells.range.startRowIndex === 11)); // structure first
  g.calls.length = 0; await op(s, g, "sync"); assert.equal(writesOf(g).length, 0); // added once
});

test("undo puts back only spots still as the sync left them; a second undo is refused; the next sync fixes the sheet", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  g.put("Sun AM", "I12", "Navya"); g.put("Sun AM", "I11", "Varun");
  const r = await op(s, g, "sync"); assert.equal(r.imported, 2);
  let st = s.state(); slot(st, SID + "|Media|Lights|0").person = "Joshua"; await s.put(s.rev(), JSON.stringify(st)); // changed since in Roster
  const u = await op(s, g, "undo", { run: r.run });
  assert.equal(u.body.restored, 1); assert.deepEqual(u.body.skipped, [{ slotId: SID + "|Media|Lights|0", why: "changed since in Roster" }]);
  st = s.state(); assert.deepEqual([slot(st, SID + "|Media|Sound|0").person, slot(st, SID + "|Media|Sound|0").dirty], ["Nirmal", false]);
  assert.equal(g.cell("Sun AM", "I12"), "Nirmal"); assert.equal(g.cell("Sun AM", "I11"), "Joshua");
  assert.equal((await op(s, g, "undo", { run: r.run })).status, 409);
  const v = await op(s, g, "view"); assert.deepEqual(v.runs.find((x) => x.run === r.run).undone.restored, 1);
});

test("leader lock: each team's rows from today's column on, editable by Roster, admins and that team's leaders", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  await s.putItem("contacts", { Minal: { email: "Minal@Example.com", phone: "9000000001" }, Bharat: { phone: "9" } });
  const r = await op(s, g, "put", { lock: true });
  assert.equal(r.body.lock, true);
  const media = g.book.protections.find((p) => p.range.sheetId === 0 && /Media/.test(p.description));
  assert.deepEqual(media.range, { sheetId: 0, startRowIndex: 9, endRowIndex: 15, startColumnIndex: 8 });
  assert.equal(media.warningOnly, false);
  assert.deepEqual(media.editors.users, ["roster-sheets@test-project.iam.gserviceaccount.com", "info@hyderabadchristiancenter.com", "minal@example.com"]);
  const cl = g.book.protections.find((p) => p.range.sheetId === 203); assert.equal(cl.range.startColumnIndex, 1); assert.equal(cl.range.endColumnIndex, 2);
  const n = g.book.protections.length;
  g.calls.length = 0; await op(s, g, "sync"); assert.equal(writesOf(g).length, 0); assert.equal(g.book.protections.length, n); // unchanged: not redone
  const v = await op(s, g, "view"), song = v.editors.teams.find((t) => t.team === "Song Service");
  assert.deepEqual(song.noEmail, ["Bharat"]);
  await op(s, g, "put", { lock: false }); assert.equal(g.book.protections.length, 0);
});

test("pause after 3 failures to open the sheet; a bad key is one global error; Resume clears the pause", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  g.fails.push({ status: 403, times: 3, match: /spreadsheets\/1Eur/ });
  for (let i = 0; i < 3; i++) assert.equal((await op(s, g, "sync")).ok, false);
  let v = await op(s, g, "view"); assert.match(v.sheet.paused, /Is it still shared with roster-sheets@/);
  assert.equal((await op(s, g, "cron")).skipped, "paused");
  await op(s, g, "put", { resume: true });
  assert.equal((await op(s, g, "sync")).ok, true);
  g.fails.push({ status: 429, times: 5, match: /spreadsheets\/1Eur/ });
  for (let i = 0; i < 4; i++) await op(s, g, "sync");
  assert.equal((await op(s, g, "view")).sheet.paused, ""); g.fails.length = 0;
  resetSheetToken(); await s.deleteKeys(["gTok"]);
  g.fails.push({ status: 400, times: 1, match: /\/token/, body: { error: "invalid_grant" } });
  const r = await op(s, g, "sync"); assert.equal(r.kind, "key");
  v = await op(s, g, "view"); assert.match(v.keyError, /invalid_grant/); assert.equal(v.sheet.paused, "");
  await op(s, g, "sync"); assert.equal((await op(s, g, "view")).keyError, "");
  assert.equal((await op(s, g, "view")).runs[0].ok, true);
});

test("rename: the sync's undo, issues and log follow the new name; what the sheet shows is then written", async () => {
  assert.deepEqual(SHEET_NAMED_ITEMS.includes("sheetBase"), false);
  const { s, g } = setup(); await twoWay(s, g);
  g.put("Sun AM", "I12", "Navya"); const r = await op(s, g, "sync");
  const cookie = "roster_session=" + (await makeSession("test-secret", { sub: "a", name: "Office", role: "member", email: "info@hyderabadchristiancenter.com" }));
  const res = await handleRename(new Request("https://x/api/rename", { method: "POST", headers: { cookie }, body: JSON.stringify({ from: "Navya", to: "Navya R" }) }), s, { HUB_PROJECT_ID: "p", SESSION_SECRET: "test-secret" });
  assert.equal(res.status, 200);
  assert.equal((await s.getItem("sheetUndo"))[0].edits[0].after.person, "Navya R");
  await op(s, g, "sync"); assert.equal(g.cell("Sun AM", "I12"), "Navya R");
  assert.equal((await op(s, g, "undo", { run: r.run })).body.restored, 1);
  assert.deepEqual(renameDeep({ a: "Navya" }, "Navya", "N"), { a: "N" });
});

test("busy: a second sync while one runs is skipped", async () => {
  const { s, g } = setup(); await connect(s, g);
  await s.putItem("sheetLock", { until: NOW + 60e3 });
  assert.equal((await op(s, g, "sync")).skipped, "busy");
  assert.equal((await op(s, g, "sync", {}, NOW + 200e3)).ok, true);
});

test("privacy: nothing written to the sheet holds a phone or an email", async () => {
  const { s, g } = setup(); await s.putItem("contacts", { Mona: { phone: "9000000001", email: "mona@example.com" } });
  await twoWay(s, g);
  g.put("Sun AM", "I12", "Navya"); g.put("Sun AM", "J12", "Deepk"); g.put("Sun AM", "I13", "Joshua");
  const st = s.state(); slot(st, SID + "|Media|Camera/Video|0").person = "Mona"; await s.put(s.rev(), JSON.stringify(st));
  await op(s, g, "sync");
  const text = JSON.stringify(writesOf(g).map((c) => c.body.requests.filter((q) => q.updateCells)));
  assert.doesNotMatch(text, /9000000001|mona@example\.com/);
});

/* ---------- routes and the cron ---------- */

test("routes: admins only; leaders get the sheet link; volunteers get 403", async () => {
  const { s, g } = setup(); await connect(s, g);
  const env = { ...ENV(), HUB_PROJECT_ID: "p", SESSION_SECRET: "test-secret" };
  await s.putItem("hubLinks", { u1: "Minal", u2: "Mona" });
  const ck = async (sub, email) => ({ cookie: "roster_session=" + (await makeSession("test-secret", { sub, name: sub, role: "member", ...(email ? { email } : {}) })) });
  const call = async (h, method, path, body) => { const r = await handleSheet(new Request("https://x" + path, { method, headers: h, body: body && method !== "GET" ? JSON.stringify(body) : undefined }), env, s, new URL("https://x" + path), { now: NOW, fetchFn: g.fetchFn }); return { s: r.status, j: await r.json() }; };
  const admin = await ck("a", "info@hyderabadchristiancenter.com"), leader = await ck("u1"), vol = await ck("u2");
  for (const [m, p] of [["GET", "/api/sheet"], ["PUT", "/api/sheet"], ["POST", "/api/sheet/sync"], ["POST", "/api/sheet/connect"], ["POST", "/api/sheet/resolve"], ["POST", "/api/sheet/undo"], ["POST", "/api/sheet/disconnect"]]) {
    assert.deepEqual(await call(leader, m, p, {}), { s: 403, j: { ok: false, error: "Admins only" } }, p);
    assert.equal((await call({}, m, p, {})).s, 403);
  }
  assert.deepEqual(await call(leader, "GET", "/api/sheet/link"), { s: 200, j: { url: "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/edit", title: "HCC Roster" } });
  assert.equal((await call(vol, "GET", "/api/sheet/link")).s, 403);
  assert.equal((await call(admin, "GET", "/api/sheet/link")).s, 200);
  const v = await call(admin, "GET", "/api/sheet"); assert.equal(v.s, 200); assert.equal(v.j.sheet.title, "HCC Roster");
  assert.equal((await call(admin, "POST", "/api/sheet/sync", {})).j.ok, true);
  assert.deepEqual(await call(admin, "POST", "/api/sheet/disconnect", {}), { s: 200, j: { ok: true } });
  assert.equal((await call(admin, "GET", "/api/sheet")).j.sheet, null);
  assert.equal(await s.getItem("sheetBase"), null);
  assert.deepEqual((await call(leader, "GET", "/api/sheet/link")).j, { url: "", title: "" });
});

const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/(sevenshifts|hub|hubpeople|auth|rename|wa)\.js"/g, (m, n) => JSON.stringify(new URL("../src/" + n + ".js", import.meta.url).href));
const worker = await import("data:text/javascript," + encodeURIComponent(src));

test("cron: the sheet's */5 only syncs the sheet; every other cron is the WhatsApp heartbeat; the route is wired", async () => {
  assert.equal(SHEET_CRON, "*/5 * * * *");
  const wr = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"); assert.match(wr, /"crons": \["\*\/15 \* \* \* \*", "\*\/5 \* \* \* \*"\]/);
  const ticks = [], ops = [], waits = [], stub = { waTick: async (n) => { ticks.push(n); return {}; }, sheetOp: async (o) => { ops.push(o); return { ok: false, skipped: "off" }; } };
  const env = { ROSTER: { idFromName: () => "hcc", get: () => stub } };
  await worker.default.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil: (p) => waits.push(p) });
  await worker.default.scheduled({ cron: "*/15 * * * *" }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual(ops, ["cron"]); assert.equal(ticks.length, 1);
  assert.equal(typeof worker.RosterStore.prototype.sheetOp, "function");
  const s = mem({}), env2 = { HUB_PROJECT_ID: "p", SESSION_SECRET: "s", ROSTER: { idFromName: () => "hcc", get: () => s } };
  assert.equal((await worker.default.fetch(new Request("https://x/api/sheet"), env2)).status, 403);
  // the editors list for the lock card: emails from contacts, admins from the admins list
  const e = await editorsOf(mem({}), seedReal(D), "sa@x"); assert.ok(e.teams.find((t) => t.team === "Media").leaders.includes("Minal"));
  assert.deepEqual(protectionsFor([], e), []);
});

/* ---------- review fixes (Dec 1) ---------- */

test("two-way, a spot never in step: no name is written over; an open Roster spot takes the sheet's name; two names wait for an admin", async () => {
  const { s, g } = setup();
  g.put("Sun AM", "R2", "Mona"); g.put("Sun AM", "R5", "Gracie"); // 7 Feb: filled ahead, no Roster service yet
  await twoWay(s, g);
  const st = s.state(), sid = "2027-02-07|Sun AM";
  st.services.push({ id: sid, date: "2027-02-07", svc: "Sun AM", published: false });
  for (const x of st.slots.filter((x) => x.sid === "2027-01-31|Sun AM")) st.slots.push({ ...x, id: x.id.replace("2027-01-31", "2027-02-07"), sid, person: null, status: "open", dirty: true });
  Object.assign(slot(st, sid + "|Song Service|Singer|0"), { person: "Paul", status: "confirmed" });
  await s.put(s.rev(), JSON.stringify(st));
  const r = await op(s, g, "sync");
  assert.deepEqual([r.conflicts, r.imported, r.diffs, r.wrote], [0, 1, 1, 0]);
  assert.equal(g.cell("Sun AM", "R2"), "Mona"); assert.equal(g.cell("Sun AM", "R5"), "Gracie"); assert.deepEqual(g.tab("Sun AM").notes, {});
  const wl = slot(s.state(), sid + "|Song Service|Worship Lead|0"); assert.deepEqual([wl.person, wl.dirty], ["Mona", true]);
  const v = await op(s, g, "view"); assert.deepEqual(v.diffs.map((d) => [d.cell, d.sheet, d.app]), [["R5", "Gracie", "Paul"]]);
  assert.equal((await op(s, g, "sync")).wrote, 0); assert.equal(g.cell("Sun AM", "R5"), "Gracie"); // listed again, still not written
  assert.equal((await op(s, g, "resolve", { key: "Sun AM!R5", use: "roster" })).body.wrote, 1); assert.equal(g.cell("Sun AM", "R5"), "Paul");
  assert.equal((await op(s, g, "view")).diffs.length, 0);
});

test("a new date column goes only into an empty column: the owner's text right of the dates (a long row) is never written over", async () => {
  const st = seedReal(D);
  st.services.push({ id: "2027-02-14|Sun AM", date: "2027-02-14", svc: "Sun AM", published: true });
  st.slots.push({ id: "2027-02-14|Sun AM|Media|Sound|0", sid: "2027-02-14|Sun AM", team: "Media", role: "Sound", person: "Nirmal", status: "confirmed", dirty: false });
  const { s, g } = setup({ st }); g.tab("Sun AM").colCount = 26;
  g.put("Sun AM", "S2", "Mona away in Feb - ask Gracie"); // no header above it
  await twoWay(s, g);
  const r = await op(s, g, "sync");
  assert.equal(r.ok, true); assert.equal(writesOf(g).length, 0);
  assert.equal(g.cell("Sun AM", "S2"), "Mona away in Feb - ask Gracie"); assert.equal(g.cell("Sun AM", "S1"), undefined); assert.deepEqual(g.book.formats, []);
  assert.ok((await op(s, g, "view")).unmatched.some((u) => u.text === "Not in the sheet: Sun 14 Feb (column S isn't empty)"));
  g.put("Sun AM", "S2", ""); await op(s, g, "sync"); // cleared: now it goes in
  assert.equal(g.cell("Sun AM", "S1"), isoToSerial("2027-02-14")); assert.equal(g.cell("Sun AM", "S12"), "Nirmal");
});

test("dates typed as formulas in row 1 are read as dates: their columns sync, and no second column is added for them", async () => {
  const st = seedReal(D);
  st.services.push({ id: "2027-02-14|Sun AM", date: "2027-02-14", svc: "Sun AM", published: true });
  st.slots.push({ id: "2027-02-14|Sun AM|Media|Sound|0", sid: "2027-02-14|Sun AM", team: "Media", role: "Sound", person: "Nirmal", status: "confirmed", dirty: false });
  const { s, g } = setup({ st });
  const head = g.tab("Sun AM").values[0]; for (let j = 9; j < head.length; j++) head[j] = "=" + colName(j - 1) + "1+7"; // J1 = I1+7, ...
  await twoWay(s, g);
  g.put("Sun AM", "J12", "Navya"); // 13 Dec, under a formula date
  const r = await op(s, g, "sync");
  assert.equal(r.imported, 1); assert.equal(slot(s.state(), "2026-12-13|Sun AM|Media|Sound|0").person, "Navya");
  assert.equal(g.cell("Sun AM", "S1"), isoToSerial("2027-02-14")); assert.equal(g.cell("Sun AM", "T1"), undefined); // one column, for 14 Feb only
});

test("Roster's notes are kept by cell: a moved row's note moves with it, and the owner's own notes are never replaced or cleared", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  const t = g.tab("Sun AM");
  g.put("Sun AM", "I3", "Gracie"); let st = s.state(); Object.assign(slot(st, SID + "|Song Service|Guitar 1|0"), { person: "Mona", dirty: true }); await s.put(s.rev(), JSON.stringify(st));
  assert.equal((await op(s, g, "sync")).conflicts, 1); assert.match(t.notes.I3, /^Roster: Sheet said "Gracie"/);
  // the owner deletes the Worship Lead row: Guitar 1 (and Roster's note, as in Google) moves up to I2; his own note goes on I3
  t.values.splice(1, 1); t.values[1][0] = "Song Service"; t.notes = { I2: t.notes.I3, I3: "Owner: Guitar 2 bring own amp" };
  await op(s, g, "sync");
  assert.equal(t.notes.I3, "Owner: Guitar 2 bring own amp"); assert.match(t.notes.I2, /^Roster: Sheet said "Gracie"/);
  // a refused name on a cell with the owner's note: his note stays, and stays when the name is fixed
  t.notes.I11 = "Owner: ask Nirmal first"; g.put("Sun AM", "I11", "Deepk"); // Sound, now on row 11
  assert.equal((await op(s, g, "sync")).refused, 1); assert.equal(t.notes.I11, "Owner: ask Nirmal first");
  g.put("Sun AM", "I11", "Jayanth"); assert.equal((await op(s, g, "sync")).imported, 1); assert.equal(t.notes.I11, "Owner: ask Nirmal first");
  // the conflict settled: Roster takes its own note off where it is now
  assert.equal((await op(s, g, "issue", { key: "Sun AM!I2", action: "useSheet" })).body.result, "applied");
  assert.equal(t.notes.I2, undefined); assert.equal(t.notes.I3, "Owner: Guitar 2 bring own amp");
});

test("a date in two columns, or on two Cleanup rows, is not synced (it would flip every sync)", async () => {
  const { s, g } = setup(); const t = g.tab("Sun AM"); t.colCount = 26;
  await twoWay(s, g);
  t.values.forEach((r) => { while (r.length <= 18) r.push(""); r[18] = r[8]; }); // the 6 Dec column copied to S as a plan
  g.put("Sun AM", "S2", "Gracie");
  const cl = g.tab("Cleanup").values, k = cl.findIndex((r) => r[0] === isoToSerial("2026-12-05")); cl.push([cl[k][0], "Mona & Paul"]);
  for (let i = 0; i < 3; i++) { const r = await op(s, g, "sync"); assert.equal(r.imported + r.wrote, 0); }
  assert.equal(slot(s.state(), SID + "|Song Service|Worship Lead|0").person, "Bharat"); assert.equal(await s.getItem("sheetUndo"), null);
  const texts = (await op(s, g, "view")).unmatched.map((u) => u.text);
  assert.ok(texts.includes("Sun 6 Dec is in 2 columns: not synced")); assert.ok(texts.includes("Sat 5 Dec is in 2 rows: not synced"));
});

test("a failure after the import keeps its undo, log and History row; a refused batch pauses after 3; a protection removed by hand is put back", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  await op(s, g, "put", { lock: true }); const n = g.book.protections.length; assert.ok(n > 0);
  g.book.protections.splice(0, 1); // someone removes one in the Sheets UI
  g.calls.length = 0; assert.equal((await op(s, g, "sync")).ok, true);
  assert.equal(g.book.protections.length, n); // the gone id wasn't deleted (that fails the batch); the set is whole again
  // Google refuses the batch: the draft that came in can still be undone
  g.put("Sun AM", "I12", "Jayanth"); let st = s.state(); slot(st, SID + "|Media|Lights|0").person = "Varun"; await s.put(s.rev(), JSON.stringify(st));
  g.fails.push({ status: 400, times: 3, match: /:batchUpdate$/, body: { error: { message: "Invalid requests[0]" } } });
  const r = await op(s, g, "sync"); assert.equal(r.ok, false);
  const v = await op(s, g, "view"), row = v.runs[0];
  assert.deepEqual([row.ok, row.imported, row.canUndo], [false, 1, true]); assert.equal(v.log[0].result, "applied");
  for (let i = 0; i < 2; i++) await op(s, g, "sync");
  assert.match((await op(s, g, "view")).sheet.paused, /^Stopped after 3 failed syncs\. Google said: Invalid requests\[0\]/);
  assert.equal((await op(s, g, "undo", { run: row.run })).body.restored, 1);
});

test("a held big change: the answer covers only the cells the admin saw; a later paste is held on its own", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  const rows = g.tab("Sun AM").values;
  for (let r = 10; r <= 15; r++) for (let c = 8; c <= 11; c++) rows[r - 1][c] = "Mona"; // 24 Media cells
  assert.equal((await op(s, g, "sync")).held, 24);
  for (let r = 2; r <= 9; r++) for (let c = 8; c <= 10; c++) rows[r - 1][c] = "Paul"; // 23 more before the admin taps (one spot has Paul already)
  let r = await op(s, g, "held", { action: "bring" });
  assert.equal(r.body.imported, 24); assert.equal(r.body.held, 23);
  assert.equal(slot(s.state(), SID + "|Media|Sound|0").person, "Mona"); assert.equal(slot(s.state(), SID + "|Song Service|Worship Lead|0").person, "Bharat");
  const v = await op(s, g, "view"); assert.equal(v.held.n, 23); assert.ok(v.held.cells.every((c) => c.team === "Song Service" && c.id === undefined));
  r = await op(s, g, "held", { action: "ignore" }); assert.equal(r.body.wrote, 23); assert.equal(g.cell("Sun AM", "I2"), "Bharat");
});

test("a joined Cleanup cell keeps each name in its spot; only a new name fills the freed spot", () => {
  const st = { cfg: { people: ["Deepak", "Prasanna", "Suresh"], pool: {} }, slots: [
    { id: "c|Cleanup|Cleanup|0", sid: "c", team: "Cleanup", role: "Cleanup", person: "Prasanna", status: "pending", dirty: false },
    { id: "c|Cleanup|Cleanup|1", sid: "c", team: "Cleanup", role: "Cleanup", person: "Deepak", status: "confirmed", dirty: false }] };
  const cell = { ids: "c|Cleanup|Cleanup|0,c|Cleanup|Cleanup|1", joined: true };
  const v = vetValue("Deepak & Suresh", cell, st, peopleIndex(st, {}), new Set());
  assert.deepEqual(applyEdits(st, [{ cell, persons: v.persons }]).map((u) => [u.slotId, u.after.person]), [["c|Cleanup|Cleanup|0", "Suresh"]]);
  assert.deepEqual(st.slots.map((x) => [x.person, x.status, x.dirty]), [["Suresh", "confirmed", true], ["Deepak", "confirmed", false]]);
});

test("while a sync runs, OK, Use sheet value, Undo and Disconnect wait (409) instead of being saved over", async () => {
  const { s, g } = setup(); await twoWay(s, g);
  g.put("Sun AM", "I12", "Deepk"); const r = await op(s, g, "sync");
  await s.putItem("sheetLock", { until: NOW + 60e3 });
  for (const [name, args] of [["issue", { key: "Sun AM!I12", action: "dismiss" }], ["undo", { run: r.run }], ["disconnect", {}]]) {
    const x = await op(s, g, name, args); assert.equal(x.status, 409, name); assert.equal(x.body.error, "Sync is busy. Try again in a minute.");
  }
  assert.equal((await op(s, g, "view")).issues.length, 1); assert.ok(await s.getItem("sheetCfg"));
  await s.deleteKeys(["sheetLock"]);
  assert.equal((await op(s, g, "issue", { key: "Sun AM!I12", action: "dismiss" })).body.result, "dismissed");
});

test("a key cut short when pasted is a key error with words, not a crash", async () => {
  const { s, g } = setup(); resetSheetToken();
  const env = { GOOGLE_SA_KEY: JSON.stringify({ client_email: "roster-sheets@test-project.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----\n" }) };
  const c = await sheetOp(s, env, "connect", { url: "https://docs.google.com/spreadsheets/d/" + SHEET_ID, by: "Ryan" }, { now: NOW, fetchFn: g.fetchFn });
  assert.equal(c.status, 502); assert.match(c.body.error, /key can't be read/);
  await s.putItem("sheetCfg", { id: SHEET_ID, mode: "twoway" });
  const r = await sheetOp(s, env, "sync", {}, { now: NOW, fetchFn: g.fetchFn });
  assert.equal(r.kind, "key"); assert.match((await sheetOp(s, env, "view", {}, { now: NOW })).keyError, /Paste the whole JSON key file/);
  assert.equal(g.calls.length, 0);
});
