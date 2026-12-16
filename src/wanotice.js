// When reminders go out, the admins and the team leaders hear about it (Dec 16, HYD-194). Owner: "whatsapp notification
// to admin and leaders when notifications go out to the team".
// When a reminder run has finished sending, each admin who gets alerts (all admins with a number, if none is picked)
// gets one WhatsApp with the totals, and each team leader gets one about their own team(s). A leader who is also an
// admin gets only the admin one. It uses the approved "roster_alert" template (src/alerts.js), the only template Roster
// can start a conversation with besides the reminder itself, so it reads:
//   Roster alert: reminders went out for Sunday Morning (Sun 21 Dec): 23 sent, 2 not sent (Ann: no number,
//   Bob: away (blockout)). Open Roster to check.
// Nothing is sent for a run that sent nothing. Each run is told once (waRun.noticed); the last 50 notices are kept in
// "waNotices" for More > WhatsApp reminders.
import { waNumber, waSend, waReach } from "./wa.js";
import { alertBody, alertParam, alertPeople, alertCfgOf, ALERT_TPL } from "./alerts.js";
import { adminList } from "./auth.js";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayOf = (iso) => { const d = new Date(iso + "T00:00:00Z"); return DOW[d.getUTCDay()] + " " + d.getUTCDate() + " " + MON[d.getUTCMonth()]; };
const KEEP = 50;
const QUIET = new Set(["sent already"]); /* told before, in an earlier run: not news */

function svcName(state, k) { const c = state && state.cfg && state.cfg.services && state.cfg.services[k]; return (c && c.name) || k; }

/* "Sunday Morning (Sun 21 Dec)" for the services this run was about */
function whatOf(sids, state) {
  const by = new Map();
  for (const sid of sids) { const [date, svc] = sid.split("|"); const n = svcName(state, svc); if (!by.has(n)) by.set(n, new Set()); by.get(n).add(date); }
  return [...by].map(([n, ds]) => n + " (" + [...ds].sort().map(dayOf).join(", ") + ")").join(", ");
}
function counts(sent, failed, missed) {
  const bits = [sent + " sent"]; if (failed) bits.push(failed + " failed");
  if (missed.length) bits.push(missed.length + " not sent (" + missed.map((m) => m.name + ": " + m.why).join(", ") + ")");
  return bits.join(", ");
}

/** The messages for a finished run: { admin, leaders: { name: msg } }, or null when the run sent nothing. */
export function noticeTexts(run, log, state) {
  const mine = Object.values(log || {}).filter((e) => e && !e.alias && e.run === run.id);
  const sent = mine.filter((e) => e.status === "sent"), failed = mine.filter((e) => e.status === "failed");
  if (!sent.length) return null;
  const sids = new Set(); for (const e of mine) for (const c of e.covers || []) sids.add(c[1] + "|" + c[2]);
  if (!sids.size) return null;
  const missed = (run.skipped || []).filter((k) => k && !QUIET.has(k.why));
  const what = whatOf(sids, state);
  const admin = "reminders went out for " + what + ": " + counts(sent.length, failed.length, missed);
  /* each person's teams at these services */
  const teams = new Map();
  /* the services' ids (a slot names its service by id: "2026-12-06|Sun AM" in Roster, but go by the service list) */
  const ids = new Set([...sids]); for (const v of (state && state.services) || []) if (v && sids.has(v.date + "|" + v.svc)) ids.add(v.id);
  for (const x of (state && state.slots) || []) if (x && x.person && ids.has(x.sid)) { if (!teams.has(x.person)) teams.set(x.person, new Set()); teams.get(x.person).add(x.team); }
  const leaders = {}, lead = (state && state.cfg && state.cfg.leaders) || {}, byLeader = new Map();
  for (const t of Object.keys(lead)) { const l = lead[t]; if (l) { if (!byLeader.has(l)) byLeader.set(l, []); byLeader.get(l).push(t); } }
  for (const [l, ts] of byLeader) {
    const on = (name) => ts.some((t) => teams.has(name) && teams.get(name).has(t));
    const s = sent.filter((e) => on(e.name)).length, f = failed.filter((e) => on(e.name)).length, m = missed.filter((k) => on(k.name));
    if (!s && !f && !m.length) continue;
    leaders[l] = "reminders went out to " + ts.filter((t) => [...teams.values()].some((v) => v.has(t))).join(", ") + " for " + what + ": " + counts(s, f, m);
  }
  return { admin, leaders };
}

/** Tells the admins and leaders about the run that just finished (waRun), once. */
export async function waNotice(store, env, { now = Date.now(), fetchFn = fetch } = {}) {
  const run = await store.getItem("waRun");
  if (!run || !run.done || run.noticed || run.via !== "cloud") return null;
  run.noticed = now; await store.putItem("waRun", run);
  const { data } = await store.get(); let state = {}; try { state = data ? JSON.parse(data) : {}; } catch { state = {}; }
  const t = noticeTexts(run, (await store.getItem("waLog")) || {}, state);
  if (!t) return null;
  const entry = { id: "n:" + run.id, at: now, run: run.id, admin: alertParam(t.admin), to: [], why: "" };
  const contacts = (await store.getItem("contacts")) || {}, tpl = (await store.getItem("alertTpl")) || {};
  if (!(env && env.WA_TOKEN && env.WA_PHONE_ID)) entry.why = "WhatsApp isn't set up";
  else if (tpl.status && tpl.status !== "APPROVED") entry.why = "The " + ALERT_TPL + " template is " + String(tpl.status).toLowerCase().replace(/_/g, " ") + ", not approved yet";
  else {
    const cfg = alertCfgOf(await store.getItem("alertCfg")), all = alertPeople(await adminList(store), contacts).filter((p) => p.usable);
    const admins = cfg.to.length ? all.filter((p) => cfg.to.includes(p.id)) : all;
    const told = new Set(), out = [];
    for (const p of admins) if (!told.has(p.number)) { told.add(p.number); out.push({ name: p.name, number: p.number, msg: t.admin }); }
    const settings = state.settingsBy || {};
    for (const name of Object.keys(t.leaders).sort()) {
      const c = contacts[name] || {}, number = waNumber(c.whatsapp) || waNumber(c.phone);
      if (!number || told.has(number) || waReach(c, settings[name]) !== "ok") continue;
      told.add(number); out.push({ name, number, msg: t.leaders[name] });
    }
    for (const o of out) { const r = await waSend(env, alertBody(o.number, o.msg, env), fetchFn); entry.to.push({ name: o.name, ok: !!r.ok, msg: alertParam(o.msg), ...(r.ok ? {} : { code: r.code || "", error: r.error || "" }) }); }
    if (!out.length) entry.why = "No admin or leader has a usable number";
  }
  const all = (await store.getItem("waNotices")) || [];
  await store.putItem("waNotices", [entry, ...all].slice(0, KEEP));
  return entry;
}
