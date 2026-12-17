// Keep the weekly services rolling (Dec 17, HYD-43: "Extend roster data past 31 Jan 2027").
// The roster came from the Sheet with dates up to 31 Jan 2027, and nothing added more. Once a day the heartbeat looks:
// when any weekly service has fewer than LOW_WEEKS weeks of dates left, every weekly service gets dates out to
// FILL_WEEKS weeks from today. New dates are drafts with every spot open, like a service added in the app, so a leader
// fills them (Copy last week, Templates, Auto-fill) and an admin publishes them. Volunteers and reminders skip drafts.
// Only dates after a service's last date are added, so a date someone removed is never put back. One-off services
// (oneoff: true) are left alone. Topping up only when it runs low means a save about once a month, not every day.
import { istDate } from "./backup.js";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const LOW_WEEKS = 8, FILL_WEEKS = 12;
const FLAG = "extendCheckedOn";

const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const dow = (iso) => new Date(iso + "T00:00:00Z").getUTCDay();

/* the weekday a service is on: its own "day", else the day most of its dates are on; -1 if neither */
function dayOf(entry, dates) {
  const i = DAYS.indexOf(entry && entry.day);
  if (i >= 0) return i;
  const n = [0, 0, 0, 0, 0, 0, 0]; for (const d of dates) n[dow(d)]++;
  const best = n.indexOf(Math.max(...n));
  return dates.length ? best : -1;
}

/* data: the roster. Returns { data, made: { svc: count } } with dates added, or null when nothing is running low. */
export function extendWeekly(data, today, { low = LOW_WEEKS, fill = FILL_WEEKS } = {}) {
  const cfg = data.cfg || {}, svcs = cfg.services || {}, roles = cfg.roles || {};
  const list = Array.isArray(data.services) ? data.services : [];
  const weekly = [];
  for (const code of Object.keys(svcs)) {
    const e = svcs[code];
    if (!e || e.oneoff) continue;
    const dates = list.filter((v) => v && v.svc === code && typeof v.date === "string").map((v) => v.date);
    const day = dayOf(e, dates);
    if (day < 0) continue;
    weekly.push({ code, day, last: dates.reduce((m, d) => (d > m ? d : m), "") });
  }
  const lowAt = addDays(today, 7 * low);
  if (!weekly.some((w) => w.last < lowAt)) return null;
  const stop = addDays(today, 7 * fill), slots = Array.isArray(data.slots) ? data.slots : (data.slots = []);
  if (!Array.isArray(data.services)) data.services = list;
  const ids = new Set(list.map((v) => v && v.id)), made = {};
  for (const w of weekly) {
    /* the first date after its last one (or from today) that falls on its day */
    let d = w.last && w.last >= today ? addDays(w.last, 1) : today;
    while (dow(d) !== w.day) d = addDays(d, 1);
    for (; d <= stop; d = addDays(d, 7)) {
      const sv = { id: d + "|" + w.code, date: d, svc: w.code, published: false };
      if (ids.has(sv.id)) continue;
      list.push(sv); ids.add(sv.id); made[w.code] = (made[w.code] || 0) + 1;
      for (const t of Object.keys(roles)) {
        const c = {};
        for (const r of (roles[t] && roles[t][w.code]) || []) {
          const k = sv.id + "|" + t + "|" + r; c[k] = (c[k] || 0) + 1;
          slots.push({ id: k + "|" + (c[k] - 1), sid: sv.id, team: t, role: r, person: null, status: "open", dirty: true });
        }
      }
    }
  }
  if (!Object.keys(made).length) return null;
  list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { data, made };
}

/* once a day (India time), from the heartbeat. A save that loses to someone else's tries again at the next heartbeat.
   Returns the counts added, or null. */
export async function extendDaily(store, now = Date.now()) {
  const today = istDate(now);
  if ((await store.getItem(FLAG)) === today) return null;
  const { rev, data: text } = await store.get();
  if (!text) return null; // no roster yet: try again next time
  const r = extendWeekly(JSON.parse(text), today);
  if (r) { const p = await store.put(rev, JSON.stringify(r.data)); if (!p.ok) return null; }
  await store.putItem(FLAG, today);
  return r ? r.made : null;
}
