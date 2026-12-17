// The one-time phone fill (HYD-42). Every number here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneFillOnce, phoneToStore, planFill, PHONE_FILL_FLAG } from "../src/phonefill.js";
import { waNumber } from "../src/wa.js";

function memStore(state, items = {}) {
  const it = structuredClone(items);
  return { async get() { return { rev: 1, data: state ? JSON.stringify(state) : null }; }, async getItem(k) { return it[k] ?? null; }, async putItem(k, v) { it[k] = v; }, items: it };
}
const STATE = { cfg: { people: ["Ann Example", "Bob Sample"], pool: { Media: ["Cara Test", "Dev Demo"] }, leaders: { Kids: "Faye Placeholder" } } };
const SECRET = JSON.stringify({ "Ann Example": "91 90000 00001", "Bob Sample": "+919000000002", "Cara Test": "‪91 97000 00003‬", "Dev Demo": "12345", "Faye Placeholder": "+1 415 555 0100", "Not Here": "9000000009" });
const okBackup = () => { let n = 0; const f = async () => { n++; return { ok: true }; }; f.count = () => n; return f; };

test("numbers are saved as the app saves them, and read back as the same WhatsApp number", () => {
  assert.equal(phoneToStore("91 90000 00001"), "9000000001");
  assert.equal(phoneToStore("‪91 97000 00003‬"), "9700000003");
  assert.equal(phoneToStore("+1 415 555 0100"), "+14155550100");
  assert.equal(phoneToStore("12345"), "");
  for (const raw of ["91 90000 00001", "+919000000002", "919000000003", "+1 415 555 0100"]) assert.equal(waNumber(phoneToStore(raw)), waNumber(raw));
});

test("fills only empty phones of people on the roster; keeps saved numbers; skips bad ones", async () => {
  const s = memStore(STATE, { contacts: { "Bob Sample": { phone: "9111111111", email: "b@x.test" }, "Cara Test": { email: "c@x.test" } } });
  const backup = okBackup();
  const r = await phoneFillOnce(s, SECRET, backup, 5);
  assert.deepEqual(r.filled.sort(), ["Ann Example", "Cara Test", "Faye Placeholder"]);
  assert.equal(r.kept, 1); assert.deepEqual(r.notOnRoster, ["Not Here"]); assert.deepEqual(r.bad, ["Dev Demo"]);
  const c = s.items.contacts;
  assert.equal(c["Ann Example"].phone, "9000000001");
  assert.deepEqual(c["Bob Sample"], { phone: "9111111111", email: "b@x.test" });
  assert.deepEqual(c["Cara Test"], { email: "c@x.test", phone: "9700000003" });
  assert.equal(c["Faye Placeholder"].phone, "+14155550100");
  assert.equal(c["Dev Demo"], undefined); assert.equal(c["Not Here"], undefined);
  assert.equal(backup.count(), 1);
  assert.equal(s.items[PHONE_FILL_FLAG].at, 5);
  assert.ok(!JSON.stringify(s.items[PHONE_FILL_FLAG]).includes("9000000001"), "the note keeps no numbers");
});

test("runs once: a second heartbeat changes nothing", async () => {
  const s = memStore(STATE, { contacts: {} });
  await phoneFillOnce(s, SECRET, okBackup());
  s.items.contacts["Ann Example"].phone = "";
  const backup = okBackup();
  assert.equal(await phoneFillOnce(s, SECRET, backup), null);
  assert.equal(s.items.contacts["Ann Example"].phone, "");
  assert.equal(backup.count(), 0);
});

test("no secret or no roster: nothing done and no flag, so it can run later", async () => {
  const s = memStore(STATE, { contacts: {} });
  assert.equal(await phoneFillOnce(s, undefined, okBackup()), null);
  assert.equal(s.items[PHONE_FILL_FLAG], undefined);
  const empty = memStore(null, {});
  assert.equal(await phoneFillOnce(empty, SECRET, okBackup()), null);
  assert.equal(empty.items[PHONE_FILL_FLAG], undefined);
});

test("a failed backup writes nothing and leaves no flag", async () => {
  const s = memStore(STATE, { contacts: {} });
  await assert.rejects(phoneFillOnce(s, SECRET, async () => ({ ok: false, error: "kv down" })), /backup failed/);
  assert.deepEqual(s.items.contacts, {});
  assert.equal(s.items[PHONE_FILL_FLAG], undefined);
});

test("nothing to fill: no backup, flag still set", async () => {
  const s = memStore(STATE, { contacts: { "Ann Example": { phone: "9000000001" } } });
  const backup = okBackup();
  const r = await phoneFillOnce(s, JSON.stringify({ "Ann Example": "9000000005" }), backup);
  assert.deepEqual(r.filled, []); assert.equal(backup.count(), 0);
  assert.equal(s.items.contacts["Ann Example"].phone, "9000000001");
});

test("a broken secret throws and sets no flag", async () => {
  const s = memStore(STATE, {});
  await assert.rejects(phoneFillOnce(s, "not json", okBackup()), /not JSON/);
  await assert.rejects(phoneFillOnce(s, "[1]", okBackup()), /not a/);
  assert.equal(s.items[PHONE_FILL_FLAG], undefined);
});

test("planFill: exact names only", () => {
  const p = planFill({ "ann example": "9000000001" }, new Set(["Ann Example"]), {});
  assert.deepEqual(p.notOnRoster, ["ann example"]);
});
