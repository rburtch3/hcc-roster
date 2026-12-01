// WhatsApp serve reminders through the official WhatsApp Cloud API (Meta).
// Owner (Nov 30): "build the whatsapp api route". Roster reads its own schedule and sends each person who serves a
// WhatsApp message: Wednesday morning for Wednesday evening, Saturday night for Sunday morning and evening.
// The message is an approved "utility" template (Meta charges per message; see the admin screen for the count).
//
// Settings (Cloudflare > Worker > Settings > Variables and secrets):
//   WA_TOKEN        secret: a permanent access token (a system user's token) with whatsapp_business_messaging
//   WA_PHONE_ID     the "Phone number ID" of the business number (not the number itself)
//   WA_APP_SECRET   secret: the Meta app's App Secret, to check that webhook calls really come from Meta
//   WA_VERIFY_TOKEN secret: any random text, typed again in Meta's webhook setup
//   WA_TEMPLATE_1   optional, default "serve_reminder_1": the template for one service ({{1}} name, {{2}} day, {{3}} the service line)
//   WA_TEMPLATE_2   optional, default "serve_reminder_2": the template for two services ({{3}} and {{4}}, one line each)
//   WA_LANG optional, default "en"; WA_GRAPH optional, default "v27.0"
//   APP_URL         optional, the app's address for the link in the message

export const WA_CRON = { "30 2 * * 3": "wed", "0 14 * * 6": "sat" }; // 08:00 IST Wednesday, 19:30 IST Saturday
export const WA_DEFAULTS = { on: false, wed: ["Wed PM"], sat: ["Sun AM", "Sun PM"], cap: 150 };
const BATCH = 20; // sends per run of the Durable Object; the rest continue a minute later (Cloudflare limits outgoing calls per run)
const KEEP_DAYS = 60;
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Today's date in India, as YYYY-MM-DD. */
export function istDate(now = Date.now()) { return new Date(now + 330 * 60000).toISOString().slice(0, 10); }
export function addDays(iso, n) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayName(iso) { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]; }

/** The day a run is for: the next Wednesday (or Saturday) from today, today included. */
export function runDay(kind, today) { const dow = kind === "sat" ? 6 : 3; let d = today; for (let i = 0; i < 7; i++) { if (new Date(d + "T00:00:00Z").getUTCDay() === dow) return d; d = addDays(d, 1); } return today; }
/* Dec 1 (owner: an easier address). roster.hyderabadchristiancenter.com is a Hostinger redirect to the app's root, and it
   drops paths, so links people get point at the root of the short address; the app opens on their own schedule. */
