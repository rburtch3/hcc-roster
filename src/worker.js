// HCC Roster: serves the app page and keeps one shared copy of the roster
// in a Durable Object (SQLite storage, no setup needed on Cloudflare).
import { DurableObject } from "cloudflare:workers";
import { rowsForWeek, syncRows, publishTest, publishWeek, TEST_ROWS } from "./sevenshifts.js";
import { handleSignOut, handleHandoff } from "./hub.js";
import { handleRename, renameOnce } from "./rename.js";
import { addServiceOnce } from "./addsvc.js";
import { phoneFillOnce } from "./phonefill.js";
import { mergeOnce } from "./merge.js";
import { extendDaily } from "./extend.js";
import { waNotice } from "./wanotice.js";
import { gapTick, gapView } from "./gapalert.js";
import { handleRemovePerson } from "./remove.js";
import { cleanCards } from "./cards.js";
import { cleanInterests, stashInterests, moveInterestsOnce, handleInterests, INTERESTS_ITEM } from "./interests.js";
export { cleanInterests };
import { handleSuggest, suggestRetry } from "./suggest.js";
import { whoIs, handleSignIn, handleConfig, handleMe, handleAccess, handleAdmins, handleAuthProxy, leadTeamsOf } from "./auth.js";
import { handleHubPeople, handleHubTeams } from "./hubpeople.js";
import { handleGsheet } from "./gsheet.js";
import { BACKUP_CRON, runBackup, restoreBackup, lastBackup, handleBackups } from "./backup.js";
import { alertWatch, alertNote, alertOk, alertCheck, alertTest, handleAlerts } from "./alerts.js";
import { waContinue, handleWaHook, handleWaAdmin, waHookApply, waCfgPatch, waLoadCfg, waRulePut, waTickRun, waRunMoment, waRetry, waTestSend, waClaim, waDone, waSeen, waQueueTest, bridgeAuth, waReach, istDate, addDays } from "./wa.js";

const MAX = 1_000_000;
const MAX_CONTACTS = 200_000;

