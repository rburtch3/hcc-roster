// Gap alerts (Dec 17, HYD-179): "WhatsApp the team leader when a role is still empty a set number of days before a
// service (for example 3 days before Sunday AM)".
// Every heartbeat (the 15-minute cron, src/worker.js waTick) looks at the published, not-cancelled services exactly
// `days` days away (India time, as the reminders count days). For each team at such a service with empty spots (no
// person, or the person said they can't serve), each leader of that team gets ONE WhatsApp for that service, listing
// the empty spots of every team they lead there, with a link to that service in Roster:
//   Roster alert: Sunday Morning, Sun 20 Dec: Media still needs Sound, Lights. Fill them: https://…/admin/sched?… Open Roster to check.
// It uses the approved "roster_alert" template (src/alerts.js), the one Roster already sends the admins' alerts and the
// reminder notice with: a message Roster starts needs an approved template, and its {{1}} takes free text.
//
// Rules:
// - Draft (unpublished) and cancelled services never trigger. Teams with no empty spots send nothing.
// - Once per service per team: "gapSent" keeps "<service id>|<team>" after the send was tried. A failed send is tried
//   again on the next heartbeats, up to 3 tries in all. A leader with no usable number (or who turned WhatsApp off in
//   Notifications) is skipped; blockouts don't matter for a leader getting this.
// - Sent between 9:00 AM and 9:30 PM India time (the reminders' own "people may be asleep" line), so a service that
//   becomes due overnight is told at 9:00 AM.
// - Only while "Send reminders" is on (waCfg.on), the Cloud API is set up (WA_TOKEN, WA_PHONE_ID) and the template
//   isn't known to be unapproved. Switched on and off, with the number of days (1 to 14, default 3), under
//   More > WhatsApp reminders: waCfg.gap = { on, days }.
// Storage: gapSent { "<sid>|<team>": { at, tries, done } } (dropped 30 days after the service), gapLog the last 30 sends
// (who got one, who was skipped and why), gapBusy a 2-minute lease so two heartbeats can't send the same thing.
import { waNumber, waSend, waReach, istDate, addDays, gapCfgOf } from "./wa.js";
import { ALERT_TPL } from "./alerts.js";
import { leadTeamsOf } from "./auth.js";

export { gapCfgOf };
export const GAP_FROM = 9 * 60, GAP_TO = 21 * 60 + 30; /* India time, minutes after midnight */
export const LIVE_URL = "https://hcc-roster.flat-glade-359b.workers.dev";
const IST = 330 * 60000, TRIES = 3, KEEP = 30, KEEP_DAYS = 30, LEASE_MS = 2 * 60e3, MAX_PARAM = 900;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayOf = (iso) => { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]; };
const flat = (t) => String(t == null ? "" : t).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();

/** Minutes after midnight, India time. */
export function istMins(now) { const d = new Date(now + IST); return d.getUTCHours() * 60 + d.getUTCMinutes(); }
/** The date `days` days from today in India: the services on it are the ones to check. */
export function gapDate(now, days) { return addDays(istDate(now), days); }
/** The link to one service on the Schedule. The Worker's own address, not the forwarding one (APP_URL), so it opens straight there. */
export function gapLink(env, sv) {
  const a = (env && env.APP_URL) || "", base = /workers\.dev|localhost|127\.0\.0\.1/.test(a) ? a.replace(/\/+$/, "") : LIVE_URL;
  return base + "/admin/sched?day=" + sv.date + "&svc=" + encodeURIComponent(sv.sid || sv.id);
}
/** Each team's leaders: the named team leader, and the people with level leader or assistant on the team (src/auth.js). */
export function leadersByTeam(state) {
  const cfg = (state && state.cfg) || {}, names = new Set(Object.values(cfg.leaders || {}).filter((x) => typeof x === "string" && x));
  for (const [n, l] of Object.entries((state && state.levels) || {})) if (l === "leader" || l === "assistant") names.add(n);
  const by = new Map();
  for (const n of [...names].sort()) for (const t of leadTeamsOf(state, n)) { if (!by.has(t)) by.set(t, []); by.get(t).push(n); }
  return by;
}
/** A slot nobody fills: no person, or open, or the person can't serve. */
const empty = (x) => !x.person || x.status === "open" || x.status === "declined";
/** "Usher (2), Camera": the empty roles in the order they are listed. */
function rolesText(roles) { const n = new Map(); for (const r of roles) n.set(r, (n.get(r) || 0) + 1); return [...n].map(([r, c]) => (c > 1 ? r + " (" + c + ")" : r)).join(", "); }

