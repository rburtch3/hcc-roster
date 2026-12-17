// Removing a person (Dec 3): owner, "add a way to delete people from the system".
// An admin removes a name. It leaves the people list, every team, the team leader spots, and every service from
// today on (those spots open up again). Past services keep the name, so who served stays true. Their phone, email,
// photo, emergency contact, settings, availability, sign-in link and sign-in requests go too.
// A copy of everything is saved first (backup:pre-remove:<ms>, kept 30 days, listed in More > Backups), so a removal
// can be undone with a restore. If that copy can't be saved, nothing is removed.
import { whoIs } from "./auth.js";
import { istDate } from "./backup.js";

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** Everyone the roster knows by name (the people list, the teams, the team leaders). */
export function namesIn(data) {
  const cfg = (data && data.cfg) || {}, s = new Set(Array.isArray(cfg.people) ? cfg.people : []);
  for (const list of Object.values(cfg.pool || {})) if (Array.isArray(list)) list.forEach((p) => s.add(p));
  for (const p of Object.values(cfg.leaders || {})) if (typeof p === "string" && p) s.add(p);
  return s;
}

const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * A copy of the roster state without name. today is "YYYY-MM-DD" (India): spots on services from today on open up;
 * earlier ones keep the name. Returns { data, opened } (opened: how many spots opened up).
 */
export function removeFromState(state, name, today) {
  const d = JSON.parse(JSON.stringify(state || {})), cfg = d.cfg || {};
  if (Array.isArray(cfg.people)) cfg.people = cfg.people.filter((p) => p !== name);
  for (const t of Object.keys(cfg.pool || {})) if (Array.isArray(cfg.pool[t])) cfg.pool[t] = cfg.pool[t].filter((p) => p !== name);
  for (const t of Object.keys(cfg.leaders || {})) if (cfg.leaders[t] === name) delete cfg.leaders[t];
  for (const t of Object.keys(isMap(cfg.skills) ? cfg.skills : {})) if (isMap(cfg.skills[t])) delete cfg.skills[t][name];
  const dates = {}; for (const sv of Array.isArray(d.services) ? d.services : []) if (sv && sv.id) dates[sv.id] = sv.date || "";
  let opened = 0;
  for (const x of Array.isArray(d.slots) ? d.slots : []) {
    if (!x || x.person !== name) continue;
    const date = dates[x.sid];
    if (date && date < today) continue; // past: who served stays
    x.person = null; x.status = "open"; opened++;
  }
  // things kept per person: availability (blockouts), levels, settings, regular services, opt-outs, ...
  for (const k of Object.keys(d)) if (k !== "cfg" && isMap(d[k]) && Object.prototype.hasOwnProperty.call(d[k], name)) delete d[k][name];
  return { data: d, opened };
}

/** The side items without name: contacts, photos, emergency, interests (by name); hubLinks (sign-in -> name); accessReq (asked for name). */
export function removeFromItems(items, name) {
  const out = {};
  for (const k of ["contacts", "photos", "emergency", "interests"]) if (isMap(items[k]) && name in items[k]) { const v = { ...items[k] }; delete v[name]; out[k] = v; }
  if (isMap(items.hubLinks)) { const v = { ...items.hubLinks }; let n = 0; for (const id of Object.keys(v)) if (v[id] === name) { delete v[id]; n++; } if (n) out.hubLinks = v; }
  if (isMap(items.accessReq)) { const v = { ...items.accessReq }; let n = 0; for (const id of Object.keys(v)) if (v[id] && v[id].want === name) { delete v[id]; n++; } if (n) out.accessReq = v; }
  return out;
}

/**
 * POST /api/person/remove { name, confirm: name }: admins only. confirm must be the same name (the app sends it after
 * the admin taps Remove on the warning). store is the Durable Object (get, put, getItem, putItem, backupAs).
 * Returns { ok, rev, opened, backup }.
 */
export async function handleRemovePerson(request, store, env, now = Date.now()) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!(await whoIs(request, store, env)).lead) return json({ ok: false, error: "Admins only" }, 403);
  let b; try { b = await request.json(); } catch { return json({ ok: false, error: "Bad JSON" }, 400); }
  const name = typeof (b && b.name) === "string" ? b.name : "";
  if (!name.trim() || b.confirm !== name) return json({ ok: false, error: "Say which person to remove." }, 400);
  const { rev, data: text } = await store.get();
  if (!text) return json({ ok: false, error: "No roster yet" }, 409);
  const state = JSON.parse(text);
  if (!namesIn(state).has(name)) return json({ ok: false, error: name + " isn't on the roster." }, 404);
  // a copy of now first; no copy, no removal
  const backup = "pre-remove:" + now;
  let saved; try { saved = await store.backupAs(backup, name); } catch (e) { saved = { ok: false, error: String((e && e.message) || e) }; }
  if (!saved || !saved.ok) return json({ ok: false, error: "Couldn't save a copy of the roster first, so nobody was removed. " + ((saved && saved.error) || "") }, 503);
  const { data, opened } = removeFromState(state, name, istDate(now));
  const r = await store.put(rev, JSON.stringify(data));
  if (!r.ok) return json({ ok: false, error: "Someone saved at the same moment. Try again." }, 409);
  const items = {}; for (const k of ["contacts", "photos", "emergency", "hubLinks", "accessReq", "interests"]) items[k] = await store.getItem(k);
  const changed = removeFromItems(items, name);
  for (const k of Object.keys(changed)) await store.putItem(k, changed[k]);
  return json({ ok: true, rev: r.rev, opened, backup });
}