export class RosterStore extends DurableObject {
  async get() {
    const [data, rev] = await Promise.all([this.ctx.storage.get("state"), this.ctx.storage.get("rev")]);
    return { rev: rev ?? 0, data: data ?? null };
  }
  /** Saves only if nobody saved since `base`; otherwise returns the newer copy. */
  async put(base, text) {
    const rev = (await this.ctx.storage.get("rev")) ?? 0;
    if (base !== rev) return { ok: false, rev, data: (await this.ctx.storage.get("state")) ?? null };
    await this.ctx.storage.put({ state: text, rev: rev + 1 });
    return { ok: true, rev: rev + 1 };
  }
  async getItem(k) { return (await this.ctx.storage.get(k)) ?? null; }
  async putItem(k, v) { await this.ctx.storage.put(k, v); }
  /** Several keys in one write: all of them are saved, or none (up to 128 keys). */
  async putItems(obj) { await this.ctx.storage.put(obj); }
  /** { key: value } for the keys that exist (up to 128 keys). */
  async getItems(keys) { return Object.fromEntries(await this.ctx.storage.get(keys)); }
  /** The keys under prefix, in order; start and end (not included) narrow it, as in storage.list. */
  async listKeys(prefix, { start, end, limit } = {}) { const o = { prefix }; if (start) o.start = start; if (end) o.end = end; if (limit) o.limit = limit; return [...(await this.ctx.storage.list(o)).keys()]; }
  async deleteKeys(keys) { for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128)); }
  /** Sets (or, with null, removes) one entry of the object kept at k, in one step so two saves can't undo each other. */
  async patchItem(k, name, v) { const all = (await this.ctx.storage.get(k)) || {}; if (v === null) delete all[name]; else all[name] = v; await this.ctx.storage.put(k, all); }
  /** WhatsApp reminders' heartbeat (every 15 minutes, and after each run): sends whatever is due (src/wa.js waTickRun). */
  async waTick(now = Date.now()) {
    /* once: the removed Google Sheet sync's saved data goes (a failure here never stops the reminders) */
    try { await dropOldSheetData(this); } catch (e) { console.log("Old sheet data not cleared: " + e.message); }
    /* once (Dec 5): the admin's person "Pastor Ryan Admin" becomes "Pastor Ryan" ("admin serves too as Pastor Ryan") */
    try { await renameOnce(this, "Pastor Ryan Admin", "Pastor Ryan", "renamedPastorRyan"); } catch (e) { console.log("Pastor Ryan rename not done: " + e.message); }
    /* once (Dec 14, HYD-186): "Add Tues Cleanup before Sat Cleanup" */
    try { await addServiceOnce(this, { code: "Tue Cleanup", name: "Tuesday Cleanup", day: 2, like: "Sat Cleanup" }, "addedTueCleanup", now); } catch (e) { console.log("Tue Cleanup not added: " + e.message); }
    /* once (Dec 17, HYD-42): volunteers' phone numbers from the Worker secret PHONE_FILL, only where a phone is empty, after a backup (src/phonefill.js) */
    try { const r = await phoneFillOnce(this, this.env.PHONE_FILL, () => this.backupNow("before phone fill"), now); if (r) console.log("Phone numbers filled: " + r.filled.length); } catch (e) { console.log("Phone numbers not filled: " + e.message); }
    /* once (Dec 17): areas of interest move out of the roster into their own item, so only admins, team leaders and the person see them (src/interests.js) */
    try { if (await moveInterestsOnce(this)) console.log("Areas of interest moved"); } catch (e) { console.log("Areas of interest not moved: " + e.message); }
    /* once (Dec 17): duplicate people merged into one, keeping the proper-case full name, after a backup (src/merge.js) */
    try { const r = await mergeOnce(this, MERGE_GROUPS, "mergedDupes1217", () => this.backupAs("pre-merge:" + now, "merge duplicates"), now); if (r) console.log("People merged: " + JSON.stringify(r)); } catch (e) { console.log("People not merged: " + e.message); }
    /* once a day (Dec 17, HYD-43): weekly services get draft dates out to 12 weeks when they run low (src/extend.js) */
    try { const m = await extendDaily(this, now); if (m) console.log("Roster dates added: " + JSON.stringify(m)); } catch (e) { console.log("Roster dates not extended: " + e.message); }
    /* suggested changes still waiting for Linear (src/suggest.js) */
    try { await suggestRetry(this.env, this); } catch (e) { console.log("Suggestions not sent to Linear: " + e.message); }
    /* gap alerts (HYD-179): leaders hear about empty spots a set number of days before a service (src/gapalert.js) */
    try { const r = await gapTick(this, this.env, await waLoadCfg(this, { now }), { now }); if (r && r.sent) console.log("Gap alerts sent: " + r.sent); } catch (e) { console.log("Gap alerts not sent: " + e.message); }
    return waTickRun(this, this.env, now, { pump: (fresh) => this.waKick(fresh) }); }
  /** Sends a batch of the Cloud API run in progress. A new run sets the alarm first: if this call is cut off mid-batch,
      the alarm carries on with the rest. */
  async waKick(fresh) { if (fresh) await this.ctx.storage.setAlarm(Date.now() + 60_000); await this.waPump(); }
  /* a run that just finished also sets the alarm: alarm() then starts the next moment that is due (a run of 20 or fewer
     finishes in one batch, and without this the next moment waited for the heartbeat) */
  async waPump() { const r = await waContinue(this, this.env); if (r.more || r.finished) await this.ctx.storage.setAlarm(Date.now() + 60_000); else await this.ctx.storage.deleteAlarm();
    /* a run that just finished: the admins and team leaders hear what went out (src/wanotice.js, HYD-194) */
    if (r.finished) { try { await waNotice(this, this.env); } catch (e) { console.log("Reminder notice not sent: " + e.message); } } }
  /* when a run has finished, the next moment that is due starts about a minute later, without waiting for the heartbeat */
  async alarm() { await this.waPump(); const r = await this.getItem("waRun"); if (!r || !r.pending || !r.pending.length) await this.waTick(Date.now()); }
  /* the admin's sends: now, again to the failed, and a test */
  async waRunMoment(b) { return waRunMoment(this, this.env, b, { pump: (fresh) => this.waKick(fresh) }); }
  async waRetry(id) { return waRetry(this, this.env, id, { pump: (fresh) => this.waKick(fresh) }); }
  async waTest(to, appUrl) { return waTestSend(this, this.env, to, { appUrl }); }
  /* the webhook's and the settings' changes, each in one step inside the store; the one-time upgrade of the settings is saved only here */
  async waHookApply(statuses) { return waHookApply(this, statuses); }
  /* now: the heartbeat's own time, so an upgrade made inside a heartbeat dates from that heartbeat */
  async waCfgGet(now) { return waLoadCfg(this, { now }); }
  async waCfgPatch(partial) { return waCfgPatch(this, partial); }
  async waRulePut(b) { return waRulePut(this, b); }
  /* the Baileys bridge's calls, each in one step inside the store */
  async waClaim(max) { return waClaim(this, { max }); }
  async waDone(b) { return waDone(this, b); }
  async waSeen(b) { return waSeen(this, b); }
  async waQueueTest(to, text) { return waQueueTest(this, to, text); }
  /* nightly backups (src/backup.js): the whole store to KV (BACKUPS), a restore from it, and the last run for the alerts */
  async backupNow(by = "") { return runBackup(this.ctx.storage, this.env.BACKUPS, { now: Date.now(), by }); }
  /** A copy under its own name (pre-remove:<ms>), not pruned now. */
  async backupAs(name, by = "") { return runBackup(this.ctx.storage, this.env.BACKUPS, { now: Date.now(), name, prune: false, by }); }
  async backupRestore(name) { return restoreBackup(this.ctx.storage, this.env.BACKUPS, name, { now: Date.now() }); }
  /** { at, ok, error, bytes, date, okAt } of the last backup run, or null if none has run */
  async lastBackup() { return lastBackup(this); }
  /* error alerts (src/alerts.js): an error counted, a save or sign-in that worked again, the check, an admin's test */
  async alertNote(kind, detail) { return alertNote(this, this.env, kind, detail); }
  async alertOk(kind) { return alertOk(this, this.env, kind); }
  async alertCheck(now = Date.now(), full = false) { return alertCheck(this, this.env, { now, full }); }
  async alertTest() { return alertTest(this, this.env); }
}

/** Dec 17, owner: "merge each group into one person, keeping the proper-case full name" (src/merge.js mergeOnce). */
const MERGE_GROUPS = [
  { keep: "Paul Pallikonda", dups: ["Paul", "PAUL PALLIKONDA"] },
  { keep: "Yamini Govada", dups: ["Yamani"] },
  { keep: "Mona Lin", dups: ["Mona"] },
];

/** The Google Sheet sync was removed on Dec 2 ("Remove the google sheet connection to the app"). These are the keys it
    kept in the store. dropOldSheetData deletes them (and any other "sheet…" key) once, from the first heartbeat after
    the deploy; the flag OLD_SHEET_DONE stops it running again. (Not exported: this is the Worker's main module, and
    Cloudflare refuses to start a Worker whose main module exports a plain string.) */
const OLD_SHEET_KEYS = ["sheetCfg", "sheetBase", "sheetIssues", "sheetUnmatched", "sheetNotes", "sheetDiffs", "sheetLog", "sheetUndo",
  "sheetHeld", "sheetRuns", "sheetStatus", "sheetLock", "sheetKeyErr", "gTok"];
