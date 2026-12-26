// WhatsApp serve reminders through the official WhatsApp Cloud API (Meta).
// Owner (Nov 30): "build the whatsapp api route". Roster reads its own schedule and sends each person who serves a
// WhatsApp message. v2 (Dec 1): the admin sets up to 10 reminders ("rules" under More > WhatsApp reminders). Each says
// which services, which teams and when: a time on the same day, the day before, 2, 3 or 7 days before, or N hours
// before the arrive time. A 15-minute heartbeat (wrangler.jsonc "triggers") sends whatever is due; everything due at the
// same moment goes out as one message per person. The two migrated reminders are "Wednesday evening" (same day 08:00)
// and "Sunday services" (day before 19:30), which is exactly what the two fixed timers did before.
// The message is an approved "utility" template (Meta charges per message; see the admin screen for the count).
//
// Settings (Cloudflare > Worker > Settings > Variables and secrets):
//   WA_TOKEN        secret: a permanent access token (a system user's token) with whatsapp_business_messaging
//   WA_PHONE_ID     the "Phone number ID" of the business number (not the number itself)
//   WA_APP_SECRET   secret: the Meta app's App Secret, to check that webhook calls really come from Meta
//   WA_VERIFY_TOKEN secret: any random text, typed again in Meta's webhook setup
//   WA_TEMPLATE_1   optional, default "serve_reminder": the template for one service ({{1}} name, {{2}} day, {{3}} the service line)
//   WA_TEMPLATE_2   optional, default "serve_reminder_3": the template for two services ({{3}} and {{4}}, one line each)
//   WA_LANG optional, default "en"; WA_GRAPH optional, default "v27.0"
//   APP_URL         optional, the app's address for the link in the message
//
// Storage (all in the RosterStore Durable Object):
//   waCfg      { v: 2, on, onSince, cap, via, rules, tombs, legacy, wed, sat }. legacy: the old wed/sat lists at the upgrade. wed/sat mirror rules "wed"/"sat" so a rollback to
//              the old code keeps working (remove the mirror and the alias entries below after 2027-02-15).
//   waRun      the run in progress; waRuns the last 50 runs (plus up to 5 test sends); waFired { momentKey: { run, early } | { missed } }
//              (early: an admin sent it before its time, so the scheduled send still runs as usual)
//   waLog      { key: { day, name, to, run, at, status, id, code, error, tries, covers } }: who was sent what, kept 21 days.
//              key = momentKey + ":" + name, e.g. "2026-12-05T19:30:Ann". It is the "never twice" record.
//   waMsg:<key> the exact message sent (template, values, text) and its sent/delivered/read times, kept 60 days.
//   waTickAt   when the heartbeat last ran.

export const WA_DEFAULTS = { on: false, wed: ["Wed PM"], sat: ["Sun AM", "Sun PM"], cap: 150 };
/** Gap alerts' setting (HYD-179, src/gapalert.js), kept in waCfg.gap: { on, days }. On unless switched off; days a whole
    number 1 to 14, else 3. */
export const GAP_DEFAULTS = { on: true, days: 3 };
export function gapCfgOf(g) {
  const s = g && typeof g === "object" ? g : {}, d = Number(s.days);
  return { on: s.on !== false, days: Number.isInteger(d) && d >= 1 && d <= 14 ? d : GAP_DEFAULTS.days };
}
const BATCH = 20; // sends per run of the Durable Object; the rest continue a minute later (Cloudflare limits outgoing calls per run)
/** Owner (Dec 1): a reminder can go out up to 2 hours late (the clock didn't run, someone was added late), never after the arrive time. */
export const LATE_MS = 2 * 3600e3;
const LOG_DAYS = 21; // "never twice" needs at most 7 days + 2 hours (a week-before reminder); 21 leaves room
const MSG_DAYS = 60, FIRED_DAYS = 14, TOMB_DAYS = 14, MAX_RULES = 10, RUNS_MAX = 50, TEST_RUNS_MAX = 5, AHEAD_DAYS = 14;
const DAY = 864e5, IST = 330 * 60000;
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Today's date in India, as YYYY-MM-DD. */
export function istDate(now = Date.now()) { return new Date(now + IST).toISOString().slice(0, 10); }
export function addDays(iso, n) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayName(iso) { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]; }
/** "Sun 13 Dec", in front of each service line when one message covers more than one date. */
function shortDay(iso) { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()].slice(0, 3) + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]; }
/** A send moment as India time, "YYYY-MM-DDTHH:MM". It names a moment in waFired and starts every log key of that moment. */
export function momentKey(ms) { return new Date(ms + IST).toISOString().slice(0, 16); }
export function momentMs(key) { return Date.parse(key + ":00Z") - IST; }
/** The start of the quarter hour ms falls in. Heartbeats run a little after :00, :15, :30, :45, so a "since" stamped
    by one must not be later than the moment it is meant to send (deploy review: a deploy just before a send lost it). */
const quarter = (ms) => Math.floor(ms / 900e3) * 900e3;
/** A "since" stamped by a heartbeat: its quarter hour when it runs on time (up to 2 minutes late), so that quarter hour's
    moment still goes out; else the time itself, so nothing that fell due earlier goes out late. */
const tickSince = (now) => (now - quarter(now) <= 2 * 60e3 ? quarter(now) : now);
function istMs(date, h, m) { const [y, mo, d] = date.split("-").map(Number); return Date.UTC(y, mo - 1, d, h, m) - IST; }
function hmOf(t) { const m = String(t || "").match(/(\d{1,2}):(\d{2})\s*([AP]M)/i); return m ? [(+m[1] % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0), +m[2]] : null; }
/** "19:30" as "7:30 PM". */
function clock(at) { const [h, m] = String(at).split(":").map(Number); return ((h % 12) || 12) + ":" + String(m).padStart(2, "0") + " " + (h < 12 ? "AM" : "PM"); }

/* Dec 1 (owner: an easier address). roster.hyderabadchristiancenter.com is a Hostinger redirect to the app's root, and it
   drops paths. It is the fixed address of the button in the approved WhatsApp templates, so it stays here until those change.
   The address to share is https://hcc-roster.web.app (Dec 26, APP_URL): Firebase Hosting forwards it, paths kept. */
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
/** Whether reminders can reach a person: "off" (they turned WhatsApp off in Notifications), "none" (no number saved),
    "bad" (a number WhatsApp can't use) or "ok". contact: their saved { phone, whatsapp }; setting: their settingsBy entry.
    The one rule for the reminders (waDueGroup) and for GET /api/numbers (src/worker.js handleNumbers). */
