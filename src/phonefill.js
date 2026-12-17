// Fill in volunteers' phone numbers once, from the heartbeat (Dec 17, HYD-42: "Add volunteer phone numbers to Roster
// people"). The numbers came from the old Google Sheet's People tab. The repo is public, so they are not in the code:
// they come from the Worker secret PHONE_FILL, a JSON object { "Roster name": "phone" }.
// Only a person on the roster whose phone is empty gets one; a number already saved is never changed. A number the
// WhatsApp reminders can't use is skipped. Before anything is written, a backup is made (src/backup.js); if that
// fails, nothing is written and the next heartbeat tries again. When done, the flag records how many were filled (no
// numbers), so it never runs again. With no secret, it does nothing. The secret can be deleted after it has run.
import { waNumber } from "./wa.js";
import { namesIn } from "./rename.js";

export const PHONE_FILL_FLAG = "phonesFilledHYD42";

/** A number as the app saves it (the Add phone numbers paste does the same): India as 10 digits, others as +digits. */
export function phoneToStore(raw) {
  const wa = waNumber(String(raw || "").replace(/\p{Cf}/gu, ""));
  return !wa ? "" : /^91[6-9]\d{9}$/.test(wa) ? wa.slice(2) : "+" + wa;
}

/** Which numbers would be filled: { fill: { name: phone }, kept, notOnRoster, bad } (names only in the lists). */
export function planFill(numbers, roster, contacts) {
  const out = { fill: {}, kept: [], notOnRoster: [], bad: [] };
  for (const [name, raw] of Object.entries(numbers || {})) {
    if (!roster.has(name)) { out.notOnRoster.push(name); continue; }
    const phone = phoneToStore(raw);
    if (!phone) { out.bad.push(name); continue; }
    const c = contacts[name];
    if (c && String(c.phone || "").trim()) { out.kept.push(name); continue; }
    out.fill[name] = phone;
  }
  return out;
}

/**
 * Runs the fill once. store: the Durable Object (get, getItem, putItem). secret: env.PHONE_FILL. backup: async () =>
 * { ok, error }. Returns null when it did nothing this time, else the note saved under the flag.
 */
export async function phoneFillOnce(store, secret, backup, now = Date.now()) {
  if (!secret || (await store.getItem(PHONE_FILL_FLAG))) return null;
  let numbers; try { numbers = JSON.parse(secret); } catch { throw new Error("PHONE_FILL is not JSON"); }
  if (!numbers || typeof numbers !== "object" || Array.isArray(numbers)) throw new Error("PHONE_FILL is not a { name: phone } object");
  const { data: text } = await store.get();
  if (!text) return null; // no roster yet: try again next time
  const contacts = (await store.getItem("contacts")) || {};
  const plan = planFill(numbers, namesIn(JSON.parse(text)), contacts);
  const names = Object.keys(plan.fill);
  if (names.length) {
    const b = await backup();
    if (!b || !b.ok) throw new Error("backup failed, nothing written: " + ((b && b.error) || "no answer"));
    const fresh = (await store.getItem("contacts")) || {};
    for (const n of names) if (!String((fresh[n] && fresh[n].phone) || "").trim()) fresh[n] = { ...(fresh[n] || {}), phone: plan.fill[n] };
    await store.putItem("contacts", fresh);
  }
  const note = { at: now, filled: names, kept: plan.kept.length, notOnRoster: plan.notOnRoster, bad: plan.bad };
  await store.putItem(PHONE_FILL_FLAG, note);
  return note;
}