/**
 * What is due: for each service exactly `days` days away, the empty spots per team, and for each leader of those teams
 * one message. sent: gapSent (keys done are left out). [{ sid, date, svc, label, teams: { team: [roles] }, leaders: [{ name, teams }] }]
 */
export function gapPlan(state, days, now, sent = {}) {
  const date = gapDate(now, days), names = (state && state.cfg && state.cfg.services) || {}, by = leadersByTeam(state), out = [];
  for (const s of ((state && state.services) || []).filter((v) => v && v.date === date && v.published !== false && !v.canceled).sort((a, b) => (a.svc < b.svc ? -1 : 1))) {
    const teams = {};
    for (const x of (state.slots || [])) if (x && x.sid === s.id && x.team && empty(x)) { const k = s.id + "|" + x.team; if (sent[k] && sent[k].done) continue; (teams[x.team] = teams[x.team] || []).push(x.role || "a spot"); }
    if (!Object.keys(teams).length) continue;
    const leaders = new Map(), none = [];
    for (const t of Object.keys(teams).sort()) { const ls = by.get(t) || []; if (!ls.length) none.push(t); for (const l of ls) { if (!leaders.has(l)) leaders.set(l, []); leaders.get(l).push(t); } }
    out.push({ sid: s.id, date: s.date, svc: s.svc, label: (names[s.svc] && names[s.svc].name) || s.svc, teams, noLeader: none, leaders: [...leaders].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, ts]) => ({ name, teams: ts })) });
  }
  return out;
}
/** The template's {{1}} for one leader: "Sunday Morning, Sun 20 Dec: Media still needs Sound, Lights. Fill them: <link>". */
export function gapText(p, teams, link) {
  const head = p.label + ", " + dayOf(p.date) + ": ", tail = ". Fill them: " + link;
  let body = teams.map((t) => t + " still needs " + rolesText(p.teams[t])).join("; ");
  const room = MAX_PARAM - head.length - tail.length;
  if (body.length > room) body = body.slice(0, Math.max(0, room - 1)).replace(/[,;\s]+$/, "") + "…";
  return flat(head + body + tail);
}
/** The Cloud API request: the roster_alert template with this text as {{1}}. */
export function gapBody(to, text, env) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: (env && env.WA_ALERT_TEMPLATE) || ALERT_TPL, language: { code: (env && env.WA_LANG) || "en" },
      components: [{ type: "body", parameters: [{ type: "text", text: flat(text).replace(/[.\s]+$/, "") }] }] } };
}
/** Why nothing goes out now, or "" when it can. cfg: the WhatsApp settings (waCfg, with gap). */
export function gapWhyNot(cfg, env, tpl, now) {
  const g = gapCfgOf(cfg && cfg.gap);
  if (!g.on) return "Gap alerts are off";
  if (!cfg || !cfg.on) return "Send reminders is off";
  if (!(env && env.WA_TOKEN && env.WA_PHONE_ID)) return "WhatsApp isn't set up";
  if (tpl && tpl.status && tpl.status !== "APPROVED") return "The " + ALERT_TPL + " template is not approved";
  const m = istMins(now); if (m < GAP_FROM || m > GAP_TO) return "Outside 9:00 AM to 9:30 PM";
  return "";
}

