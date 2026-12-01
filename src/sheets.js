// Roster <-> Google Sheet (Dec 1, owner: "use my google sheet"). Roster syncs with the owner's own sheet ("HCC Roster")
// and adapts to its layout; it never restructures it. Design: scratchpad sheet-spec.md + sheet-brief.md; API: docs/sheet-setup.md.
// - The Worker reaches Google with a service account (secret GOOGLE_SA_KEY, the whole JSON key file); Google never calls Roster.
// - Grid tabs ("Sun AM", "Sun PM", "Wed PM"): row 1 = "Team", "Role", then one date serial per column. Column A names the
//   team on its first row, column B the role ("Singer 2" = the 2nd Singer). The "Cleanup" tab: date serial | "A & B".
// - Compare only (the start): reads, writes nothing, lists differences; an admin settles each one. Two-way: a 3-way
//   compare with the last value both sides agreed on (sheetBase). Sheet edits come in as DRAFTS only (dirty, never
//   published, nobody told); Roster wins a true conflict, and the sheet's value is kept in a note and in "Needs a look".
// - Only cell values (RAW, as text) and Roster's own notes ("Roster: ...") are written, after a hidden backup copy of
//   the tab. Rows are never sorted, inserted or deleted; a date column is only ever added at the right end.
// Side items (never in the roster state, so phones never download them):
//   sheetCfg     { id, title, url, mode: "compare"|"twoway", lock, backups: { tab: name }, protIds, protHash, fails, paused, connectedAt, connectedBy }
//   sheetBase    { cellId: { v, ids } } the last value both sides agreed on (cellId = "sid|team|role|n", or "sid|*" for Cleanup)
//   sheetDiffs   compare mode's differences; sheetIssues { cellId: issue } (seen: a refused one an admin dismissed);
//                sheetUnmatched; sheetHeld (a big change held back)
//   sheetNotes   { cellId: text } the notes Roster wrote (by cell, so they follow a moved row); sheetRuns (history),
//                sheetUndo (last 10 runs that changed Roster)
//   sheetLog     cell changes, newest first; sheetStatus (last run); sheetLock { until }; sheetKeyErr; gTok { token, exp, email }
import { whoIs, leadTeamsOf, adminList } from "./auth.js";
import { istDate } from "./wa.js";

/** Its own cron (wrangler.jsonc): the WhatsApp heartbeat keeps "*\/15". */
export const SHEET_CRON = "*/5 * * * *";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SHEETS_URL = "https://sheets.googleapis.com/v4/spreadsheets";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets"; // sheets only: no Drive, so only sheets shared with it
/** Mass-change guard (critique 2): more than 15 cells, or 30% of the future cells (and at least 5), are held back. */
export const BIG_N = 15, BIG_PART = 0.3, BIG_MIN = 5;
const LOCK_MS = 180e3, MAX_FAILS = 3, MAX_RUNS = 30, MAX_UNDO = 10, MAX_LOG = 300;
const MAX_ROWS = 1000, MAX_COLS = 300;
const BUSY = "Sync is busy. Try again in a minute.";
const NOT_SET_UP = "Not set up yet: add the GOOGLE_SA_KEY secret.";
const SHEET_ITEMS = ["sheetCfg", "sheetBase", "sheetDiffs", "sheetIssues", "sheetUnmatched", "sheetHeld", "sheetNotes", "sheetRuns", "sheetUndo", "sheetLog", "sheetStatus", "sheetLock"];
/** Side items kept by person name: /api/rename renames them too (critique 20). Not sheetBase: it holds what the sheet
    shows, so a renamed person is written into the sheet on the next sync. */
export const SHEET_NAMED_ITEMS = ["sheetUndo", "sheetIssues", "sheetLog", "sheetDiffs", "sheetHeld"];

/* ---------- the key and the token ---------- */