const OLD_SHEET_DONE = "oldSheetCleared";
export async function dropOldSheetData(store) {
  if (await store.getItem(OLD_SHEET_DONE)) return false;
  await store.deleteKeys([...new Set([...OLD_SHEET_KEYS, ...(await store.listKeys("sheet"))])]);
  await store.putItem(OLD_SHEET_DONE, Date.now());
  return true;
}

/**
 * /api/wa (admins), handled in src/wa.js handleWaAdmin: GET the reminders, Coming up and Past sends; PUT { cfg } saves the
 * switch, the way they go out and the limit. GET /api/wa/past?id= and /api/wa/msg?key= drill into a past send.
 * POST /api/wa/rule adds, changes or deletes a reminder; /preview shows its next send; /run { moment } sends a moment now
 * (anyone already sent is not sent again); /retry { run } sends again to that send's failed people; /test { to } sends a test.
 * /api/wa/bridge/* is the Baileys bridge, signed in with its own token.
 */
async function handleWa(request, env, store, url) {
  // the Baileys bridge signs in with its own token, not a person's session
  if (url.pathname.startsWith("/api/wa/bridge/")) {
    if (!bridgeAuth(request, env)) return json({ ok: false, error: "bad token" }, 401);
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    let b; try { b = await request.json(); } catch { b = {}; }
    if (url.pathname === "/api/wa/bridge/seen") return json({ ok: true, seen: await store.waSeen(b) });
    if (url.pathname === "/api/wa/bridge/claim") { await store.waSeen({ connected: true, me: b.me }); return json({ ok: true, items: await store.waClaim(Math.max(1, Math.min(10, +b.max || 3))) }); }
    if (url.pathname === "/api/wa/bridge/done") return json(await store.waDone({ key: b.key, ok: b.ok === true, id: b.id, error: b.error }));
    return json({ ok: false }, 404);
  }
  if (!(await whoIs(request, store, env)).lead) return new Response("Admins only", { status: 403 });
  return handleWaAdmin(request, store, env, { extra: async (cfg, state, now) => ({ gap: await gapView(store, env, cfg, state, now) }) });
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The leader PIN's hash never leaves the server: readers see "set" or "". Areas of interest (HYD-182) never go out
    here either (anyone can read this): they are kept apart, like phone numbers, and served by /api/interests. */
function hide(data) {
  if (data && typeof data === "object" && "pinHash" in data) data.pinHash = data.pinHash ? "set" : "";
  if (data && typeof data === "object") delete data.interestsBy;
  return data;
}
/**
 * Areas of interest are kept apart from the roster (src/interests.js). Any still in the saved roster move to their own
 * item first. A page from before the move may still send data.interestsBy: only the person's own entry is kept, and only
 * when they have none saved yet (so their first pick isn't lost). The roster itself never keeps them.
 */
export async function keepInterests(store, data, who) {
  const { data: oldText } = await store.get();
  let old = {}; try { old = oldText ? JSON.parse(oldText) || {} : {}; } catch { old = {}; }
  if (old.interestsBy) await stashInterests(store, old.interestsBy);
  const sent = data.interestsBy && typeof data.interestsBy === "object" ? cleanInterests(data.interestsBy) : {};
  delete data.interestsBy;
  if (who.me && sent[who.me]) { const have = (await store.getItem(INTERESTS_ITEM)) || {}; if (!have[who.me]) await store.putItem(INTERESTS_ITEM, { ...have, [who.me]: sent[who.me] }); }
}
/** GET: { rev, data }. PUT { rev, data }: 200 { rev } when rev is the latest, else 409 with the latest. */
export async function handleState(request, store, env) {
  if (request.method === "GET") {
    const { rev, data } = await store.get();
    return json({ rev, data: data ? hide(JSON.parse(data)) : null });
  }
  if (request.method === "PUT") {
    const text = await request.text();
    if (text.length > MAX) return new Response("Too large", { status: 413 });
    let body;
    try { body = JSON.parse(text); } catch { return new Response("Bad JSON", { status: 400 }); }
    const data = body && body.data;
    if (!body || !Number.isInteger(body.rev) || !data || typeof data !== "object" || !Array.isArray(data.slots)) {
      return new Response("Not a roster", { status: 400 });
    }
    // Only someone signed in can save: an admin, or a person linked to a Roster name. Strangers can still read.
    const who = await whoIs(request, store, env);
    if (!who.lead && !who.me) return json({ ok: false, reason: "signin" }, 401);
    const kept = await guardAvailability(request, store, data, who);
    const held = await guardRoster(request, store, data, who);
    // Job cards (HYD-178): only text and http(s) links are kept
    if (data.cfg && typeof data.cfg === "object" && "cards" in data.cfg) { const c = cleanCards(data.cfg.cards); if (Object.keys(c).length) data.cfg.cards = c; else delete data.cfg.cards; }
    // Areas of interest (HYD-182): kept apart from the roster, like phone numbers (src/interests.js)
    await keepInterests(store, data, who);
    await keepFeat(store, data);
    delete data.pinHash; // the leader PIN is retired: admins sign in
    const r = await store.put(body.rev, JSON.stringify(data));
    if (!r.ok) return json({ rev: r.rev, data: r.data ? hide(JSON.parse(r.data)) : null }, 409);
    const out = { rev: r.rev }; if (kept.length) out.kept = kept; if (held) out.held = held;
    return json(out);
  }
  return new Response("Method not allowed", { status: 405 });
}

/**
 * The Features on/off switches were removed on Dec 2 (owner: "Keep as they are now"). The saved switches (data.feat)
 * stay exactly as they were: no save can change them, an admin's included. With none saved before, none are kept
 * (every feature on).
 */
export async function keepFeat(store, data) {
  const { data: oldText } = await store.get();
  let old = {}; try { old = oldText ? JSON.parse(oldText) || {} : {}; } catch { old = {}; }
  if (old.feat && typeof old.feat === "object") data.feat = old.feat; else if ("feat" in data) data.feat = {};
}

/**
 * Volunteers with their own PIN: only they (or a leader) can change their
 * availability (regularBy, blockouts, tempBy). Anyone else's change to those
 * is put back before saving, and the names are returned as `kept`.
 */
export const AVAIL_KEYS = ["regularBy", "blockouts", "tempBy"];
export async function guardAvailability(request, store, data, who) {
  const { data: oldText } = await store.get();
  if (!oldText || typeof store.getItem !== "function") return [];
  let old; try { old = JSON.parse(oldText); } catch { return []; }
  const { lead, me } = who;
  if (lead) return [];
  // Protected: everyone linked to a sign-in.
  const own = new Set(Object.values((await store.getItem("hubLinks")) || {}));
  const kept = [];
  for (const k of AVAIL_KEYS) {
    const a = old[k] && typeof old[k] === "object" ? old[k] : {};
    const b = data[k] && typeof data[k] === "object" ? data[k] : (data[k] = {});
    for (const n of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!own.has(n) || n === me || JSON.stringify(a[n]) === JSON.stringify(b[n])) continue;
      if (n in a) b[n] = a[n]; else delete b[n];
      if (!kept.includes(n)) kept.push(n);
    }
  }
  return kept;
}
/**
 * Serves and set-up are guarded too (Nov 17). An admin (signed in) can change anything.
 * Volunteers don't accept or decline serves (Nov 17, user: like a restaurant shift, the leader rosters
 * them). A volunteer changes no serve; they can only ask for cover on their own serve, offer for an open
 * spot, or answer a swap asked of them. A team leader may change, add or remove their own team's serves,
 * lists and requests. Switches, levels, who leads a team and service
 * times stay as a leader set them. Anything else is put back before saving. Returns how many serves
 * were put back (set-up is put back quietly, since phones fill in empty set-up on their own).
 */