/** The heartbeat's part: sends what is due (see the top of this file). Returns { sent, skipped } or { off: why }. */
export async function gapTick(store, env, cfg, { now = Date.now(), fetchFn = fetch } = {}) {
  const why = gapWhyNot(cfg, env, await store.getItem("alertTpl"), now);
  if (why) return { off: why };
  const busy = await store.getItem("gapBusy"); if (busy && now - busy < LEASE_MS) return { off: "busy" };
  const { data } = await store.get(); let state = {}; try { state = data ? JSON.parse(data) : {}; } catch { state = {}; }
  const sent = (await store.getItem("gapSent")) || {}, plan = gapPlan(state, gapCfgOf(cfg.gap).days, now, sent);
  if (!plan.length) return { sent: 0, skipped: 0 };
  await store.putItem("gapBusy", now);
  const contacts = (await store.getItem("contacts")) || {}, settings = state.settingsBy || {}, log = (await store.getItem("gapLog")) || [];
  let n = 0, k = 0;
  try {
    for (const p of plan) {
      const entry = { at: now, sid: p.sid, date: p.date, label: p.label, to: [], skipped: [] }, okTeams = new Set(), triedTeams = new Set();
      for (const t of p.noLeader) entry.skipped.push({ name: t, why: "no team leader" });
      for (const l of p.leaders) {
        const c = contacts[l.name] || {}, reach = waReach(c, settings[l.name]), number = waNumber(c.whatsapp) || waNumber(c.phone);
        if (reach !== "ok" || !number) { entry.skipped.push({ name: l.name, why: reach === "off" ? "turned off" : reach === "bad" ? "number not usable" : "no number" }); continue; }
        const text = gapText(p, l.teams, gapLink(env, p)), r = await waSend(env, gapBody(number, text, env), fetchFn);
        l.teams.forEach((t) => (r.ok ? okTeams : triedTeams).add(t));
        entry.to.push({ name: l.name, teams: l.teams, ok: !!r.ok, text, ...(r.ok ? {} : { code: r.code || "", error: r.error || "" }) });
        if (r.ok) n++;
      }
      for (const t of Object.keys(p.teams)) {
        const key = p.sid + "|" + t, was = sent[key] || {}, tries = (was.tries || 0) + (triedTeams.has(t) || okTeams.has(t) ? 1 : 0);
        /* done: someone got it, or no one could (no leader, no number), or it failed 3 times */
        sent[key] = { at: now, date: p.date, tries, done: okTeams.has(t) || !triedTeams.has(t) || tries >= TRIES };
      }
      k += entry.skipped.length;
      /* a retry that only fails again adds no new row: the first one already says so */
      if (entry.to.some((x) => x.ok) || !log.some((e) => e.sid === p.sid)) log.unshift(entry);
    }
    const cut = addDays(istDate(now), -KEEP_DAYS); for (const key of Object.keys(sent)) if (!sent[key].date || sent[key].date < cut) delete sent[key];
    await store.putItem("gapSent", sent);
    await store.putItem("gapLog", log.slice(0, KEEP));
  } finally { await store.putItem("gapBusy", 0); }
  return { sent: n, skipped: k };
}

/** For More > WhatsApp reminders: the setting, why nothing goes out now (if so), what the next check would send and the last sends. */
export async function gapView(store, env, cfg, state, now = Date.now()) {
  const g = gapCfgOf(cfg && cfg.gap), sent = (await store.getItem("gapSent")) || {};
  const due = gapPlan(state, g.days, now, sent).map((p) => ({ date: p.date, label: p.label, teams: Object.keys(p.teams).length, leaders: p.leaders.map((l) => l.name) }));
  const why = gapWhyNot(cfg, env, await store.getItem("alertTpl"), now);
  return { ...g, why: why.startsWith("Outside") ? "" : why, date: gapDate(now, g.days), due, recent: ((await store.getItem("gapLog")) || []).slice(0, 5).map((e) => ({ at: e.at, date: e.date, label: e.label, to: e.to.map((x) => ({ name: x.name, ok: x.ok })), skipped: e.skipped })) };
}
