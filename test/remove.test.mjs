import { test } from "node:test";
import assert from "node:assert/strict";
import { removeFromState, removeFromItems, handleRemovePerson } from "../src/remove.js";
import { listBackups, pruneBackups, isBackupName } from "../src/backup.js";
import * as hub from "../src/hub.js";

const T = Date.parse("2026-12-03T06:00:00Z"); // India date 2026-12-03
function memStore(state, items = {}, backupOk = true) {
  let rev = 3, text = JSON.stringify(state); const it = { ...items }, backups = [];
  return { async get() { return { rev, data: text }; }, async put(b, t) { if (b !== rev) return { ok: false, rev }; text = t; rev++; return { ok: true, rev }; },
    async getItem(k) { return it[k] ?? null; }, async putItem(k, v) { it[k] = v; },
    async backupAs(name, by) { if (!backupOk) return { ok: false, error: "no KV" }; backups.push({ name, by, text }); return { ok: true }; },
    state: () => JSON.parse(text), items: it, backups, bumpRev() { rev++; } };
}
const env = { HUB_PROJECT_ID: "p", SESSION_SECRET: "test-secret" };
const cookie = async (claims) => "roster_session=" + (await hub.makeSession("test-secret", claims));
const ADMIN = { sub: "a", name: "Office", role: "member", email: "info@hyderabadchristiancenter.com" };
const VOL = { sub: "v", name: "v", role: "member", email: "v@x.test" };
const req = (c, body) => new Request("https://x/api/person/remove", { method: "POST", headers: { cookie: c, "content-type": "application/json" }, body: JSON.stringify(body) });

const STATE = () => ({
  cfg: { people: ["Asha", "Ben", "Cara"], pool: { Media: ["Ben", "Cara"], Worship: ["Ben"] }, leaders: { Media: "Ben", Worship: "Asha" }, roles: {} },
  services: [{ id: "s1", date: "2026-11-30" }, { id: "s2", date: "2026-12-03" }, { id: "s3", date: "2026-12-10" }],
  slots: [{ id: "a", sid: "s1", person: "Ben", status: "confirmed" }, { id: "b", sid: "s2", person: "Ben", status: "pending" },
    { id: "c", sid: "s3", person: "Ben", status: "confirmed" }, { id: "d", sid: "s3", person: "Cara", status: "confirmed" }],
  blockouts: { Ben: [{ fromIso: "2026-12-20" }], Cara: [] }, regularBy: { Ben: {} }, settingsBy: { Ben: { wa: true } }, levels: { Ben: "leader" },
  requests: [{ id: "r1", from: "Ben" }],
});

test("removeFromState: lists, leaders, spots from today on, per-person maps; past spots keep the name", () => {
  const { data, opened } = removeFromState(STATE(), "Ben", "2026-12-03");
  assert.deepEqual(data.cfg.people, ["Asha", "Cara"]);
  assert.deepEqual(data.cfg.pool, { Media: ["Cara"], Worship: [] });
  assert.deepEqual(data.cfg.leaders, { Worship: "Asha" });
  assert.equal(opened, 2);
  assert.deepEqual(data.slots.map((x) => [x.id, x.person, x.status]), [["a", "Ben", "confirmed"], ["b", null, "open"], ["c", null, "open"], ["d", "Cara", "confirmed"]]);
  assert.ok(!("Ben" in data.blockouts) && "Cara" in data.blockouts);
  assert.ok(!("Ben" in data.regularBy) && !("Ben" in data.settingsBy) && !("Ben" in data.levels));
  assert.deepEqual(data.requests, [{ id: "r1", from: "Ben" }]);
});

test("removeFromItems: contacts, photos, emergency, sign-in links and requests for the name", () => {
  const out = removeFromItems({ contacts: { Ben: { phone: "1" }, Cara: {} }, photos: { Cara: "x" }, emergency: { Ben: {} },
    hubLinks: { u1: "Ben", u2: "Cara", u3: "Ben" }, accessReq: { u9: { want: "Ben" }, u8: { want: "Dev" } } }, "Ben");
  assert.deepEqual(out, { contacts: { Cara: {} }, emergency: {}, hubLinks: { u2: "Cara" }, accessReq: { u8: { want: "Dev" } } });
});

test("only admins remove; the name must be confirmed; unknown names are 404", async () => {
  const s = memStore(STATE());
  assert.equal((await handleRemovePerson(req(await cookie(VOL), { name: "Ben", confirm: "Ben" }), s, env, T)).status, 403);
  const adm = await cookie(ADMIN);
  assert.equal((await handleRemovePerson(req(adm, { name: "Ben" }), s, env, T)).status, 400);
  assert.equal((await handleRemovePerson(req(adm, { name: "Ben", confirm: "Cara" }), s, env, T)).status, 400);
  assert.equal((await handleRemovePerson(req(adm, { name: "Zed", confirm: "Zed" }), s, env, T)).status, 404);
  assert.equal(s.backups.length, 0); assert.deepEqual(s.state(), STATE());
});

test("an admin removes a person: a copy is saved first, then the roster and side items change", async () => {
  const s = memStore(STATE(), { contacts: { Ben: { phone: "1" }, Cara: { phone: "2" } }, hubLinks: { u1: "Ben" }, photos: { Ben: "x" } });
  const r = await handleRemovePerson(req(await cookie(ADMIN), { name: "Ben", confirm: "Ben" }), s, env, T);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j, { ok: true, rev: 4, opened: 2, backup: "pre-remove:" + T });
  assert.equal(s.backups.length, 1); assert.equal(s.backups[0].by, "Ben"); assert.deepEqual(JSON.parse(s.backups[0].text), STATE());
  assert.deepEqual(s.state().cfg.people, ["Asha", "Cara"]);
  assert.deepEqual(s.items.contacts, { Cara: { phone: "2" } }); assert.deepEqual(s.items.hubLinks, {}); assert.deepEqual(s.items.photos, {});
});

test("no copy, no removal", async () => {
  const s = memStore(STATE(), { contacts: { Ben: { phone: "1" } } }, false);
  const r = await handleRemovePerson(req(await cookie(ADMIN), { name: "Ben", confirm: "Ben" }), s, env, T);
  assert.equal(r.status, 503); assert.deepEqual(s.state(), STATE()); assert.deepEqual(s.items.contacts, { Ben: { phone: "1" } });
});

test("pre-remove copies: valid names, listed with who, pruned after 30 days like pre-restore", async () => {
  assert.ok(isBackupName("pre-remove:" + T)); assert.ok(!isBackupName("pre-removed:" + T));
  const kv = new Map(), meta = new Map();
  const KV = { async put(k, v, o) { kv.set(k, v); meta.set(k, (o && o.metadata) || null); }, async get(k) { return kv.get(k) ?? null; }, async delete(k) { kv.delete(k); meta.delete(k); },
    async list({ prefix = "", cursor } = {}) { return { keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name, metadata: meta.get(name) })), list_complete: true }; } };
  const DAY = 864e5;
  await KV.put("backup:pre-remove:" + (T - 31 * DAY), "x", { metadata: { at: T - 31 * DAY, bytes: 1, keys: 1, rev: 1, by: "Old" } });
  await KV.put("backup:pre-remove:" + T, "x", { metadata: { at: T, bytes: 1, keys: 1, rev: 1, by: "Ben" } });
  const list = await listBackups(KV);
  assert.deepEqual(list.map((b) => [b.kind, b.by]), [["pre-remove", "Ben"], ["pre-remove", "Old"]]);
  assert.deepEqual(await pruneBackups(KV, T), ["pre-remove:" + (T - 31 * DAY)]);
});
