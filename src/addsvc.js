// Add a weekly service once, from the heartbeat (Dec 14, HYD-186). Owner: "Add Tues Cleanup before Sat Cleanup".
// The app's own "Add a service" puts a new service last. This one goes in just before the service named in `before`,
// so it sits there in Teams & Roles, Service times and the Grid's tabs. It takes the times and the positions of that
// service. Its dates run from today to the last date on the roster (at least four weeks), as drafts with every
// spot open, like a service added in the app.
import { istDate } from "./backup.js";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/* the same keys in the same order, with key: value put in just before `before` (last if `before` is not there) */
function putBefore(obj, before, key, value) {
  const out = {}; let done = false;
  for (const k of Object.keys(obj)) { if (k === before && !done) { out[key] = value; done = true; } out[k] = obj[k]; }
  if (!done) out[key] = value;
  return out;
}

const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

/* data: the roster. Returns { data, made } with the service added, or null when it is already there. */
export function addWeeklyService(data, { code, name, day, like }, today) {
  const cfg = data.cfg || (data.cfg = {}), svcs = cfg.services || {};
  if (svcs[code] || Object.values(svcs).some((v) => v && (v.name || "").toLowerCase() === name.toLowerCase())) return null;
  const base = svcs[like] || {}, entry = { name, call: base.call || base.time || "", time: base.time || "", day: DAYS[day] };
  if (base.end) entry.end = base.end;
  cfg.services = putBefore(svcs, like, code, entry);
  const roles = cfg.roles || {};
  for (const t of Object.keys(roles)) if (roles[t] && roles[t][like]) roles[t] = putBefore(roles[t], like, code, roles[t][like].slice());
  const list = Array.isArray(data.services) ? data.services : (data.services = []);
  const slots = Array.isArray(data.slots) ? data.slots : (data.slots = []);
  const last = list.reduce((m, v) => (v && v.date > m ? v.date : m), today);
  const stop = last < addDays(today, 27) ? addDays(today, 27) : last;
  let made = 0;
  for (let d = today; d <= stop; d = addDays(d, 1)) {
    if (new Date(d + "T00:00:00Z").getUTCDay() !== day) continue;
    const sv = { id: d + "|" + code, date: d, svc: code, published: false };
    if (list.some((v) => v && v.id === sv.id)) continue;
    list.push(sv); made++;
    for (const t of Object.keys(roles)) {
      const c = {};
      for (const r of (roles[t] && roles[t][code]) || []) {
        const k = sv.id + "|" + t + "|" + r; c[k] = (c[k] || 0) + 1;
        slots.push({ id: k + "|" + (c[k] - 1), sid: sv.id, team: t, role: r, person: null, status: "open", dirty: true });
      }
    }
  }
  list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { data, made };
}

/* once: sets `flag` when done, or when the service is already there. A save that loses to someone else's tries again
   at the next heartbeat. */
export async function addServiceOnce(store, svc, flag, now = Date.now()) {
  if (await store.getItem(flag)) return false;
  const { rev, data: text } = await store.get();
  if (!text) return false; // no roster yet: try again next time
  const r = addWeeklyService(JSON.parse(text), svc, istDate(now));
  if (r) { const p = await store.put(rev, JSON.stringify(r.data)); if (!p.ok) return false; }
  await store.putItem(flag, Date.now());
  return !!r;
}
