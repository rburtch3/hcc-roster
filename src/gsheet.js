// Fill in the roster in a Google Sheet, then bring it into Roster (owner, Jan 3: "fill out a google sheet with the roster
// details and then have those pushed to the app"). One way and only when an admin asks: nothing runs on a timer.
// - "Put the roster in the sheet" writes one tab per service, named "Roster Sun AM" and so on: Team, Role, then a column
//   per date from today on. Only tabs with those names are ever written, so the sheet's other tabs are left alone.
//   What was written is remembered (gsBase), so a later check knows what was typed in the sheet since.
// - "Check the sheet" only reads. It lists what was typed in the sheet; the admin's page then makes the picked changes the
//   way the Grid does: drafts, saved through /api/state, told to nobody until Publish.
// - A spot changed in the sheet and in Roster is marked (conflict) and is not picked unless the admin picks it.
// Google is reached with a service account (secret GOOGLE_SHEETS_KEY, its JSON key file) that has no roles in any project:
// it can open only the sheets shared with it. Nothing from the contacts (phones, emails) is ever written to a sheet.
// Items: gsCfg { id, title, filledAt, by }; gsBase { tab: { "team\u0001role label\u0001date": [slot id, name] } }.
// (Not "sheet...": src/worker.js dropOldSheetData deletes those, the old sync's, once.)
import { istDate } from "./backup.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://sheets.googleapis.com/v4/spreadsheets/";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const SEP = "\u0001", NONE = "—", MAX_LIST = 60;
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const tidy = (s) => String(s == null ? "" : s).normalize("NFC").replace(/\s+/g, " ").trim();
const low = (s) => tidy(s).toLowerCase();
class SheetError extends Error { constructor(msg, status = 502) { super(msg); this.status = status; } }

/* ---------- Google ---------- */
export function sheetKey(env) {
  try { const j = JSON.parse((env && env.GOOGLE_SHEETS_KEY) || ""); if (j.client_email && /BEGIN PRIVATE KEY/.test(j.private_key || "")) return { email: j.client_email, key: j.private_key }; } catch {}
  return null;
}
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let tok = null; // in memory only: a saved token would end up in the backups
export function resetToken() { tok = null; }
async function token(sa, now, fetchFn) {
  if (tok && tok.email === sa.email && tok.exp - 300e3 > now) return tok.t;
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o))), sec = Math.floor(now / 1000);
  const body = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({ iss: sa.email, scope: SCOPE, aud: TOKEN_URL, iat: sec, exp: sec + 3600 });
  let r, j = {};
  try {
    const der = Uint8Array.from(atob(sa.key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const sig = b64url(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(body))));
    r = await fetchFn(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + body + "." + sig });
    j = await r.json();
  } catch { throw new SheetError("Couldn't reach Google. Try again in a minute."); }
  if (!r.ok || !j.access_token) throw new SheetError(r.status >= 500 || r.status === 429 ? "Google is busy. Try again in a minute." : "Google refused Roster's key. It needs a new one.");
  tok = { t: j.access_token, exp: now + (Number(j.expires_in) || 3600) * 1000, email: sa.email };
  return tok.t;
}
async function google(g, path, body) {
  let r, j = null;
  const t = await token(g.sa, g.now, g.fetchFn);
  try { r = await g.fetchFn(API + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + t, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new SheetError("Couldn't reach Google. Try again in a minute."); }
  try { j = await r.json(); } catch {}
  if (r.ok) return j || {};
  if (r.status === 403 || r.status === 404) throw new SheetError("Roster can't open or change that sheet. Share it with " + g.sa.email + " as an Editor.", 403);
  if (r.status === 429 || r.status >= 500) throw new SheetError("Google is busy. Try again in a minute.");
  console.log("Google Sheets said:", r.status, (j && j.error && j.error.message) || "");
  throw new SheetError("Google didn't accept that (" + r.status + "). Nothing was changed.");
}
export function sheetIdOf(url) { const s = String(url || "").trim(), m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,100})/.exec(s); return m ? m[1] : /^[A-Za-z0-9_-]{30,100}$/.test(s) ? s : ""; }
const meta = (g, id) => google(g, encodeURIComponent(id) + "?fields=" + encodeURIComponent("properties.title,sheets.properties"));

