// Error alerts (Dec 3). Owner: "if sign-in, reminders or saving break, you get a WhatsApp or email straight away, instead
// of hearing about it from a volunteer". There is no email sender (the church's domain isn't on Cloudflare and there is
// no mail provider), so an alert is a WhatsApp message through the same Cloud API sender as the reminders (src/wa.js).
// A message Roster starts needs an approved template: "roster_alert" (Utility, en), body
//   Roster alert: {{1}}. Open Roster to check.
// More > Alerts asks Meta to create it, shows its status, picks who gets alerts and sends a test. Until it is approved,
// alerts still show inside Roster: a red banner on the admin Dashboard and the list under More > Alerts.
//
// What is watched (all inside the Worker and its Durable Object, no outside monitoring):
//   heartbeat  the WhatsApp heartbeat (waTick, every 15 minutes) hasn't run for more than 45 minutes
//   whatsapp   the last reminder send had failures
//   wakey      the WhatsApp key or account is broken (Meta 190, invalid token, 131xxx account problems)
//   save       saving the roster (PUT /api/state) failed (5xx or an error) more than 3 times in 15 minutes
//   signin     sign-in (/auth/*, /__/auth/*) failed on Roster's side (5xx or an error) more than 3 times in 15 minutes
//   crash      any request hit an uncaught error (answered 500) more than 5 times in 15 minutes
//   backup     the nightly backup failed, or there has been none for more than 26 hours (src/backup.js "backupLast";
//              no backup yet is not an alert)
// Each kind is sent at most once every 6 hours while it stays broken, and a short "fixed: ..." when it recovers (with the
// same template: Roster can only start a WhatsApp conversation with one).
//
// Cheap on the happy path: a request that goes well writes nothing and calls nothing, except one read-only check of the
// stored timestamps at most every 5 minutes per Worker instance. Storage is written only on an error, when an alert
// opens, repeats or closes, and when a save or sign-in works again while its alert is open.
//
// Storage (RosterStore Durable Object):
//   alertCfg    { on, to: [admin keys] }: who gets them (admins, by their entry in the admin list)
//   alertState  { kinds: { kind: { open, since, sentAt, msg, okAt, errAt, detail } }, errs: { kind: [ms, ...] } }
//   alerts      the last 100 alerts, newest first: { id, at, kind, msg, fixed, repeat, status, why, to: [{ name, ok, error }] }
//   alertTpl    the template as Meta last said: { status, reason, error, code, at, waba }
import { waNumber, waSend } from "./wa.js";
import { adminList } from "./auth.js";

export const ALERT_TPL = "roster_alert";
export const ALERT_TPL_TEXT = "Roster alert: {{1}}. Open Roster to check.";
export const ALERT_SAMPLE = "saving failed 4 times in 15 minutes";
export const ALERT_KINDS = { heartbeat: "Reminder clock", whatsapp: "WhatsApp reminders", wakey: "WhatsApp key", save: "Saving", signin: "Sign-in", crash: "Errors", backup: "Nightly backup", test: "Test" };
const MIN = 60e3, H = 3600e3;
export const WINDOW_MS = 15 * MIN, REPEAT_MS = 6 * H, TICK_LATE_MS = 45 * MIN, BACKUP_LATE_MS = 26 * H, CHECK_EVERY_MS = 5 * MIN;
/** More than this many errors in 15 minutes opens the alert. */
export const LIMITS = { save: 3, signin: 3, crash: 5 };
const COUNTED = Object.keys(LIMITS);
const KEEP = 100;
/** Meta codes that mean the key or the account is broken, not one person's number. */
export const KEY_CODES = [190, 10, 200, 131005, 131031, 131042, 131045, 131048, 133010];
const FIXED = { heartbeat: "the reminder clock is running again", whatsapp: "WhatsApp reminders are sending again", wakey: "the WhatsApp key works again",
  save: "saving works again", signin: "sign-in works again", crash: "the errors have stopped", backup: "the nightly backup ran" };