export const SHORT_URL = "https://roster.hyderabadchristiancenter.com";
export function appLink(appUrl) { return /workers\.dev|localhost|127\.0\.0\.1/.test(appUrl || "") || !appUrl ? (appUrl ? appUrl + "/vol/sched" : SHORT_URL) : appUrl; }
/** A phone number as WhatsApp wants it: country code and digits, no +. India by default. "" when it isn't a number. */
export function waNumber(raw) {
  const s = String(raw || "").trim(), d = s.replace(/\D/g, "");
  if (!d) return "";
  if (s.startsWith("+") || s.startsWith("00")) { let x = s.startsWith("00") ? d.slice(2) : d;
    if (x.length === 13 && x.startsWith("910") && /[6-9]/.test(x[3])) x = "91" + x.slice(3); /* +91 (0) 98765 43210 */
    return x.length >= 10 && x.length <= 15 ? x : ""; }
  if (d.length === 10 && /^[6-9]/.test(d)) return "91" + d;
  if (d.length === 11 && d[0] === "0" && /^[6-9]/.test(d[1])) return "91" + d.slice(1);
  if (d.length === 12 && d.startsWith("91") && /^[6-9]/.test(d[2])) return d;
  return "";
}
/** Template parameters can't hold new lines, tabs or long runs of spaces. */
const flat = (t) => String(t || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();

export function waCfgOf(saved) {
  const c = { ...WA_DEFAULTS, ...(saved && typeof saved === "object" ? saved : {}) };
  for (const k of ["wed", "sat"]) c[k] = Array.isArray(c[k]) ? c[k].filter((x) => typeof x === "string").slice(0, 10) : WA_DEFAULTS[k].slice();
  c.on = c.on === true; c.cap = Number.isInteger(c.cap) && c.cap > 0 ? Math.min(c.cap, 500) : WA_DEFAULTS.cap;
  c.via = c.via === "cloud" || c.via === "bridge" ? c.via : "";
  return c;
}
/**
 * How reminders go out (owner, Nov 30: "use https://baileys.wiki/ for now as we test this reminder function"):
 * "bridge": a small Baileys program on a computer (wa-bridge/bridge.js) collects them from Roster and sends them from a
 *   linked WhatsApp number; it needs the secret WA_BRIDGE_TOKEN here and the same token on that computer.
 * "cloud": Meta's official WhatsApp Cloud API (WA_TOKEN and WA_PHONE_ID).
 * When both are set up, the admin's choice decides, else the Cloud API. "" when neither is set up.
 */
export function waVia(env, cfg) {
  const cloud = !!(env && env.WA_TOKEN && env.WA_PHONE_ID), bridge = !!(env && env.WA_BRIDGE_TOKEN);
  if (cfg && cfg.via === "bridge" && bridge) return "bridge";
  if (cfg && cfg.via === "cloud" && cloud) return "cloud";
  return cloud ? "cloud" : bridge ? "bridge" : "";
}
export function waMissing(env, cfg) { return waVia(env, cfg) ? [] : ["WA_BRIDGE_TOKEN (Baileys bridge) or WA_TOKEN and WA_PHONE_ID (Cloud API)"]; }
/** "today (Wednesday 2 Dec)", "tomorrow (Sunday 6 Dec)" or "on Wednesday 2 Dec", from the serve dates and today's date in India. */
export function whenText(dates, nowDay) { return dates.map((d) => d === nowDay ? "today (" + dayName(d) + ")" : d === addDays(nowDay, 1) ? "tomorrow (" + dayName(d) + ")" : "on " + dayName(d)).join(" and "); }
/** The moment a reminder is no use any more: the first serve's arrive time (India time), or the end of that day. */
function cutoffOf(date, call) {
  const m = String(call || "").match(/(\d{1,2}):(\d{2})\s*([AP]M)/i), [y, mo, d] = date.split("-").map(Number);
  const hm = m ? [(+m[1] % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0), +m[2]] : [23, 59];
  return Date.UTC(y, mo - 1, d, hm[0], hm[1]) - 330 * 60000;
}
/** The reminder as plain text, for the Baileys bridge (the Cloud API sends the approved template instead). The day is
    worded when it is sent: a reminder that waited for the bridge past midnight still says the right "today" or "tomorrow". */
export function waText(it, now) {
  const when = it.dates && now ? whenText(it.dates, istDate(now)) : it.params[1];
  return "Hi " + it.params[0] + ", this is HCC Roster with a reminder.\nYou're serving " + when + ":\n" + (it.serves || []).map((s) => "• " + s).join("\n")
    + "\n\nSee more details or ask for cover: " + (it.link || SHORT_URL);
}
/** Settings still missing for sending. (The webhook ones only add delivery receipts.) */
export function waEnvReady(env) { return ["WA_TOKEN", "WA_PHONE_ID"].filter((k) => !env || !env[k]); }

/**
 * Who gets a reminder in this run, and who doesn't and why. A run covers the published services on today or tomorrow
 * (India time) whose kind is in the run's list (Wednesday: Wed PM; Saturday: Sun AM and Sun PM). One message per person,
 * listing every serve. Skipped: no number, WhatsApp reminders switched off in their settings, sent already.
 */
export function waDue(state, contacts, cfg, kind, today, log = {}, appUrl = "", now = today) {
  const keys = cfg[kind] || [], days = [today, addDays(today, 1)];
  const sv = {}; for (const s of (state && state.services) || []) if (s && s.published !== false && days.includes(s.date) && keys.includes(s.svc)) sv[s.id] = s;
  const times = (state && state.cfg && state.cfg.services) || {}, settings = (state && state.settingsBy) || {};
  const by = {}, draft = {};
  for (const x of (state && state.slots) || []) {
    const s = x && sv[x.sid]; if (!s || !x.person || x.status === "declined" || x.status === "open") continue;
    if (x.dirty === true) { (draft[x.person] = draft[x.person] || []).push(x); continue; } /* changed and not published yet */
    (by[x.person] = by[x.person] || []).push({ x, s });
  }
  const items = [], skipped = [];
  for (const name of Object.keys(by).sort()) {
    const serves = by[name].sort((a, b) => (a.s.date + a.s.svc < b.s.date + b.s.svc ? -1 : 1));
    const runDate = serves[0].s.date, key = kind + ":" + runDate + ":" + name, c = (contacts && contacts[name]) || {};
    const to = waNumber(c.whatsapp) || waNumber(c.phone);
    const why = settings[name] && settings[name].wa === false ? "turned off" : !to ? (c.whatsapp || c.phone ? "number not usable" : "no number")
      : log[key] && log[key].status !== "failed" ? "sent already" : "";
    const list = serveLines(serves, times);
    // "now" is the real date in India: a run sent early by an admin says "on Wednesday 2 Dec", not "today"
    const dates = [...new Set(serves.map(({ s }) => s.date))], when = whenText(dates, now);
    const item = { key, name, to, dates, cutoff: cutoffOf(serves[0].s.date, (times[serves[0].s.svc] || {}).call), serves: list, link: appLink(appUrl), params: [flat(name), flat(when), ...fit(list)] };
    if (why) skipped.push({ ...item, why }); else items.push(item);
  }
  for (const name of Object.keys(draft).sort()) if (!by[name]) skipped.push({ key: "", name, to: "", serves: [], params: [], why: "not published yet" });
  return { kind, today, items, skipped };
}

/** One line per service, e.g. "Sunday Morning: Usher, Ushers | Please arrive 9:30 AM, starts 10:00 AM". Two spots at
    the same service share its line, joined by " & ". */
export function serveLines(serves, times) {
  const out = [], at = {};
  for (const { x, s } of serves) {
    const k = s.date + "|" + s.svc, spot = flat((x.role || "Serving") + (x.team ? ", " + x.team : ""));
    if (at[k] !== undefined) { out[at[k]].spots.push(spot); continue; }
    at[k] = out.length; out.push({ t: times[s.svc] || {}, svc: s.svc, spots: [spot] });
  }
  return out.map(({ t, svc, spots }) => {
    const when = t.call ? "Please arrive " + t.call + (t.time && t.time !== t.call ? ", starts " + t.time : "") : t.time ? "Starts " + t.time : "";
    return flat((t.name || svc) + ": " + spots.join(" & ") + (when ? " | " + when : ""));
  });
}
/** The template has room for one or two service lines: a third (only if the admin adds more services to a run) joins the second. */
function fit(list) { return list.length <= 2 ? list.map(flat) : [flat(list[0]), flat(list.slice(1).join(" · "))]; }
/** The template for this many parameters: name and day, then one or two service lines. */
export function waTemplate(params, env) { return (params || []).length >= 4 ? (env && env.WA_TEMPLATE_2) || "serve_reminder_2" : (env && env.WA_TEMPLATE_1) || "serve_reminder_1"; }
/** The Cloud API request for one reminder. */
export function waBody(to, params, env) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: waTemplate(params, env), language: { code: (env && env.WA_LANG) || "en" },
      components: [{ type: "body", parameters: params.map((t) => ({ type: "text", text: flat(t).slice(0, 1000) })) }] } };
}
// WA_API_BASE is only for local tests against a stand-in server
function api(env) { return ((env && env.WA_API_BASE) || "https://graph.facebook.com") + "/" + ((env && env.WA_GRAPH) || "v27.0") + "/" + env.WA_PHONE_ID + "/messages"; }
/** Sends one message. { ok, id } or { ok: false, code, error }. Never throws. */
export async function waSend(env, body, fetchFn = fetch) {
  try {
    const r = await fetchFn(api(env), { method: "POST", headers: { authorization: "Bearer " + env.WA_TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch {}
    if (r.ok && j.messages && j.messages[0] && j.messages[0].id) return { ok: true, id: j.messages[0].id };
    const e = j.error || {}; return { ok: false, code: e.code || r.status, error: String(e.error_data && e.error_data.details || e.message || "HTTP " + r.status).slice(0, 200) };
  } catch (e) { return { ok: false, code: "network", error: String(e && e.message || e).slice(0, 200) }; }
}

/* ---------- runs: a list worked out once, sent in batches, each person once ---------- */

async function readState(store) { const { data } = await store.get(); try { return data ? JSON.parse(data) : {}; } catch { return {}; } }
function prune(log, now) { const cut = istDate(now - KEEP_DAYS * 864e5); for (const k of Object.keys(log)) if ((log[k].day || "") < cut) delete log[k]; return log; }

/** Works out this run's list and keeps it as the run in progress. Returns the run, or { skippedRun: why }. */
export async function waStart(store, env, kind, { now = Date.now(), by = "schedule", force = false, day = "" } = {}) {
  const cfg = waCfgOf(await store.getItem("waCfg"));
  if (!cfg.on && !force) return { skippedRun: "off" };
  const via = waVia(env, cfg); if (!via) return { skippedRun: "not set up: " + waMissing(env, cfg).join(", ") };
  const cur = await store.getItem("waRun"); if (cur && cur.pending && cur.pending.length && now - cur.at < 6 * 3600e3) return { skippedRun: "a run is still sending" };
  if (cur && !cur.done) { // an older run that never finished (the bridge was off): close it with a record of who didn't get it
    (cur.pending || []).forEach((it) => cur.skipped.push({ name: it.name, why: "not sent: the bridge was off" })); cur.pending = []; await finish(store, cur, now); }
  // the timer runs on the day itself; an admin's "send now" sends the coming Wednesday's (or Saturday's)
  const today = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : istDate(now), state = await readState(store), log = (await store.getItem("waLog")) || {};
  const due = waDue(state, (await store.getItem("contacts")) || {}, cfg, kind, today, log, env.APP_URL || "", istDate(now));
  const items = due.items.slice(0, cfg.cap);
  const run = { id: kind + ":" + today + ":" + now, kind, today, at: now, by, via, pending: items, sent: 0, failed: 0,
    skipped: due.skipped.map((s) => ({ name: s.name, why: s.why })).concat(due.items.slice(cfg.cap).map((s) => ({ name: s.name, why: "over the limit of " + cfg.cap }))) };
  if (!items.length) await finish(store, run, now); /* nobody to send to: it still shows in Past runs */
  await store.putItem("waRun", run);
  const old = (await store.getItem("waLog")) || {}, cut = Object.keys(prune({ ...old }, now)).length; /* drop entries older than KEEP_DAYS, once per run */
  if (cut !== Object.keys(old).length) await store.putItem("waLog", prune(old, now));
  return run;
}
/* a failure worth trying again a minute later: no connection, Meta busy, or a rate limit */
const AGAIN = (r) => r.code === "network" || (typeof r.code === "number" && r.code >= 500 && r.code < 600) || [4, 80007, 130429, 131056].includes(r.code);
const TRIES = 3, BUSY_MS = 5 * 60_000;
/**
 * Sends the next batch of the run in progress. Returns { more } so the caller can come back for the rest.
 * Each person's log entry is written on its own (patchItem), so delivery receipts arriving meanwhile are not lost, and
 * read again just before sending, so nobody is sent twice. While a batch is sending, another call waits its turn.
 */
export async function waContinue(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  const run = await store.getItem("waRun"); if (!run || !run.pending || !run.pending.length) return { more: false };
  if (run.busyUntil && run.busyUntil > now) return { more: true };
  run.busyUntil = now + BUSY_MS; await store.putItem("waRun", run);
  const batch = run.pending.slice(0, BATCH), again = [];
  for (const it of batch) {
    const had = ((await store.getItem("waLog")) || {})[it.key];
    if (had && had.status !== "failed") continue; // sent by an earlier try: never twice
    if (it.cutoff && now > it.cutoff) { run.skipped.push({ name: it.name, why: "too late" }); continue; }
    const r = await waSend(env, waBody(it.to, it.params, env), fetchFn), tries = (it.tries || 0) + 1;
    if (!r.ok && AGAIN(r) && tries < TRIES) { again.push({ ...it, tries }); continue; }
    await patch(store, "waLog", it.key, { day: run.today, name: it.name, to: it.to, run: run.id, at: now, status: r.ok ? "sent" : "failed", id: r.id || "", code: r.code || "", error: r.error || "", tries });
    if (r.ok) run.sent++; else run.failed++;
  }
  run.pending = run.pending.slice(batch.length).concat(again); delete run.busyUntil;
  if (!run.pending.length) await finish(store, run, now);
  await store.putItem("waRun", run);
  return { more: run.pending.length > 0 };
}
async function finish(store, run, now) { run.done = now; const runs = (await store.getItem("waRuns")) || []; runs.unshift({ id: run.id, kind: run.kind, today: run.today, at: run.at, done: now, by: run.by, via: run.via, sent: run.sent, failed: run.failed, skipped: run.skipped }); await store.putItem("waRuns", runs.slice(0, 20)); }

/* ---------- the Baileys bridge: it collects reminders, sends them, and says how each went ---------- */
const LEASE_MS = 10 * 60_000; // a reminder handed out and not reported within 10 minutes is handed out again
/** Up to max reminders for the bridge to send now: tests first, then the run in progress. Each is handed out to one caller at a time. */
export async function waClaim(store, { max = 3, now = Date.now() } = {}) {
  const out = [], tests = (await store.getItem("waTests")) || [];
  for (const x of tests) { if (out.length >= max) break; if (x.lease > now) continue; x.lease = now + LEASE_MS; out.push({ key: x.key, to: x.to, text: x.text }); }
  if (tests.length) await store.putItem("waTests", tests);
  const run = await store.getItem("waRun");
  if (run && run.via === "bridge" && run.pending && run.pending.length) {
    const log = (await store.getItem("waLog")) || {}, keep = [];
    for (const it of run.pending) {
      if (log[it.key] && log[it.key].status !== "failed") continue; // reported already
      // past its arrive time, nobody is told late: dropped, unless the bridge is sending it right now
      if (it.cutoff && now > it.cutoff && !(it.lease > now)) { run.skipped.push({ name: it.name, why: "too late: the bridge was off" }); continue; }
      keep.push(it);
      if (out.length < max && !(it.lease > now) && !(it.cutoff && now > it.cutoff)) { it.lease = now + LEASE_MS; (run.out = run.out || {})[it.key] = { name: it.name, to: it.to }; out.push({ key: it.key, to: it.to, text: waText(it, now) }); }
    }
    run.pending = keep; if (!run.pending.length && !run.done) await finish(store, run, now);
    await store.putItem("waRun", run);
  }
  return out;
}
/** The bridge reports one reminder: sent (with WhatsApp's message id) or failed (with why). */
export async function waDone(store, { key, ok, id = "", error = "" }, now = Date.now()) {
  key = String(key || ""); const err = String(error || "").slice(0, 200), status = ok ? "sent" : "failed";
  const tests = (await store.getItem("waTests")) || [], ti = tests.findIndex((x) => x.key === key);
  if (ti >= 0) { const x = tests[ti]; tests.splice(ti, 1); await store.putItem("waTests", tests); await patch(store, "waLog", key, { day: istDate(now), name: "Test", to: x.to, run: "test", at: now, status, id: String(id || ""), code: ok ? "" : "bridge", error: err }); return { ok: true }; }
  const run = await store.getItem("waRun"); const i = run && run.pending ? run.pending.findIndex((it) => it.key === key) : -1;
  if (i < 0) { // handed out, then dropped or the run closed: still record what really happened
    const h = run && run.out && run.out[key]; if (!h) return { ok: true, stale: true };
    await patch(store, "waLog", key, { day: run.today, name: h.name, to: h.to, run: run.id, at: now, status, id: String(id || ""), code: ok ? "" : "bridge", error: err });
    delete run.out[key]; await store.putItem("waRun", run); return { ok: true, late: true };
  }
  const it = run.pending[i]; if (run.out) delete run.out[key];
  await patch(store, "waLog", key, { day: run.today, name: it.name, to: it.to, run: run.id, at: now, status, id: String(id || ""), code: ok ? "" : "bridge", error: err });
  if (ok) run.sent++; else run.failed++;
  run.pending.splice(i, 1); if (!run.pending.length) await finish(store, run, now);
  await store.putItem("waRun", run); return { ok: true };
}
/** The bridge says it is running, and whether WhatsApp is connected. */
export async function waSeen(store, b, now = Date.now()) {
  const s = { at: now, connected: !!(b && b.connected), me: String((b && b.me) || "").replace(/[^0-9:@.a-z]/gi, "").slice(0, 40), note: String((b && b.note) || "").slice(0, 120) };
  await store.putItem("waBridge", s); return s;
}
/** A test message for the bridge to send next. */
export async function waQueueTest(store, to, text, now = Date.now()) { const all = (await store.getItem("waTests")) || [], waiting = all.filter((x) => !(x.lease > now)), sending = all.filter((x) => x.lease > now), tests = sending.concat(waiting.slice(-Math.max(0, 9 - sending.length))); tests.push({ key: "test:" + now, to, text, lease: 0 }); await store.putItem("waTests", tests); }
export function bridgeAuth(request, env) { const h = request.headers.get("authorization") || "", want = "Bearer " + ((env && env.WA_BRIDGE_TOKEN) || ""); return !!(env && env.WA_BRIDGE_TOKEN) && same(h, want); }
/** One entry of an object kept under k, without rewriting the others (the Durable Object's patchItem when there is one). */
async function patch(store, k, name, v) {
  if (typeof store.patchItem === "function") return store.patchItem(k, name, v);
  const all = (await store.getItem(k)) || {}; if (v === null) delete all[name]; else all[name] = v; await store.putItem(k, all);
}

/* ---------- webhook: delivery receipts ---------- */

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }

/** Delivery receipts: sent, delivered, read or failed with Meta's reason, on each person's log entry. */
export async function waHookApply(store, statuses) {
  const log = (await store.getItem("waLog")) || {}; let changed = false; const rank = { sent: 1, delivered: 2, read: 3 };
  for (const s of statuses) {
    const k = Object.keys(log).find((x) => log[x].id && log[x].id === s.id); if (!k) continue;
    if (s.status === "failed") { const er = (s.errors || [])[0] || {}; log[k].status = "failed"; log[k].code = er.code || ""; log[k].error = String((er.error_data && er.error_data.details) || er.message || er.title || "").slice(0, 200); changed = true; }
    else if (rank[s.status] && rank[s.status] > (rank[log[k].status] || 0)) { log[k].status = s.status; changed = true; }
  }
  if (changed) await store.putItem("waLog", log);
}
/** Saves admin settings in one step (two quick changes in a row can't undo each other). */
export async function waCfgPatch(store, partial) { const cfg = waCfgOf({ ...waCfgOf(await store.getItem("waCfg")), ...(partial || {}) }); await store.putItem("waCfg", cfg); return cfg; }

/** /api/wa/hook: Meta's webhook. GET answers the one-time check; POST takes delivery receipts. Messages people send are ignored. */
export async function handleWaHook(request, store, env, fetchFn = fetch) {
  const url = new URL(request.url);
  if (request.method === "GET") {
    const ok = env.WA_VERIFY_TOKEN && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === env.WA_VERIFY_TOKEN;
    return ok ? new Response(url.searchParams.get("hub.challenge") || "", { status: 200 }) : new Response("Forbidden", { status: 403 });
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const raw = await request.text();
  if (!env.WA_APP_SECRET) return new Response("Not set up", { status: 503 });
  const sig = (request.headers.get("x-hub-signature-256") || "").replace(/^sha256=/, "");
  if (!sig || !same(sig, await hmacHex(env.WA_APP_SECRET, raw))) return new Response("Bad signature", { status: 401 });
  let b; try { b = JSON.parse(raw); } catch { return new Response("Bad JSON", { status: 400 }); }
  const statuses = [];
  for (const e of (b && b.entry) || []) for (const ch of e.changes || []) statuses.push(...((ch.value || {}).statuses || []));
  // the Durable Object applies it in one step, so a send going on at the same time can't undo it
  if (statuses.length) { if (typeof store.waHookApply === "function") await store.waHookApply(statuses); else await waHookApply(store, statuses); }
  return new Response("ok", { status: 200 });
}

/** The run in progress as the admin should see it: only what can still go out ("Sending now" stayed up for days). */
function liveRun(run, now) { if (!run || run.done) return run; const pending = (run.pending || []).filter((it) => !(it.cutoff && now > it.cutoff) || it.lease > now); return { ...run, pending, out: undefined }; }
/** /api/wa (admins): what is set up, the next runs, past runs and the log. PUT /api/wa { cfg } saves the settings. */
export async function handleWaAdmin(request, store, env, { now = Date.now() } = {}) {
  const url = new URL(request.url), j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (request.method === "PUT") {
    let b; try { b = await request.json(); } catch { return j({ ok: false, error: "Bad JSON" }, 400); }
    const part = b && b.cfg && typeof b.cfg === "object" ? b.cfg : {};
    const cfg = typeof store.waCfgPatch === "function" ? await store.waCfgPatch(part) : await waCfgPatch(store, part); return j({ ok: true, cfg });
  }
  if (request.method !== "GET") return j({ ok: false }, 405);
  const cfg = waCfgOf(await store.getItem("waCfg")), state = await readState(store), contacts = (await store.getItem("contacts")) || {};
  const log = (await store.getItem("waLog")) || {}, today = istDate(now);
  // the next Wednesday morning and Saturday night runs, as they would go out if they ran now for that day
  const peek = (kind, day) => { const r = waDue(state, contacts, cfg, kind, day, log, env.APP_URL || url.origin, today); return { day, items: r.items.map((i) => ({ name: i.name, to: i.to, serves: i.serves })), skipped: r.skipped.map((s) => ({ name: s.name, why: s.why })) }; };
  const recent = Object.keys(log).map((k) => ({ key: k, ...log[k] })).sort((a, b) => b.at - a.at).slice(0, 80);
  return j({ cfg, missing: waMissing(env, cfg), via: waVia(env, cfg), can: { cloud: !!(env.WA_TOKEN && env.WA_PHONE_ID), bridge: !!env.WA_BRIDGE_TOKEN }, bridge: await store.getItem("waBridge"), tests: ((await store.getItem("waTests")) || []).length,
    hook: !!(env.WA_APP_SECRET && env.WA_VERIFY_TOKEN), template: waTemplate([1, 2, 3], env) + " and " + waTemplate([1, 2, 3, 4], env),
    wed: peek("wed", runDay("wed", today)), sat: peek("sat", runDay("sat", today)), run: liveRun(await store.getItem("waRun"), now), runs: (await store.getItem("waRuns")) || [], recent });
}
