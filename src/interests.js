// Areas of interest (HYD-182), kept private (Dec 17): "make them visible only to admins and team leaders (and the
// person themself for their own)". Like phone numbers (the "contacts" item, /api/contacts), they are kept apart from
// the roster in their own item, "interests" = { name: { teams: [team], note, skipped, at } }, and never go out with
// GET /api/state, which anyone can read.
//   GET /api/interests: admins and team leaders get everyone's; anyone else signed in to a Roster name gets only theirs.
//   PUT /api/interests { name, entry }: saves one person's (entry null removes it). Only that person, or an admin.
// Interests saved in the roster before this (data.interestsBy) move into the item: once from the heartbeat
// (moveInterestsOnce), and from any save that still finds them there.
import { whoIs, leadTeamsOf } from "./auth.js";

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const isMap = (x) => !!x && typeof x === "object" && !Array.isArray(x);

export const INTERESTS_ITEM = "interests";

/** Areas of interest tidied: per name, up to 40 team names, a note of up to 300 letters, a skip mark and a date. */
export function cleanInterests(v) {
  const out = {};
  if (!isMap(v)) return out;
  for (const n of Object.keys(v)) {
    const e = v[n]; if (!isMap(e)) continue;
    const o = {};
    const teams = (Array.isArray(e.teams) ? e.teams : []).filter((t) => typeof t === "string" && t.trim() && t.length <= 80);
    o.teams = [...new Set(teams)].slice(0, 40);
    const note = typeof e.note === "string" ? e.note.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (note) o.note = note;
    if (e.skipped === true && !o.teams.length && !note) o.skipped = true;
    if (typeof e.at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.at)) o.at = e.at;
    out[n] = o;
  }
  return out;
}

/** Puts interests found in the roster (old data.interestsBy) into the item. What the item already has wins. */
export async function stashInterests(store, fromState) {
  const add = cleanInterests(fromState); if (!Object.keys(add).length) return false;
  const have = (await store.getItem(INTERESTS_ITEM)) || {};
  await store.putItem(INTERESTS_ITEM, { ...add, ...have });
  return true;
}

/** Once, from the heartbeat: data.interestsBy moves out of the roster into the item. Returns true when it moved some. */
export async function moveInterestsOnce(store, flag = "interestsMoved") {
  if (await store.getItem(flag)) return false;
  const { rev, data: text } = await store.get();
  if (!text) return false;
  const data = JSON.parse(text);
  if (!("interestsBy" in data)) { await store.putItem(flag, Date.now()); return false; }
  await stashInterests(store, data.interestsBy);
  delete data.interestsBy;
  const r = await store.put(rev, JSON.stringify(data));
  if (!r.ok) return false; // someone saved at that moment (that save moved them): next heartbeat checks again
  await store.putItem(flag, Date.now());
  return true;
}

/** GET and PUT /api/interests (see the top of this file). */
export async function handleInterests(request, store, env) {
  const { lead, me } = await whoIs(request, store, env);
  if (!lead && !me) return json({ ok: false, error: "Sign in first" }, 403);
  const all = (await store.getItem(INTERESTS_ITEM)) || {};
  if (request.method === "GET") {
    if (lead) return json({ interests: all, all: true });
    const { data } = await store.get(); let st = {}; try { st = (data && JSON.parse(data)) || {}; } catch { st = {}; }
    if (leadTeamsOf(st, me).length) return json({ interests: all, all: true });
    return json({ interests: me in all ? { [me]: all[me] } : {}, all: false });
  }
  if (request.method !== "PUT") return new Response("Method not allowed", { status: 405 });
  const text = await request.text();
  if (text.length > 20000) return new Response("Too large", { status: 413 });
  let b; try { b = JSON.parse(text); } catch { return json({ ok: false, error: "Bad JSON" }, 400); }
  const name = b && typeof b.name === "string" ? b.name.trim().slice(0, 80) : "";
  if (!name) return json({ ok: false, error: "Say whose interests" }, 400);
  if (!lead && name !== me) return json({ ok: false, error: "Only " + name + " or an admin can change this." }, 403);
  let entry = null;
  if (b.entry !== null) { entry = cleanInterests({ [name]: b.entry })[name]; if (!entry) return json({ ok: false, error: "Not interests" }, 400); }
  if (typeof store.patchItem === "function") await store.patchItem(INTERESTS_ITEM, name, entry);
  else { const v = { ...all }; if (entry === null) delete v[name]; else v[name] = entry; await store.putItem(INTERESTS_ITEM, v); }
  return json({ ok: true, entry });
}