const flat = (t) => String(t == null ? "" : t).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
/** The template's {{1}}: one line, no full stop at the end (the template adds one), at most 200 characters. */
export function alertParam(msg) { return flat(msg).replace(/[.\s]+$/, "").slice(0, 200) || "something needs checking"; }
/** The text people see. */
export function alertText(msg) { return ALERT_TPL_TEXT.replace("{{1}}", alertParam(msg)); }
/** The Cloud API request for one alert. */
export function alertBody(to, msg, env) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: (env && env.WA_ALERT_TEMPLATE) || ALERT_TPL, language: { code: (env && env.WA_LANG) || "en" },
      components: [{ type: "body", parameters: [{ type: "text", text: alertParam(msg) }] }] } };
}
const short = (t, n = 60) => { const s = flat(t); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const mins = (ms) => { const m = Math.round(ms / MIN); return m >= 120 ? Math.round(m / 60) + " hours" : m + " minutes"; };

/* ---------- who gets them ---------- */

const last10 = (s) => String(s || "").replace(/\D/g, "").slice(-10);
/**
 * Each admin (an entry in the admin list: an email, or a phone's last 10 digits) with the Roster person it is and the
 * WhatsApp number alerts would go to, by the reminders' own rule (WhatsApp number, else phone; src/wa.js waNumber).
 * [{ id, name, usable, number, tail }]
 */
export function alertPeople(admins, contacts) {
  const all = contacts && typeof contacts === "object" ? contacts : {};
  return (admins || []).map((id) => {
    const key = String(id), mail = key.includes("@");
    const name = Object.keys(all).find((n) => { const c = all[n] || {}; return mail ? String(c.email || "").trim().toLowerCase() === key : last10(c.phone) === key || last10(c.whatsapp) === key; }) || "";
    const c = name ? all[name] || {} : {}, number = waNumber(c.whatsapp) || waNumber(c.phone) || (mail ? "" : waNumber(key));
    return { id: key, name: name || key, usable: !!number, number, tail: number ? number.slice(-4) : "" };
  });
}
export function alertCfgOf(saved) { const s = saved && typeof saved === "object" ? saved : {}; return { on: s.on !== false, to: Array.isArray(s.to) ? [...new Set(s.to.filter((x) => typeof x === "string"))].slice(0, 20) : [] }; }

/* ---------- state ---------- */

function stateOf(saved) { const s = saved && typeof saved === "object" ? saved : {}; return { kinds: s.kinds && typeof s.kinds === "object" ? s.kinds : {}, errs: s.errs && typeof s.errs === "object" ? s.errs : {} }; }
/** broken: opens the kind (send), or repeats it once 6 hours have passed (send again). Returns the action or null. */
function broken(st, kind, msg, now, { repeat = true } = {}) {
  const k = st.kinds[kind] || (st.kinds[kind] = {});
  if (!k.open) { Object.assign(k, { open: true, since: now, sentAt: now, msg }); delete k.okAt; return { kind, msg }; }
  if (repeat && now - (k.sentAt || 0) >= REPEAT_MS) { k.sentAt = now; k.msg = msg; return { kind, msg: msg + ", still not fixed", repeat: true }; }
  return null;
}
/** recovered: closes the kind; a "fixed: ..." message unless quiet (it only aged out). */
function recovered(st, kind, now, quiet = false) {
  const k = st.kinds[kind]; if (!k || !k.open) return null;
  st.kinds[kind] = { open: false, closed: now, since: k.since };
  return quiet ? { kind, quiet: true } : { kind, msg: "fixed: " + FIXED[kind], fixed: true };
}
const recent = (list, now) => (Array.isArray(list) ? list : []).filter((t) => now - t < WINDOW_MS);
const countMsg = (kind, n) => kind === "save" ? "saving failed " + n + " times in 15 minutes" : kind === "signin" ? "sign-in failed " + n + " times in 15 minutes" : "Roster had " + n + " errors in 15 minutes";

/** The WhatsApp reminders' side: the last send's failures (whatsapp) and the key (wakey), from waRuns and waLog. */
export function waProblems(runs, log, now) {
  const out = {};
  const row = (Array.isArray(runs) ? runs : []).find((r) => r && r.kind !== "test" && r.by !== "missed" && r.done);
  if (row && now - row.done < 24 * H) {
    if (row.failed > 0) {
      const e = Object.values(log || {}).find((x) => x && !x.alias && x.run === row.id && x.status === "failed" && x.error);
      out.whatsapp = { broken: true, msg: row.failed + " of " + ((row.sent || 0) + row.failed + (row.unknown || 0)) + " WhatsApp reminders failed" + (e ? " (" + short(e.error, 50) + ")" : "") };
    } else if (row.sent > 0) out.whatsapp = { broken: false };
  } else out.whatsapp = { broken: false, quiet: true };
  let last = null;
  for (const e of Object.values(log || {})) if (e && !e.alias && e.at && e.code !== "bridge" && now - e.at < 24 * H && (!last || e.at > last.at)) last = e;
  if (last && last.status === "failed" && (KEY_CODES.includes(Number(last.code)) || /access token|oauth/i.test(String(last.error || ""))))
    out.wakey = { broken: true, msg: "the WhatsApp key or account has a problem (Meta " + last.code + ": " + short(last.error, 50) + ")" };
  else if (last && ["sent", "delivered", "read"].includes(last.status)) out.wakey = { broken: false };
  return out;
}

/**
 * Works out what changed: the stored timestamps (heartbeat, backup), the counted errors going quiet, and with full (the
 * 15-minute cron) the WhatsApp side. Returns the actions (send / fixed / closed quietly); st is changed in place.
 */
export function alertEval(st, inputs, now) {
  const acts = [], push = (a) => { if (a) acts.push(a); };
  const tick = inputs.tickAt;
  if (tick && now - tick > TICK_LATE_MS) push(broken(st, "heartbeat", "the reminder clock has not run for " + mins(now - tick), now));
  else if (tick) push(recovered(st, "heartbeat", now));
  const b = inputs.backup;
  if (b && typeof b === "object" && b.at) {
    if (b.ok === false) push(broken(st, "backup", "the nightly backup failed" + (b.error ? " (" + short(b.error, 60) + ")" : ""), now));
    else if (now - b.at > BACKUP_LATE_MS) push(broken(st, "backup", "no nightly backup for " + mins(now - b.at), now));
    else push(recovered(st, "backup", now));
  } else push(recovered(st, "backup", now, true));
  if (inputs.wa) for (const kind of ["whatsapp", "wakey"]) { const p = inputs.wa[kind]; if (!p) continue; push(p.broken ? broken(st, kind, p.msg, now) : recovered(st, kind, now, !!p.quiet)); }
  for (const kind of COUNTED) {
    const k = st.kinds[kind]; if (!k || !k.open) continue;
    const errs = recent(st.errs[kind], now), lastErr = k.errAt || 0;
    // quiet for 15 minutes, and (save, sign-in) one has worked since the last error
    if (!errs.length && now - lastErr >= WINDOW_MS && (kind === "crash" || (k.okAt || 0) > lastErr)) push(recovered(st, kind, now));
    // still failing: again after 6 hours, only if errors went on since the last message
    else if (errs.length > LIMITS[kind] && lastErr > (k.sentAt || 0)) push(broken(st, kind, countMsg(kind, errs.length), now));
  }
  if (st.errs) for (const kind of Object.keys(st.errs)) { const r = recent(st.errs[kind], now); if (r.length !== (st.errs[kind] || []).length) { if (r.length) st.errs[kind] = r; else delete st.errs[kind]; acts.changed = true; } }
  return acts;
}
/** What is broken now, for the banner. */
export function openOf(st) { return Object.keys(st.kinds).filter((k) => st.kinds[k] && st.kinds[k].open).map((k) => ({ kind: k, label: ALERT_KINDS[k] || k, msg: st.kinds[k].msg, since: st.kinds[k].since })); }

/* ---------- sending ---------- */

async function addAlert(store, entry) { const all = (await store.getItem("alerts")) || []; await store.putItem("alerts", [entry, ...all.filter((x) => x && x.id !== entry.id)].slice(0, KEEP)); }
/**
 * Sends one alert to the admins picked (or says why not) and keeps it in "alerts". Never throws.
 * test: an admin's test, sent even when alerts are off or the template isn't approved yet (Meta then says why).
 */
export async function alertDeliver(store, env, { kind, msg, fixed = false, repeat = false }, { now = Date.now(), fetchFn = fetch, test = false } = {}) {
  const entry = { id: kind + ":" + now, at: now, kind, msg: alertParam(msg), fixed, repeat, status: "not sent", why: "", to: [] };
  try {
    const cfg = alertCfgOf(await store.getItem("alertCfg")), tpl = (await store.getItem("alertTpl")) || {};
    const people = alertPeople(await adminList(store), (await store.getItem("contacts")) || {}).filter((p) => cfg.to.includes(p.id) && p.usable);
    if (!test && !cfg.on) entry.why = "Alerts are off";
    else if (!(env && env.WA_TOKEN && env.WA_PHONE_ID)) entry.why = "WhatsApp isn't set up (WA_TOKEN, WA_PHONE_ID)";
    else if (!people.length) entry.why = "Nobody is picked to get alerts";
    else if (!test && tpl.status && tpl.status !== "APPROVED") entry.why = "The " + ALERT_TPL + " template is " + tpl.status.toLowerCase().replace(/_/g, " ") + ", not approved yet";
    else {
      for (const p of people) { const r = await waSend(env, alertBody(p.number, msg, env), fetchFn); entry.to.push({ name: p.name, ok: !!r.ok, ...(r.ok ? {} : { code: r.code || "", error: r.error || "" }) }); }
      const ok = entry.to.filter((x) => x.ok).length;
      entry.status = ok === entry.to.length ? "sent" : ok ? "partly sent" : "failed";
      if (!ok) entry.why = entry.to[0].error + (entry.to[0].code ? " (" + entry.to[0].code + ")" : "");
    }
  } catch (e) { entry.status = "failed"; entry.why = String((e && e.message) || e).slice(0, 200); }
  await addAlert(store, entry);
  return entry;
}
async function run(store, env, acts, now, fetchFn) { const out = []; for (const a of acts) if (a.msg) out.push(await alertDeliver(store, env, a, { now, fetchFn })); return out; }

/* ---------- the three ways in (called inside the Durable Object) ---------- */

/** An error of a counted kind (save, signin, crash): kept for 15 minutes; past the limit the alert opens. */
export async function alertNote(store, env, kind, detail = "", { now = Date.now(), fetchFn = fetch } = {}) {
  if (!LIMITS[kind]) return { open: [] };
  const st = stateOf(await store.getItem("alertState")), errs = recent(st.errs[kind], now).concat(now).slice(-50), k = st.kinds[kind] || (st.kinds[kind] = {});
  st.errs[kind] = errs; k.errAt = now; if (detail) k.detail = short(detail, 120);
  const acts = [];
  if (errs.length > LIMITS[kind]) { const a = broken(st, kind, countMsg(kind, errs.length), now); if (a) acts.push(a); }
  await store.putItem("alertState", st); /* before sending: a second error meanwhile sees it open */
  await run(store, env, acts, now, fetchFn);
  return { open: openOf(st).map((o) => o.kind) };
}
/** A save or sign-in worked while its alert is open: noted, and the alert closes once 15 minutes have been quiet. */
export async function alertOk(store, env, kind, { now = Date.now(), fetchFn = fetch } = {}) {
  const st = stateOf(await store.getItem("alertState")), k = st.kinds[kind];
  if (!k || !k.open) return { open: openOf(st).map((o) => o.kind) };
  k.okAt = now; const acts = alertEval(st, {}, now);
  await store.putItem("alertState", st);
  await run(store, env, acts, now, fetchFn);
  return { open: openOf(st).map((o) => o.kind) };
}
/** The check: on the cron (full: the WhatsApp side too) and from requests at most every 5 minutes. Writes only on a change. */
export async function alertCheck(store, env, { now = Date.now(), full = false, fetchFn = fetch } = {}) {
  const keys = ["alertState", "waTickAt", "backupLast"].concat(full ? ["waRuns", "waLog"] : []);
  const got = typeof store.getItems === "function" ? await store.getItems(keys) : Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await store.getItem(k)])));
  const raw = got.alertState, st = stateOf(raw ? JSON.parse(JSON.stringify(raw)) : null);
  const acts = alertEval(st, { tickAt: got.waTickAt, backup: got.backupLast, wa: full ? waProblems(got.waRuns, got.waLog, now) : null }, now);
  if (acts.length || acts.changed) await store.putItem("alertState", st);
  await run(store, env, acts, now, fetchFn);
  return { open: openOf(st).map((o) => o.kind), sent: acts.filter((a) => a.msg).length };
}
/** An admin's "Send a test alert". */
export async function alertTest(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  return alertDeliver(store, env, { kind: "test", msg: "this is a test from More > Alerts" }, { now, fetchFn, test: true });
}

