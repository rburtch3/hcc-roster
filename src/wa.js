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
//   WA_TEMPLATE     optional, default "serve_reminder"; WA_LANG optional, default "en"; WA_GRAPH optional, default "v27.0"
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
/** A phone number as WhatsApp wants it: country code and digits, no +. India by default. "" when it isn't a number. */
export function waNumber(raw) {
  const s = String(raw || "").trim(), d = s.replace(/\D/g, "");
  if (!d) return "";
  if (s.startsWith("+") || s.startsWith("00")) { const x = s.startsWith("00") ? d.slice(2) : d; return x.length >= 10 && x.length <= 15 ? x : ""; }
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
  return c;
}
export function waEnvReady(env) { return ["WA_TOKEN", "WA_PHONE_ID"].filter((k) => !env || !env[k]); }

/**
 * Who gets a reminder in this run, and who doesn't and why. A run covers the published services on today or tomorrow
 * (India time) whose kind is in the run's list (Wednesday: Wed PM; Saturday: Sun AM and Sun PM). One message per person,
 * listing every serve. Skipped: no number, WhatsApp reminders switched off in their settings, replied STOP, sent already.
 */
export function waDue(state, contacts, cfg, kind, today, log = {}, optOut = {}, appUrl = "", now = today) {
  const keys = cfg[kind] || [], days = [today, addDays(today, 1)];
  const sv = {}; for (const s of (state && state.services) || []) if (s && s.published !== false && days.includes(s.date) && keys.includes(s.svc)) sv[s.id] = s;
  const times = (state && state.cfg && state.cfg.services) || {}, settings = (state && state.settingsBy) || {};
  const by = {};
  for (const x of (state && state.slots) || []) {
    const s = x && sv[x.sid]; if (!s || !x.person || x.status === "declined" || x.status === "open") continue;
    (by[x.person] = by[x.person] || []).push({ x, s });
  }
  const items = [], skipped = [];
  for (const name of Object.keys(by).sort()) {
    const serves = by[name].sort((a, b) => (a.s.date + a.s.svc < b.s.date + b.s.svc ? -1 : 1));
    const runDate = serves[0].s.date, key = kind + ":" + runDate + ":" + name, c = (contacts && contacts[name]) || {};
    const to = waNumber(c.whatsapp) || waNumber(c.phone);
    const why = settings[name] && settings[name].wa === false ? "turned off" : !to ? (c.whatsapp || c.phone ? "number not usable" : "no number")
      : optOut[to] ? "replied STOP" : log[key] && log[key].status !== "failed" ? "sent already" : "";
    const list = serves.map(({ x, s }) => { const t = times[s.svc] || {}; return flat((t.name || s.svc) + ": " + (x.role || "Serving") + ", " + (x.team || "") + (t.call ? ", arrive " + t.call : "") + (t.time && t.time !== t.call ? ", starts " + t.time : "")); });
    // "now" is the real date in India: a run sent early by an admin says "on Wednesday 2 Dec", not "today"
    const when = [...new Set(serves.map(({ s }) => s.date))].map((d) => d === now ? "today (" + dayName(d) + ")" : d === addDays(now, 1) ? "tomorrow (" + dayName(d) + ")" : "on " + dayName(d)).join(" and ");
    const item = { key, name, to, serves: list, params: [flat(name), flat(when), flat(list.join("; ")), flat((appUrl || "") + "/vol/sched")] };
    if (why) skipped.push({ ...item, why }); else items.push(item);
  }
  return { kind, today, items, skipped };
}

/** The Cloud API request for one reminder. */
export function waBody(to, params, env) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: (env && env.WA_TEMPLATE) || "serve_reminder", language: { code: (env && env.WA_LANG) || "en" },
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
  const missing = waEnvReady(env); if (missing.length) return { skippedRun: "not set up: " + missing.join(", ") };
  const cur = await store.getItem("waRun"); if (cur && cur.pending && cur.pending.length && now - cur.at < 6 * 3600e3) return { skippedRun: "a run is still sending" };
  // the timer runs on the day itself; an admin's "send now" sends the coming Wednesday's (or Saturday's)
  const today = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : istDate(now), state = await readState(store), log = (await store.getItem("waLog")) || {};
  const due = waDue(state, (await store.getItem("contacts")) || {}, cfg, kind, today, log, (await store.getItem("waOptOut")) || {}, env.APP_URL || "", istDate(now));
  const items = due.items.slice(0, cfg.cap);
  const run = { id: kind + ":" + today + ":" + now, kind, today, at: now, by, pending: items, sent: 0, failed: 0,
    skipped: due.skipped.map((s) => ({ name: s.name, why: s.why })).concat(due.items.slice(cfg.cap).map((s) => ({ name: s.name, why: "over the limit of " + cfg.cap }))) };
  await store.putItem("waRun", run);
  return run;
}
/** Sends the next batch of the run in progress. Returns { more } so the caller can come back for the rest. */
export async function waContinue(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  const run = await store.getItem("waRun"); if (!run || !run.pending || !run.pending.length) return { more: false };
  const log = prune((await store.getItem("waLog")) || {}, now), batch = run.pending.slice(0, BATCH);
  for (const it of batch) {
    if (log[it.key] && log[it.key].status !== "failed") continue; // sent by an earlier try: never twice
    const r = await waSend(env, waBody(it.to, it.params, env), fetchFn);
    log[it.key] = { day: run.today, name: it.name, to: it.to, run: run.id, at: now, status: r.ok ? "sent" : "failed", id: r.id || "", code: r.code || "", error: r.error || "" };
    if (r.ok) run.sent++; else run.failed++;
    await store.putItem("waLog", log); // after each send, so a crash can't send it again
  }
  run.pending = run.pending.slice(batch.length);
  if (!run.pending.length) { run.done = now; const runs = (await store.getItem("waRuns")) || []; runs.unshift({ id: run.id, kind: run.kind, today: run.today, at: run.at, done: now, by: run.by, sent: run.sent, failed: run.failed, skipped: run.skipped }); await store.putItem("waRuns", runs.slice(0, 20)); }
  await store.putItem("waRun", run);
  return { more: run.pending.length > 0 };
}

