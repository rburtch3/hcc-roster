// Merging duplicate people (Dec 17): owner, "merge each group into one person, keeping the proper-case full name".
// The same person had come in more than once ("Paul", "Paul Pallikonda", "PAUL PALLIKONDA"): an old Sheet name with
// the serves, a sign-in name with the link. Everything the duplicates had moves onto the kept name: spots on services,
// team lists, team leader spots, position skills, availability, settings, requests, attendance, chats, notifications,
// and the side items (phone and email, photo, emergency contact, sign-in links and requests, areas of interest).
// Where both had something, the kept person's stays: a phone number only fills an empty one (two different numbers keep
// the kept person's, and the report says so). Admin roles go by sign-in email or phone, not by name, so they stay.
// WhatsApp send logs keep the name they were sent under: they are history.
// Done once from the heartbeat (mergeOnce), like the phone fill (HYD-42): a copy of everything is saved first, and if
// that copy can't be saved nothing is written. A group that looks like two different people (two different phone
// numbers and both on the same service) is left alone and reported.
import { namesIn, NAMED_ITEMS } from "./rename.js";

const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** a and b joined, a winning: maps key by key (deep), lists as a union (a's order first), anything else stays a. */
export function joinKeep(a, b) {
  if (isMap(a) && isMap(b)) { const out = { ...a }; for (const k of Object.keys(b)) out[k] = k in a ? joinKeep(a[k], b[k]) : b[k]; return out; }
  if (Array.isArray(a) && Array.isArray(b)) { const out = a.slice(); for (const x of b) if (!out.some((y) => same(x, y))) out.push(x); return out; }
  return a === undefined || a === null || a === "" ? b : a;
}

/**
 * A copy of v with the name from merged into to: every string exactly equal to from becomes to, a key from becomes to
 * (joined with to's own value when there is one, to's winning), and a list of names never has to twice.
 */
export function mergeDeep(v, from, to) {
  if (typeof v === "string") return v === from ? to : v;
  if (Array.isArray(v)) {
    const out = v.map((x) => mergeDeep(x, from, to));
    if (!v.includes(from)) return out;
    let seen = false; return out.filter((x) => (x !== to ? true : seen ? false : (seen = true)));
  }
  if (isMap(v)) {
    const out = {};
    for (const k of Object.keys(v)) if (k !== from) out[k] = mergeDeep(v[k], from, to);
    if (from in v) { const moved = mergeDeep(v[from], from, to); out[to] = to in out ? joinKeep(out[to], moved) : moved; }
    return out;
  }
  return v;
}

const digits = (s) => String(s || "").replace(/\D/g, "").slice(-10);
/** The last 3 digits of a phone number, for reports (numbers are never written out in full). */
export const tail3 = (p) => (digits(p) ? "…" + digits(p).slice(-3) : "");

/** What each name in a group has: { name: { slots, teams, leads, phone } }, and the services more than one of them is on. */
export function groupFacts(state, contacts, names) {
  const cfg = (state && state.cfg) || {}, facts = {}, on = {};
  for (const n of names) {
    const c = (contacts && contacts[n]) || {};
    facts[n] = { slots: 0, teams: Object.keys(cfg.pool || {}).filter((t) => Array.isArray(cfg.pool[t]) && cfg.pool[t].includes(n)),
      leads: Object.keys(cfg.leaders || {}).filter((t) => cfg.leaders[t] === n), phone: digits(c.phone || c.whatsapp) };
  }
  for (const x of Array.isArray(state && state.slots) ? state.slots : []) {
    if (!x || !names.includes(x.person)) continue;
    facts[x.person].slots++; (on[x.sid] = on[x.sid] || new Set()).add(x.person);
  }
  const both = Object.keys(on).filter((sid) => on[sid].size > 1).sort();
  return { facts, both };
}

/**
 * Plans one group: { keep, from: [names on the roster], skip: reason or "", both: [services], phones } for
 * keep and dups. Skipped when keep isn't on the roster and no duplicate is either, or when two of them have different
 * phone numbers and are on the same service (two different people).
 */
export function planGroup(state, contacts, keep, dups) {
  const names = namesIn(state), from = dups.filter((n) => n !== keep && names.has(n));
  const { facts, both } = groupFacts(state, contacts, [keep, ...from]);
  const phones = [...new Set([keep, ...from].map((n) => facts[n].phone).filter(Boolean))];
  let skip = "";
  if (!from.length) skip = "no duplicates on the roster";
  else if (phones.length > 1 && both.length) skip = "different phone numbers (" + phones.map((p) => "…" + p.slice(-3)).join(", ") + ") and both on " + both.join(", ");
  return { keep, from, skip, both, facts };
}

/** The roster state with each of from merged into keep. */
export function mergeState(state, keep, from) { let d = state; for (const n of from) d = mergeDeep(d, n, keep); return d; }

/**
 * The side items with each of from merged into keep. contacts: the kept person's phone, WhatsApp and email stay; an
 * empty one is filled from a duplicate. Returns { items: { key: newValue } (only those that change), notes: [text] }.
 */
export function mergeItems(items, keep, from) {
  const out = {}, notes = [];
  for (const k of NAMED_ITEMS) {
    const v = items[k]; if (!v || typeof v !== "object") continue;
    let nv = v;
    for (const n of from) {
      if (k === "contacts" && isMap(nv) && n in nv) {
        const a = nv[keep] || {}, b = nv[n] || {};
        for (const f of ["phone", "whatsapp"]) if (digits(a[f]) && digits(b[f]) && digits(a[f]) !== digits(b[f])) notes.push(keep + ": kept " + f + " " + tail3(a[f]) + ", " + n + "'s " + tail3(b[f]) + " dropped");
      }
      nv = mergeDeep(nv, n, keep);
    }
    if (!same(nv, v)) out[k] = nv;
  }
  return { items: out, notes };
}

/** What moved, in words, for the report (no phone numbers beyond the last 3 digits). */
function moved(plan, contacts) {
  return plan.from.map((n) => { const f = plan.facts[n], c = (contacts && contacts[n]) || {};
    return n + ": " + f.slots + " spots" + (f.teams.length ? ", teams " + f.teams.join(", ") : "") + (f.leads.length ? ", leads " + f.leads.join(", ") : "")
      + (c.phone ? ", phone " + tail3(c.phone) : "") + (c.email ? ", email" : ""); });
}

/**
 * Once, from the heartbeat: merges each group { keep, dups } after a backup. flag is set to the report when done.
 * backup() saves a copy and returns { ok }. Returns the report, or null when already done or there is no roster yet.
 * Throws (and writes nothing) when the copy can't be saved; the next heartbeat tries again.
 */
export async function mergeOnce(store, groups, flag, backup, now = Date.now()) {
  if (await store.getItem(flag)) return null;
  const { rev, data: text } = await store.get();
  if (!text) return null;
  const state = JSON.parse(text);
  const items = {}; for (const k of NAMED_ITEMS) items[k] = await store.getItem(k);
  const plans = groups.map((g) => planGroup(state, items.contacts || {}, g.keep, g.dups));
  const todo = plans.filter((p) => !p.skip);
  const report = { at: now, groups: plans.map((p) => ({ keep: p.keep, merged: p.skip ? [] : p.from, skip: p.skip || undefined,
    moved: p.skip ? [] : moved(p, items.contacts), sameService: p.both.length ? p.both : undefined })), notes: [] };
  if (todo.length) {
    const b = await backup();
    if (!b || !b.ok) throw new Error("backup failed, nothing merged: " + ((b && b.error) || "no answer"));
    let d = state, cur = { ...items }; const changed = {};
    for (const p of todo) {
      d = mergeState(d, p.keep, p.from);
      const r = mergeItems(cur, p.keep, p.from); report.notes.push(...r.notes);
      Object.assign(cur, r.items); Object.assign(changed, r.items);
    }
    const r = await store.put(rev, JSON.stringify(d));
    if (!r.ok) return null; // someone saved at that moment: next heartbeat (nothing else was written)
    if (Object.keys(changed).length) { if (typeof store.putItems === "function") await store.putItems(changed); else for (const k of Object.keys(changed)) await store.putItem(k, changed[k]); }
  }
  await store.putItem(flag, report);
  return report;
}