/* ---------- the template, through Meta's Graph API ---------- */

function graph(env) { return ((env && env.WA_API_BASE) || "https://graph.facebook.com") + "/" + ((env && env.WA_GRAPH) || "v27.0") + "/"; }
async function gcall(env, path, fetchFn, init = {}) {
  try {
    const r = await fetchFn(graph(env) + path, { ...init, headers: { authorization: "Bearer " + env.WA_TOKEN, "content-type": "application/json", ...(init.headers || {}) } });
    let j = {}; try { j = await r.json(); } catch {}
    if (r.ok && !j.error) return { ok: true, j };
    const e = j.error || {}; return { ok: false, code: e.code || r.status, error: String(e.error_user_msg || e.message || "HTTP " + r.status).slice(0, 300) };
  } catch (e) { return { ok: false, code: "network", error: "Meta didn't answer: " + String((e && e.message) || e).slice(0, 200) }; }
}
/** The WhatsApp Business Account the phone number belongs to: WA_WABA_ID if set, else the ones the token is for (Meta's
    debug_token), checked against WA_PHONE_ID. { id } or { error, code }. */
export async function findWaba(env, fetchFn = fetch) {
  if (env.WA_WABA_ID) return { id: String(env.WA_WABA_ID) };
  const d = await gcall(env, "debug_token?input_token=" + encodeURIComponent(env.WA_TOKEN), fetchFn);
  if (!d.ok) return { error: "Couldn't find the WhatsApp Business Account: " + d.error, code: d.code };
  const ids = [...new Set(((d.j.data && d.j.data.granular_scopes) || []).filter((s) => /^whatsapp_business_/.test(s.scope)).flatMap((s) => s.target_ids || []))];
  if (!ids.length) return { error: "The WhatsApp token isn't linked to a WhatsApp Business Account (it needs whatsapp_business_management). Add WA_WABA_ID, or see docs/whatsapp-setup.md, Alerts.", code: "no-waba" };
  for (const id of ids) { const p = await gcall(env, id + "/phone_numbers?fields=id", fetchFn); if (p.ok && (p.j.data || []).some((x) => String(x.id) === String(env.WA_PHONE_ID))) return { id }; }
  return ids.length === 1 ? { id: ids[0] } : { error: "The token is for more than one WhatsApp Business Account. Add WA_WABA_ID (see docs/whatsapp-setup.md, Alerts).", code: "many-waba" };
}
const tplOf = (j, env) => ((j && j.data) || []).find((t) => t && t.name === ALERT_TPL && (!t.language || t.language === ((env && env.WA_LANG) || "en"))) || null;
/** Asks Meta for the template's status and keeps it in alertTpl. { status: APPROVED | PENDING | REJECTED | ... | NONE, reason } or { error }. */
export async function alertTplRead(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  const old = (await store.getItem("alertTpl")) || {};
  if (!(env && env.WA_TOKEN && env.WA_PHONE_ID)) return { ...old, error: "WhatsApp isn't set up (WA_TOKEN, WA_PHONE_ID).", code: "setup" };
  const w = old.waba && !env.WA_WABA_ID ? { id: old.waba } : await findWaba(env, fetchFn);
  if (w.error) { const out = { ...old, error: w.error, code: w.code, at: now }; await store.putItem("alertTpl", out); return out; }
  const g = await gcall(env, w.id + "/message_templates?name=" + ALERT_TPL + "&fields=name,status,language,category,rejected_reason", fetchFn);
  const out = g.ok ? (() => { const t = tplOf(g.j, env); return { status: t ? String(t.status || "").toUpperCase() : "NONE", reason: t && t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : "", category: (t && t.category) || "", error: "", at: now, waba: w.id }; })()
    : { ...old, error: g.error, code: g.code, at: now, waba: w.id };
  await store.putItem("alertTpl", out); return out;
}
/** The request that creates the template (Utility, en, one sample value). */
export function alertTplBody(env) {
  return { name: ALERT_TPL, language: (env && env.WA_LANG) || "en", category: "UTILITY",
    components: [{ type: "BODY", text: ALERT_TPL_TEXT, example: { body_text: [[ALERT_SAMPLE]] } }] };
}
/** Asks Meta to create the template. Then reads its status again. { status, ... } or { error, code }. */
export async function alertTplCreate(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  if (!(env && env.WA_TOKEN && env.WA_PHONE_ID)) return { error: "WhatsApp isn't set up (WA_TOKEN, WA_PHONE_ID).", code: "setup" };
  const w = await findWaba(env, fetchFn);
  if (w.error) { await store.putItem("alertTpl", { ...((await store.getItem("alertTpl")) || {}), error: w.error, code: w.code, at: now }); return { error: w.error, code: w.code }; }
  const c = await gcall(env, w.id + "/message_templates", fetchFn, { method: "POST", body: JSON.stringify(alertTplBody(env)) });
  const t = await alertTplRead(store, { ...env, WA_WABA_ID: w.id }, { now, fetchFn });
  if (!c.ok && !(t.status && t.status !== "NONE")) { const out = { ...t, error: "Meta said: " + c.error + " (" + c.code + ")", code: c.code }; await store.putItem("alertTpl", out); return out; }
  return t;
}