export const LEADER_KEYS = ["announcements", "notes", "events", "checklists", "todos", "attend", "plans", "templates", "flags"];
// Areas of interest (HYD-182) are not here: they are kept apart, like phone numbers (src/interests.js).
export const OWN_KEYS = ["settingsBy", "pendingBy", "optOut"];
export async function guardRoster(request, store, data, who) {
  const { data: oldText } = await store.get(); if (!oldText) return 0;
  let old; try { old = JSON.parse(oldText); } catch { return 0; }
  const { lead, me } = who;
  if (lead) return 0;
  const cfg = old.cfg || {};
  const myTeams = new Set(leadTeamsOf(old, me));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const empty = (v) => v === undefined || (v && typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length);
  const putBack = (to, k, from) => { if (empty(from[k]) && empty(to[k])) return; if (k in from) to[k] = from[k]; else delete to[k]; };
  // leader-only set-up, put back quietly
  for (const k of ["levels"]) if (!same(old[k], data[k])) putBack(data, k, old); // feat: keepFeat, for everyone
  const nc = data.cfg && typeof data.cfg === "object" ? data.cfg : (data.cfg = {});
  for (const k of new Set([...Object.keys(cfg), ...Object.keys(nc)])) {
    if (same(cfg[k], nc[k])) continue;
    // Positions (cfg.roles) are admin set-up since Dec 2: a leader adds a spot to one service, not to every one.
    // Position skills (HYD-180), cfg.skills = { team: { person: [position] } }: like the lists, per team.
    // Job cards (HYD-178), cfg.cards = { team: { position: card } }: the same, per team.
    if ((k === "pool" || k === "skills" || k === "cards") && myTeams.size && nc[k] && typeof nc[k] === "object") {
      const a = cfg[k] || {}, b = nc[k]; // a team leader changes only their own teams' lists, skills and job cards
      for (const t of new Set([...Object.keys(a), ...Object.keys(b)])) if (!myTeams.has(t) && !same(a[t], b[t])) putBack(b, t, a);
      continue;
    }
    putBack(nc, k, cfg);
  }
  if (!myTeams.size && !same(old.services, data.services)) data.services = old.services;
  // A team leader may publish a service but not add or remove one: a service a leader added had no name or
  // times (those are set-up, put back above) and stopped Schedule from opening for everyone.
  const sids = new Set((Array.isArray(old.services) ? old.services : []).map((s) => s && s.id));
  if (myTeams.size && Array.isArray(old.services)) {
    const now = new Map((Array.isArray(data.services) ? data.services : []).filter((s) => s && s.id).map((s) => [s.id, s]));
    data.services = old.services.map((o) => (o && now.get(o.id)) || o);
  }
  // What leaders post (announcements, notes, events, checklists, to-dos, attendance, plans, line-ups) stays as a
  // leader left it: a volunteer's change is put back quietly. Ticking a checklist, thanking someone and chat stay open.
  const blank = (v) => empty(v) || (Array.isArray(v) && !v.length);
  if (!myTeams.size) for (const k of LEADER_KEYS) { if (same(old[k], data[k]) || (blank(old[k]) && blank(data[k]))) continue; if (k in old) data[k] = old[k]; else delete data[k]; }
  // Each person's own settings, raised hands and reminders switch: only theirs changes (an admin can change anyone's).
  const mine = (was, now) => { // was/now are { name: value }: every name but `me` goes back
    const b = now && typeof now === "object" && !Array.isArray(now) ? now : {}, a = was && typeof was === "object" ? was : {};
    for (const n of new Set([...Object.keys(a), ...Object.keys(b)])) { if (n === me || same(a[n], b[n])) continue; if (n in a) b[n] = a[n]; else delete b[n]; }
    return b;
  };
  for (const k of OWN_KEYS) if (!same(old[k], data[k])) { const b = mine(old[k], data[k]); if (Object.keys(b).length || k in old) data[k] = b; else delete data[k]; }
  // to-dos done: { todo: { name: date } }. A volunteer marks only their own; a team leader may clear a to-do they remove.
  if (!myTeams.size && !same(old.todoDone, data.todoDone)) {
    const a = old.todoDone && typeof old.todoDone === "object" ? old.todoDone : {}, b = data.todoDone && typeof data.todoDone === "object" && !Array.isArray(data.todoDone) ? data.todoDone : {};
    for (const t of new Set([...Object.keys(a), ...Object.keys(b)])) { const m = mine(a[t], b[t]); if (Object.keys(m).length) b[t] = m; else delete b[t]; }
    data.todoDone = b;
  }
  // serves
  const before = new Map((old.slots || []).map((x) => [x.id, x]));
  const out = []; let held = 0;
  for (const x of data.slots) {
    const o = x && before.get(x.id);
    if (!o) { if (x && myTeams.has(x.team) && sids.has(x.sid)) out.push(x); else held++; continue; }
    before.delete(o.id);
    if (same(o, x) || (myTeams.has(o.team) && myTeams.has(x.team))) { out.push(x); continue; } // a team leader's spot stays on their teams
    const where = o.sid === x.sid && o.team === x.team && o.role === x.role && o.person === x.person;
    const tidy = where && o.status === "pending" && x.status === "confirmed" && same({ ...o, status: 0 }, { ...x, status: 0 });
    if (tidy) out.push(x); else { out.push(o); held++; }
  }
  const at = new Map((old.slots || []).map((x, i) => [x.id, i]));
  // removed serves come back in place; a team leader removes only an open spot on their own teams (Remove this spot),
  // never one with a name on it
  for (const o of before.values()) { if (!myTeams.has(o.team) || o.person) { out.splice(Math.min(at.get(o.id), out.length), 0, o); held++; } }
  data.slots = out;
  // requests: a volunteer only asks for cover on their own serve, offers for an open spot,
  // or answers a swap someone asked them for. The leader approves.
  const slotOf = new Map((old.slots || []).map((x) => [x.id, x]));
  const teamOf = (r) => (slotOf.get(r && r.slot) || {}).team;
  const was = new Map((old.requests || []).map((r) => [r.id, r]));
  // serves whose holder has asked for cover: a teammate may offer to take one (the leader still approves)
  const asked = new Set((old.requests || []).filter((r) => r && r.state === "pending" && (r.kind === "cant" || r.kind === "giveaway")).map((r) => r.slot));
  const reqs = []; const nr = Array.isArray(data.requests) ? data.requests : [];
  for (const r of nr) {
    const o = r && was.get(r.id);
    if (!o) {
      const x = slotOf.get(r && r.slot);
      const ok = myTeams.has(teamOf(r)) || (me && x && r.from === me && r.state === "pending" &&
        (r.kind === "pickup" ? !x.person || x.status === "open" || x.status === "declined" || asked.has(x.id) : ["cant", "swap", "giveaway"].includes(r.kind) && x.person === me));
      if (ok) reqs.push(r); else held++;
      continue;
    }
    was.delete(o.id);
    if (same(o, r) || myTeams.has(teamOf(o))) { reqs.push(r); continue; }
    const answer = me && o.kind === "swap" && o.to === me && o.state === "pending" &&
      same({ ...o, stage: 0, state: 0 }, { ...r, stage: 0, state: 0 }) && ((r.stage === 2 && r.state === "pending") || (r.stage === o.stage && r.state === "declined"));
    if (answer) reqs.push(r); else { reqs.push(o); held++; }
  }
  for (const o of was.values()) { if (!myTeams.has(teamOf(o))) { reqs.push(o); held++; } }
  if (Array.isArray(old.requests) || nr.length) data.requests = reqs;
  return held;
}
/** Volunteer sign-in switched off in the saved roster: anyone may save, as before. */
/** Volunteer PINs and the leader PIN are retired (Nov 17): people sign in with Google or their phone. */
const retired = () => json({ ok: false, reason: "retired", error: "Sign in with Google or your phone instead." }, 410);