/** The service account key from GOOGLE_SA_KEY, or null when it is missing or isn't a key file. */
export function saKey(env) {
  try {
    const j = JSON.parse((env && env.GOOGLE_SA_KEY) || "");
    if (j && typeof j.client_email === "string" && /-----BEGIN PRIVATE KEY-----/.test(j.private_key || "")) return { email: j.client_email, key: j.private_key };
  } catch {}
  return null;
}
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlStr = (s) => b64url(new TextEncoder().encode(s));
function pemDer(pem) { const b = atob(String(pem).replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")); return Uint8Array.from(b, (c) => c.charCodeAt(0)); }

/** The signed JWT Google swaps for a token (RS256, WebCrypto). */
export async function saJwt(sa, nowSec) {
  const head = b64urlStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64urlStr(JSON.stringify({ iss: sa.email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const key = await crypto.subtle.importKey("pkcs8", pemDer(sa.key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + body));
  return head + "." + body + "." + b64url(new Uint8Array(sig));
}

/** A Google failure. kind: "key" (Google refused the key: one state for the whole sync, critique 19), "access" (403/404:
    counts toward the auto-pause), "busy" (429), "down" (5xx, network). */
export class GoogleError extends Error { constructor(msg, status, kind) { super(msg); this.status = status; this.kind = kind; } }

let tokMem = null; // { token, exp, email }
export function resetSheetToken() { tokMem = null; }
/** A token, cached in memory and in the store until 5 minutes before it ends. */
export async function googleToken(store, env, sa, { now = Date.now(), fetchFn = fetch } = {}) {
  const fresh = (t) => t && t.email === sa.email && t.exp - 300e3 > now;
  if (fresh(tokMem)) return tokMem.token;
  const saved = await store.getItem("gTok");
  if (fresh(saved)) { tokMem = saved; return saved.token; }
  let jwt;
  // a key cut short when pasted passes saKey's check but can't sign: say so, not a raw error
  try { jwt = await saJwt(sa, Math.floor(now / 1000)); }
  catch { throw new GoogleError("Roster's key can't be read. Paste the whole JSON key file into GOOGLE_SA_KEY again.", 0, "key"); }
  let r;
  try { r = await fetchFn(env.GOOGLE_TOKEN_URL || TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + jwt }); }
  catch (e) { throw new GoogleError("Google didn't answer. Try again in a minute.", 0, "down"); }
  let j = {}; try { j = await r.json(); } catch {}
  if (!r.ok || !j.access_token) {
    if (r.status >= 500 || r.status === 429) throw new GoogleError("Google didn't answer. Try again in a minute.", r.status, r.status === 429 ? "busy" : "down");
    throw new GoogleError("Google refused Roster's key (" + String(j.error || r.status).slice(0, 60) + "). Make a new key: see the setup steps.", r.status, "key");
  }
  tokMem = { token: j.access_token, exp: now + (Number(j.expires_in) || 3600) * 1000, email: sa.email };
  await store.putItem("gTok", tokMem);
  return tokMem.token;
}

/* ---------- Google Sheets calls (fetchFn is injectable, like sevenshifts.js) ---------- */

const sheetsBase = (env) => (env && env.GOOGLE_SHEETS_BASE) || SHEETS_URL; // GOOGLE_SHEETS_BASE: tests only
async function gcall(fetchFn, token, method, url, body, saEmail) {
  let r;
  try { r = await fetchFn(url, { method, headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new GoogleError("Google didn't answer. Try again in a minute.", 0, "down"); }
  let j = null; try { j = await r.json(); } catch {}
  if (r.ok) return j || {};
  const detail = (j && j.error && j.error.message) || "";
  if (r.status === 403 || r.status === 404) throw new GoogleError("Can't open the sheet. Is it still shared with " + (saEmail || "Roster's Google address") + "?", r.status, "access");
  if (r.status === 401) throw new GoogleError("Google refused Roster's key. Make a new key: see the setup steps.", r.status, "key");
  if (r.status === 429) throw new GoogleError("Google is busy. Roster tries again in 5 minutes.", r.status, "busy");
  if (r.status >= 500) throw new GoogleError("Google didn't answer. Try again in a minute.", r.status, "down");
  throw new GoogleError("Google said: " + (detail || r.status).toString().slice(0, 200), r.status, "bad");
}
// the protections too: Roster only ever deletes ones that are still there (deleting a gone one fails the whole batch)
const getMeta = (f, tok, env, id, sa) => gcall(f, tok, "GET", sheetsBase(env) + "/" + encodeURIComponent(id) + "?fields=" + encodeURIComponent("properties.title,sheets.properties,sheets.protectedRanges(protectedRangeId,description)"), null, sa);
async function batchGet(f, tok, env, id, ranges, sa, render = "FORMULA") {
  const q = new URLSearchParams(); ranges.forEach((r) => q.append("ranges", r));
  // FORMULA: a typed formula comes back as "=..." and is refused; dates come back as serial numbers
  q.set("valueRenderOption", render); q.set("dateTimeRenderOption", "SERIAL_NUMBER"); q.set("majorDimension", "ROWS");
  const j = await gcall(f, tok, "GET", sheetsBase(env) + "/" + encodeURIComponent(id) + "/values:batchGet?" + q, null, sa);
  return (j.valueRanges || []).map((v) => v.values || []);
}
/** The notes now in those ranges: Map("tab!A1" -> note). Roster replaces or clears only its own ("Roster: ..."). */
async function readNotes(f, tok, env, id, ranges, sa) {
  const q = new URLSearchParams(); ranges.forEach((r) => q.append("ranges", r));
  q.set("fields", "sheets(properties(title),data(startRow,startColumn,rowData(values(note))))");
  const j = await gcall(f, tok, "GET", sheetsBase(env) + "/" + encodeURIComponent(id) + "?" + q, null, sa), out = new Map();
  for (const sh of j.sheets || []) for (const d of sh.data || []) (d.rowData || []).forEach((r, i) => ((r && r.values) || []).forEach((v, k) => {
    if (v && v.note) out.set(sh.properties.title + "!" + a1((d.startRow || 0) + i, (d.startColumn || 0) + k), v.note);
  }));
  return out;
}
/** Roster's protected ranges that are in the sheet now: the ids it saved, or any with Roster's description. */
function liveProts(meta, protIds) {
  const live = new Map(); for (const sh of (meta && meta.sheets) || []) for (const p of sh.protectedRanges || []) live.set(p.protectedRangeId, p.description || "");
  return { mine: [...live].filter(([id, d]) => (protIds || []).includes(id) || /^Roster: /.test(d)).map(([id]) => id), lost: (protIds || []).some((id) => !live.has(id)) };
}
const batchUpdate = (f, tok, env, id, requests, sa) => gcall(f, tok, "POST", sheetsBase(env) + "/" + encodeURIComponent(id) + ":batchUpdate", { requests }, sa);

/* ---------- small helpers ---------- */

/** Sheets date serial (days since 1899-12-30) <-> ISO date. */
export function serialToIso(n) { return new Date((Math.floor(n) - 25569) * 864e5).toISOString().slice(0, 10); }
export function isoToSerial(iso) { return Math.round(Date.parse(iso + "T00:00:00Z") / 864e5) + 25569; }
export function colName(j) { let s = ""; for (let n = j + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }
export const a1 = (row, col) => colName(col) + (row + 1);
const quoteTab = (name) => "'" + String(name).replace(/'/g, "''") + "'";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dShort = (iso) => { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]; };
/** A name as compared: NFC, no non-breaking or doubled spaces, any case (critique 21). */
export function norm(s) { return String(s == null ? "" : s).normalize("NFC").replace(/[   \s]+/g, " ").trim().toLowerCase(); }
const tidy = (s) => String(s == null ? "" : s).normalize("NFC").replace(/[   \s]+/g, " ").trim();
/** A cell as text (numbers and booleans as typed). */
export const cellText = (v) => (v == null ? "" : typeof v === "string" ? v : String(v));
const isOpen = (t) => ["", "-", "—", "open"].includes(norm(t));
const splitNames = (t) => tidy(t).split(/\s*[&,]\s*/).filter(Boolean);
/** The value compared: one name, or the names of a Cleanup cell in any order. */
export function normVal(t, joined) {
  if (isOpen(t)) return "";
  return joined ? splitNames(t).map(norm).sort().join(" & ") : norm(t);
}
const svcName = (state, svc) => ((state.cfg && state.cfg.services && state.cfg.services[svc]) || {}).name || svc;
const parseState = (text) => { try { const d = text ? JSON.parse(text) : {}; return d && typeof d === "object" ? d : {}; } catch { return {}; } };

/** Everyone Roster knows by name -> their exact spelling. Two people who differ only by case are ambiguous. People
    removed in HCC Hub (and not added back) are left out (critique 9). */
export function peopleIndex(state, hubPeople) {
  const cfg = state.cfg || {}, all = new Set(Array.isArray(cfg.people) ? cfg.people : []);
  for (const l of Object.values(cfg.pool || {})) if (Array.isArray(l)) l.forEach((p) => all.add(p));
  const gone = new Set(), live = new Set();
  for (const h of Object.values(hubPeople || {})) if (h && h.name) (h.status === "active" ? live : gone).add(h.name);
  const m = new Map();
  for (const p of all) {
    if (typeof p !== "string" || !p.trim() || (gone.has(p) && !live.has(p))) continue;
    const k = norm(p); m.set(k, m.has(k) && m.get(k) !== p ? null : p);
  }
  return m;
}

/* ---------- reading the sheet's layout ---------- */

/** The tabs Roster syncs: a grid tab named like a Roster service kind, and "Cleanup" when Roster has a Saturday cleanup
    service. Everything else (People, Roles, ..., Roster's own backups) is never read or written. */
export function bookTabs(meta, state) {
  const kinds = Object.keys((state.cfg && state.cfg.services) || {});
  for (const s of state.services || []) if (s && s.svc && !kinds.includes(s.svc)) kinds.push(s.svc);
  const byNorm = new Map(kinds.map((k) => [norm(k), k]));
  const cleanKind = kinds.find((k) => /clean/i.test(k) || /clean/i.test(svcName(state, k)));
  const synced = [], notSynced = [], unmatched = [];
  for (const sh of (meta && meta.sheets) || []) {
    const p = sh.properties || {}, name = p.title || "";
    if (/^Roster backup /.test(name)) continue;
    const g = p.gridProperties || {}, base = { name, sheetId: p.sheetId, rows: Math.min(g.rowCount || 0, MAX_ROWS), cols: Math.min(g.columnCount || 0, MAX_COLS), rowCount: g.rowCount || 0, colCount: g.columnCount || 0 };
    if (byNorm.has(norm(name)) && !/clean/i.test(name)) synced.push({ ...base, kind: "grid", svc: byNorm.get(norm(name)) });
    else if (norm(name) === "cleanup" || (/clean/i.test(name) && byNorm.has(norm(name)))) {
      if (cleanKind) synced.push({ ...base, kind: "cleanup", svc: cleanKind });
      else { notSynced.push(name); unmatched.push({ kind: "tab", tab: name, text: "Not synced: Roster has no Saturday cleanup service" }); }
    } else notSynced.push(name);
  }
  return { title: (meta && meta.properties && meta.properties.title) || "", synced, notSynced, unmatched };
}
export const rangeOf = (t) => quoteTab(t.name) + "!A1:" + colName(Math.max(t.cols, 2) - 1) + Math.max(t.rows, 1);

/** The Roster slots of each (sid, team, role), in state order. */
function slotGroups(state) {
  const g = new Map(), bySid = new Map();
  for (const x of state.slots || []) {
    if (!x || !x.id) continue;
    const k = x.sid + "|" + x.team + "|" + x.role; if (!g.has(k)) g.set(k, []); g.get(k).push(x.id);
    if (!bySid.has(x.sid)) bySid.set(x.sid, []); bySid.get(x.sid).push(x.id);
  }
  return { g, bySid };
}
/** Teams and their roles at a service kind: cfg.roles plus any slot of a service of that kind. */
function rolesAt(state, svc) {
  const m = new Map(), add = (t, r) => { if (!m.has(t)) m.set(t, new Set()); m.get(t).add(r); };
  for (const [t, by] of Object.entries((state.cfg && state.cfg.roles) || {})) for (const r of (by && by[svc]) || []) add(t, r);
  const sids = new Set((state.services || []).filter((s) => s && s.svc === svc).map((s) => s.id));
  for (const x of state.slots || []) if (x && sids.has(x.sid)) add(x.team, x.role);
  return m;
}
/** Which Roster (team, role, n) a sheet row is. Exact full name first ("Guitar 1"), then "Singer 2" = 2nd Singer. A
    team without that role borrows the one team that has it ("Welcome" + "Usher (Offering)" -> "Ushers"). */
export function matchRow(roles, team, label) {
  const lab = tidy(label), m = /^(.*\S)\s+(\d{1,2})$/.exec(lab), tries = [[lab, 0]];
  if (m && +m[2] >= 1) tries.push([m[1], +m[2] - 1]);
  const find = (t, r) => { const s = roles.get(t); if (!s) return null; for (const x of s) if (norm(x) === norm(r)) return x; return null; };
  for (const [r, n] of tries) { const x = team && find(team, r); if (x) return { team, role: x, n }; }
  for (const [r, n] of tries) { const hits = [...roles.keys()].filter((t) => find(t, r)); if (hits.length === 1) return { team: hits[0], role: find(hits[0], r), n }; }
  return null;
}

/**
 * The cells of one tab that Roster syncs (future dates only), and what it can't match.
 * A cell: { id, ids, key, tab, sheetId, row, col, cell, sid, date, svc, team, role, label, joined, raw, fresh }.
 * opts.append (two-way only): Roster services after the sheet's last date get new cells (fresh) and appends.
 */
export function mapTab(tab, values, state, today, { append = false } = {}) {
  const out = { cells: [], unmatched: [], appends: [], rows: [], dates: [], futureCol: null };
  const svcs = (state.services || []).filter((s) => s && s.svc === tab.svc && s.date);
  const byDate = new Map(); for (const s of svcs) if (!byDate.has(s.date)) byDate.set(s.date, s);
  const { g, bySid } = slotGroups(state), name = svcName(state, tab.svc), slotById = new Map((state.slots || []).map((x) => [x.id, x]));
  const mk = (row, col, sv, extra) => ({ key: tab.name + "!" + a1(row, col), tab: tab.name, sheetId: tab.sheetId, row, col, cell: a1(row, col), sid: sv.id, date: sv.date, svc: tab.svc, raw: (values[row] || [])[col], ...extra });
  if (tab.kind === "cleanup") {
    let last = -1, lastDate = "", label = "Clean Up Team";
    const dated = [], times = new Map();
    values.forEach((r, i) => {
      const v = r && r[0];
      if (typeof v === "string" && /clean/i.test(cellText(r[1]))) label = tidy(r[1]);
      if (typeof v !== "number" || v < 30000) return;
      const date = serialToIso(v); dated.push({ i, date }); times.set(date, (times.get(date) || 0) + 1);
    });
    // a date on two rows (a copy, a plan): neither is synced, or the spot would flip between them every sync
    for (const [date, n] of times) if (n > 1 && date >= today) out.unmatched.push({ kind: "twice", tab: tab.name, text: dShort(date) + " is in " + n + " rows: not synced" });
    dated.forEach(({ i, date }) => {
      last = i; if (date > lastDate) lastDate = date; out.dates.push(date);
      if (date < today || times.get(date) > 1) return;
      const sv = byDate.get(date);
      if (!sv) { out.unmatched.push({ kind: "column", tab: tab.name, text: "No service on " + dShort(date) + " in Roster" }); return; }
      const ids = bySid.get(sv.id) || [];
      if (!ids.length) return;
      out.rows.push({ row: i, team: (slotById.get(ids[0]) || {}).team || "Cleanup" });
      out.cells.push(mk(i, 1, sv, { id: sv.id + "|*", ids: ids.join(","), team: "", role: "", label, joined: true }));
    });
    const later = svcs.filter((s) => s.date >= today && s.date > lastDate && (bySid.get(s.id) || []).length).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (later.length && !append) out.unmatched.push({ kind: "missing", tab: tab.name, text: "Not in the sheet yet: " + later.map((s) => dShort(s.date)).join(", ") + ". Two-way adds " + (later.length > 1 ? "them" : "it") + "." });
    if (later.length && append && last >= 0) {
      let row = last;
      for (const sv of later) {
        row++;
        // only into an empty row: rows below the list are never overwritten
        if ((values[row] || []).some((v) => cellText(v).trim())) { out.unmatched.push({ kind: "missing", tab: tab.name, text: "Not in the sheet: " + dShort(sv.date) + " (row " + (row + 1) + " isn't empty)" }); break; }
        out.appends.push({ kind: "row", row, from: last, date: sv.date });
        const ids = bySid.get(sv.id); out.rows.push({ row, team: "Cleanup" });
        out.cells.push({ ...mk(row, 1, sv, { id: sv.id + "|*", ids: ids.join(","), team: "", role: "", label, joined: true }), raw: undefined, fresh: true });
      }
    }
    return out;
  }
  const header = values[0] || [], roles = rolesAt(state, tab.svc);
  const teams = new Map(); for (const t of new Set([...Object.keys((state.cfg && state.cfg.roles) || {}), ...Object.keys((state.cfg && state.cfg.pool) || {}), ...roles.keys()])) teams.set(norm(t), t);
  const cols = [], times = new Map(); let lastCol = 1, lastDate = "";
  header.forEach((v, j) => { if (j < 2 || typeof v !== "number" || v < 30000) return; const date = serialToIso(v); cols.push({ col: j, date }); times.set(date, (times.get(date) || 0) + 1); lastCol = Math.max(lastCol, j); if (date > lastDate) lastDate = date; out.dates.push(date); });
  // a date in two columns (a copy, a plan): neither is synced, or the spot would flip between them every sync
  for (const [date, n] of times) if (n > 1 && date >= today) out.unmatched.push({ kind: "twice", tab: tab.name, text: dShort(date) + " is in " + n + " columns: not synced" });
  // rows: team = the last known team name in column A on or above (a leader's note like "  Bharat" isn't a team)
  const rows = [], seen = new Map(), covered = new Set(); let team = "";
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [], a = tidy(cellText(r[0])), b = tidy(cellText(r[1]));
    if (a && teams.has(norm(a))) team = teams.get(norm(a));
    if (!b) continue;
    const m = matchRow(roles, team, b);
    if (!m) { out.unmatched.push({ kind: "row", tab: tab.name, text: (team ? team + " · " : "") + b + ": not in Roster" }); continue; }
    const k = m.team + "|" + m.role + "|" + m.n;
    if (seen.has(k)) { out.unmatched.push({ kind: "twice", tab: tab.name, text: "Row " + (i + 1) + " repeats " + (team || m.team) + " · " + b + ": ignored" }); continue; }
    seen.set(k, i); covered.add(k); rows.push({ row: i, ...m, label: b }); out.rows.push({ row: i, team: m.team });
  }
  const future = cols.filter((c) => c.date >= today);
  out.futureCol = future.length ? future[0].col : null;
  const place = (c, sv, fresh) => {
    for (const r of rows) {
      const ids = g.get(sv.id + "|" + r.team + "|" + r.role) || [], id = ids[r.n];
      if (!id) continue;
      const cell = mk(r.row, c, sv, { id: sv.id + "|" + r.team + "|" + r.role + "|" + r.n, ids: id, team: r.team, role: r.role, label: r.label, joined: false });
      if (fresh) { cell.raw = undefined; cell.fresh = true; }
      out.cells.push(cell);
    }
  };
  const inSheet = new Set(cols.map((c) => c.date)), noSvc = [];
  for (const c of future) { if (times.get(c.date) > 1) continue; const sv = byDate.get(c.date); if (sv) place(c.col, sv, false); else noSvc.push(c.date); }
  if (noSvc.length) out.unmatched.push({ kind: "column", tab: tab.name, text: "No service in Roster on " + noSvc.map(dShort).join(", ") });
  const ahead = svcs.filter((s) => s.date >= today && !inSheet.has(s.date)).sort((a, b) => (a.date < b.date ? -1 : 1));
  const later = ahead.filter((s) => s.date > lastDate), gaps = ahead.filter((s) => s.date <= lastDate);
  if (gaps.length) out.unmatched.push({ kind: "missing", tab: tab.name, text: "No column for " + gaps.map((s) => dShort(s.date)).join(", ") + " (" + name + ")" });
  if (later.length && !append) out.unmatched.push({ kind: "missing", tab: tab.name, text: "Not in the sheet yet: " + later.map((s) => dShort(s.date)).join(", ") + ". Two-way adds " + (later.length > 1 ? "them" : "it") + "." });
  // a date typed as a formula that still isn't a date: Roster can't tell which dates the sheet has, so it adds none
  const fx = header.some((v, j) => j >= 2 && typeof v === "string" && /^\s*=/.test(v));
  if (later.length && append && cols.length && fx) out.unmatched.push({ kind: "missing", tab: tab.name, text: "Not in the sheet: " + later.map((s) => dShort(s.date)).join(", ") + " (a date in row 1 is a formula Roster can't read)" });
  if (later.length && append && cols.length && !fx) {
    let col = Math.max(lastCol, header.length - 1);
    for (const sv of later) {
      col++;
      // only into an empty column: what the owner keeps right of the dates is never written over
      if (values.some((r) => cellText((r || [])[col]).trim())) { out.unmatched.push({ kind: "missing", tab: tab.name, text: "Not in the sheet: " + dShort(sv.date) + " (column " + colName(col) + " isn't empty)" }); break; }
      out.appends.push({ kind: "col", col, from: lastCol, date: sv.date }); place(col, sv, true);
    }
  }
  // Roster positions with no row in the sheet (Roster doesn't add rows: listed only)
  const want = new Map();
  for (const sv of svcs) if (sv.date >= today) {
    const per = new Map();
    for (const id of bySid.get(sv.id) || []) { const x = slotById.get(id); if (!x) continue; const k = x.team + "|" + x.role, n = per.get(k) || 0; per.set(k, n + 1); want.set(k + "|" + n, { team: x.team, role: x.role, n }); }
  }
  const counts = new Map(); for (const w of want.values()) counts.set(w.team + "|" + w.role, Math.max(counts.get(w.team + "|" + w.role) || 0, w.n + 1));
  for (const [k, w] of want) if (!covered.has(k)) out.unmatched.push({ kind: "missing", tab: tab.name, text: "Not in the sheet: " + w.team + " " + w.role + (counts.get(w.team + "|" + w.role) > 1 ? " " + (w.n + 1) : "") + " (" + name + ")" });
  return out;
}

/* ---------- values, the 3-way rule and checks ---------- */

/** What Roster shows in a cell: the person (pending or confirmed), blank when open or declined. Cleanup: "A & B". */
export function appValueOf(cell, slotById) {
  const one = (id) => { const x = slotById.get(id); return x && x.person && x.status !== "open" && x.status !== "declined" ? x.person : ""; };
  const ids = cell.ids.split(",");
  return cell.joined ? ids.map(one).filter(Boolean).join(" & ") : one(ids[0]);
}

/** Two-way, per cell: S sheet, A Roster, B last agreed (undefined: none). Roster wins a true conflict. With no agreed
    value (a new date or spot, or a spot whose slots moved) a name is never written over: an empty sheet cell takes
    Roster's, an open Roster spot takes the sheet's (vetted, and counted by the big-change guard), and two different
    names are a "diff" an admin settles (critique 4). */
export function decide(S, A, B) {
  if (S === A) return "same";
  if (B === undefined) return S === "" ? "out" : A === "" ? "in" : "diff";
  if (S === B) return "out";
  if (A === B) return "in";
  return "conflict";
}

/** Can this sheet value come into Roster? { ok, persons: [name|null per slot], warn } or { ok: false, why }. */
export function vetValue(raw, cell, state, idx, pendingSlots) {
  const text = cellText(raw);
  if (/^\s*=/.test(text)) return { ok: false, code: "formula", why: "Formulas aren't read. Type the name." };
  if (text.length > 80) return { ok: false, code: "long", why: "That's too long for a name." };
  const ids = cell.ids.split(",");
  if (ids.some((id) => pendingSlots.has(id))) return { ok: false, code: "request", why: "Has a cover or swap request. Change it in Roster." };
  const names = isOpen(text) ? [] : cell.joined ? splitNames(text) : [tidy(text)];
  if (names.length > ids.length) return { ok: false, code: "many", why: "More names than spots (" + ids.length + ")." };
  const persons = [], warns = [], pool = ((state.cfg && state.cfg.pool) || {});
  for (const n of names) {
    const p = idx.get(norm(n));
    if (p === undefined) return { ok: false, code: "unknown", why: "\"" + n + "\" isn't anyone in Roster." };
    if (p === null) return { ok: false, code: "unknown", why: "\"" + n + "\" matches two people in Roster." };
    if (persons.includes(p)) return { ok: false, code: "twice", why: p + " is in there twice." };
    persons.push(p);
    const team = cell.joined ? ((state.slots || []).find((x) => x.id === ids[0]) || {}).team : cell.team;
    if (team && Array.isArray(pool[team]) && !pool[team].includes(p)) warns.push(p + " doesn't usually serve on " + team + ".");
  }
  while (persons.length < ids.length) persons.push(null);
  return { ok: true, persons, warn: warns.join(" ") };
}

/** Puts sheet edits into the roster as drafts, exactly like the app's assign and clear (person, status, dirty only).
    Returns the undo entries. A slot already holding that person is left alone. */
export function applyEdits(state, edits) {
  const byId = new Map((state.slots || []).map((x) => [x.id, x])), undo = [];
  const showingIn = (x) => (x && x.person && x.status !== "open" && x.status !== "declined" ? x.person : null);
  for (const e of edits) {
    const ids = e.cell.ids.split(",");
    let want = ids.map((_, k) => e.persons[k] || null);
    if (ids.length > 1) {
      // a joined cell ("Deepak & Suresh"): a name already in a spot stays there; only new names fill the spots freed,
      // so nobody who didn't change is moved (and told again at Publish)
      const names = want.filter(Boolean), keep = ids.map((id) => { const p = showingIn(byId.get(id)); return names.includes(p) ? p : null; });
      const rest = names.filter((n) => !keep.includes(n));
      want = keep.map((p) => p || rest.shift() || null);
    }
    ids.forEach((id, k) => {
      const x = byId.get(id), p = want[k]; if (!x) return;
      if (showingIn(x) === p) return;
      const before = { person: x.person ?? null, status: x.status, dirty: !!x.dirty };
      x.person = p; x.status = p ? "confirmed" : "open"; x.dirty = true;
      undo.push({ slotId: id, before, after: { person: x.person, status: x.status } });
    });
  }
  return undo;
}

/* ---------- the leader lock (protected ranges) ---------- */

/** Who leads each team, and their emails from Roster's contacts. */
export async function editorsOf(store, state, saEmail) {
  const cfg = state.cfg || {}, contacts = (await store.getItem("contacts")) || {};
  const admins = (await adminList(store)).filter((a) => a.includes("@"));
  const names = new Set([...(cfg.people || []), ...Object.values(cfg.pool || {}).flat(), ...Object.values(cfg.leaders || {})].filter((n) => typeof n === "string" && n));
  const teams = [...new Set([...Object.keys(cfg.pool || {}), ...Object.keys(cfg.roles || {})])].map((team) => {
    const leaders = [...names].filter((n) => leadTeamsOf(state, n).includes(team)).sort();
    const emails = [], noEmail = [];
    for (const n of leaders) { const e = String((contacts[n] && contacts[n].email) || "").trim().toLowerCase(); if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) emails.push(e); else noEmail.push(n); }
    return { team, leaders, emails: [...new Set(emails)], noEmail };
  });
  return { saEmail: saEmail || "", admins, teams };
}
/** Protected ranges: each team's rows, from today's column on, editable only by Roster, the admins and that team's leaders. */
export function protectionsFor(maps, editors) {
  const out = [], byTeam = new Map(editors.teams.map((t) => [t.team, t]));
  for (const { tab, m } of maps) {
    const startCol = tab.kind === "cleanup" ? 1 : m.futureCol;
    if (startCol == null) continue;
    const rows = [...m.rows].sort((a, b) => a.row - b.row);
    for (let i = 0; i < rows.length;) {
      let j = i; while (j + 1 < rows.length && rows[j + 1].team === rows[i].team && rows[j + 1].row === rows[j].row + 1) j++;
      const t = byTeam.get(rows[i].team), users = [...new Set([editors.saEmail, ...editors.admins, ...((t && t.emails) || [])].filter(Boolean))];
      out.push({ range: { sheetId: tab.sheetId, startRowIndex: rows[i].row, endRowIndex: rows[j].row + 1, startColumnIndex: startCol, ...(tab.kind === "cleanup" ? { endColumnIndex: 2 } : {}) },
        description: "Roster: only " + rows[i].team + " leaders and admins edit these rows", warningOnly: false, editors: { users } });
      i = j + 1;
    }
  }
  return out;
}

/* ---------- one sync ---------- */

async function patchCfg(store, fn) { const c = await store.getItem("sheetCfg"); if (!c) return null; fn(c); await store.putItem("sheetCfg", c); return c; }
const issueText = (kind, S, A, why) => kind === "conflict" ? "Sheet said \"" + S + "\". Roster kept \"" + (A || "open") + "\" (changed in the app)." : why;
const noteText = (iss) => "Roster: " + iss.text + (iss.kind === "conflict" ? " See Roster > More > Google Sheet." : "");
const where = (c) => ({ key: c.key, tab: c.tab, cell: c.cell, sheetId: c.sheetId, row: c.row, col: c.col, sid: c.sid, date: c.date, svc: c.svc, team: c.team || "Cleanup", role: c.role, label: c.label });

/**
 * Reads the sheet and syncs it with Roster. opts:
 *   by      who ran it ("every 5 min" or an admin's name)
 *   force   Map(cellId -> { use: "sheet"|"roster", sheet, app }): an admin's choice per cell (compare or two-way)
 *   held    "bring" | "ignore": the admin's answer to a held big change
 *   heldCells  Map(cellId -> sheet value) the admin saw held; only those cells, still with those values, take the answer
 * Returns { ok, run, mode, read, imported, wrote, conflicts, refused, warned, held, diffs, resolved } or { ok: false, skipped?, error }.
 */
export async function sheetSync(store, env, { now = Date.now(), fetchFn = fetch, by = "every 5 min", force = null, held = null, heldCells = null } = {}) {
  const cfg = await store.getItem("sheetCfg");
  if (!cfg) return { ok: false, skipped: "off", error: "Connect a sheet first." };
  if (cfg.paused) return { ok: false, skipped: "paused", error: cfg.paused };
  const sa = saKey(env); if (!sa) return { ok: false, skipped: "key", error: NOT_SET_UP };
  const lock = await store.getItem("sheetLock");
  if (lock && lock.until > now) return { ok: false, skipped: "busy", error: BUSY };
  await store.putItem("sheetLock", { until: now + LOCK_MS });
  const run = runId(now), t0 = Date.now(), ctx = {};
  try {
    const r = await syncOnce(store, env, cfg, sa, { now, fetchFn, by, force, held, heldCells, run, ctx });
    await store.putItem("sheetKeyErr", "");
    await finishRun(store, { ...r, run, at: now, by, ok: true, error: "", ms: Date.now() - t0 });
    return { ok: true, ...r, run };
  } catch (e) {
    if (!(e instanceof GoogleError)) throw e;
    if (e.kind === "key") await store.putItem("sheetKeyErr", e.message);
    // a refusal (400) comes back the same every time, so it counts toward the pause too
    if (e.kind === "access" || e.kind === "bad") await patchCfg(store, (c) => { c.fails = (c.fails || 0) + 1; if (c.fails >= MAX_FAILS) c.paused = e.kind === "access" ? "Can't open the sheet. Is it still shared with " + sa.email + "?" : "Stopped after " + c.fails + " failed syncs. " + e.message; });
    // what came into Roster before the failure still shows (its undo is already saved)
    const done = ctx.res && ctx.res.imported ? { imported: ctx.res.imported, warned: ctx.res.warned, refused: ctx.res.refused } : {};
    await finishRun(store, { ...done, run, at: now, by, ok: false, error: e.message, mode: cfg.mode, ms: Date.now() - t0 });
    return { ok: false, error: e.message, kind: e.kind, status: e.status };
  } finally { await store.deleteKeys(["sheetLock"]); }
}

/** A run's id: its time, and a few letters so two runs in the same millisecond differ. */
const runId = (now) => "r" + now + Math.random().toString(36).slice(2, 6);
async function finishRun(store, r) {
  const last = { run: r.run, at: r.at, ok: r.ok, error: r.error || "", by: r.by, mode: r.mode, read: r.read || 0, imported: r.imported || 0, wrote: r.wrote || 0,
    conflicts: r.conflicts || 0, refused: r.refused || 0, warned: r.warned || 0, held: r.held || 0, diffs: r.diffs || 0, ms: r.ms || 0 };
  await store.putItem("sheetStatus", last);
  // History keeps runs that did something, failed, or were an admin's; a quiet cron run only updates the status
  if (!r.ok || last.imported || last.wrote || last.conflicts || last.refused || r.by !== "every 5 min") {
    const runs = (await store.getItem("sheetRuns")) || []; runs.unshift(last); await store.putItem("sheetRuns", runs.slice(0, MAX_RUNS));
  }
}

async function syncOnce(store, env, cfg, sa, { now, fetchFn, by, force, held, heldCells, run, ctx }) {
  const token = await googleToken(store, env, sa, { now, fetchFn });
  const meta = await getMeta(fetchFn, token, env, cfg.id, sa.email);
  const book = bookTabs(meta, parseState((await store.get()).data));
  const ranges = book.synced.map(rangeOf);
  const values = ranges.length ? await batchGet(fetchFn, token, env, cfg.id, ranges, sa.email) : [];
  // a date typed as a formula ("=C1+7") is read again as its value, so its column is synced and not added a second time
  const fx = book.synced.map((t, i) => (t.kind === "grid" && ((values[i] || [])[0] || []).some((v, j) => j >= 2 && typeof v === "string" && /^\s*=/.test(v)) ? i : -1)).filter((i) => i >= 0);
  if (fx.length) {
    const heads = await batchGet(fetchFn, token, env, cfg.id, fx.map((i) => quoteTab(book.synced[i].name) + "!A1:" + colName(Math.max(book.synced[i].cols, 2) - 1) + "1"), sa.email, "UNFORMATTED_VALUE");
    fx.forEach((i, k) => { const h = (heads[k] || [])[0] || []; values[i][0] = values[i][0].map((v, j) => (j >= 2 && typeof h[j] === "number" ? h[j] : v)); });
  }

  // ---- from here to the write: storage only, so the Durable Object runs it in one go against PUT /api/state
  const { rev, data } = await store.get();
  const state = parseState(data), today = istDate(now), twoway = cfg.mode === "twoway";
  const maps = book.synced.map((tab, i) => ({ tab, m: mapTab(tab, values[i] || [], state, today, { append: twoway }) }));
  const cells = maps.flatMap((x) => x.m.cells), unmatched = [...book.unmatched, ...maps.flatMap((x) => x.m.unmatched)];
  const cellById = new Map(cells.map((c) => [c.id, c]));
  const slotById = new Map((state.slots || []).map((x) => [x.id, x]));
  const idx = peopleIndex(state, await store.getItem("hubPeople"));
  const pending = new Set((state.requests || []).filter((r) => r && r.state === "pending").map((r) => r.slot));
  const base = (await store.getItem("sheetBase")) || {}, issues = (await store.getItem("sheetIssues")) || {};
  const res = { mode: cfg.mode, read: cells.filter((c) => !c.fresh).length, imported: 0, wrote: 0, conflicts: 0, refused: 0, warned: 0, held: 0, diffs: 0, resolved: { refused: [], skipped: [] } };
  ctx.res = res;
  const writes = [], ins = [], diffs = [], logs = [], baseSet = {};
  const log = (c, dir, was, nowV, result) => logs.push({ at: now, run, dir, tab: c.tab, cell: c.cell, date: c.date, svcName: svcName(state, c.svc), team: c.team || "Cleanup", label: c.label, was, now: nowV, result });
  const out = (c, S, A, result) => writes.push({ c, S, A, result });
  const diff = (c, S, A) => { const v = vetValue(S, c, state, idx, pending); diffs.push({ ...where(c), id: c.id, svcName: svcName(state, c.svc), sheet: S, app: A, canUseSheet: v.ok, why: v.ok ? "" : v.why, warn: (v.ok && v.warn) || "" }); };
  // issues follow their cell when rows move; past ones go
  for (const k of Object.keys(issues)) if (issues[k].date < today) delete issues[k];
  for (const c of cells) if (issues[c.id]) Object.assign(issues[c.id], where(c));

  for (const c of cells) {
    const S = tidy(cellText(c.raw)), A = appValueOf(c, slotById), nS = normVal(S, c.joined), nA = normVal(A, c.joined);
    const f = force && force.get(c.id);
    if (f && nS !== nA) {
      // an admin's choice holds only for the values they saw
      if (f.sheet !== undefined && normVal(f.sheet, c.joined) !== nS) res.resolved.skipped.push({ key: c.key, why: "Changed in the sheet since. Look again." });
      else if (f.app !== undefined && normVal(f.app, c.joined) !== nA) res.resolved.skipped.push({ key: c.key, why: "Changed in Roster since. Look again." });
      else if (f.use === "roster") { out(c, S, A, "written"); continue; }
      else { const v = vetValue(S, c, state, idx, pending); if (v.ok) { ins.push({ c, S, A, nS, v, forced: true }); continue; } res.resolved.refused.push({ key: c.key, why: v.why }); }
    }
    if (nS === nA) { baseSet[c.id] = nA; if (issues[c.id] && issues[c.id].kind === "refused") delete issues[c.id]; continue; }
    if (!twoway) { diff(c, S, A); continue; }
    const b = base[c.id] && base[c.id].ids === c.ids ? base[c.id].v : undefined;
    const d = c.fresh ? "out" : decide(nS, nA, b);
    if (d === "out") { out(c, S, A, "written"); continue; }
    if (d === "diff") { diff(c, S, A); continue; } // never in step and both have a name: an admin picks, nothing is written
    if (d === "conflict") {
      out(c, S, A, "conflict"); res.conflicts++;
      issues[c.id] = { ...where(c), kind: "conflict", sheet: S, app: A, text: issueText("conflict", S, A), canUseSheet: vetValue(S, c, state, idx, pending).ok, at: now, run };
      continue;
    }
    ins.push({ c, S, A, nS, v: vetValue(S, c, state, idx, pending) });
  }

  // the mass-change guard: a sort, a paste or a fill-down doesn't become dozens of drafts on its own
  // an answer to a held change covers only the cells the admin saw, still with the values they saw; the rest is checked again
  const saw = (e) => !!(held && heldCells && heldCells.has(e.c.id) && normVal(heldCells.get(e.c.id), e.c.joined) === e.nS);
  const auto = ins.filter((e) => !e.forced && !saw(e)), heldBefore = await store.getItem("sheetHeld");
  let heldNow = null;
  if (twoway && (auto.length > BIG_N || (auto.length >= BIG_MIN && auto.length > BIG_PART * cells.length))) {
    heldNow = { n: auto.length, at: (heldBefore && heldBefore.n === auto.length && heldBefore.at) || now, text: "Big change from the sheet (" + auto.length + " cells). Check it.",
      cells: auto.map((e) => ({ ...where(e.c), id: e.c.id, svcName: svcName(state, e.c.svc), sheet: e.S, app: e.A })) };
    res.held = auto.length;
  }
  const toImport = [];
  for (const e of ins) {
    if (heldNow && !e.forced && !saw(e)) continue;
    if (held === "ignore" && saw(e)) { out(e.c, e.S, e.A, "ignored"); continue; }
    if (!e.v.ok) {
      const was = issues[e.c.id];
      if (was && was.kind === "refused" && was.sheet === e.S) continue; // already listed and noted: nothing new
      res.refused++;
      issues[e.c.id] = { ...where(e.c), kind: "refused", sheet: e.S, app: e.A, text: e.v.why + " Not saved in Roster.", canUseSheet: false, at: now, run };
      log(e.c, "in", e.A, e.S, "refused");
      continue;
    }
    toImport.push(e);
  }

  // into Roster as drafts, in one save (rev goes up by one)
  let undoEdits = [];
  if (toImport.length) {
    undoEdits = applyEdits(state, toImport.map((e) => ({ cell: e.c, persons: e.v.persons })));
    const saved = undoEdits.length ? await store.put(rev, JSON.stringify(state)) : { ok: true };
    if (saved.ok) {
      for (const e of toImport) {
        baseSet[e.c.id] = e.nS; res.imported++;
        if (e.v.warn) { res.warned++; issues[e.c.id] = { ...where(e.c), kind: "warn", sheet: e.S, app: e.A, text: e.v.warn + " Saved as a draft.", canUseSheet: false, at: now, run }; }
        else if (issues[e.c.id] && issues[e.c.id].kind !== "conflict") delete issues[e.c.id];
        log(e.c, "in", e.A, e.S, e.v.warn ? "warn" : "applied");
      }
      // saved now, before any call to Google: a failure below can't lose the undo, the log or the agreed values
      setBase(base, baseSet, cellById);
      const u = (await store.getItem("sheetUndo")) || [];
      if (undoEdits.length) u.unshift({ run, at: now, by, undone: null, edits: undoEdits });
      await store.putItems({ sheetBase: base, sheetIssues: issues, sheetUndo: u.slice(0, MAX_UNDO), sheetLog: [...logs.reverse(), ...((await store.getItem("sheetLog")) || [])].slice(0, MAX_LOG) });
      logs.length = 0;
    } else undoEdits = []; // someone saved at the same moment: the next sync tries again
  }

  // ---- write to the sheet: recheck the cells first (critique 8), then one batchUpdate, structure first (critique 1)
  // Roster's notes are kept by cell, so a note follows its row when rows move; compare mode writes none
  const notes = (await store.getItem("sheetNotes")) || {}, wantNotes = {};
  if (twoway) for (const [id, iss] of Object.entries(issues)) if (cellById.has(id) && !iss.seen) wantNotes[id] = noteText(iss);
  // a note on a cell that is now past (or no longer matched) is left as it is: past dates are never written
  if (twoway) for (const k of Object.keys(notes)) if (!cellById.has(k)) delete notes[k];
  let noteOps = twoway ? [...new Set([...Object.keys(notes), ...Object.keys(wantNotes)])].filter((k) => (notes[k] || "") !== (wantNotes[k] || "")) : [];
  const tabIdx = new Map(book.synced.map((t, i) => [t.name, i]));
  if (noteOps.length) {
    // what is there now: someone else's note is never replaced or cleared, only Roster's own ("Roster: ...")
    const opTabs = [...new Set(noteOps.map((k) => cellById.get(k).tab))];
    const have = await readNotes(fetchFn, await googleToken(store, env, sa, { now, fetchFn }), env, cfg.id, opTabs.map((t) => ranges[tabIdx.get(t)]), sa.email);
    noteOps = noteOps.filter((k) => {
      const cur = have.get(cellById.get(k).key) || "", want = wantNotes[k] || "";
      if (cur === want || (cur && !/^Roster:/.test(cur))) { if (want && cur === want) notes[k] = want; else delete notes[k]; return false; }
      return true;
    });
  }
  let valueWrites = writes.filter((w) => !w.c.fresh || normVal(w.A, w.c.joined) !== "");
  if (valueWrites.length) {
    // a new date column's cells too: it was empty when read, and must still be
    const again = await batchGet(fetchFn, await googleToken(store, env, sa, { now, fetchFn }), env, cfg.id, ranges, sa.email);
    valueWrites = valueWrites.filter((w) => {
      if (tidy(cellText(((again[tabIdx.get(w.c.tab)] || [])[w.c.row] || [])[w.c.col])) === w.S) return true;
      res.resolved.skipped.push({ key: w.c.key, why: "Changed in the sheet since. Look again." }); return false; // picked up next sync
    });
  }
  const prot = twoway && cfg.lock ? protectionsFor(maps, await editorsOf(store, state, sa.email)) : [];
  // a protection removed by hand is put back; only ones still there are deleted (a gone id fails the whole batch)
  const live = liveProts(meta, cfg.protIds);
  const protHash = JSON.stringify(prot), protChange = twoway && (protHash !== (cfg.protHash || "[]") || (!!cfg.lock && live.lost));
  const appends = twoway ? maps.flatMap(({ tab, m }) => m.appends.map((a) => ({ tab, a }))) : [];
  const touched = new Set([...valueWrites.map((w) => w.c.tab), ...appends.map((x) => x.tab.name), ...noteOps.map((k) => cellById.get(k).tab)]);
  const reqs = [], backups = { ...(cfg.backups || {}) }, sheetsNow = (meta && meta.sheets) || [], existing = new Set(sheetsNow.map((s) => s.properties && s.properties.title));
  // a hidden copy of each tab before Roster's first write to it
  let nextIndex = sheetsNow.length;
  for (const t of book.synced) if (touched.has(t.name) && !backups[t.name]) {
    let name = "Roster backup " + t.name + " " + today; for (let i = 2; existing.has(name); i++) name = "Roster backup " + t.name + " " + today + " " + i;
    const newId = 900000000 + Math.floor(Math.random() * 99999999);
    reqs.push({ duplicateSheet: { sourceSheetId: t.sheetId, newSheetId: newId, insertSheetIndex: nextIndex++, newSheetName: name } },
      { updateSheetProperties: { properties: { sheetId: newId, hidden: true }, fields: "hidden" } });
    backups[t.name] = name; existing.add(name);
  }
  // new date columns (or Cleanup rows) at the end, formatted like the one before
  const grow = new Map();
  for (const { tab, a } of appends) {
    const g = grow.get(tab.name) || { cols: tab.colCount, rows: tab.rowCount }; grow.set(tab.name, g);
    const fmt = (src, dst) => ({ copyPaste: { source: { sheetId: tab.sheetId, ...src }, destination: { sheetId: tab.sheetId, ...dst }, pasteType: "PASTE_FORMAT" } });
    if (a.kind === "col") {
      if (a.col >= g.cols) { reqs.push({ appendDimension: { sheetId: tab.sheetId, dimension: "COLUMNS", length: a.col - g.cols + 1 } }); g.cols = a.col + 1; }
      reqs.push(fmt({ startRowIndex: 0, endRowIndex: g.rows, startColumnIndex: a.from, endColumnIndex: a.from + 1 }, { startRowIndex: 0, endRowIndex: g.rows, startColumnIndex: a.col, endColumnIndex: a.col + 1 }));
      reqs.push(cellReq(tab.sheetId, 0, a.col, { userEnteredValue: { numberValue: isoToSerial(a.date) } }, "userEnteredValue"));
    } else {
      if (a.row >= g.rows) { reqs.push({ appendDimension: { sheetId: tab.sheetId, dimension: "ROWS", length: a.row - g.rows + 1 } }); g.rows = a.row + 1; }
      reqs.push(fmt({ startRowIndex: a.from, endRowIndex: a.from + 1, startColumnIndex: 0, endColumnIndex: 2 }, { startRowIndex: a.row, endRowIndex: a.row + 1, startColumnIndex: 0, endColumnIndex: 2 }));
      reqs.push(cellReq(tab.sheetId, a.row, 0, { userEnteredValue: { numberValue: isoToSerial(a.date) } }, "userEnteredValue"));
    }
  }
  const protAt = reqs.length;
  if (protChange) { for (const id of live.mine) reqs.push({ deleteProtectedRange: { protectedRangeId: id } }); for (const p of prot) reqs.push({ addProtectedRange: { protectedRange: p } }); }
  // values (stringValue = RAW: never run as a formula) and Roster's notes, one request per cell
  const byKey = new Map();
  for (const w of valueWrites) byKey.set(w.c.key, { c: w.c, value: w.A });
  for (const k of noteOps) { const c = cellById.get(k), e = byKey.get(c.key) || { c }; e.note = wantNotes[k] || ""; byKey.set(c.key, e); }
  for (const e of byKey.values()) {
    const v = {}, fields = [];
    if ("value" in e) { fields.push("userEnteredValue"); if (e.value) v.userEnteredValue = { stringValue: e.value }; }
    if ("note" in e) { fields.push("note"); v.note = e.note; }
    reqs.push(cellReq(e.c.sheetId, e.c.row, e.c.col, v, fields.join(",")));
  }
  const tabs = maps.map(({ tab, m }) => { const d = [...m.dates].sort(); return { name: tab.name, kind: tab.kind, svc: tab.svc, svcName: svcName(state, tab.svc), dates: d.length, first: d[0] || "", last: d[d.length - 1] || "" }; });
  const cfgPatch = { tabs, notSynced: book.notSynced, fails: 0 }; if (book.title) cfgPatch.title = book.title;
  if (reqs.length) {
    const reply = await batchUpdate(fetchFn, await googleToken(store, env, sa, { now, fetchFn }), env, cfg.id, reqs, sa.email);
    if (protChange) { cfgPatch.protIds = ((reply && reply.replies) || []).slice(protAt).map((r) => r && r.addProtectedRange && r.addProtectedRange.protectedRange && r.addProtectedRange.protectedRange.protectedRangeId).filter((x) => x != null); cfgPatch.protHash = protHash; }
    cfgPatch.backups = backups;
    for (const w of valueWrites) { baseSet[w.c.id] = normVal(w.A, w.c.joined); res.wrote++; log(w.c, "out", w.S, w.A, w.result); }
    for (const k of noteOps) { if (wantNotes[k]) notes[k] = wantNotes[k]; else delete notes[k]; }
  }
  await patchCfg(store, (c) => Object.assign(c, cfgPatch));
  // the agreed values: one save per run (critique 18)
  setBase(base, baseSet, cellById);
  for (const k of Object.keys(base)) if (k.slice(0, 10) < today) delete base[k];
  res.diffs = diffs.length;
  const prevLog = (await store.getItem("sheetLog")) || [];
  await store.putItems({ sheetBase: base, sheetIssues: issues, sheetUnmatched: unmatched, sheetNotes: notes, sheetDiffs: diffs, sheetLog: [...logs.reverse(), ...prevLog].slice(0, MAX_LOG) });
  if (heldNow) await store.putItem("sheetHeld", heldNow); else if (heldBefore) await store.deleteKeys(["sheetHeld"]);
  return res;
}
const setBase = (base, baseSet, cellById) => { for (const [id, v] of Object.entries(baseSet)) base[id] = { v, ids: cellById.get(id).ids }; };
const cellReq = (sheetId, row, col, value, fields) => ({ updateCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: col, endColumnIndex: col + 1 }, rows: [{ values: [value] }], fields } });

/* ---------- admin actions ---------- */

const SHEET_ID_RE = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,100})/;
export function sheetIdOf(url) { const s = String(url || "").trim(); const m = SHEET_ID_RE.exec(s); return m ? m[1] : /^[A-Za-z0-9_-]{30,100}$/.test(s) ? s : ""; }

/** Connect: reads the title and tabs, then one compare (reads only). */
export async function sheetConnect(store, env, { url, by }, { now = Date.now(), fetchFn = fetch } = {}) {
  const id = sheetIdOf(url);
  if (!id) return { status: 400, body: { ok: false, error: "Paste the sheet's link." } };
  if (await store.getItem("sheetCfg")) return { status: 409, body: { ok: false, error: "A sheet is already connected. Disconnect it first." } };
  const sa = saKey(env); if (!sa) return { status: 503, body: { ok: false, error: NOT_SET_UP } };
  let meta;
  try { meta = await getMeta(fetchFn, await googleToken(store, env, sa, { now, fetchFn }), env, id, sa.email); }
  catch (e) {
    if (!(e instanceof GoogleError)) throw e;
    if (e.kind === "key") await store.putItem("sheetKeyErr", e.message);
    return e.kind === "access" ? { status: 403, body: { ok: false, error: "Share the sheet with " + sa.email + " as Editor, then try again." } } : { status: 502, body: { ok: false, error: e.message } };
  }
  const state = parseState((await store.get()).data), book = bookTabs(meta, state);
  if (!book.synced.length) {
    const kinds = Object.keys((state.cfg && state.cfg.services) || {}).filter((k) => !/clean/i.test(k));
    return { status: 400, body: { ok: false, error: "No tab here matches a Roster service (" + kinds.join(", ") + ")." } };
  }
  await store.deleteKeys(SHEET_ITEMS);
  await store.putItem("sheetKeyErr", "");
  const sheetUrl = "https://docs.google.com/spreadsheets/d/" + id + "/edit";
  await store.putItem("sheetCfg", { id, title: book.title, url: sheetUrl, mode: "compare", lock: false, backups: {}, protIds: [], protHash: "[]", fails: 0, paused: "", connectedAt: now, connectedBy: by || "" });
  const r = await sheetSync(store, env, { now, fetchFn, by: by || "Connect" });
  return { status: 200, body: { ok: true, id, title: book.title, url: sheetUrl, found: book.synced.map((t) => t.name), notSynced: book.notSynced, diffs: r.ok ? r.diffs : 0, ...(r.ok ? {} : { error: r.error }) } };
}

/** A sync is running: an action now would be saved over by it when it ends (other calls run while it waits on Google). */
async function busyNow(store, now) { const l = await store.getItem("sheetLock"); return !!(l && l.until > now); }
const BUSY_REPLY = { status: 409, body: { ok: false, error: BUSY } };

/** Disconnect: Roster stops reading and writing; the leader lock's protections are taken off when it can. */
export async function sheetDisconnect(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  if (await busyNow(store, now)) return BUSY_REPLY;
  const cfg = await store.getItem("sheetCfg"), sa = saKey(env);
  if (cfg && sa && (cfg.lock || (cfg.protIds || []).length)) {
    // held while Google is asked, so a sync can't start and save its items back after the disconnect
    await store.putItem("sheetLock", { until: now + LOCK_MS });
    try {
      const tok = await googleToken(store, env, sa, { now, fetchFn }), mine = liveProts(await getMeta(fetchFn, tok, env, cfg.id, sa.email), cfg.protIds).mine;
      if (mine.length) await batchUpdate(fetchFn, tok, env, cfg.id, mine.map((id) => ({ deleteProtectedRange: { protectedRangeId: id } })), sa.email);
    } catch {}
  }
  await store.deleteKeys(SHEET_ITEMS);
  return { status: 200, body: { ok: true } };
}

/** PUT /api/sheet: { mode }, { lock }, { resume }. */
export async function sheetPut(store, env, b, { now = Date.now(), fetchFn = fetch, by = "" } = {}) {
  const cfg = await store.getItem("sheetCfg");
  if (!cfg) return { status: 400, body: { ok: false, error: "Connect a sheet first." } };
  let wrote = 0;
  if (b.resume) await patchCfg(store, (c) => { c.paused = ""; c.fails = 0; });
  if (typeof b.lock === "boolean") await patchCfg(store, (c) => { c.lock = b.lock; });
  if (b.mode === "compare") await patchCfg(store, (c) => { c.mode = "compare"; });
  if (b.mode === "twoway" && cfg.mode !== "twoway") {
    if (b.confirm !== true) return { status: 400, body: { ok: false, error: "Confirm to turn on two-way." } };
    // a fresh compare first: the differences must be settled (or Roster wins them) before two-way (critique 3)
    const r = await sheetSync(store, env, { now, fetchFn, by });
    if (!r.ok) return { status: r.skipped === "busy" ? 409 : 502, body: { ok: false, error: r.error } };
    const diffs = (await store.getItem("sheetDiffs")) || [];
    if (diffs.length && b.rosterWinsRest !== true) return { status: 409, body: { ok: false, error: "Settle the " + diffs.length + " difference" + (diffs.length > 1 ? "s" : "") + " first, or let Roster win the rest.", diffs: diffs.length } };
    if (diffs.length) {
      const w = await sheetSync(store, env, { now, fetchFn, by, force: new Map(diffs.map((d) => [d.id, { use: "roster", sheet: d.sheet, app: d.app }])) });
      if (!w.ok) return { status: w.skipped === "busy" ? 409 : 502, body: { ok: false, error: w.error } };
      wrote = w.wrote;
      const left = (await store.getItem("sheetDiffs")) || [];
      if (left.length) return { status: 409, body: { ok: false, error: "The sheet changed meanwhile. Look again.", diffs: left.length } };
    }
    await patchCfg(store, (c) => { c.mode = "twoway"; });
    await store.putItem("sheetDiffs", []);
  }
  let c = await store.getItem("sheetCfg");
  // in two-way the lock goes on (or off) at once; compare mode writes nothing, so it waits for two-way
  if (typeof b.lock === "boolean" && c.mode === "twoway") { const r = await sheetSync(store, env, { now, fetchFn, by }); if (!r.ok && r.skipped !== "busy") return { status: 502, body: { ok: false, error: r.error } }; c = await store.getItem("sheetCfg"); }
  return { status: 200, body: { ok: true, mode: c.mode, lock: !!c.lock, wrote } };
}

/** POST /api/sheet/resolve: one difference ({ key, use }) or all of them ({ all, confirm }). */
export async function sheetResolve(store, env, b, { now = Date.now(), fetchFn = fetch, by = "" } = {}) {
  const diffs = (await store.getItem("sheetDiffs")) || [];
  let pick = [], use;
  if (b.all) { if (b.confirm !== true) return { status: 400, body: { ok: false, error: "Confirm first." } }; use = b.all; pick = use === "sheet" ? diffs.filter((d) => d.canUseSheet) : diffs; }
  else { use = b.use; pick = diffs.filter((d) => d.key === b.key); }
  if (!["sheet", "roster"].includes(use) || !pick.length) return { status: 400, body: { ok: false, error: "Nothing to settle." } };
  const r = await sheetSync(store, env, { now, fetchFn, by, force: new Map(pick.map((d) => [d.id, { use, sheet: d.sheet, app: d.app }])) });
  if (!r.ok) return { status: r.skipped === "busy" ? 409 : 502, body: { ok: false, error: r.error } };
  return { status: 200, body: { ok: true, imported: r.imported, wrote: r.wrote, refused: r.resolved.refused, skipped: r.resolved.skipped } };
}

/** POST /api/sheet/held: bring the held big change in, or put Roster's values back over it. */
export async function sheetHeldAct(store, env, b, { now = Date.now(), fetchFn = fetch, by = "" } = {}) {
  const h = await store.getItem("sheetHeld");
  if (!h) return { status: 400, body: { ok: false, error: "Nothing is held." } };
  if (!["bring", "ignore"].includes(b.action)) return { status: 400, body: { ok: false, error: "Bring in or ignore?" } };
  // the answer is for what the admin saw: a later paste is checked on its own
  const r = await sheetSync(store, env, { now, fetchFn, by, held: b.action, heldCells: new Map((h.cells || []).filter((c) => c.id).map((c) => [c.id, c.sheet])) });
  if (!r.ok) return { status: r.skipped === "busy" ? 409 : 502, body: { ok: false, error: r.error } };
  return { status: 200, body: { ok: true, imported: r.imported, wrote: r.wrote, held: r.held } };
}

/** POST /api/sheet/issue: "useSheet" brings the sheet's value in (a conflict Roster won), "dismiss" clears the issue and its note. */
export async function sheetIssueAct(store, env, b, { now = Date.now(), fetchFn = fetch, by = "" } = {}) {
  if (await busyNow(store, now)) return BUSY_REPLY;
  const issues = (await store.getItem("sheetIssues")) || {};
  const id = Object.keys(issues).find((k) => issues[k].key === b.key);
  if (!id) return { status: 404, body: { ok: false, error: "That's already settled." } };
  const iss = issues[id];
  if (b.action === "dismiss") {
    // a refused name stays in the sheet until someone types a fix: keep it as seen, or the next sync would list it and note it again
    if (iss.kind === "refused") iss.seen = true; else delete issues[id];
    await store.putItem("sheetIssues", issues); // the next sync takes Roster's note off the cell
    return { status: 200, body: { ok: true, result: "dismissed", why: "" } };
  }
  if (b.action !== "useSheet" || iss.kind !== "conflict") return { status: 400, body: { ok: false, error: "Only a conflict can take the sheet's value." } };
  // storage only: the slot must still hold what Roster kept
  const { rev, data } = await store.get(), state = parseState(data);
  const slotIds = id.endsWith("|*") ? (state.slots || []).filter((x) => x.sid === iss.sid).map((x) => x.id) : [(state.slots || []).filter((x) => x.sid === iss.sid && x.team === iss.team && x.role === iss.role)[+id.split("|").pop()]].filter(Boolean).map((x) => x.id);
  const cell = { ids: slotIds.join(","), joined: id.endsWith("|*"), team: iss.team };
  if (!slotIds.length) return { status: 200, body: { ok: true, result: "refused", why: "That spot isn't in Roster any more." } };
  const byId = new Map(state.slots.map((x) => [x.id, x]));
  if (normVal(appValueOf(cell, byId), cell.joined) !== normVal(iss.app, cell.joined)) return { status: 200, body: { ok: true, result: "refused", why: "Changed since in Roster. Look again." } };
  const v = vetValue(iss.sheet, cell, state, peopleIndex(state, await store.getItem("hubPeople")), new Set((state.requests || []).filter((r) => r && r.state === "pending").map((r) => r.slot)));
  if (!v.ok) return { status: 200, body: { ok: true, result: "refused", why: v.why } };
  const run = runId(now), edits = applyEdits(state, [{ cell, persons: v.persons }]);
  if (edits.length) {
    const r = await store.put(rev, JSON.stringify(state));
    if (!r.ok) return { status: 409, body: { ok: false, error: "Someone saved at the same moment. Try again." } };
    const u = (await store.getItem("sheetUndo")) || []; u.unshift({ run, at: now, by, undone: null, edits }); await store.putItem("sheetUndo", u.slice(0, MAX_UNDO));
    const runs = (await store.getItem("sheetRuns")) || []; runs.unshift({ run, at: now, ok: true, error: "", by, mode: "twoway", read: 0, imported: 1, wrote: 0, conflicts: 0, refused: 0, warned: 0, held: 0, diffs: 0, ms: 0 }); await store.putItem("sheetRuns", runs.slice(0, MAX_RUNS));
    const lg = (await store.getItem("sheetLog")) || []; lg.unshift({ at: now, run, dir: "in", tab: iss.tab, cell: iss.cell, date: iss.date, svcName: svcName(state, iss.svc), team: iss.team, label: iss.label, was: iss.app, now: iss.sheet, result: "applied" }); await store.putItem("sheetLog", lg.slice(0, MAX_LOG));
  }
  delete issues[id]; await store.putItem("sheetIssues", issues);
  await sheetSync(store, env, { now, fetchFn, by }); // puts the sheet's value back into the cell
  return { status: 200, body: { ok: true, result: "applied", why: "" } };
}

/** POST /api/sheet/undo { run }: puts back what that sync brought in, where the spot still holds it. */
export async function sheetUndo(store, env, b, { now = Date.now(), fetchFn = fetch, by = "" } = {}) {
  if (await busyNow(store, now)) return BUSY_REPLY;
  const list = (await store.getItem("sheetUndo")) || [], u = list.find((x) => x.run === b.run);
  if (!u) return { status: 404, body: { ok: false, error: "That sync can't be undone now." } };
  if (u.undone) return { status: 409, body: { ok: false, error: "Already undone." } };
  const { rev, data } = await store.get(), state = parseState(data), byId = new Map((state.slots || []).map((x) => [x.id, x]));
  let restored = 0; const skipped = [];
  for (const e of u.edits) {
    const x = byId.get(e.slotId);
    if (!x) { skipped.push({ slotId: e.slotId, why: "not in Roster any more" }); continue; }
    if ((x.person ?? null) !== e.after.person || x.status !== e.after.status) { skipped.push({ slotId: e.slotId, why: "changed since in Roster" }); continue; }
    // published since: the restore is a new draft
    x.person = e.before.person; x.status = e.before.status; x.dirty = x.dirty ? e.before.dirty : true; restored++;
  }
  if (restored) { const r = await store.put(rev, JSON.stringify(state)); if (!r.ok) return { status: 409, body: { ok: false, error: "Someone saved at the same moment. Try again." } }; }
  u.undone = { at: now, by, restored, skipped: skipped.length };
  await store.putItem("sheetUndo", list);
  const runs = (await store.getItem("sheetRuns")) || []; const row = runs.find((r) => r.run === u.run); if (row) { row.undone = u.undone; await store.putItem("sheetRuns", runs); }
  const lg = (await store.getItem("sheetLog")) || []; lg.unshift({ at: now, run: u.run, dir: "in", tab: "", cell: "", date: "", svcName: "", team: "", label: "Undo: " + restored + " put back", was: "", now: "", result: "undone" }); await store.putItem("sheetLog", lg.slice(0, MAX_LOG));
  const cfg = await store.getItem("sheetCfg");
  if (restored && cfg && cfg.mode === "twoway") await sheetSync(store, env, { now, fetchFn, by }); // the restored names go into the sheet
  return { status: 200, body: { ok: true, restored, skipped } };
}

/** GET /api/sheet: everything the admin screen shows. */
export async function sheetView(store, env, { now = Date.now() } = {}) {
  const sa = saKey(env), cfg = await store.getItem("sheetCfg"), state = parseState((await store.get()).data);
  const out = { ready: !!sa, missing: sa ? [] : ["GOOGLE_SA_KEY"], saEmail: sa ? sa.email : "", keyError: (await store.getItem("sheetKeyErr")) || "", sheet: null,
    diffs: [], issues: [], unmatched: [], held: null, drafts: [], runs: [], log: [], editors: await editorsOf(store, state, sa ? sa.email : "") };
  if (!cfg) return out;
  const lock = await store.getItem("sheetLock"), status = await store.getItem("sheetStatus");
  const undo = (await store.getItem("sheetUndo")) || [], undoRuns = new Set(undo.filter((u) => !u.undone).map((u) => u.run));
  out.sheet = { id: cfg.id, title: cfg.title, url: cfg.url, mode: cfg.mode, lock: !!cfg.lock, paused: cfg.paused || "", busy: !!(lock && lock.until > now),
    connectedAt: cfg.connectedAt, connectedBy: cfg.connectedBy, tabs: cfg.tabs || [], notSynced: cfg.notSynced || [], last: status || null };
  out.diffs = ((await store.getItem("sheetDiffs")) || []).map(({ sheetId, row, col, id, ...d }) => d);
  out.issues = Object.values((await store.getItem("sheetIssues")) || {}).filter((i) => !i.seen).map(({ sheetId, row, col, run, ...i }) => ({ ...i, svcName: svcName(state, i.svc) })).sort((a, b) => b.at - a.at);
  out.unmatched = (await store.getItem("sheetUnmatched")) || [];
  const h = await store.getItem("sheetHeld");
  if (h) out.held = { n: h.n, at: h.at, text: h.text, cells: h.cells.map(({ sheetId, row, col, id, ...c }) => c) };
  // drafts: unpublished changes that came from the sheet
  const fromSheet = new Set(undo.filter((u) => !u.undone).flatMap((u) => u.edits.map((e) => e.slotId)));
  const svcs = new Map((state.services || []).map((s) => [s.id, s])), per = new Map();
  for (const x of state.slots || []) if (x.dirty && fromSheet.has(x.id)) per.set(x.sid, (per.get(x.sid) || 0) + 1);
  out.drafts = [...per].map(([sid, n]) => { const s = svcs.get(sid) || {}; return { sid, date: s.date || "", svc: s.svc || "", svcName: svcName(state, s.svc), n }; }).sort((a, b) => (a.date < b.date ? -1 : 1));
  out.runs = ((await store.getItem("sheetRuns")) || []).map((r) => ({ ...r, canUndo: undoRuns.has(r.run), undone: r.undone || null }));
  out.log = ((await store.getItem("sheetLog")) || []).slice(0, 50);
  return out;
}

/** The one entry point for the Durable Object (RPC) and the tests. */
export async function sheetOp(store, env, op, args = {}, opts = {}) {
  if (op === "cron") return sheetSync(store, env, { ...opts, by: "every 5 min" });
  if (op === "sync") return sheetSync(store, env, { ...opts, by: args.by || "" });
  if (op === "connect") return sheetConnect(store, env, args, opts);
  if (op === "disconnect") return sheetDisconnect(store, env, opts);
  if (op === "put") return sheetPut(store, env, args, { ...opts, by: args.by || "" });
  if (op === "resolve") return sheetResolve(store, env, args, { ...opts, by: args.by || "" });
  if (op === "held") return sheetHeldAct(store, env, args, { ...opts, by: args.by || "" });
  if (op === "issue") return sheetIssueAct(store, env, args, { ...opts, by: args.by || "" });
  if (op === "undo") return sheetUndo(store, env, args, { ...opts, by: args.by || "" });
  if (op === "view") return sheetView(store, env, opts);
  throw new Error("unknown sheet op " + op);
}

/* ---------- routes ---------- */

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
/**
 * /api/sheet* (admins only, except /api/sheet/link for team leaders). See docs/sheet-setup.md and the contract in the
 * scratchpad sheet-api.md. The work runs inside the Durable Object (store.sheetOp) so a sync is atomic against
 * PUT /api/state and has its own subrequest budget.
 */
export async function handleSheet(request, env, store, url, { now = Date.now(), fetchFn } = {}) {
  const who = await whoIs(request, store, env), path = url.pathname;
  const opts = fetchFn ? { now, fetchFn } : { now };
  const op = (name, args) => (typeof store.sheetOp === "function" ? store.sheetOp(name, args) : sheetOp(store, env, name, args, opts));
  if (path === "/api/sheet/link") {
    if (request.method !== "GET") return json({ ok: false, error: "Method not allowed" }, 405);
    let ok = who.lead;
    if (!ok && who.me) ok = leadTeamsOf(parseState((await store.get()).data), who.me).length > 0;
    if (!ok) return json({ ok: false, error: "Leaders only" }, 403);
    const cfg = await store.getItem("sheetCfg");
    return json({ url: cfg ? cfg.url : "", title: cfg ? cfg.title : "" });
  }
  if (!who.lead) return json({ ok: false, error: "Admins only" }, 403);
  const by = who.me || (who.sess && (who.sess.name || who.sess.email)) || "an admin";
  if (path === "/api/sheet") {
    if (request.method === "GET") return json(await op("view", {}));
    if (request.method !== "PUT") return json({ ok: false, error: "Method not allowed" }, 405);
  } else if (request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
  let b; try { b = await request.json(); } catch { b = {}; }
  b = b && typeof b === "object" ? b : {};
  const send = (r) => json(r.body, r.status);
  if (path === "/api/sheet") return send(await op("put", { ...b, by }));
  if (path === "/api/sheet/connect") return send(await op("connect", { url: b.url, by }));
  if (path === "/api/sheet/disconnect") return send(await op("disconnect", {}));
  if (path === "/api/sheet/sync") { const r = await op("sync", { by }); return json(r, r.ok || r.skipped ? 200 : 502); }
  if (path === "/api/sheet/resolve") return send(await op("resolve", { key: b.key, use: b.use, all: b.all, confirm: b.confirm, by }));
  if (path === "/api/sheet/held") return send(await op("held", { action: b.action, by }));
  if (path === "/api/sheet/issue") return send(await op("issue", { key: b.key, action: b.action, by }));
  if (path === "/api/sheet/undo") return send(await op("undo", { run: String(b.run || ""), by }));
  return json({ ok: false, error: "Not found" }, 404);
}