/* ---------- the Worker side: every request ---------- */

let checkedAt = 0, okAt = {};
const OPEN = new Set();
/** At most once every 5 minutes per Worker instance (tests reset it). */
export function alertGate(now = Date.now(), reset = false) { if (reset) { checkedAt = 0; okAt = {}; OPEN.clear(); return false; } if (now - checkedAt < CHECK_EVERY_MS) return false; checkedAt = now; return true; }
function learn(r) { if (r && Array.isArray(r.open)) { OPEN.clear(); r.open.forEach((k) => OPEN.add(k)); } return r; }
/** The kind a request counts for: saving the roster, or sign-in. */
export function kindOf(method, path) { return path === "/api/state" && method === "PUT" ? "save" : /^\/(auth\/|__\/auth\/|__\/firebase\/)/.test(path) ? "signin" : ""; }

/**
 * Wraps the Worker's fetch. handle(request) is the app. An uncaught error answers 500 and counts as "crash"; a 5xx or an
 * error on a save or sign-in counts for that kind. The counting is done by the Durable Object after the answer has gone
 * (ctx.waitUntil). Nothing is called or written for a request that went well, except the 5-minute check.
 */
export async function alertWatch(request, env, ctx, handle, { now = Date.now(), gate = alertGate } = {}) {
  let res, err = null;
  try { res = await handle(request); }
  catch (e) { err = e; console.error("Roster error", e); res = new Response("Something went wrong. Try again.", { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } }); }
  try {
    if (!env || !env.ROSTER) return res;
    const path = new URL(request.url).pathname, kind = kindOf(request.method, path), store = () => env.ROSTER.get(env.ROSTER.idFromName("hcc"));
    const later = (p) => { const q = p.then(learn, (e) => console.log("Alerts: " + ((e && e.message) || e))); if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(q); return q; };
    const why = err ? String((err && err.message) || err) : "HTTP " + res.status;
    if (err) later(store().alertNote("crash", path + ": " + why));
    if (kind && (err || res.status >= 500)) later(store().alertNote(kind, path + ": " + why));
    else if (kind && OPEN.has(kind) && res.status < 400 && (kind === "save" || path === "/auth/signin") && now - (okAt[kind] || 0) > MIN) { okAt[kind] = now; later(store().alertOk(kind)); }
    if (gate(now)) later(store().alertCheck(now, false));
  } catch (e) { console.log("Alerts: " + ((e && e.message) || e)); }
  return res;
}