/** /api/emergency  GET ?name=: that volunteer or an admin (all if no name). PUT: only the volunteer. */
export async function handleEmergency(request, store, env) {
  const url = new URL(request.url);
  const { lead: isLead, me } = await whoIs(request, store, env);
  const all = (await store.getItem("emergency")) || {};
  if (request.method === "GET") {
    const name = url.searchParams.get("name") || "";
    if (isLead) return json(name ? { contact: all[name] || null } : { contacts: all });
    if (me && (!name || name === me)) return json({ contact: all[me] || null });
    return new Response("Not yours", { status: 403 });
  }
  if (request.method === "PUT") {
    if (!me) return new Response("Only the volunteer can change this", { status: 403 });
    const text = await request.text();
    if (text.length > 2000) return new Response("Too large", { status: 413 });
    let c; try { c = JSON.parse(text).contact; } catch { return new Response("Bad JSON", { status: 400 }); }
    if (c === null) delete all[me];
    else if (c && typeof c === "object") all[me] = { name: String(c.name || "").slice(0, 80), phone: String(c.phone || "").slice(0, 30), relation: String(c.relation || "").slice(0, 40) };
    else return new Response("Not a contact", { status: 400 });
    await store.putItem("emergency", all);
    return json({ ok: true });
  }
  return new Response("Method not allowed", { status: 405 });
}

/**
 * /api/profile  GET: this volunteer's own { phone, whatsapp, email, photo }.
 * PUT { phone, whatsapp, email, photo }: saves them. Phone and email go to the leader-only contacts;
 * photo is a small JPEG data URL (or "" to remove) that everyone in the app sees on their avatar.
 * /api/photos  GET: { photos: { name: dataURL } } for the avatars.
 */