export function waReach(contact, setting) {
  const c = contact || {};
  if (setting && setting.wa === false) return "off";
  if (waNumber(c.whatsapp) || waNumber(c.phone)) return "ok";
  return c.whatsapp || c.phone ? "bad" : "none";
}
/** Template parameters can't hold new lines, tabs or long runs of spaces. */
const flat = (t) => String(t || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const strs = (a, n) => (Array.isArray(a) ? [...new Set(a.filter((x) => typeof x === "string" && x.trim()).map((x) => x.slice(0, 60)))].slice(0, n) : []);

/* ---------- reminders (rules) ---------- */

const BEFORE = [0, 1, 2, 3, 7];
const RULE_ID = /^[a-z0-9]{2,12}$/;
/** Rules made from the old "wed"/"sat" settings: the old code's alias log keys ("sat:2026-12-06:Ann") count for these. */
const FAMILY = /^(wed|sat)(\d|x\d)?$/;
/** A time on the quarter hour, 6:00 AM to 10:00 PM (owner, Dec 1: night times only warn, but nothing outside these). */
function atOk(at) { const m = /^(\d{2}):(\d{2})$/.exec(String(at || "")); if (!m) return false; const v = +m[1] * 60 + +m[2]; return +m[2] % 15 === 0 && v >= 360 && v <= 1320; }
function whenOf(w) {
  if (w && w.type === "arrive") { const h = Math.round(+w.hours); return { type: "arrive", hours: h >= 1 ? Math.min(h, 12) : 3 }; }
  return { type: "day", before: w && BEFORE.includes(+w.before) ? +w.before : 1, at: w && atOk(w.at) ? w.at : "19:30" };
}
function ruleOf(r) {
  const svcs = Array.isArray(r.svcs) && r.svcs.includes("*") ? ["*"] : strs(r.svcs, 10);
  return { id: r.id, name: String(r.name || "").trim().slice(0, 40), on: r.on !== false, svcs, teams: strs(r.teams, 20), when: whenOf(r.when), since: num(r.since), onSince: num(r.onSince) };
}
/** A service's weekday (0 Sunday): its "day" in Service times, else the last date it was on, else -1. */
function svcDow(state, k) {
  const sv = state && state.cfg && state.cfg.services && state.cfg.services[k];
  const d = sv && typeof sv.day === "string" ? ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(sv.day.trim().slice(0, 3).toLowerCase()) : -1;
  if (d >= 0) return d;
  let last = ""; for (const s of (state && state.services) || []) if (s && s.svc === k && typeof s.date === "string" && s.date > last) last = s.date;
  return last ? new Date(last + "T00:00:00Z").getUTCDay() : -1;
}
/**
 * The old settings as rules. The old Wednesday 08:00 run sent the services on its list that fall today or tomorrow, and the
 * Saturday 19:30 run the same: so each service becomes "same day" or "day before" at that time. A service on the list that
 * the old run could never reach (not today or tomorrow) is kept in a rule that is off, named so the owner checks it.
 * since = the quarter hour of the upgrade: nothing due before it goes out again or shows as missed, and a heartbeat that
 * upgrades at 19:30:04 still sends the 19:30 moment (the old code's "sat:D:Name" keys stop a second send if it already ran).
 */
export function waMigrate(c, state, now = Date.now()) {
  const rules = [], q = quarter(now);
  for (const [kind, runDow, at, def, name] of [["wed", 3, "08:00", 0, "Wednesday evening"], ["sat", 6, "19:30", 1, "Sunday services"]]) {
    const had = Array.isArray(c[kind]) ? c[kind] : WA_DEFAULTS[kind], list = had.length ? had : WA_DEFAULTS[kind], by = new Map();
    for (const k of list) { const d = svcDow(state, k), b = d < 0 ? def : (d - runDow + 7) % 7; if (!by.has(b)) by.set(b, []); by.get(b).push(k); }
    [...by.keys()].sort((a, b) => (a === def ? -1 : b === def ? 1 : a - b)).forEach((b, i) => {
      const svcs = by.get(b), reach = b <= 1, same = JSON.stringify(svcs) === JSON.stringify(WA_DEFAULTS[kind]);
      rules.push({ id: i === 0 ? kind : kind + (reach ? b : "x" + b), name: !reach ? "Check: never sent before" : i === 0 && same ? name : "",
        on: had.length > 0 && reach, svcs, teams: [], when: { type: "day", before: BEFORE.includes(b) ? b : 3, at }, since: q, onSince: q });
    });
  }
  return rules.slice(0, MAX_RULES);
}
/** The saved settings, checked. Old settings (no v: 2) are turned into rules; only the Durable Object saves that (waLoadCfg). */
export function waCfgOf(saved, state, now = Date.now()) {
  const s = saved && typeof saved === "object" ? saved : {}, c = { ...WA_DEFAULTS, ...s };
  for (const k of ["wed", "sat"]) c[k] = Array.isArray(c[k]) ? c[k].filter((x) => typeof x === "string").slice(0, 10) : WA_DEFAULTS[k].slice();
  c.on = c.on === true; c.cap = Number.isInteger(c.cap) && c.cap > 0 ? Math.min(c.cap, 500) : WA_DEFAULTS.cap;
  c.via = c.via === "cloud" || c.via === "bridge" ? c.via : "";
  c.onSince = num(s.onSince);
  c.gap = gapCfgOf(s.gap);
  if (s.v !== 2) c.rules = waMigrate(c, state, now);
  else { const seen = new Set(); c.rules = (Array.isArray(s.rules) ? s.rules : []).filter((r) => r && typeof r === "object" && RULE_ID.test(r.id) && !seen.has(r.id) && seen.add(r.id)).slice(0, MAX_RULES).map(ruleOf); }
  // the old lists at the upgrade: an old "sat:D:Name" key covers only these services (a service added to rule sat later is new)
  const L = s.v !== 2 ? { wed: c.wed, sat: c.sat } : s.legacy && typeof s.legacy === "object" ? s.legacy : {};
  c.legacy = { wed: Array.isArray(L.wed) ? strs(L.wed, 10) : WA_DEFAULTS.wed.slice(), sat: Array.isArray(L.sat) ? strs(L.sat, 10) : WA_DEFAULTS.sat.slice() };
  c.tombs = (Array.isArray(s.tombs) ? s.tombs : []).filter((t) => t && typeof t.id === "string" && num(t.deleted)).map((t) => ({ id: t.id, svcs: strs(t.svcs, 10), deleted: t.deleted }));
  c.v = 2;
  return c;
}
/** The settings as the admin screen gets them. */
const pub = (c) => ({ on: c.on, via: c.via, cap: c.cap, rules: c.rules, gap: gapCfgOf(c.gap) });
/** The settings, turned into rules and saved the first time. Called inside the Durable Object only (critique 17). */
export async function waLoadCfg(store, { now = Date.now(), state } = {}) {
  const saved = await store.getItem("waCfg");
  if (saved && saved.v === 2) return waCfgOf(saved);
  const cfg = waCfgOf(saved, state || (await readState(store)), now);
  await store.putItem("waCfg", cfg); return cfg;
}
/** The settings: through the Durable Object when this is the Worker, so the one-time upgrade is saved in one place. */
async function cfgFor(store, now, state) { return typeof store.waCfgGet === "function" ? waCfgOf(await store.waCfgGet(now)) : waLoadCfg(store, { now, state }); }

function svcName(state, k) { const c = state && state.cfg && state.cfg.services && state.cfg.services[k]; return (c && c.name) || k; }
export function waSvcLabel(rule, state) { return rule.svcs.includes("*") ? "All services" : rule.svcs.map((k) => svcName(state, k)).join(", "); }
export function waTeamLabel(rule) { return rule.teams.length ? rule.teams.join(", ") : "All teams"; }
/** The name the owner gave, else its services. */
export function waRuleName(rule, state) { return rule.name || waSvcLabel(rule, state); }
/** "Day before, 7:30 PM" or "3 hours before arrive". */
export function waRuleLabel(rule) {
  const w = rule.when; if (w.type === "arrive") return w.hours + (w.hours === 1 ? " hour" : " hours") + " before arrive";
  return { 0: "Same day", 1: "Day before", 2: "2 days before", 3: "3 days before", 7: "Week before" }[w.before] + ", " + clock(w.at);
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
/** The moment a reminder is no use any more: the serve's arrive time (India time), or the end of that day. */
function cutoffOf(date, call) { const t = hmOf(call) || [23, 59]; return istMs(date, t[0], t[1]); }
/** Settings still missing for sending. (The webhook ones only add delivery receipts.) */
export function waEnvReady(env) { return ["WA_TOKEN", "WA_PHONE_ID"].filter((k) => !env || !env[k]); }

/* ---------- when reminders go out ---------- */

/** When a rule sends for one service date, or null: no arrive time for "hours before arrive", or at/after the arrive time. */
function ruleMoment(rule, date, sc) {
  let m;
  if (rule.when.type === "arrive") { const t = hmOf(sc.call) || hmOf(sc.time); if (!t) return null; m = Math.floor((istMs(date, t[0], t[1]) - rule.when.hours * 3600e3) / 900e3) * 900e3; }
  else { const [h, mi] = rule.when.at.split(":").map(Number); m = istMs(addDays(date, -rule.when.before), h, mi); }
  return m < cutoffOf(date, sc.call) ? m : null; /* nobody is told after their arrive time */
}
/**
 * The send moments between from and to (ms), each with every (rule, service date) due then: [{ key, at, pairs, rules }],
 * oldest first. The heartbeat, Coming up and the preview all use this. A moment before a rule's since or onSince (or the
 * global onSince) is left out: it was never due. force (send now) ignores those.
 */
export function waMoments(state, cfg, from, to, opts = {}) {
  const times = (state && state.cfg && state.cfg.services) || {}, out = new Map();
  // service dates that can have a moment in [from, to]: up to 7 days (week before) and 12 hours (hours before) later
  const lo = addDays(istDate(from), -1), hi = addDays(istDate(to), 8);
  for (const r of (opts.rules || cfg.rules).filter((x) => x.on)) {
    const gate = opts.force ? 0 : Math.max(r.since || 0, r.onSince || 0, cfg.onSince || 0), all = r.svcs.includes("*");
    for (const s of (state && state.services) || []) {
      if (!s || s.published === false || typeof s.date !== "string" || s.date < lo || s.date > hi || !(all || r.svcs.includes(s.svc))) continue;
      const at = ruleMoment(r, s.date, times[s.svc] || {}); if (at === null || at < from || at > to || at < gate) continue;
      const key = momentKey(at); let g = out.get(key); if (!g) out.set(key, (g = { key, at, pairs: [], rules: [] }));
      if (!g.pairs.some((p) => p.sid === s.id && p.ruleId === r.id)) g.pairs.push({ ruleId: r.id, date: s.date, svc: s.svc, sid: s.id });
      if (!g.rules.includes(r.id)) g.rules.push(r.id);
    }
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}

/* ---------- who gets what ---------- */

const SEP = "\u0001";
/**
 * Who has been sent what, from the log: name -> set of "ruleId SEP date SEP svc". Failed sends don't count; "unknown" does
 * (Roster may have sent it). Old keys "wed:D:name" / "sat:D:name" covered the old run's today and tomorrow (D is the first
 * serve date), for the services on its list (cfg.legacy; isCovered checks the service).
 */
function sentIndex(log, anyStatus = false) {
  const by = new Map(), add = (n, s) => { if (!by.has(n)) by.set(n, new Set()); by.get(n).add(s); };
  for (const k of Object.keys(log || {})) {
    const e = log[k]; if (!e || e.alias || (e.status === "failed" && !anyStatus)) continue;
    for (const c of Array.isArray(e.covers) ? e.covers : []) if (Array.isArray(c) && c.length === 3) add(e.name, c.join(SEP));
    const m = /^(wed|sat):(\d{4}-\d{2}-\d{2}):(.+)$/.exec(k);
    if (m) { add(e.name || m[3], "L:" + m[1] + SEP + m[2]); add(e.name || m[3], "L:" + m[1] + SEP + addDays(m[2], 1)); }
  }
  return by;
}
/**
 * Whether this (rule, date, service) was already sent to the person (whose set this is). A deleted rule's sends count for
 * a rule made or changed after it was deleted (critique 7: delete and make again never sends twice). Two rules that are
 * both live for the same service are meant to both send.
 */
function isCovered(set, p, rule, tombs, legacy) {
  if (!set) return false;
  const old = (k) => ((legacy && Array.isArray(legacy[k]) ? legacy[k] : WA_DEFAULTS[k]) || []).includes(p.svc);
  const hit = (id) => set.has(id + SEP + p.date + SEP + p.svc) || (FAMILY.test(id) && set.has("L:" + id.slice(0, 3) + SEP + p.date) && old(id.slice(0, 3)));
  if (hit(p.ruleId)) return true;
  for (const t of tombs || []) if ((t.svcs.includes(p.svc) || t.svcs.includes("*")) && (!rule || (rule.since || 0) >= t.deleted) && hit(t.id)) return true;
  return false;
}

/** One part per service, e.g. "Sunday Morning: Usher, Ushers | Please arrive 9:30 AM, starts 10:00 AM", with its date and cutoff. */
function serveParts(serves, times) {
  const out = [], at = {};
  for (const { x, s } of serves) {
    const k = s.date + "|" + s.svc, spot = flat((x.role || "Serving") + (x.team ? ", " + x.team : ""));
    if (at[k] !== undefined) { out[at[k]].spots.push(spot); continue; }
    at[k] = out.length; out.push({ t: times[s.svc] || {}, date: s.date, svc: s.svc, spots: [spot] });
  }
  return out.map(({ t, date, svc, spots }) => {
    const when = t.call ? "Please arrive " + t.call + (t.time && t.time !== t.call ? ", starts " + t.time : "") : t.time ? "Starts " + t.time : "";
    return { date, svc, cutoff: cutoffOf(date, t.call), text: flat((t.name || svc) + ": " + spots.join(" & ") + (when ? " | " + when : "")) };
  });
}
/** One line per service, e.g. "Sunday Morning: Usher, Ushers | Please arrive 9:30 AM, starts 10:00 AM". Two spots at
    the same service share its line, joined by " & ". */
export function serveLines(serves, times) { return serveParts(serves, times).map((p) => p.text); }
/** The template has room for one or two service lines: a third (several services at one moment) joins the second. */
function fit(list) { return list.length <= 2 ? list.map(flat) : [flat(list[0]), flat(list.slice(1).join(" · "))]; }
/**
 * The message as it would go out at `now`: only the services whose arrive time is still ahead (critique 12), the day
 * worded from today (critique 11), and a short date in front of each line when they fall on more than one date (critique 10).
 */
function shape(it, now, env) {
  const live = it.parts.filter((p) => now < p.cutoff), dates = [...new Set(live.map((p) => p.date))];
  const lines = live.map((p) => (dates.length > 1 ? shortDay(p.date) + " · " : "") + p.text);
  const params = [flat(it.name), flat(whenText(dates, istDate(now))), ...fit(lines)];
  return { live, dates, lines, params, tpl: waTemplate(params, env) };
}

/**
 * Who gets a reminder at this moment, and who doesn't and why. For each (rule, service date) of the moment: the people
 * serving it (published, not declined or open, in the rule's teams). One message per person listing every serve due then.
 * Skipped: turned off, no number, number not usable, sent already, too late (every serve's arrive time has passed), over the
 * limit (cap per moment, counted across every run of that moment, critique 9), not published yet.
 * opts: env (template names), names (only these people), noCap, rules (an unsaved rule for the preview), anyStatus (a
 * failed send counts as sent: catch-up runs never send a failed person again; send now and send again do).
 */
export function waDueGroup(state, contacts, cfg, group, log = {}, appUrl = "", now = Date.now(), opts = {}) {
  const rules = new Map((opts.rules || cfg.rules).map((r) => [r.id, r])), times = (state && state.cfg && state.cfg.services) || {}, settings = (state && state.settingsBy) || {};
  const sv = new Map(((state && state.services) || []).filter(Boolean).map((s) => [s.id, s])), bySid = new Map();
  for (const p of group.pairs) { if (!bySid.has(p.sid)) bySid.set(p.sid, []); bySid.get(p.sid).push(p); }
  const by = new Map(), draft = new Set(), off = new Map();
  /* HYD-194 (Dec 16), owner: "don't msg ppl who have blackout dates or when services are canceled" */
  const blocks = (state && state.blockouts) || {};
  const away = (p, date) => (Array.isArray(blocks[p]) ? blocks[p] : []).some((b) => b && b.fromIso && date >= b.fromIso && date <= (b.toIso || b.fromIso));
  for (const x of (state && state.slots) || []) {
    const ps = x && bySid.get(x.sid); if (!ps || !x.person || x.status === "declined" || x.status === "open") continue;
    if (opts.names && !opts.names.includes(x.person)) continue;
    const s0 = sv.get(x.sid);
    if (s0 && s0.canceled) { if (!off.has(x.person)) off.set(x.person, "service cancelled"); continue; }
    if (away(x.person, (s0 && s0.date) || ps[0].date)) { off.set(x.person, "away (blockout)"); continue; }
    const mine = ps.filter((p) => { const r = rules.get(p.ruleId); return !r || !r.teams.length || r.teams.includes(x.team); }); if (!mine.length) continue;
    if (x.dirty === true) { draft.add(x.person); continue; } /* changed and not published yet */
    if (!by.has(x.person)) by.set(x.person, []);
    by.get(x.person).push({ x, s: sv.get(x.sid) || { date: mine[0].date, svc: mine[0].svc }, pairs: mine });
  }
  const sent = sentIndex(log, opts.anyStatus), used = Object.keys(log || {}).filter((k) => k.startsWith(group.key + ":") && !log[k].alias).length;
  let room = opts.noCap ? Infinity : Math.max(0, cfg.cap - used);
  // this moment's key with no covers was written by the old code (it pumped a run of this code after a rollback): sent
  const oldKey = (name) => { const e = log && log[group.key + ":" + name]; return !!(e && !e.alias && e.status !== "failed" && !Array.isArray(e.covers)); };
  const items = [], skipped = [];
  for (const name of [...by.keys()].sort()) {
    const c = (contacts && contacts[name]) || {}, to = waNumber(c.whatsapp) || waNumber(c.phone);
    const fresh = by.get(name).map((v) => ({ ...v, pairs: oldKey(name) ? [] : v.pairs.filter((p) => !isCovered(sent.get(name), p, rules.get(p.ruleId), cfg.tombs, cfg.legacy)) })).filter((v) => v.pairs.length);
    const serves = fresh.filter((v) => now < cutoffOf(v.s.date, (times[v.s.svc] || {}).call));
    const reach = waReach(c, settings[name]);
    const why = reach === "off" ? "turned off" : reach === "none" ? "no number" : reach === "bad" ? "number not usable"
      : !fresh.length ? "sent already" : !serves.length ? "too late" : room <= 0 ? "over the limit of " + cfg.cap : "";
    if (why) { skipped.push({ name, why }); continue; }
    room--;
    serves.sort((a, b) => (a.s.date + a.s.svc < b.s.date + b.s.svc ? -1 : 1));
    const parts = serveParts(serves, times), seen = new Set(), covers = [];
    for (const v of serves) for (const p of v.pairs) { const k = [p.ruleId, p.date, p.svc]; if (!seen.has(k.join(SEP))) { seen.add(k.join(SEP)); covers.push(k); } }
    // a person already sent a message at this moment (added to another service since) gets a second key: "...:Ann#2"
    let key = group.key + ":" + name; for (let n = 2; log && log[key] && log[key].status !== "failed"; n++) key = group.key + ":" + name + "#" + n;
    const it = { key, name, to, parts, covers, link: appLink(appUrl), cutoff: Math.max(...parts.map((p) => p.cutoff)) };
    const sh = shape(it, now, opts.env);
    items.push({ ...it, dates: sh.dates, serves: sh.lines, params: sh.params, tpl: sh.tpl });
  }
  for (const name of [...draft].sort()) if (!by.has(name)) skipped.push({ name, why: "not published yet" });
  for (const name of [...off.keys()].sort()) if (!by.has(name) && !draft.has(name)) skipped.push({ name, why: off.get(name) });
  return { key: group.key, at: group.at, items, skipped };
}

/** The template for this many parameters: name and day, then one or two service lines. */
export function waTemplate(params, env) { return (params || []).length >= 4 ? (env && env.WA_TEMPLATE_2) || "serve_reminder_3" : (env && env.WA_TEMPLATE_1) || "serve_reminder"; }
/** Roster's copy of the two approved template bodies (docs/whatsapp-setup.md step 5; a test keeps them the same). */
export const WA_TPL_TEXT = {
  one: "Hi {{1}}, this is HCC Roster with a reminder.\nYou're serving {{2}}:\n{{3}}\nTo see more details or ask for cover, tap below.",
  two: "Hi {{1}}, this is HCC Roster with a reminder.\nYou're serving {{2}}:\n{{3}}\n{{4}}\nTo see more details or ask for cover, tap below.",
};
/** The text people see, from the values sent. By shape, not name: WA_TEMPLATE_1/2 can rename the templates. */
export function renderTpl(params) { return (params.length >= 4 ? WA_TPL_TEXT.two : WA_TPL_TEXT.one).replace(/\{\{(\d)\}\}/g, (_, n) => params[n - 1] ?? ""); }
/** The Cloud API request for one reminder. */
export function waBody(to, params, env) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: waTemplate(params, env), language: { code: (env && env.WA_LANG) || "en" },
      components: [{ type: "body", parameters: params.map((t) => ({ type: "text", text: flat(t).slice(0, 1000) })) }] } };
}
/** The reminder as plain text, for the Baileys bridge (the Cloud API sends the approved template instead). The day is
    worded when it is sent: a reminder that waited for the bridge past midnight still says the right "today" or "tomorrow". */