/* ---------- the layout ---------- */
export const tabName = (svc) => ("Roster " + svc).slice(0, 100);
export function headDate(iso) { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()] + " " + d.getUTCFullYear(); }
export function dateOf(t) {
  const m = /(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})$/.exec(tidy(t)); if (!m) return "";
  const k = MON.findIndex((x) => x.toLowerCase() === m[2].toLowerCase()); if (k < 0) return "";
  return m[3] + "-" + String(k + 1).padStart(2, "0") + "-" + m[1].padStart(2, "0");
}
/** The name on a spot, or "" when it is open (or the person said they can't). */
const nameOn = (x) => (x && x.person && x.status !== "declined" && x.status !== "open" ? x.person : "");

/** One tab per service with dates from `today` on: { name, svc, dates, rows: [{ team, role, cells: [slot or null] }] }. Repeated roles are numbered, as in the Grid. */
export function layout(state, today) {
  const cfg = state.cfg || {}, roles = cfg.roles || {}, by = {};
  for (const sv of state.services || []) if (sv && sv.date >= today) (by[sv.svc] = by[sv.svc] || []).push(sv);
  const slotsOf = {}; for (const x of state.slots || []) if (x) (slotsOf[x.sid] = slotsOf[x.sid] || []).push(x);
  const order = Object.keys(cfg.services || {}), at = (k) => (order.indexOf(k) < 0 ? 999 : order.indexOf(k));
  return Object.keys(by).sort((a, b) => at(a) - at(b)).map((svc) => {
    const svs = by[svc].sort((a, b) => (a.date < b.date ? -1 : 1)), teams = new Map();
    const need = (t, r, n) => { if (!teams.has(t)) teams.set(t, new Map()); const m = teams.get(t); m.set(r, Math.max(m.get(r) || 0, n)); };
    for (const t of Object.keys(roles)) { const n = {}; for (const r of (roles[t] || {})[svc] || []) need(t, r, (n[r] = (n[r] || 0) + 1)); }
    const cell = svs.map((sv) => { const n = {}, c = {}; for (const x of slotsOf[sv.id] || []) { const k = x.team + SEP + x.role; n[k] = (n[k] || 0) + 1; c[k + SEP + n[k]] = x; need(x.team, x.role, n[k]); } return c; });
    const rows = [];
    for (const [team, m] of teams) for (const [role, n] of m) for (let k = 1; k <= n; k++) rows.push({ team, role: n > 1 ? role + " " + k : role, cells: cell.map((c) => c[team + SEP + role + SEP + k] || null) });
    return { name: tabName(svc), svc, dates: svs.map((s) => s.date), rows: rows.filter((r) => r.cells.some(Boolean)) };
  }).filter((t) => t.rows.length);
}
const cellKey = (team, role, date) => low(team) + SEP + low(role) + SEP + date;

/** The requests that write one tab. Every value goes in as plain text, so a name can never act as a formula. */
export function fillRequests(tab, sheetId, grid, pool) {
  const R = tab.rows.length + 1, C = tab.dates.length + 2, rows = Math.max(R, grid.rowCount || 0), cols = Math.max(C, grid.columnCount || 0);
  const text = (v, f) => ({ ...(v ? { userEnteredValue: { stringValue: v } } : {}), ...(f ? { userEnteredFormat: f } : {}) });
  const HEAD = { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.94, blue: 0.97 } }, SIDE = { backgroundColor: { red: 0.97, green: 0.97, blue: 0.98 } };
  const GREY = { backgroundColor: { red: 0.9, green: 0.9, blue: 0.9 }, horizontalAlignment: "CENTER" };
  const data = [{ values: ["Team", "Role", ...tab.dates.map(headDate)].map((v) => text(v, HEAD)) },
    ...tab.rows.map((r) => ({ values: [text(r.team, { ...SIDE, textFormat: { bold: true } }), text(r.role, SIDE), ...r.cells.map((x) => (x ? text(nameOn(x)) : text(NONE, GREY)))] }))];
  const out = [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount: rows, columnCount: cols, frozenRowCount: 1, frozenColumnCount: 2 } }, fields: "gridProperties(rowCount,columnCount,frozenRowCount,frozenColumnCount)" } },
    { updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: rows, startColumnIndex: 0, endColumnIndex: cols }, rows: data, fields: "userEnteredValue,userEnteredFormat,dataValidation" } },
    { updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: C }, properties: { pixelSize: 150 }, fields: "pixelSize" } }];
  for (let i = 0; i < tab.rows.length; ) { // a drop-down of the team's people on each team's rows; any other name can still be typed
    let j = i; while (j < tab.rows.length && tab.rows[j].team === tab.rows[i].team) j++;
    const names = (pool[tab.rows[i].team] || []).slice().sort((a, b) => a.localeCompare(b));
    if (names.length) out.push({ setDataValidation: { range: { sheetId, startRowIndex: i + 1, endRowIndex: j + 1, startColumnIndex: 2, endColumnIndex: C }, rule: { condition: { type: "ONE_OF_LIST", values: names.map((n) => ({ userEnteredValue: n })) }, strict: false, showCustomUi: true } } });
    i = j;
  }
  return out;
}