/* ---------- /api/alerts (admins) ---------- */

/**
 * GET: { cfg, people, template, open, alerts, can }; ?fresh=1 asks Meta for the template's status first.
 * PUT { on?, to? }: the settings. POST /api/alerts/test: a test alert. POST /api/alerts/template: creates the template.
 */
export async function handleAlerts(request, store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  const url = new URL(request.url), path = url.pathname;
  const j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const call = (m, fb) => (typeof store[m] === "function" ? (...a) => store[m](...a) : fb);
  if (path === "/api/alerts/test") {
    if (request.method !== "POST") return j({ ok: false }, 405);
    const e = await call("alertTest", () => alertTest(store, env, { now, fetchFn }))();
    return j({ ok: e.status === "sent" || e.status === "partly sent", alert: e }, e.status === "sent" || e.status === "partly sent" ? 200 : 502);
  }
  if (path === "/api/alerts/template") {
    if (request.method !== "POST") return j({ ok: false }, 405);
    const t = await alertTplCreate(store, env, { now, fetchFn });
    return j({ ok: !t.error, template: t }, t.error ? 502 : 200);
  }
  if (path !== "/api/alerts") return j({ ok: false }, 404);
  if (request.method === "PUT") {
    let b; try { b = await request.json(); } catch { return j({ ok: false, error: "Bad JSON" }, 400); }
    const cur = alertCfgOf(await store.getItem("alertCfg")), next = { ...cur };
    if (b && typeof b.on === "boolean") next.on = b.on;
    if (b && Array.isArray(b.to)) { const ids = new Set(await adminList(store)); next.to = b.to.filter((x) => typeof x === "string" && ids.has(x)); }
    const cfg = alertCfgOf(next); await store.putItem("alertCfg", cfg); return j({ ok: true, cfg });
  }
  if (request.method !== "GET") return j({ ok: false }, 405);
  const template = url.searchParams.get("fresh") ? await alertTplRead(store, env, { now, fetchFn }) : (await store.getItem("alertTpl")) || {};
  const people = alertPeople(await adminList(store), (await store.getItem("contacts")) || {}).map(({ number, ...p }) => p);
  const st = stateOf(await store.getItem("alertState"));
  return j({ cfg: alertCfgOf(await store.getItem("alertCfg")), people, template: { name: ALERT_TPL, text: ALERT_TPL_TEXT, ...template }, open: openOf(st),
    alerts: (await store.getItem("alerts")) || [], can: { send: !!(env.WA_TOKEN && env.WA_PHONE_ID) }, kinds: ALERT_KINDS });
}