export function waText(it, now) {
  let when = it.params[1], lines = it.serves || [];
  if (it.parts && now) { const sh = shape(it, now); when = whenText(sh.dates, istDate(now)); lines = sh.lines; }
  else if (it.dates && now) when = whenText(it.dates, istDate(now));
  return "Hi " + it.params[0] + ", this is HCC Roster with a reminder.\nYou're serving " + when + ":\n" + lines.map((s) => "• " + s).join("\n")
    + "\n\nSee more details or ask for cover: " + (it.link || SHORT_URL);
}
// WA_API_BASE is only for local tests against a stand-in server
function api(env) { return ((env && env.WA_API_BASE) || "https://graph.facebook.com") + "/" + ((env && env.WA_GRAPH) || "v27.0") + "/" + env.WA_PHONE_ID + "/messages"; }
/** Sends one message. { ok, id } or { ok: false, code, error, http }. Never throws. code "network": no answer from Meta. */
export async function waSend(env, body, fetchFn = fetch) {
  try {
    const r = await fetchFn(api(env), { method: "POST", headers: { authorization: "Bearer " + env.WA_TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch {}
    if (r.ok && j.messages && j.messages[0] && j.messages[0].id) return { ok: true, id: j.messages[0].id };
    const e = j.error || {}; return { ok: false, http: r.status, code: e.code || r.status, error: String(e.error_data && e.error_data.details || e.message || "HTTP " + r.status).slice(0, 200) };
  } catch (e) { return { ok: false, code: "network", error: String(e && e.message || e).slice(0, 200) }; }
}

/* ---------- storage helpers ---------- */

async function readState(store) { const { data } = await store.get(); try { return data ? JSON.parse(data) : {}; } catch { return {}; } }
/** Several keys in one write (the Durable Object's putItems: all or nothing). */
async function putItems(store, obj) { if (typeof store.putItems === "function") return store.putItems(obj); for (const k of Object.keys(obj)) await store.putItem(k, obj[k]); }
async function getItems(store, keys) {
  if (!keys.length) return {};
  if (typeof store.getItems === "function") { const out = {}; for (let i = 0; i < keys.length; i += 128) Object.assign(out, await store.getItems(keys.slice(i, i + 128))); return out; }
  const out = {}; for (const k of keys) { const v = await store.getItem(k); if (v != null) out[k] = v; } return out;
}
async function listKeys(store, prefix, opts = {}) { return typeof store.listKeys === "function" ? (await store.listKeys(prefix, opts)) || [] : []; }
/** A summary row for Past sends. */
function rowOf(r) { return { id: r.id, kind: r.kind, moment: r.moment || null, ruleNames: r.ruleNames || [], svcLabels: r.svcLabels || [], today: r.today, at: r.at, done: r.done || null, by: r.by, via: r.via, sent: r.sent || 0, failed: r.failed || 0, unknown: r.unknown || 0, skipped: r.skipped || [] }; }
/** Newest first: at most 50 real rows, and at most 5 test sends kept apart so tests never push real sends out (critique 23). */
function addRow(runs, row) {
  const all = [row, ...(runs || []).filter((x) => x && x.id !== row.id)];
  const real = all.filter((x) => x.kind !== "test").slice(0, RUNS_MAX), test = all.filter((x) => x.kind === "test").slice(0, TEST_RUNS_MAX);
  return all.filter((x) => real.includes(x) || test.includes(x));
}
async function finishWrites(store, run, now, writes = {}) { run.done = now; writes.waRun = run; writes.waRuns = addRow(writes.waRuns || (await store.getItem("waRuns")), rowOf(run)); return writes; }
function pruneFired(fired, now) { const cut = istDate(now - FIRED_DAYS * DAY); for (const k of Object.keys(fired)) if (k.slice(0, 10) < cut) delete fired[k]; return fired; }
/** Once per run: log entries older than 21 days, and message records older than 60 days (in chunks of 128). */
async function pruneOld(store, now) {
  const log = (await store.getItem("waLog")) || {}, cut = istDate(now - LOG_DAYS * DAY); let n = 0;
  for (const k of Object.keys(log)) if ((log[k] && log[k].day || "") < cut) { delete log[k]; n++; }
  if (n) await store.putItem("waLog", log);
  if (typeof store.listKeys !== "function") return;
  const mcut = istDate(now - MSG_DAYS * DAY), old = await listKeys(store, "waMsg:", { end: "waMsg:" + mcut, limit: 512 });
  for (const p of ["wed:", "sat:"]) old.push(...(await listKeys(store, "waMsg:" + p, { limit: 512 })).filter((k) => k.slice(10, 20) < mcut)); /* sends of the old code's last runs */
  old.push(...(await listKeys(store, "waMsg:test:", { limit: 512 })).filter((k) => +k.slice(11) < now - MSG_DAYS * DAY));
  for (let i = 0; i < old.length; i += 128) await store.deleteKeys(old.slice(i, i + 128));
}
/** The old code's log key for this send ("sat:2026-12-06:Ann"), so a rollback to it doesn't send again. Rules wed/sat only. */
function aliasKeys(entry) {
  const first = {};
  for (const [rid, date] of entry.covers || []) if (FAMILY.test(rid)) { const k = rid.slice(0, 3); if (!first[k] || date < first[k]) first[k] = date; }
  return Object.keys(first).map((k) => k + ":" + first[k] + ":" + entry.name);
}
/** A send's log entry (plus its alias) and its message record, in one write. */
async function saveSend(store, key, entry, msgKey, msg) {
  const log = (await store.getItem("waLog")) || {}; log[key] = entry;
  if (entry.status !== "failed") for (const a of aliasKeys(entry)) if (!(log[a] && !log[a].alias && log[a].status !== "failed")) log[a] = { day: entry.day, name: entry.name, status: "sent", alias: key };
  await putItems(store, msgKey ? { waLog: log, [msgKey]: msg } : { waLog: log });
}

/* ---------- runs: a list worked out once, sent in batches, each person once ---------- */

/**
 * Works out the list for one moment (group) and keeps it as the run in progress. Returns the run, or { skippedRun: why }.
 * by: "schedule" | "catchup" | "admin" | "retry". The run and the moment's waFired entry are written together.
 */
export async function waStart(store, env, { group, now = Date.now(), by = "schedule", force = false, names, noCap = false, fire = true, prefix = "m", anyStatus = false } = {}) {
  const state = await readState(store), cfg = await cfgFor(store, now, state);
  if (!cfg.on && !force) return { skippedRun: "off" };
  const via = waVia(env, cfg); if (!via) return { skippedRun: "not set up: " + waMissing(env, cfg).join(", ") };
  // a bridge run waits for the bridge, but not once the admin has switched to the Cloud API (sending review 2)
  const cur = await store.getItem("waRun"); if (cur && cur.pending && cur.pending.length && now - cur.at < 6 * 3600e3 && !(cur.via === "bridge" && via !== "bridge")) return { skippedRun: "a run is still sending" };
  const writes = { waRuns: (await store.getItem("waRuns")) || [] };
  if (cur && !cur.done) { // an older run that never finished (the bridge was off): close it with a record of who didn't get it
    (cur.pending || []).forEach((it) => cur.skipped.push({ name: it.name, why: cur.via === "bridge" ? "not sent: the bridge was off" : "not sent: Roster stopped" })); cur.pending = []; await finishWrites(store, cur, now, writes); }
  const due = waDueGroup(state, (await store.getItem("contacts")) || {}, cfg, group, (await store.getItem("waLog")) || {}, env.APP_URL || "", now, { env, names, noCap, anyStatus });
  const ruleBy = new Map(cfg.rules.concat(cfg.tombs).map((r) => [r.id, r]));
  const run = { id: prefix + ":" + group.key + ":" + now, kind: "rule", moment: group.key, rules: group.rules, ruleNames: group.rules.map((id) => (ruleBy.get(id) && ruleBy.get(id).svcs && ruleBy.get(id).when ? waRuleName(ruleBy.get(id), state) : "Deleted reminder")),
    svcLabels: [...new Set(group.pairs.map((p) => svcName(state, p.svc)))], today: istDate(now), at: now, by, via, pending: due.items, sent: 0, failed: 0, unknown: 0, skipped: due.skipped };
  // an admin's send before the time is "early": the scheduled send still runs as usual, so a failed early send is tried
  // again then (sending review 4). Only a send at or after the time makes later ticks catch-ups.
  if (fire) { const fired = pruneFired((await store.getItem("waFired")) || {}, now), f = fired[group.key], early = by === "admin" && now < group.at;
    if (!f || f.missed || (f.early && !early)) fired[group.key] = early ? { run: run.id, at: now, early: true } : { run: run.id, at: now }; writes.waFired = fired; }
  if (!run.pending.length) await finishWrites(store, run, now, writes); /* nobody to send to: it still shows in Past sends */
  writes.waRun = run;
  await putItems(store, writes);
  await pruneOld(store, now);
  return run;
}
/* Meta said "not accepted, try later": tried again a minute later. No answer at all (network) is NOT tried again: Meta may
   have accepted it, so it is marked "unknown" ("Not sure") rather than risk sending twice (critique 22). */
const AGAIN = (r) => r.http === 429 || (r.http >= 500 && r.http < 600) || [131000, 131016, 130429, 80007].includes(r.code);
const TRIES = 3, BUSY_MS = 5 * 60_000;
const STOPPED = "Roster stopped while sending";
/**
 * Sends the next batch of the run in progress (Cloud API runs only). Returns { more } so the caller can come back for the rest.
 * Each person's log entry is read again just before sending, so nobody is sent twice; delivery receipts arriving meanwhile
 * are kept. While a batch is sending, another call waits its turn (busyUntil, renewed before each send).
 * Crash guard: the message record is written as pending before the send. Found pending later, the Durable Object stopped
 * mid-send: the person is marked "unknown" and never sent again automatically.
 */
export async function waContinue(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  const run = await store.getItem("waRun"); if (!run || !run.pending || !run.pending.length) return { more: false };
  if (run.via !== "cloud") return { more: false }; // the bridge collects its own runs: never sent through the Cloud API (critique 18)
  if (run.busyUntil && run.busyUntil > now) return { more: true };
  const t0 = Date.now(), at = () => now + (Date.now() - t0);
  const cfg = waCfgOf(await store.getItem("waCfg")), rules = new Map(cfg.rules.map((r) => [r.id, r])), day = run.moment ? run.moment.slice(0, 10) : run.today;
  const batch = run.pending.slice(0, BATCH), again = [];
  for (const it of batch) {
    const t = at(); run.busyUntil = t + BUSY_MS; await store.putItem("waRun", run);
    const log = (await store.getItem("waLog")) || {}, had = log[it.key];
    if (had && had.status !== "failed") continue; // sent by an earlier try: never twice
    const covers = it.covers || [];
    // sent by another run of this moment, or an earlier rule (critique 2: an old run's items have no covers, so only the key counts)
    if (covers.length) { const set = sentIndex(log).get(it.name); if (covers.every(([ruleId, date, svc]) => isCovered(set, { ruleId, date, svc }, rules.get(ruleId), cfg.tombs, cfg.legacy))) { run.skipped.push({ name: it.name, why: "sent already" }); continue; } }
    const mk = "waMsg:" + it.key, prev = await store.getItem(mk), attempts = (prev && prev.attempts) || [];
    if (prev && prev.pending) {
      const entry = { day, name: it.name, to: it.to, run: run.id, at: t, status: "unknown", id: "", code: "unknown", error: STOPPED, tries: (it.tries || 0) + 1, covers: prev.covers || covers };
      await saveSend(store, it.key, entry, mk, { ...prev, pending: false, ok: false, code: "unknown", error: STOPPED, attempts: attempts.concat({ at: t, ok: false, code: "unknown", error: STOPPED, id: "", tpl: prev.tpl, params: prev.params, run: run.id }) });
      run.unknown = (run.unknown || 0) + 1; continue;
    }
    let params = it.params, sendCovers = covers;
    if (it.parts) {
      const sh = shape(it, t, env); if (!sh.live.length) { run.skipped.push({ name: it.name, why: "too late" }); continue; }
      params = sh.params; sendCovers = covers.filter((c) => sh.live.some((p) => p.date === c[1] && p.svc === c[2]));
    } else if (it.cutoff && t > it.cutoff) { run.skipped.push({ name: it.name, why: "too late" }); continue; }
    const body = waBody(it.to, params, env), sent = body.template.components[0].parameters.map((p) => p.text);
    const rec = { via: "cloud", run: (prev && prev.run) || run.id, name: it.name, tpl: body.template.name, lang: body.template.language.code, params: sent, text: renderTpl(sent),
      button: { label: "See More Details", url: SHORT_URL }, to: it.to, at: t, pending: true, ok: false, id: "", t: {}, code: "", error: "", covers: sendCovers, attempts };
    await store.putItem(mk, rec);
    const r = await waSend(env, body, fetchFn), tries = (it.tries || 0) + 1, t2 = at();
    const done = { ...rec, pending: false, ok: !!r.ok, id: r.id || "", code: r.code || "", error: r.error || "",
      attempts: attempts.concat({ at: t2, ok: !!r.ok, code: r.code || "", error: r.error || "", id: r.id || "", tpl: rec.tpl, params: sent, run: run.id }) };
    if (!r.ok && AGAIN(r) && tries < TRIES) { await store.putItem(mk, done); again.push({ ...it, tries }); continue; }
    const status = r.ok ? "sent" : r.code === "network" ? "unknown" : "failed";
    done.t = status === "sent" ? { sent: t2 } : status === "failed" ? { failed: t2 } : {};
    await saveSend(store, it.key, { day, name: it.name, to: it.to, run: run.id, at: t2, status, id: r.id || "", code: r.code || "", error: r.error || "", tries, covers: sendCovers }, mk, done);
    run[status] = (run[status] || 0) + 1;
  }
  run.pending = run.pending.slice(batch.length).concat(again); delete run.busyUntil;
  if (!run.pending.length) await putItems(store, await finishWrites(store, run, at())); else await store.putItem("waRun", run);
  // finished: the Durable Object comes back a minute later to start the next moment that is due (deploy review 3)
  return run.pending.length ? { more: true } : { more: false, finished: true };
}

/* ---------- the heartbeat ---------- */

/**
 * The 15-minute heartbeat (RosterStore.waTick). pump(fresh) sends a Cloud API batch (the Durable Object sets its alarm
 * first when fresh). Steps: keep the run in progress going; mark moments the clock missed; then go through the moments
 * due in the last 2 hours, oldest first, and start the first that has someone to send to (critique 1). A moment that
 * already went out gets a "catch-up" run only for people not yet sent it (added or published late).
 */
export async function waTickRun(store, env, now = Date.now(), { pump, fetchFn } = {}) {
  pump = pump || (() => waContinue(store, env, { now, fetchFn }));
  const state = await readState(store), cfg = await cfgFor(store, now, state);
  await store.putItem("waTickAt", now);
  const run = await store.getItem("waRun");
  if (run && run.pending && run.pending.length) {
    if (run.via === "bridge") {
      // the bridge collects its runs: never pumped here. Closed once every reminder in it is past its arrive time, after
      // 6 hours, or once the admin has switched to the Cloud API: a waiting bridge run must not hold up every other
      // reminder until its last arrive time (sending review 2). Then the moments due now start below.
      const stale = now - run.at >= 6 * 3600e3 || waVia(env, cfg) !== "bridge";
      if (!stale && !run.pending.every((it) => it.cutoff && now > it.cutoff && !(it.lease > now))) return { waiting: "bridge" };
      run.pending.forEach((it) => run.skipped.push({ name: it.name, why: it.cutoff && now > it.cutoff ? "too late: the bridge was off" : "not sent: the bridge was off" })); run.pending = [];
      await putItems(store, await finishWrites(store, run, now));
    } else if (now - run.at < 6 * 3600e3) { await pump(false); return { pumped: run.id }; } /* older: waStart closes it */
  }
  // set up again after a time with no way to send: like switching on, nothing from before goes out (critique 8)
  const via = waVia(env, cfg), was = await store.getItem("waViaOk");
  if (!!via !== was) { if (via && was === false) { cfg.onSince = tickSince(now); await store.putItem("waCfg", cfg); } await store.putItem("waViaOk", !!via); }
  if (!cfg.on || !via) return { off: true }; /* nothing goes out and nothing is "missed" while reminders are off */
  const contacts = (await store.getItem("contacts")) || {}, log = (await store.getItem("waLog")) || {}, fired = (await store.getItem("waFired")) || {}, appUrl = env.APP_URL || "";
  const missed = waMoments(state, cfg, now - DAY, now - LATE_MS - 1).filter((g) => !fired[g.key]);
  if (missed.length) {
    let runs = (await store.getItem("waRuns")) || [];
    const ruleBy = new Map(cfg.rules.map((r) => [r.id, r]));
    for (const g of missed) {
      fired[g.key] = { missed: true, at: now };
      if (!waDueGroup(state, contacts, cfg, g, log, appUrl, g.at, { env }).items.length) continue; /* nobody was due: no row */
      runs = addRow(runs, { id: "x:" + g.key, kind: "rule", moment: g.key, ruleNames: g.rules.map((id) => waRuleName(ruleBy.get(id), state)), svcLabels: [...new Set(g.pairs.map((p) => svcName(state, p.svc)))],
        today: g.key.slice(0, 10), at: g.at, done: now, by: "missed", via, sent: 0, failed: 0, unknown: 0, skipped: [] });
    }
    await putItems(store, { waFired: pruneFired(fired, now), waRuns: runs });
  }
  const started = [];
  for (const g of waMoments(state, cfg, now - LATE_MS, now + 2 * 60e3)) {
    const f = fired[g.key]; if (f && f.missed) continue;
    // catch-up: only people with something not yet sent (items only: skipped people never make an empty row, critique 14).
    // After an admin's early send the scheduled run is a normal one: someone whose early send failed is tried again.
    const late = !!f && !f.early;
    if (f && !waDueGroup(state, contacts, cfg, g, (await store.getItem("waLog")) || {}, appUrl, now, { env, anyStatus: late }).items.length) continue;
    const r = await waStart(store, env, { group: g, now, by: late ? "catchup" : "schedule", anyStatus: late });
    if (r.skippedRun) return { started, skippedRun: r.skippedRun };
    started.push(r.id);
    if (r.pending.length) { if (r.via === "cloud") await pump(true); return { started }; } /* one run at a time */
  }
  return { started };
}

/** What a send-now or send-again returns: as before ({ ok, total, sent, failed, left, skipped, via }). */
async function kick(store, run, pump) {
  if (run.via === "bridge") return { ok: true, via: "bridge", total: run.pending.length, sent: 0, failed: 0, left: run.pending.length, skipped: run.skipped.length }; // the bridge collects them
  if (run.pending.length) await pump(true);
  const cur = (await store.getItem("waRun")) || run;
  return { ok: true, via: "cloud", total: run.pending.length, sent: cur.sent || 0, failed: cur.failed || 0, unknown: cur.unknown || 0, left: (cur.pending || []).length, skipped: run.skipped.length };
}
/**
 * Send now: { moment } (a coming moment, or this week's that has passed while its services are still ahead), or the old
 * { kind } (the next moment of that rule). Anyone already sent it is skipped. { ok: false, error } when it isn't coming up.
 */
export async function waRunMoment(store, env, b, { now = Date.now(), fetchFn, pump } = {}) {
  pump = pump || (() => waContinue(store, env, { now, fetchFn }));
  const state = await readState(store), cfg = await cfgFor(store, now, state), all = waMoments(state, cfg, now - 7 * DAY, now + (AHEAD_DAYS + 1) * DAY, { force: true });
  const g = b && typeof b.moment === "string" ? all.find((x) => x.key === b.moment) : b && typeof b.kind === "string" ? all.find((x) => x.at >= now && x.rules.includes(b.kind)) : null;
  if (!g) return { ok: false, notFound: true, error: "That reminder isn't coming up." };
  const run = await waStart(store, env, { group: g, now, by: "admin", force: true });
  if (run.skippedRun) return { ok: false, why: run.skippedRun, error: run.skippedRun };
  return kick(store, run, pump);
}
/** The people of a past send whose message failed and whose arrive time is still ahead: [{ name, covers }]. */
function retryable(row, log, state, now) {
  if (!row || !row.moment || row.kind === "test") return [];
  const times = (state && state.cfg && state.cfg.services) || {};
  return Object.keys(log).filter((k) => { const e = log[k]; return e && !e.alias && e.run === row.id && e.status === "failed" && (e.covers || []).some(([, d, s]) => now < cutoffOf(d, (times[s] || {}).call)); })
    .map((k) => ({ name: log[k].name, covers: log[k].covers }));
}
/** Send again to a past send's failed people (critique 5). Each gets a new attempt in their message record; the failure stays. */
export async function waRetry(store, env, runId, { now = Date.now(), fetchFn, pump } = {}) {
  pump = pump || (() => waContinue(store, env, { now, fetchFn }));
  const row = ((await store.getItem("waRuns")) || []).find((r) => r && r.id === runId);
  if (!row || !row.moment || row.kind === "test") return { ok: false, error: "That send can't be sent again." };
  const state = await readState(store), who = retryable(row, (await store.getItem("waLog")) || {}, state, now);
  if (!who.length) return { ok: false, error: "Nobody to send again to." };
  const pairs = [];
  for (const { covers } of who) for (const [ruleId, date, svc] of covers || []) for (const s of (state.services || []).filter((x) => x && x.date === date && x.svc === svc && x.published !== false))
    if (!pairs.some((p) => p.ruleId === ruleId && p.sid === s.id)) pairs.push({ ruleId, date, svc, sid: s.id });
  const group = { key: row.moment, at: momentMs(row.moment), pairs, rules: [...new Set(pairs.map((p) => p.ruleId))] };
  const run = await waStart(store, env, { group, now, by: "retry", force: true, names: who.map((w) => w.name), noCap: true, fire: false, prefix: "r" });
  if (run.skippedRun) return { ok: false, why: run.skippedRun, error: run.skippedRun };
  return kick(store, run, pump);
}

/* ---------- the Baileys bridge: it collects reminders, sends them, and says how each went ---------- */
const LEASE_MS = 10 * 60_000; // a reminder handed out and not reported within 10 minutes is handed out again
/** Up to max reminders for the bridge to send now: tests first, then the run in progress. Each is handed out to one caller at a time. */
export async function waClaim(store, { max = 3, now = Date.now() } = {}) {
  const out = [], tests = (await store.getItem("waTests")) || [];
  for (const x of tests) { if (out.length >= max) break; if (x.lease > now) continue; x.lease = now + LEASE_MS; out.push({ key: x.key, to: x.to, text: x.text }); }
  if (tests.length) await store.putItem("waTests", tests);
  const run = await store.getItem("waRun");
  if (run && run.via === "bridge" && run.pending && run.pending.length) {
    const log = (await store.getItem("waLog")) || {}, keep = [], writes = {};
    for (const it of run.pending) {
      if (log[it.key] && log[it.key].status !== "failed") continue; // reported already
      // past its arrive time, nobody is told late: dropped, unless the bridge is sending it right now
      if (it.cutoff && now > it.cutoff && !(it.lease > now)) { run.skipped.push({ name: it.name, why: "too late: the bridge was off" }); continue; }
      keep.push(it);
      if (out.length < max && !(it.lease > now) && !(it.cutoff && now > it.cutoff)) {
        it.lease = now + LEASE_MS; (run.out = run.out || {})[it.key] = { name: it.name, to: it.to, covers: it.covers || [] };
        const text = waText(it, now), prev = await store.getItem("waMsg:" + it.key);
        // the exact text handed out (a re-claim after the lease keeps the newer one)
        writes["waMsg:" + it.key] = { via: "bridge", run: (prev && prev.run) || run.id, name: it.name, tpl: "", lang: "", params: [], text, button: null, to: it.to, at: now, pending: false, ok: false, id: "", t: {}, code: "", error: "", covers: it.covers || [], attempts: (prev && prev.attempts) || [] };
        out.push({ key: it.key, to: it.to, text });
      }
    }
    run.pending = keep; if (!run.pending.length && !run.done) await finishWrites(store, run, now, writes);
    writes.waRun = run; await putItems(store, writes);
  }
  return out;
}
/** The bridge's report on the message record: a new attempt, and the sent or failed time. */
async function bridgeMsg(store, key, runId, ok, id, err, now) {
  const m = await store.getItem("waMsg:" + key); if (!m) return null;
  return { ...m, ok, id, code: ok ? "" : "bridge", error: err, t: { ...(m.t || {}), [ok ? "sent" : "failed"]: now }, attempts: (m.attempts || []).concat({ at: now, ok, code: ok ? "" : "bridge", error: err, id, tpl: "", params: [], run: runId }) };
}
/** The bridge reports one reminder: sent (with WhatsApp's message id) or failed (with why). */
export async function waDone(store, { key, ok, id = "", error = "" }, now = Date.now()) {
  key = String(key || ""); id = String(id || ""); const err = String(error || "").slice(0, 200), status = ok ? "sent" : "failed";
  const tests = (await store.getItem("waTests")) || [], ti = tests.findIndex((x) => x.key === key);
  if (ti >= 0) {
    const x = tests[ti]; tests.splice(ti, 1);
    const runs = ((await store.getItem("waRuns")) || []).map((r) => (r && r.id === key ? { ...r, done: now, sent: ok ? 1 : 0, failed: ok ? 0 : 1 } : r));
    const m = await bridgeMsg(store, key, key, ok, id, err, now);
    await putItems(store, { waTests: tests, waRuns: runs, ...(m ? { ["waMsg:" + key]: m } : {}) });
    await saveSend(store, key, { day: istDate(now), name: "Test", to: x.to, run: key, at: now, status, id, code: ok ? "" : "bridge", error: err, tries: 1, covers: [] });
    return { ok: true };
  }
  const run = await store.getItem("waRun"); const i = run && run.pending ? run.pending.findIndex((it) => it.key === key) : -1;
  const day = run && run.moment ? run.moment.slice(0, 10) : run && run.today;
  if (i < 0) { // handed out, then dropped or the run closed: still record what really happened
    const h = run && run.out && run.out[key]; if (!h) return { ok: true, stale: true };
    const m = await bridgeMsg(store, key, run.id, ok, id, err, now);
    await saveSend(store, key, { day, name: h.name, to: h.to, run: run.id, at: now, status, id, code: ok ? "" : "bridge", error: err, tries: 1, covers: h.covers || [] }, m ? "waMsg:" + key : "", m);
    delete run.out[key]; await store.putItem("waRun", run); return { ok: true, late: true };
  }
  const it = run.pending[i]; if (run.out) delete run.out[key];
  const m = await bridgeMsg(store, key, run.id, ok, id, err, now);
  await saveSend(store, key, { day, name: it.name, to: it.to, run: run.id, at: now, status, id, code: ok ? "" : "bridge", error: err, tries: 1, covers: it.covers || [] }, m ? "waMsg:" + key : "", m);
  if (ok) run.sent++; else run.failed++;
  run.pending.splice(i, 1);
  if (!run.pending.length) await putItems(store, await finishWrites(store, run, now)); else await store.putItem("waRun", run);
  return { ok: true };
}
/** The bridge says it is running, and whether WhatsApp is connected. */
export async function waSeen(store, b, now = Date.now()) {
  const s = { at: now, connected: !!(b && b.connected), me: String((b && b.me) || "").replace(/[^0-9:@.a-z]/gi, "").slice(0, 40), note: String((b && b.note) || "").slice(0, 120) };
  await store.putItem("waBridge", s); return s;
}
/** A test message for the bridge to send next. */
export async function waQueueTest(store, to, text, now = Date.now()) { const all = (await store.getItem("waTests")) || [], waiting = all.filter((x) => !(x.lease > now)), sending = all.filter((x) => x.lease > now), tests = sending.concat(waiting.slice(-Math.max(0, 9 - sending.length))); tests.push({ key: "test:" + now, to, text, lease: 0 }); await store.putItem("waTests", tests); }
export function bridgeAuth(request, env) { const h = request.headers.get("authorization") || "", want = "Bearer " + ((env && env.WA_BRIDGE_TOKEN) || ""); return !!(env && env.WA_BRIDGE_TOKEN) && same(h, want); }

/* ---------- test send ---------- */

const SAMPLE = ["Sunday Morning: Usher, Ushers | Please arrive 9:30 AM, starts 10:00 AM", "Sunday Evening: Altar Worker (Man), Altar Workers | Please arrive 5:30 PM, starts 6:00 PM"];
/**
 * POST /api/wa/test: the first message of the next reminder, with "Test" in place of the person's name (critique 23), or a
 * sample when nothing is coming up. It is kept like any send (message record, log entry, a "test" row in Past sends).
 * Returns { status, body } for the route: as before.
 */
export async function waTestSend(store, env, to, { now = Date.now(), fetchFn = fetch, appUrl = "" } = {}) {
  const state = await readState(store), cfg = await cfgFor(store, now, state), via = waVia(env, cfg);
  const g = waMoments(state, cfg, now, now + AHEAD_DAYS * DAY)[0];
  const it = g && waDueGroup(state, (await store.getItem("contacts")) || {}, cfg, g, {}, appUrl, Math.max(now, g.at), { env }).items[0];
  const lines = it ? it.serves : SAMPLE, params = ["Test", it ? it.params[1] : "tomorrow (Sunday)", ...fit(lines)], key = "test:" + now;
  const row = { id: key, kind: "test", moment: null, ruleNames: ["Test"], svcLabels: [], today: istDate(now), at: now, done: null, by: "test", via: via === "bridge" ? "bridge" : "cloud", sent: 0, failed: 0, unknown: 0, skipped: [] };
  if (via === "bridge") {
    const text = waText({ params, serves: lines, link: appLink(appUrl) });
    await waQueueTest(store, to, text, now);
    await putItems(store, { ["waMsg:" + key]: { via: "bridge", run: key, name: "Test", tpl: "", lang: "", params: [], text, button: null, to, at: now, pending: false, ok: false, id: "", t: {}, code: "", error: "", covers: [], attempts: [] }, waRuns: addRow(await store.getItem("waRuns"), row) });
    return { status: 200, body: { ok: true, queued: true } };
  }
  const missing = waEnvReady(env); if (missing.length) return { status: 503, body: { ok: false, error: "Not set up: " + missing.join(", ") } };
  const body = waBody(to, params, env), sent = body.template.components[0].parameters.map((p) => p.text);
  const rec = { via: "cloud", run: key, name: "Test", tpl: body.template.name, lang: body.template.language.code, params: sent, text: renderTpl(sent), button: { label: "See More Details", url: SHORT_URL }, to, at: now, pending: true, ok: false, id: "", t: {}, code: "", error: "", covers: [], attempts: [] };
  await store.putItem("waMsg:" + key, rec);
  const r = await waSend(env, body, fetchFn), status = r.ok ? "sent" : r.code === "network" ? "unknown" : "failed";
  const done = { ...rec, pending: false, ok: !!r.ok, id: r.id || "", code: r.code || "", error: r.error || "", t: status === "sent" ? { sent: now } : status === "failed" ? { failed: now } : {},
    attempts: [{ at: now, ok: !!r.ok, code: r.code || "", error: r.error || "", id: r.id || "", tpl: rec.tpl, params: sent, run: key }] };
  await saveSend(store, key, { day: istDate(now), name: "Test", to, run: key, at: now, status, id: r.id || "", code: r.code || "", error: r.error || "", tries: 1, covers: [] }, "waMsg:" + key, done);
  await store.putItem("waRuns", addRow(await store.getItem("waRuns"), { ...row, done: now, [status]: 1 }));
  return { status: r.ok ? 200 : 502, body: r };
}

/* ---------- webhook: delivery receipts ---------- */

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }

/** Delivery receipts: sent, delivered, read or failed with Meta's reason, on each person's log entry, and the time of
    each on the message record. The status never goes back (a late "sent" after "delivered"), and failed wins. */
export async function waHookApply(store, statuses) {
  const log = (await store.getItem("waLog")) || {}, rank = { sent: 1, delivered: 2, read: 3 }, msgs = new Map(); let changed = false;
  for (const s of statuses) {
    const k = Object.keys(log).find((x) => log[x] && !log[x].alias && log[x].id && log[x].id === s.id); if (!k) continue;
    const e = log[k], er = (s.errors || [])[0] || {};
    if (s.status === "failed") { e.status = "failed"; e.code = er.code || ""; e.error = String((er.error_data && er.error_data.details) || er.message || er.title || "").slice(0, 200); changed = true; }
    else if (rank[s.status] && e.status !== "failed" && rank[s.status] > (rank[e.status] || 0)) { e.status = s.status; changed = true; }
    if (!rank[s.status] && s.status !== "failed") continue;
    const m = msgs.get(k) || (await store.getItem("waMsg:" + k)); if (!m) continue;
    m.t = { ...(m.t || {}) }; if (!m.t[s.status]) m.t[s.status] = Number(s.timestamp) * 1000 || Date.now();
    if (s.status === "failed") { m.ok = false; m.code = e.code; m.error = e.error; }
    msgs.set(k, m);
  }
  const w = changed ? { waLog: log } : {}; for (const [k, m] of msgs) w["waMsg:" + k] = m;
  if (Object.keys(w).length) await putItems(store, w);
}
/** Saves the switch, the way they go out and the limit, in one step (two quick changes in a row can't undo each other).
    Switching on sets onSince: nothing that fell due while off goes out late (critique 8). Rules are saved by waRulePut. */
export async function waCfgPatch(store, partial, now = Date.now()) {
  const cfg = await waLoadCfg(store, { now }), p = partial && typeof partial === "object" ? partial : {}, next = { ...cfg };
  if (typeof p.on === "boolean") { if (p.on && !cfg.on) next.onSince = now; next.on = p.on; }
  if ("via" in p) next.via = p.via;
  if ("cap" in p) next.cap = p.cap;
  if (p.gap && typeof p.gap === "object") next.gap = gapCfgOf({ ...gapCfgOf(cfg.gap), ...p.gap });
  const c = waCfgOf(next); await store.putItem("waCfg", c); return c;
}
/** The old code reads waCfg.wed / waCfg.sat: kept equal to the services of rules wed/sat (and wed0, sat0 ...) that are on. */
function mirror(cfg, state) {
  const keys = Object.keys((state && state.cfg && state.cfg.services) || {});
  for (const kind of ["wed", "sat"]) {
    const list = new Set(); for (const r of cfg.rules) if (r.on && FAMILY.test(r.id) && r.id.startsWith(kind)) (r.svcs.includes("*") ? keys : r.svcs).forEach((k) => list.add(k));
    cfg[kind] = [...list].slice(0, 10);
  }
}
/**
 * POST /api/wa/rule: { rule } adds (no id) or changes one; { id, remove: true } deletes one. One step inside the store.
 * since is set when the services, teams or time change (moments before it never go out); onSince when it is switched on.
 * Returns { ok, cfg, rule } or { ok: false, status: 400, error }.
 */
export async function waRulePut(store, b, { now = Date.now() } = {}) {
  const state = await readState(store), cfg = await waLoadCfg(store, { now, state }), bad = (error) => ({ ok: false, status: 400, error });
  cfg.tombs = cfg.tombs.filter((t) => t.deleted > now - TOMB_DAYS * DAY);
  b = b && typeof b === "object" ? b : {};
  if (b.remove === true) {
    const r = cfg.rules.find((x) => x.id === b.id);
    if (r) { cfg.rules = cfg.rules.filter((x) => x !== r); cfg.tombs.push({ id: r.id, svcs: r.svcs, deleted: now }); mirror(cfg, state); await store.putItem("waCfg", cfg); }
    return { ok: true, cfg: pub(cfg) };
  }
  const x = b.rule; if (!x || typeof x !== "object") return bad("Bad rule");
  if (!(Array.isArray(x.svcs) && (x.svcs.includes("*") || strs(x.svcs, 10).length))) return bad("Pick at least one service.");
  if (!x.when || (x.when.type !== "arrive" && !atOk(x.when.at))) return bad("Pick a time between 6:00 AM and 10:00 PM.");
  const old = cfg.rules.find((r) => r.id === x.id);
  if (!old && cfg.rules.length >= MAX_RULES) return bad("You can have up to 10 reminders.");
  let id = old && old.id; if (!id) { id = "r" + now.toString(36); while (cfg.rules.concat(cfg.tombs).some((r) => r.id === id)) id = "r" + (+now + Math.floor(Math.random() * 1e6)).toString(36); }
  const r = ruleOf({ ...x, id });
  const timing = !old || JSON.stringify([old.svcs, old.teams, old.when]) !== JSON.stringify([r.svcs, r.teams, r.when]);
  r.since = timing ? now : old.since; r.onSince = !old || (r.on && !old.on) ? now : old.onSince;
  cfg.rules = old ? cfg.rules.map((q) => (q === old ? r : q)) : cfg.rules.concat(r);
  mirror(cfg, state); await store.putItem("waCfg", cfg);
  return { ok: true, cfg: pub(cfg), rule: r };
}

/* ---------- the admin screen ---------- */

/** This week's moment of the rule that has passed while its service is still ahead: the newest such, or null. */
function passedMoment(rule, state, now) {
  const times = (state && state.cfg && state.cfg.services) || {}, from = addDays(istDate(now), -1), to = addDays(istDate(now), 8); let best = null;
  for (const s of (state && state.services) || []) {
    if (!s || s.published === false || s.date < from || s.date > to || !(rule.svcs.includes("*") || rule.svcs.includes(s.svc))) continue;
    const m = ruleMoment(rule, s.date, times[s.svc] || {}); if (m !== null && m < now && now < cutoffOf(s.date, (times[s.svc] || {}).call) && (!best || m > best)) best = m;
  }
  return best;
}
const WA_NIGHT = "Before 7 AM or after 9:30 PM. People may be asleep.";
/** The editor's warnings for one rule. g is its next moment (or null); since is when it would start counting. */
function waWarnings(rule, state, cfg, g, now, since, fired = {}) {
  const out = [], times = (state && state.cfg && state.cfg.services) || {}, svcs = rule.svcs.includes("*") ? Object.keys(times) : rule.svcs, w = rule.when;
  if (w.type === "day" && w.before === 0) {
    const [h, m] = w.at.split(":").map(Number);
    for (const k of svcs) { const t = hmOf((times[k] || {}).call); if (t && h * 60 + m >= t[0] * 60 + t[1]) out.push(svcName(state, k) + ": " + clock(w.at) + " is after its arrive time (" + times[k].call + "), so nobody gets it."); }
  }
  if (w.type === "arrive") for (const k of svcs) if (!hmOf((times[k] || {}).call) && !hmOf((times[k] || {}).time)) out.push(svcName(state, k) + " has no arrive time, so it can't use Hours before arrive.");
  const others = g ? g.rules.filter((id) => id !== rule.id) : [], ruleBy = new Map(cfg.rules.map((r) => [r.id, r]));
  if (others.length) out.push("Goes out with " + others.map((id) => waRuleName(ruleBy.get(id), state)).join(", ") + " at the same time: one message each.");
  for (const o of cfg.rules) {
    if (o.id === rule.id || !o.on || others.includes(o.id)) continue;
    const both = svcs.filter((k) => o.svcs.includes("*") || o.svcs.includes(k)); if (!both.length) continue;
    out.push(both.map((k) => svcName(state, k)).join(", ") + " also " + (both.length === 1 ? "has " : "have ") + waRuleName(o, state) + ": some people get 2 reminders.");
  }
  const mins = w.type === "day" ? +w.at.slice(0, 2) * 60 + +w.at.slice(3) : g ? +g.key.slice(11, 13) * 60 + +g.key.slice(14) : -1;
  if (mins >= 0 && (mins < 420 || mins > 1290)) out.push(WA_NIGHT);
  const p = passedMoment(rule, state, now); // critique 21: a new time already past this week skips this week; say so
  if (p !== null && p < since && !(fired[momentKey(p)] && fired[momentKey(p)].run)) out.push("This week's time has passed." + (g ? " First send: " + shortDay(g.key.slice(0, 10)) + "." : ""));
  return out;
}
/** POST /api/wa/preview: { rule } (unsaved, merged with the saved ones) or { moment }. Read only. */
export async function waPreview(store, env, b, { now = Date.now(), appUrl = "" } = {}) {
  const state = await readState(store), cfg = await cfgFor(store, now, state), contacts = (await store.getItem("contacts")) || {}, log = (await store.getItem("waLog")) || {};
  let rule = null, g = null, rules = cfg.rules, since = now;
  if (b && b.rule && typeof b.rule === "object") {
    const old = cfg.rules.find((r) => r.id === b.rule.id);
    rule = ruleOf({ ...b.rule, id: old ? old.id : "new", on: true }); rules = cfg.rules.filter((r) => r.id !== rule.id).concat(rule);
    if (old && JSON.stringify([old.svcs, old.teams, old.when]) === JSON.stringify([rule.svcs, rule.teams, rule.when])) since = old.since;
    rule.since = since; rule.onSince = 0; /* as it would be saved: a deleted rule's sends count for it (isCovered) */
    if (rule.svcs.length) g = waMoments(state, cfg, now, now + AHEAD_DAYS * DAY, { rules }).find((x) => x.rules.includes(rule.id)) || null;
  } else if (b && typeof b.moment === "string") g = waMoments(state, cfg, now - 7 * DAY, now + (AHEAD_DAYS + 1) * DAY, { force: true }).find((x) => x.key === b.moment) || null;
  else return { error: "Send { rule } or { moment }." };
  const cfgP = { ...cfg, rules }, warnings = rule ? waWarnings(rule, state, cfgP, g, now, since, (await store.getItem("waFired")) || {}) : [];
  if (!g) return { next: null, items: [], skipped: [], warnings, mergedWith: [] };
  const d = waDueGroup(state, contacts, cfgP, g, log, appUrl, Math.max(now, g.at), { env, rules });
  const ruleBy = new Map(rules.map((r) => [r.id, r]));
  return { next: { moment: g.key, at: g.at }, items: d.items.map((i) => ({ key: i.key, name: i.name, serves: i.serves, tpl: i.tpl, params: i.params, text: renderTpl(i.params) })),
    skipped: d.skipped, warnings, mergedWith: g.rules.filter((id) => !rule || id !== rule.id).map((id) => waRuleName(ruleBy.get(id), state)) };
}
/** The run in progress as the admin should see it: only what can still go out ("Sending now" stayed up for days). */
function liveRun(run, now) { if (!run || run.done) return run; const pending = (run.pending || []).filter((it) => !(it.cutoff && now > it.cutoff) || it.lease > now); return { ...run, pending, out: undefined }; }
/** A message's status from its record alone (its log entry is kept for 21 days, the record for 60). A bridge message
    handed out (or a bridge test queued) and not reported yet is "waiting", not failed. */
function statusOf(m) { const t = m.t || {}; return m.pending || m.code === "unknown" || m.code === "network" ? "unknown" : t.failed ? "failed"
  : m.via === "bridge" && !m.ok && !(m.attempts || []).length ? "waiting" : !m.ok ? "failed" : t.read ? "read" : t.delivered ? "delivered" : "sent"; }
/** GET /api/wa/past?id=: one past send, person by person. A person sent again later shows this send's own attempt. */
async function pastView(store, id, now) {
  const runs = (await store.getItem("waRuns")) || [], cur = await store.getItem("waRun");
  const run = runs.find((r) => r && r.id === id) || (cur && cur.id === id ? rowOf(cur) : null); if (!run) return null;
  const state = await readState(store), log = (await store.getItem("waLog")) || {}, legacy = !run.moment && run.kind !== "test";
  const names = (covers) => [...new Set((covers || []).map((c) => svcName(state, c[2])))];
  const view = (key, e, m) => {
    const att = m ? (m.attempts || []).filter((a) => a.run === id) : [], last = m && m.attempts && m.attempts[m.attempts.length - 1];
    const own = att.length && last && last.run !== id ? att[att.length - 1] : null; /* sent again by a later send */
    const status = own ? (own.ok ? "sent" : own.code === "unknown" || own.code === "network" ? "unknown" : "failed") : e ? e.status : statusOf(m);
    return { key, name: (e && e.name) || (m && m.name) || "", to: (e && e.to) || (m && m.to) || "", status, t: own ? (own.ok ? { sent: own.at } : { failed: own.at }) : (m && m.t) || {},
      code: own ? own.code : (e ? e.code : m && m.code) || "", error: own ? own.error : (e ? e.error : m && m.error) || "", serves: names((e && e.covers) || (m && m.covers)), tpl: (m && m.tpl) || "" };
  };
  let messages = [];
  if (legacy) messages = Object.keys(log).filter((k) => log[k] && !log[k].alias && log[k].run === id).map((k) => view(k, log[k], null));
  else if (run.kind === "test") { const m = await store.getItem("waMsg:" + id); if (m || log[id]) messages = [view(id, log[id], m)]; }
  else {
    const keys = await listKeys(store, "waMsg:" + run.moment + ":"), msgs = await getItems(store, keys), seen = new Set();
    for (const mk of keys) { const m = msgs[mk], k = mk.slice(6); if (m && (m.run === id || (m.attempts || []).some((a) => a.run === id))) { seen.add(k); messages.push(view(k, log[k], m)); } }
    for (const k of Object.keys(log)) if (!seen.has(k) && log[k] && !log[k].alias && log[k].run === id) messages.push(view(k, log[k], null));
  }
  messages.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { run, messages, skipped: run.skipped || [], legacy, canRetry: retryable(run, log, state, now).length };
}
const WA_COST = 0.12; // rupees per utility message in India (approximate)

/**
 * /api/wa (admins). GET: settings, rules with their next send and warnings, Coming up, services no reminder covers, the
 * run in progress and Past sends. PUT { cfg: { on, via, cap } } saves those. GET /api/wa/past?id=, GET /api/wa/msg?key=,
 * and POST /api/wa/rule, /preview, /run, /retry, /test (see docs and the brief's API contract).
 */
export async function handleWaAdmin(request, store, env, { now = Date.now(), fetchFn, extra } = {}) {
  const url = new URL(request.url), j = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const appUrl = env.APP_URL || url.origin, path = url.pathname;
  const call = (m, fb) => (typeof store[m] === "function" ? (...a) => store[m](...a) : fb);
  if (path === "/api/wa/past" || path === "/api/wa/msg") {
    if (request.method !== "GET") return j({ ok: false }, 405);
    if (path === "/api/wa/msg") { // status: the log's when there is one, else from the record, so the sheet and Past sends agree
      const key = url.searchParams.get("key") || "", entry = ((await store.getItem("waLog")) || {})[key] || null, msg = key ? (await store.getItem("waMsg:" + key)) || null : null;
      return j({ entry, msg, status: entry && !entry.alias ? entry.status : msg ? statusOf(msg) : null }); }
    const p = await pastView(store, url.searchParams.get("id") || "", now); return p ? j(p) : j({ error: "That send isn't on record." }, 404);
  }
  if (path !== "/api/wa") {
    if (request.method !== "POST") return j({ ok: false }, 405);
    let b; try { b = await request.json(); } catch { return j({ ok: false, error: "Bad JSON" }, 400); }
    b = b && typeof b === "object" ? b : {};
    if (path === "/api/wa/rule") { const r = await call("waRulePut", (x) => waRulePut(store, x, { now }))(b); return r.ok ? j(r) : j({ error: r.error }, r.status || 400); }
    if (path === "/api/wa/preview") { const r = await waPreview(store, env, b, { now, appUrl }); return j(r, r.error ? 400 : 200); }
    if (path === "/api/wa/run") { const r = await call("waRunMoment", (x) => waRunMoment(store, env, x, { now, fetchFn }))({ moment: b.moment, kind: b.kind }); return r.notFound ? j({ error: r.error }, 400) : j(r); }
    if (path === "/api/wa/retry") { const r = await call("waRetry", (x) => waRetry(store, env, x, { now, fetchFn }))(String(b.run || "")); return r.ok ? j(r) : j({ error: r.error }, 400); }
    if (path === "/api/wa/test") {
      const to = waNumber(b.to); if (!to) return j({ ok: false, error: "That number doesn't look right." }, 400);
      const r = await call("waTest", (x, u) => waTestSend(store, env, x, { now, fetchFn, appUrl: u }))(to, appUrl); return j(r.body, r.status);
    }
    return j({ ok: false }, 404);
  }
  if (request.method === "PUT") {
    let b; try { b = await request.json(); } catch { return j({ ok: false, error: "Bad JSON" }, 400); }
    const part = b && b.cfg && typeof b.cfg === "object" ? b.cfg : {};
    const cfg = await call("waCfgPatch", (x) => waCfgPatch(store, x, now))(part); return j({ ok: true, cfg: pub(cfg) });
  }
  if (request.method !== "GET") return j({ ok: false }, 405);
  const state = await readState(store), cfg = await cfgFor(store, now, state), contacts = (await store.getItem("contacts")) || {}, log = (await store.getItem("waLog")) || {};
  const fired = (await store.getItem("waFired")) || {}, groups = waMoments(state, cfg, now, now + AHEAD_DAYS * DAY), ruleBy = new Map(cfg.rules.map((r) => [r.id, r])), cache = new Map();
  const dueOf = (g) => { if (!cache.has(g.key)) cache.set(g.key, waDueGroup(state, contacts, cfg, g, log, appUrl, Math.max(now, g.at), { env })); return cache.get(g.key); };
  // sentAlready: after a send-now the moment stays in Coming up with nobody left to send to; the screen says so
  const counts = (g) => { const d = dueOf(g), sent = d.skipped.filter((s) => s.why === "sent already").length; return { people: d.items.length, notGetting: d.skipped.length - sent, sentAlready: sent }; };
  const rules = cfg.rules.map((r) => { const g = r.on ? groups.find((x) => x.rules.includes(r.id)) : null;
    return { id: r.id, label: waRuleLabel(r), svcLabel: waSvcLabel(r, state), teamLabel: waTeamLabel(r), next: g ? { moment: g.key, at: g.at, ...counts(g) } : null, warnings: waWarnings(r, state, cfg, g, now, Math.min(now, r.since || 0), fired) }; });
  const upcoming = groups.slice(0, 6).map((g) => ({ moment: g.key, at: g.at, ruleNames: g.rules.map((id) => waRuleName(ruleBy.get(id), state)), svcLabels: [...new Set(g.pairs.map((p) => svcName(state, p.svc)))], ...counts(g) }));
  const today = istDate(now), end = addDays(today, AHEAD_DAYS), seen = new Set(), uncovered = [];
  for (const s of (state.services || []).filter((x) => x && x.published !== false && x.date >= today && x.date <= end).sort((a, b) => (a.date + a.svc < b.date + b.svc ? -1 : 1))) {
    if (seen.has(s.date + SEP + s.svc) || cfg.rules.some((r) => r.on && (r.svcs.includes("*") || r.svcs.includes(s.svc)))) continue;
    seen.add(s.date + SEP + s.svc); uncovered.push({ date: s.date, svc: s.svc, label: svcName(state, s.svc) });
  }
  const messages = groups.filter((g) => g.at < now + 7 * DAY).reduce((n, g) => n + dueOf(g).items.length, 0);
  const runs = (await store.getItem("waRuns")) || [];
  return j({ cfg: pub(cfg), missing: waMissing(env, cfg), via: waVia(env, cfg), can: { cloud: !!(env.WA_TOKEN && env.WA_PHONE_ID), bridge: !!env.WA_BRIDGE_TOKEN }, bridge: await store.getItem("waBridge"), tests: ((await store.getItem("waTests")) || []).length,
    hook: !!(env.WA_APP_SECRET && env.WA_VERIFY_TOKEN), template: waTemplate([1, 2, 3], env) + " and " + waTemplate([1, 2, 3, 4], env), tick: (await store.getItem("waTickAt")) || null,
    rules, upcoming, uncovered, week: { messages, rupees: Math.round(messages * WA_COST) }, run: liveRun(await store.getItem("waRun"), now),
    /* extra: more for this screen from other files (src/worker.js: the gap alerts, src/gapalert.js) */
    ...(extra ? await extra(cfg, state, now) : {}),
    runs: runs.filter((r) => r && r.kind !== "test").slice(0, RUNS_MAX), testRuns: runs.filter((r) => r && r.kind === "test").slice(0, TEST_RUNS_MAX) });
}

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