const MAX_PHOTO = 60000;
export async function handleProfile(request, store, env) {
  const { me } = await whoIs(request, store, env);
  if (!me) return new Response("Sign in first", { status: 403 });
  const contacts = (await store.getItem("contacts")) || {}, photos = (await store.getItem("photos")) || {};
  if (request.method === "GET") { const c = contacts[me] || {}; return json({ name: me, phone: c.phone || "", whatsapp: c.whatsapp || "", email: c.email || "", photo: photos[me] || "" }); }
  if (request.method !== "PUT") return new Response("Method not allowed", { status: 405 });
  const text = await request.text();
  if (text.length > MAX_PHOTO + 2000) return new Response("Too large", { status: 413 });
  let b; try { b = JSON.parse(text); } catch { return new Response("Bad JSON", { status: 400 }); }
  if (!b || typeof b !== "object") return new Response("Bad JSON", { status: 400 });
  const c = { ...(contacts[me] || {}) };
  for (const [k, n] of [["phone", 30], ["whatsapp", 30], ["email", 120]]) if (typeof b[k] === "string") { const v = b[k].trim().slice(0, n); if (v) c[k] = k === "email" ? v.toLowerCase() : v; else delete c[k]; }
  contacts[me] = c; await store.putItem("contacts", contacts);
  if (typeof b.photo === "string") {
    if (!b.photo) delete photos[me];
    else if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length <= MAX_PHOTO) photos[me] = b.photo;
    else return new Response("Bad photo", { status: 400 });
    await store.putItem("photos", photos);
  }
  return json({ ok: true });
}
export async function handlePhotos(request, store) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  return json({ photos: (await store.getItem("photos")) || {} });
}

/** Phone numbers and emails, kept apart from the roster and only for admins. PUT { name, contact } saves one person; { contacts } replaces the list. */
export async function handleContacts(request, store, env) {
  if (!(await whoIs(request, store, env)).lead) return new Response("Admins only", { status: 403 });
  if (request.method === "GET") return json({ contacts: (await store.getItem("contacts")) || {} });
  if (request.method === "PUT") {
    const text = await request.text();
    if (text.length > MAX_CONTACTS) return new Response("Too large", { status: 413 });
    let c, body;
    try { body = JSON.parse(text); c = body.contacts; } catch { return new Response("Bad JSON", { status: 400 }); }
    // { name, contact }: one person, saved onto the list as it is now (contact null removes them). The app sends this,
    // so an admin's older copy of the list never undoes a number someone else just changed.
    if (body && "name" in body) {
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "", one = body.contact;
      if (!name || (one !== null && (typeof one !== "object" || Array.isArray(one)))) return new Response("Not a contact", { status: 400 });
      if (typeof store.patchItem === "function") await store.patchItem("contacts", name, one);
      else { const all = (await store.getItem("contacts")) || {}; if (one === null) delete all[name]; else all[name] = one; await store.putItem("contacts", all); }
      return json({ ok: true });
    }
    if (!c || typeof c !== "object" || Array.isArray(c)) return new Response("Not contacts", { status: 400 });
    await store.putItem("contacts", c);
    return json({ ok: true });
  }
  return new Response("Method not allowed", { status: 405 });
}

/**
 * GET /api/numbers (Dec 3, owner: "finish the phone numbers"): who the WhatsApp reminders can reach, so the gaps can be
 * filled. { from, to, people: [{ name, status, serving }] }. status is "ok", "none" (no number), "bad" (a number
 * WhatsApp can't use) or "off" (they turned WhatsApp off in Notifications), by the reminders' own rule (waReach).
 * serving: their published serves from today (India time) for NUMBERS_DAYS days, as { date, svc, team, role }; a
 * spot changed and not published yet is left out, as the reminders leave it out. No phone numbers are sent.
 * Admins see everyone. A team leader sees the people on the teams they lead (and those teams' leaders), with those
 * teams' serves only. Anyone else: 403.
 */
const NUMBERS_DAYS = 14; /* not exported: Cloudflare refuses a main module that exports a plain value */
export async function handleNumbers(request, store, env, now = Date.now()) {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const { lead, me } = await whoIs(request, store, env);
  const { data } = await store.get();
  let st = {}; try { st = (data && JSON.parse(data)) || {}; } catch { st = {}; }
  const teams = lead ? null : leadTeamsOf(st, me);
  if (!lead && !teams.length) return new Response("Admins and team leaders only", { status: 403 });
  const cfg = st.cfg || {}, pool = cfg.pool || {}, settings = st.settingsBy || {}, contacts = (await store.getItem("contacts")) || {};
  const from = istDate(now), to = addDays(from, NUMBERS_DAYS - 1), mine = (t) => !teams || teams.includes(t);
  const svs = new Map((Array.isArray(st.services) ? st.services : []).filter((s) => s && s.published !== false && s.date >= from && s.date <= to).map((s) => [s.id, s]));
  const people = new Map(), add = (n) => { if (typeof n === "string" && n.trim() && !people.has(n)) people.set(n, []); };
  if (!teams) (Array.isArray(cfg.people) ? cfg.people : []).forEach(add);
  for (const t of Object.keys(pool)) if (mine(t) && Array.isArray(pool[t])) pool[t].forEach(add);
  for (const [t, n] of Object.entries(cfg.leaders || {})) if (mine(t)) add(n);
  for (const x of Array.isArray(st.slots) ? st.slots : []) {
    const sv = x && svs.get(x.sid);
    if (!sv || !x.person || x.status === "declined" || x.status === "open" || x.dirty === true || !mine(x.team)) continue;
    add(x.person); people.get(x.person).push({ date: sv.date, svc: sv.svc, team: x.team || "", role: x.role || "" });
  }
  const out = [...people].map(([name, serving]) => ({ name, status: waReach(contacts[name], settings[name]),
    serving: serving.sort((a, b) => (a.date + a.svc < b.date + b.svc ? -1 : a.date + a.svc > b.date + b.svc ? 1 : 0)) }));
  out.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1));
  return json({ from, to, people: out });
}