/* ---------- webhook: delivery status and STOP / START replies ---------- */

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
const STOP = /^\s*(stop|unsubscribe|cancel|stop reminders)\s*[.!]*\s*$/i, START = /^\s*(start|subscribe|resume)\s*[.!]*\s*$/i;

/** /api/wa/hook: Meta's webhook. GET answers the one-time check; POST takes delivery receipts and replies. */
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
  const log = (await store.getItem("waLog")) || {}, opt = (await store.getItem("waOptOut")) || {};
  let logChanged = false, optChanged = false; const replies = [];
  for (const e of (b && b.entry) || []) for (const ch of e.changes || []) {
    const v = ch.value || {};
    for (const s of v.statuses || []) { // sent, delivered, read, failed
      const k = Object.keys(log).find((x) => log[x].id && log[x].id === s.id); if (!k) continue;
      const rank = { sent: 1, delivered: 2, read: 3 }; const cur = log[k].status;
      if (s.status === "failed") { log[k].status = "failed"; const er = (s.errors || [])[0] || {}; log[k].code = er.code || ""; log[k].error = String(er.title || er.message || "").slice(0, 200); logChanged = true; }
      else if (rank[s.status] && (rank[s.status] > (rank[cur] || 0))) { log[k].status = s.status; logChanged = true; }
    }
    for (const m of v.messages || []) {
      const from = String(m.from || "").replace(/\D/g, ""), text = m.type === "text" && m.text ? String(m.text.body || "") : m.type === "button" && m.button ? String(m.button.text || "") : "";
      if (!from) continue;
      if (STOP.test(text) && !opt[from]) { opt[from] = { at: Date.now() }; optChanged = true; replies.push([from, "You won't get Roster reminders on WhatsApp any more. Reply START to turn them back on."]); }
      else if (START.test(text) && opt[from]) { delete opt[from]; optChanged = true; replies.push([from, "Roster reminders are back on. Reply STOP to turn them off."]); }
    }
  }
  if (logChanged) await store.putItem("waLog", log);
  if (optChanged) await store.putItem("waOptOut", opt);
  // a reply inside the 24 hours after they wrote is a free service message
  if (env.WA_TOKEN && env.WA_PHONE_ID) for (const [to, body] of replies) await waSend(env, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body } }, fetchFn);
  return new Response("ok", { status: 200 });
}

/** /api/wa (admins): what is set up, the next runs, past runs and the log. PUT /api/wa { cfg } saves the settings. */
export async function handleWaAdmin(request, store, env, { now = Date.now() } = {}) {
  const url = new URL(request.url), j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (request.method === "PUT") {
    let b; try { b = await request.json(); } catch { return j({ ok: false, error: "Bad JSON" }, 400); }
    const cfg = waCfgOf({ ...waCfgOf(await store.getItem("waCfg")), ...(b && b.cfg) }); await store.putItem("waCfg", cfg); return j({ ok: true, cfg });
  }
  if (request.method !== "GET") return j({ ok: false }, 405);
  const cfg = waCfgOf(await store.getItem("waCfg")), state = await readState(store), contacts = (await store.getItem("contacts")) || {};
  const log = (await store.getItem("waLog")) || {}, opt = (await store.getItem("waOptOut")) || {}, today = istDate(now);
  // the next Wednesday morning and Saturday night runs, as they would go out if they ran now for that day
  const peek = (kind, day) => { const r = waDue(state, contacts, cfg, kind, day, log, opt, env.APP_URL || url.origin, today); return { day, items: r.items.map((i) => ({ name: i.name, to: i.to, serves: i.serves })), skipped: r.skipped.map((s) => ({ name: s.name, why: s.why })) }; };
  const recent = Object.keys(log).map((k) => ({ key: k, ...log[k] })).sort((a, b) => b.at - a.at).slice(0, 80);
  const names = {}; for (const n of Object.keys(contacts)) { const t = waNumber(contacts[n].whatsapp) || waNumber(contacts[n].phone); if (t) names[t] = n; }
  return j({ cfg, missing: waEnvReady(env), hook: !!(env.WA_APP_SECRET && env.WA_VERIFY_TOKEN), template: env.WA_TEMPLATE || "serve_reminder",
    wed: peek("wed", runDay("wed", today)), sat: peek("sat", runDay("sat", today)), run: await store.getItem("waRun"), runs: (await store.getItem("waRuns")) || [], recent,
    optOut: Object.keys(opt).map((t) => ({ to: t, name: names[t] || "", at: opt[t].at })) });
}