/** What was typed in the sheet since it was filled. values: { tab: [[text]] }, null for a tab that is gone. */
export function compare(state, base, values, today) {
  const slots = new Map((state.slots || []).map((x) => [x.id, x])), cfg = state.cfg || {}, names = new Map();
  for (const p of [...(cfg.people || []), ...Object.values(cfg.pool || {}).flat()]) if (typeof p === "string" && p) names.set(low(p), p);
  const changes = [], problems = [];
  for (const tab of Object.keys(base)) {
    const v = values[tab], svc = tab.replace(/^Roster /, "");
    if (!v) { if (Object.keys(base[tab]).some((k) => k.split(SEP)[2] >= today)) problems.push("The tab “" + tab + "” is not in the sheet any more."); continue; }
    const dates = (v[0] || []).map((t, j) => (j < 2 ? "" : dateOf(t))), seen = new Set();
    for (let i = 1; i < v.length; i++) {
      const team = tidy(v[i][0]), role = tidy(v[i][1]);
      for (let j = 2; j < v[i].length; j++) {
        const t = tidy(v[i][j]), blank = !t || /^(open|-|–|—|tbd|tba)$/i.test(t), iso = dates[j];
        const where = (iso ? headDate(iso) : "Column " + (j + 1)) + " · " + svc + " · " + (role || "row " + (i + 1));
        if (iso && iso < today) continue;
        const key = cellKey(team, role, iso), b = iso && base[tab][key];
        if (!b) { if (!blank) problems.push(where + ": “" + t.slice(0, 60) + "” is not on a spot Roster knows. Add the spot in Roster, then put the roster in the sheet again."); continue; }
        if (seen.has(key)) { if (!blank) problems.push(where + ": this row or date is in the sheet twice, so only the first was read."); continue; }
        seen.add(key);
        const x = slots.get(b[0]), to = blank ? "" : names.get(low(t));
        if (to === undefined) { if (low(t) !== low(b[1])) problems.push(where + ": Roster has no one called “" + t.slice(0, 60) + "”. Check the spelling, or add them in Roster first."); continue; }
        if (to === b[1]) continue; // not touched in the sheet: whatever Roster has now stays
        if (!x) { problems.push(where + ": this spot was removed in Roster."); continue; }
        const from = nameOn(x); if (from === to) continue;
        changes.push({ slot: x.id, date: iso, svc, team: x.team, role, from, to, conflict: from !== b[1] });
      }
    }
    // a blank cell at the end of a row is left out of Google's answer: a name deleted there is an empty spot
    for (const key of Object.keys(base[tab])) {
      const [team, role, iso] = key.split(SEP), b = base[tab][key]; if (seen.has(key) || iso < today || !b[1]) continue;
      const i = v.findIndex((r, n) => n > 0 && low(r[0]) === team && low(r[1]) === role), j = dates.indexOf(iso), x = slots.get(b[0]);
      if (i < 0 || j < 0) { const what = i < 0 ? "the row “" + role + "” (" + team + ")" : headDate(iso), msg = svc + ": " + what + " is missing from the sheet, so it was left as it is."; if (!problems.includes(msg)) problems.push(msg); continue; }
      const from = nameOn(x); if (x && from) changes.push({ slot: x.id, date: iso, svc, team: x.team, role: tidy(v[i][1]), from, to: "", conflict: from !== b[1] });
    }
  }
  changes.sort((a, b) => (a.date + a.svc < b.date + b.svc ? -1 : a.date + a.svc > b.date + b.svc ? 1 : 0));
  return { changes, problems };
}