/**
 * /api/7shifts/preview?week=SUNDAY   GET: what a sync would create (reads 7shifts only)
 * /api/7shifts/sync?week=SUNDAY      POST: creates missing draft shifts, up to 40 a call
 * /api/7shifts/test                  POST: creates the one approved test shift as a draft
 * /api/7shifts/publish-test          POST: publishes that one test shift, nothing else
 * /api/7shifts/publish?week=SUNDAY   POST: publishes this app's drafts in an approved week, up to 40 a call (GET: counts only)
 * Roster weeks are only ever added as drafts; a leader publishes them in 7shifts.
 */
export async function handleSevenShifts(request, env, loadRoster, fetchFn) {
  const url = new URL(request.url);
  const action = url.pathname.split("/")[3];
  if (!env.SEVENSHIFTS_TOKEN) return json({ error: "The 7shifts token isn't set up yet." }, 503);
  const isTest = action === "test";
  if (!["preview", "sync", "test", "publish-test", "publish"].includes(action)) return new Response("Not found", { status: 404 });
  if (action === "publish-test") {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    try {
      const r = await publishTest(env, await loadRoster(), { fetchFn });
      return json(r, r.error ? 409 : 200);
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  }
  if (action === "publish") {
    if (!["GET", "POST"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
    try {
      const r = await publishWeek(env, url.searchParams.get("week"), { fetchFn, dryRun: request.method === "GET" });
      return json(r, r.error ? 403 : 200);
    } catch (e) {
      return json({ error: String(e.message || e) }, 502);
    }
  }
  if (action === "preview" ? request.method !== "GET" : request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const roster = await loadRoster();
  const week = isTest ? TEST_ROWS[0][0] : url.searchParams.get("week");
  const rows = isTest ? TEST_ROWS : rowsForWeek(roster, week);
  if (!rows) return json({ error: "week must be a Sunday, like 2026-11-15" }, 400);
  if (week < new Date(Date.now() - 7 * 86400e3).toISOString().slice(0, 10)) return json({ error: "That week is in the past." }, 400);
  try {
    return json(await syncRows(env, roster, rows, week, { create: action !== "preview", fetchFn }));
  } catch (e) {
    return json({ error: String(e.message || e) }, 502);
  }
}

/** GET /api/cal?n=Name: that person's published serves as a calendar feed (times are India time, like the app). */
export async function handleCal(request, store) {
  if (request.method !== "GET") return json({ error: "GET only" }, 405);
  const name = new URL(request.url).searchParams.get("n") || "";
  const { data } = await store.get();
  let st = {};
  try { st = data ? JSON.parse(data) : {}; } catch { st = {}; }
  const svcs = {}; (st.services || []).forEach((v) => { svcs[v.id] = v; });
  const cfg = (st.cfg && st.cfg.services) || {};
  const since = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const hm = (t) => { const m = String(t || "").match(/(\d{1,2}):(\d{2})\s*([AP]M)/i); return m ? [(+m[1] % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0), +m[2]] : [10, 0]; };
  const stamp = (iso, t, add = 0) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), t[0], t[1]) - 330 * 60000 + add).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const clean = (t) => String(t || "").replace(/[\\;,]/g, " ").replace(/[\r\n]+/g, " ");
  const now = stamp(new Date().toISOString().slice(0, 10), [0, 0]);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HCC//Roster//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:HCC Roster" + (name ? " " + clean(name) : ""), "REFRESH-INTERVAL;VALUE=DURATION:PT6H", "X-PUBLISHED-TTL:PT6H"];
  // The feed is that person's own switch (More > Calendar sync): off, it is empty, so a phone that still asks gets nothing.
  const synced = !!(name && st.settingsBy && st.settingsBy[name] && st.settingsBy[name].cal);
  // ends when the app says the serve ends: the service's own end time, else two hours after it starts
  const endOf = (c) => { if (c.end) return hm(c.end); const s = hm(c.time || c.call); return [s[0] + 2, s[1]]; };
  if (synced) (st.slots || []).forEach((x) => {
    const sv = svcs[x.sid];
    if (x.person !== name || x.status === "declined" || !sv || sv.published === false || !sv.date || sv.date < since) return;
    const c = cfg[sv.svc] || {}, t = hm(c.call);
    lines.push("BEGIN:VEVENT", "UID:" + String(x.id).replace(/[^A-Za-z0-9]/g, "") + "@hcc-roster", "DTSTAMP:" + now, "DTSTART:" + stamp(sv.date, t), "DTEND:" + stamp(sv.date, endOf(c)),
      "SUMMARY:" + clean((x.role || "Serving") + " · " + (c.name || sv.svc)), "DESCRIPTION:" + clean((x.team || "") + ". Call time " + (c.call || "") + " service " + (c.time || "")), "END:VEVENT");
  });
  lines.push("END:VCALENDAR");
  return new Response(lines.join("\r\n") + "\r\n", { headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" } });
}

export default {
  /** Cloudflare's timer, every 15 minutes (wrangler.jsonc "triggers"): the WhatsApp reminders' heartbeat sends whatever is
      due at the times set under More > WhatsApp reminders. Any cron string is a heartbeat, so an old one still firing
      during a deploy is only an extra check (sends are never repeated).
      The one exception is BACKUP_CRON ("30 20 * * *", 2:00 AM India time): the nightly backup (src/backup.js). */
  async scheduled(controller, env, ctx) {
    if (controller && controller.cron === BACKUP_CRON) {
      ctx.waitUntil(env.ROSTER.get(env.ROSTER.idFromName("hcc")).backupNow("nightly").then((r) => { if (r && !r.ok) console.log("Roster backup failed: " + r.error); }));
      return;
    }
    // then the error alerts' full check (src/alerts.js), the WhatsApp side included; it runs even if the heartbeat failed
    const st = env.ROSTER.get(env.ROSTER.idFromName("hcc"));
    ctx.waitUntil(st.waTick(Date.now()).then((r) => { if (r && r.skippedRun) console.log("WhatsApp reminders not sent: " + r.skippedRun); }, (e) => console.log("WhatsApp heartbeat failed: " + ((e && e.message) || e)))
      .then(() => st.alertCheck(Date.now(), true)).catch((e) => console.log("Alerts check failed: " + ((e && e.message) || e))));
  },
  /** Every request goes through the error alerts' watch (src/alerts.js alertWatch): an uncaught error answers 500 and is
      counted, and so are failed saves and sign-ins. A request that goes well costs nothing extra. */
  async fetch(request, env, ctx) { return alertWatch(request, env, ctx, (r) => routeRequest(r, env)); },
};

async function routeRequest(request, env) {
  { // the routes, as they were in fetch
    const url = new URL(request.url);
    const store = () => env.ROSTER.get(env.ROSTER.idFromName("hcc"));
    if (url.pathname === "/api/wa/hook") return handleWaHook(request, store(), env);
    if (url.pathname.startsWith("/api/wa")) return handleWa(request, env, store(), url);
    if (url.pathname.startsWith("/api/7shifts/")) {
      // 7shifts can create and publish shifts, so only admins (Nov 17).
      if (!(await whoIs(request, store(), env)).lead) return new Response("Admins only", { status: 403 });
      const loadRoster = async () => (await env.ASSETS.fetch(new URL("/sheet-shifts.json", url))).json();
      return handleSevenShifts(request, env, loadRoster);
    }
    if (url.pathname.startsWith("/__/auth/") || url.pathname.startsWith("/__/firebase/")) return handleAuthProxy(request, env);
    if (url.pathname === "/auth/config") return handleConfig(request, env);
    if (url.pathname === "/auth/signin") return handleSignIn(request, env, store());
    if (url.pathname === "/auth/hub") return new Response(null, { status: 302, headers: { location: "/signin", "cache-control": "no-store" } });
    if (url.pathname === "/auth/signout") return handleSignOut(request);
    if (url.pathname === "/api/me") return handleMe(request, env, store());
    if (url.pathname === "/api/handoff") return handleHandoff(request, store());
    if (url.pathname === "/hub/people") return handleHubPeople(request, env, store());
    if (url.pathname === "/hub/teams") return handleHubTeams(request, store());
    if (url.pathname === "/api/vpin" || url.pathname === "/api/unlock") return retired();
    if (url.pathname === "/api/access") { const st = store(); return handleAccess(request, st, (await whoIs(request, st, env)).lead); }
    if (url.pathname === "/api/admins") { const st = store(); return handleAdmins(request, st, await whoIs(request, st, env)); }
    // error alerts: settings, the template, a test, the recent alerts (admins only)
    if (url.pathname === "/api/alerts" || url.pathname.startsWith("/api/alerts/")) {
      const st = store(); if (!(await whoIs(request, st, env)).lead) return new Response("Admins only", { status: 403 });
      return handleAlerts(request, st, env);
    }
    // the roster from a Google Sheet (src/gsheet.js, admins only)
    if (url.pathname === "/api/gsheet" || url.pathname.startsWith("/api/gsheet/")) {
      const st = store(), w = await whoIs(request, st, env); if (!w.lead) return new Response("Admins only", { status: 403 });
      return handleGsheet(request, env, st, url, { by: w.me });
    }
    // backups: list, back up now, download, restore (admins only)
    if (url.pathname === "/api/backups" || url.pathname.startsWith("/api/backups/")) {
      const st = store(); if (!(await whoIs(request, st, env)).lead) return new Response("Admins only", { status: 403 });
      return handleBackups(request, env, st, url);
    }
    const routes = { "/api/state": handleState, "/api/contacts": handleContacts, "/api/emergency": handleEmergency, "/api/cal": handleCal, "/api/numbers": handleNumbers };
    if (url.pathname === "/api/rename") return handleRename(request, store(), env);
    if (url.pathname === "/api/person/remove") return handleRemovePerson(request, store(), env);
    // suggested changes: saved, then filed in the Linear backlog (admins only)
    if (url.pathname === "/api/suggest" || url.pathname.startsWith("/api/suggest/")) {
      const st = store(), w = await whoIs(request, st, env); if (!w.lead) return new Response("Admins only", { status: 403 });
      return handleSuggest(request, env, st, { email: (w.sess && (w.sess.email || w.sess.phone)) || "", name: w.me });
    }
    if (url.pathname === "/api/interests") return handleInterests(request, store(), env);
    if (url.pathname === "/api/profile") return handleProfile(request, store(), env);
    if (url.pathname === "/api/photos") return handlePhotos(request, store());
    const h = routes[url.pathname];
    if (h) return h(request, store(), env);
    // App pages (/vol/..., /admin/...) are all the one page; it reads the path and opens that screen.
    // the invite link posted in the church's WhatsApp groups: Roster opens on its "join" welcome
    if (request.method === "GET" && /^\/join\/?$/.test(url.pathname)) return new Response(null, { status: 302, headers: { location: "/?join=1", "cache-control": "no-store" } });
    // the church site's /roster link, with or without a trailing slash, opens Roster
    if (request.method === "GET" && /^\/roster\/?$/.test(url.pathname)) return new Response(null, { status: 302, headers: { location: "/", "cache-control": "no-store" } });
    if (request.method === "GET" && /^\/(vol|admin)(\/|$)/.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL("/", url), request));
    const res = await env.ASSETS.fetch(request);
    // An address that is no part of Roster (an old or mistyped link) answered with a blank page: show one that leads back.
    // (Done here, not with the assets' own not-found setting: that one answers /vol/... and /admin/... before this Worker runs.)
    if (res.status === 404 && request.method === "GET" && (request.headers.get("accept") || "").includes("text/html")) {
      const page = await env.ASSETS.fetch(new Request(new URL("/notfound", url), { headers: request.headers }));
      if (page.ok) return new Response(page.body, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    return res;
  }
}