/* ---------- the calls ---------- */
const roster = async (store) => { const { data } = await store.get(); return data ? JSON.parse(data) : {}; };
async function check(g, store, cfg) {
  const base = (await store.getItem("gsBase")) || {}, m = await meta(g, cfg.id), have = new Set((m.sheets || []).map((s) => s.properties.title));
  const tabs = Object.keys(base).filter((t) => have.has(t)), values = {};
  if (tabs.length) {
    const q = tabs.map((t) => "ranges=" + encodeURIComponent("'" + t.replace(/'/g, "''") + "'")).join("&");
    const r = await google(g, encodeURIComponent(cfg.id) + "/values:batchGet?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE&" + q);
    tabs.forEach((t, i) => { values[t] = (r.valueRanges && r.valueRanges[i] && r.valueRanges[i].values) || []; });
  }
  return compare(await roster(store), base, values, istDate(g.now));
}
async function fill(g, store, cfg, by) {
  const state = await roster(store), tabs = layout(state, istDate(g.now)), pool = (state.cfg && state.cfg.pool) || {};
  if (!tabs.length) throw new SheetError("There are no services coming up to put in the sheet.", 409);
  const path = encodeURIComponent(cfg.id) + ":batchUpdate"; let m = await meta(g, cfg.id);
  const find = (n) => (m.sheets || []).map((s) => s.properties).find((p) => p.title === n), add = tabs.filter((t) => !find(t.name));
  if (add.length) { await google(g, path, { requests: add.map((t) => ({ addSheet: { properties: { title: t.name } } })) }); m = await meta(g, cfg.id); }
  await google(g, path, { requests: tabs.flatMap((t) => { const p = find(t.name); return fillRequests(t, p.sheetId, p.gridProperties || {}, pool); }) }); // all or nothing
  const base = {};
  for (const t of tabs) { base[t.name] = {}; for (const r of t.rows) r.cells.forEach((x, j) => { if (x) base[t.name][cellKey(r.team, r.role, t.dates[j])] = [x.id, nameOn(x)]; }); }
  await store.putItem("gsBase", base);
  await store.putItem("gsCfg", { ...cfg, title: (m.properties && m.properties.title) || cfg.title, filledAt: g.now, by });
  return tabs.map((t) => t.name);
}

/** /api/gsheet (admins; src/worker.js checks). GET: how it is set up. POST /connect { url }, /check, /fill { force }, /disconnect. */
export async function handleGsheet(request, env, store, url, { by = "", now = Date.now(), fetchFn = (...a) => fetch(...a) } = {}) {
  const sa = sheetKey(env), cfg = await store.getItem("gsCfg"), op = url.pathname.replace(/^\/api\/gsheet\/?/, "");
  const view = (c) => ({ ok: true, ready: !!sa, email: sa ? sa.email : "", sheet: c ? { title: c.title, url: "https://docs.google.com/spreadsheets/d/" + c.id + "/edit", filledAt: c.filledAt || 0 } : null });
  if (request.method === "GET" && !op) return json(view(cfg));
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!sa) return json({ ok: false, error: "Roster has no Google key yet." }, 503);
  let b = {}; try { b = (await request.json()) || {}; } catch {}
  const g = { sa, now, fetchFn };
  try {
    if (op === "connect") {
      const id = sheetIdOf(b.url); if (!id) return json({ ok: false, error: "That isn't a Google Sheet link. Copy it from the address bar of the open sheet." }, 400);
      const m = await meta(g, id), same = cfg && cfg.id === id, c = { ...(same ? cfg : {}), id, title: (m.properties && m.properties.title) || "Google Sheet" };
      if (!same) await store.putItem("gsBase", {});
      await store.putItem("gsCfg", c); return json(view(c));
    }
    if (op === "disconnect") { await store.putItem("gsCfg", null); await store.putItem("gsBase", {}); return json(view(null)); }
    if (!cfg) return json({ ok: false, error: "No sheet is connected." }, 409);
    if (op === "check") {
      if (!cfg.filledAt) return json({ ok: false, error: "Put the roster in the sheet first." }, 409);
      const r = await check(g, store, cfg); return json({ ok: true, changes: r.changes, problems: r.problems.slice(0, MAX_LIST), more: Math.max(0, r.problems.length - MAX_LIST) });
    }
    if (op === "fill") {
      // names typed in the sheet and not brought in yet would be written over: ask first
      if (cfg.filledAt && b.force !== true) { const r = await check(g, store, cfg), n = r.changes.length + r.problems.length; if (n) return json({ ok: false, pending: n }, 409); }
      const tabs = await fill(g, store, cfg, by); return json({ ...view(await store.getItem("gsCfg")), tabs });
    }
  } catch (e) { if (e instanceof SheetError) return json({ ok: false, error: e.message }, e.status); throw e; }
  return json({ ok: false, error: "not found" }, 404);
}
