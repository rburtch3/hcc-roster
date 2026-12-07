// Nightly backups (src/backup.js, Dec 3): the whole Durable Object store to Workers KV, gzipped, and back.
// The store and KV are in-memory stand-ins with the same calls and limits as Cloudflare's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { runBackup, restoreBackup, listBackups, pruneBackups, readCopy, gunzip, lastBackup, handleBackups, BACKUP_CRON, PART_MAX, NOT_BACKED_UP, istDate } from "../src/backup.js";
import { makeSession } from "../src/hub.js";

const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/ from "\.\/([\w-]+\.js)"/g, (_, f) => " from " + JSON.stringify(new URL("../src/" + f, import.meta.url).href));
const worker = await import("data:text/javascript," + encodeURIComponent(src));

const MiB = 1024 * 1024;
/** ctx.storage: get/put/delete (one key or up to 128), list({ prefix, start, startAfter, end, limit }) in key order. Values are copied. */
function storageMock(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, structuredClone(v)]));
  const many = (n) => { if (n > 128) throw new Error("more than 128 keys in one call"); };
  return {
    m,
    async get(k) { if (Array.isArray(k)) { many(k.length); return new Map(k.filter((x) => m.has(x)).map((x) => [x, structuredClone(m.get(x))])); } return structuredClone(m.get(k)); },
    async put(k, v) { if (k && typeof k === "object") { const e = Object.entries(k); many(e.length); for (const [a, b] of e) m.set(a, structuredClone(b)); } else m.set(k, structuredClone(v)); },
    async delete(k) { if (Array.isArray(k)) { many(k.length); let n = 0; for (const x of k) n += m.delete(x) ? 1 : 0; return n; } return m.delete(k); },
    async list({ prefix = "", start, startAfter, end, limit = Infinity } = {}) {
      const ks = [...m.keys()].sort().filter((k) => k.startsWith(prefix) && (start === undefined || k >= start) && (startAfter === undefined || k > startAfter) && (end === undefined || k < end));
      return new Map(ks.slice(0, limit).map((k) => [k, structuredClone(m.get(k))]));
    },
    dump() { return Object.fromEntries([...m.keys()].sort().map((k) => [k, structuredClone(m.get(k))])); },
  };
}
/** Workers KV: values up to 25 MiB, metadata up to 1024 bytes, list in pages of `page` keys with a cursor. */
function kvMock({ failPut = "", page = 1000 } = {}) {
  const m = new Map();
  const kv = {
    m, puts: 0,
    async put(k, v, o = {}) {
      if (kv.failPut) throw new Error(kv.failPut);
      const value = typeof v === "string" ? new TextEncoder().encode(v) : new Uint8Array(v.buffer ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v);
      if (value.byteLength > 25 * MiB) throw new Error("KV PUT failed: 413 Value length of " + value.byteLength + " exceeds limit of 26214400.");
      if (o.metadata && JSON.stringify(o.metadata).length > 1024) throw new Error("metadata too big");
      kv.puts++; m.set(k, { value, metadata: o.metadata ?? null });
    },
    async get(k, type) { const e = m.get(k); if (!e) return null; return type === "arrayBuffer" ? e.value.slice().buffer : new TextDecoder().decode(e.value); },
    async getWithMetadata(k, type) { const e = m.get(k); return { value: e ? await kv.get(k, type) : null, metadata: e ? e.metadata : null }; },
    async delete(k) { m.delete(k); },
    async list({ prefix = "", cursor } = {}) {
      const ks = [...m.keys()].filter((k) => k.startsWith(prefix)).sort(), at = cursor ? +cursor : 0, s = ks.slice(at, at + page), done = at + page >= ks.length;
      return { keys: s.map((name) => ({ name, metadata: m.get(name).metadata })), list_complete: done, ...(done ? {} : { cursor: String(at + page) }) };
    },
  };
  kv.failPut = failPut;
  return kv;
}

const DAY = 864e5, T = Date.UTC(2026, 11, 2, 20, 30); // 2:00 AM Thursday 3 Dec 2026 in India
const roster = (n = 1) => JSON.stringify({ slots: [{ id: "s1", person: "Ann", team: "Worship", status: "confirmed" }], cfg: { leaders: { Welcome: "Hem" }, people: ["Ann", "Hem", "Sue"] }, n });
function seed() {
  const init = {
    state: roster(), rev: 41, contacts: { Ann: { phone: "9848012345" } }, photos: { Ann: "data:image/jpeg;base64,AAAA" }, emergency: { Ann: { name: "Bo", phone: "1", relation: "brother" } },
    hubLinks: { "u-ann": "Ann", "u-hem": "Hem", "u-sue": "Sue" }, accessReq: { "u-new": { want: "Zed", at: 1 } }, admins: ["info@hyderabadchristiancenter.com"], hubPeople: {},
    waCfg: { on: true, rules: [{ id: "r1" }] }, waLog: { "2026-12-02T08:00:Ann": { day: "2026-12-02", status: "read" } }, waRuns: [{ id: "run1" }], waFired: { "2026-12-02T08:00": { at: 1 } },
    "waMsg:2026-12-02T08:00:Ann": { text: "Hi Ann" }, waTickAt: T - 60000, oldSheetCleared: 1, sessionSecret: "the-real-hmac-key", handoffs: { abc: { v: "cookie", exp: T + 1 } },
  };
  for (let i = 0; i < 1500; i++) init["waMsg:2026-11-" + String(10 + (i % 20)).padStart(2, "0") + "T08:00:P" + i] = { text: "Hi " + i }; // more than one page of list()
  return init;
}

/* ---------- backup and restore ---------- */

test("a backup holds every key except the sign-in key, the app hand-offs and its own note; KV gets gzip with { at, bytes, keys, rev }", async () => {
  const st = storageMock(seed()), kv = kvMock(), before = st.dump();
  const r = await runBackup(st, kv, { now: T, by: "nightly" });
  assert.equal(r.ok, true); assert.equal(r.date, "2026-12-03"); assert.equal(istDate(T), "2026-12-03");
  const e = kv.m.get("backup:2026-12-03");
  assert.deepEqual(e.metadata, { at: T, bytes: e.value.byteLength, keys: Object.keys(before).length - 2, rev: 41 });
  assert.deepEqual([...e.value.slice(0, 2)], [0x1f, 0x8b]); // gzip
  const doc = JSON.parse(await gunzip(e.value));
  assert.equal(doc.roster, "backup"); assert.equal(doc.rev, 41); assert.equal(doc.keys, e.metadata.keys);
  const want = { ...before }; for (const k of NOT_BACKED_UP) delete want[k];
  assert.deepEqual(doc.data, want);
  assert.ok(!JSON.stringify(doc).includes("the-real-hmac-key"));
  assert.deepEqual((await listBackups(kv)).map((b) => [b.date, b.kind, b.at, b.keys]), [["2026-12-03", "nightly", T, Object.keys(want).length]]);
  // the store itself is unchanged, apart from the note of this run
  const after = st.dump(); assert.equal(after.backupLast.ok, true); assert.equal(after.backupLast.bytes, e.value.byteLength); delete after.backupLast;
  assert.deepEqual(after, before);
});

test("backup then restore gives back the identical store; the rev goes up; a copy of now is saved first and undoes it", async () => {
  const st = storageMock(seed()), kv = kvMock();
  await runBackup(st, kv, { now: T });
  const atBackup = st.dump();
  // a day of changes: the roster saved twice, a contact removed, a photo and a new key added, an access request answered
  await st.put({ state: roster(2), rev: 43, photos: { Ann: "x", Sue: "y" }, newThing: [1, 2] }); await st.delete(["contacts", "accessReq"]);
  const changed = st.dump();
  const r = await restoreBackup(st, kv, "2026-12-03", { now: T + DAY });
  assert.equal(r.ok, true); assert.equal(r.rev, 44); assert.equal(r.pre, "pre-restore:" + (T + DAY));
  const now = st.dump();
  assert.equal(now.rev, 44, "rev is above both the current one and the copy's, so every phone loads the restored roster");
  for (const k of ["rev", "backupLast"]) { delete now[k]; delete atBackup[k]; }
  assert.deepEqual(now, atBackup);
  // the copy of how things were just before the restore
  const pre = JSON.parse(await gunzip(await readCopy(kv, "pre-restore:" + (T + DAY))));
  const want = { ...changed }; for (const k of NOT_BACKED_UP) delete want[k];
  assert.deepEqual(pre.data, want);
  assert.deepEqual((await listBackups(kv)).map((b) => b.date), ["pre-restore:" + (T + DAY), "2026-12-03"]);
  // restoring that copy undoes the restore
  const u = await restoreBackup(st, kv, "pre-restore:" + (T + DAY), { now: T + DAY + 5000 });
  assert.equal(u.ok, true); assert.equal(u.rev, 45);
  const back = st.dump(); delete back.rev; delete back.backupLast; delete changed.rev; delete changed.backupLast;
  assert.deepEqual(back, changed);
});

test("a restore keeps today's sign-in key, and the WhatsApp send records as they are now (no reminder goes twice); the reminder settings come back", async () => {
  const st = storageMock(seed()), kv = kvMock();
  await runBackup(st, kv, { now: T });
  await st.put({ sessionSecret: "rotated", waLog: { a: 1, b: 2 }, waFired: { x: 1 }, "waMsg:new": { text: "sent after the backup" }, waRun: { id: "r" }, waCfg: { on: false, rules: [] } });
  const r = await restoreBackup(st, kv, "2026-12-03", { now: T + 1000 });
  assert.equal(r.ok, true);
  const s = st.dump();
  assert.equal(s.sessionSecret, "rotated");
  assert.deepEqual(s.waLog, { a: 1, b: 2 }); assert.deepEqual(s.waFired, { x: 1 }); assert.deepEqual(s["waMsg:new"], { text: "sent after the backup" }); assert.deepEqual(s.waRun, { id: "r" });
  assert.deepEqual(s.waCfg, { on: true, rules: [{ id: "r1" }] });
  assert.ok(s.handoffs); // never backed up, never touched
});

test("restore refuses: no such copy, a bad name, and when the copy of now can't be saved nothing changes", async () => {
  const st = storageMock(seed()), kv = kvMock();
  assert.equal((await restoreBackup(st, kv, "2026-01-01", { now: T })).status, 404);
  assert.equal((await restoreBackup(st, kv, "../x", { now: T })).status, 400);
  assert.equal((await restoreBackup(st, null, "2026-12-03", { now: T })).status, 503);
  await runBackup(st, kv, { now: T });
  await st.put("state", roster(9)); const before = st.dump();
  kv.failPut = "KV is down";
  const r = await restoreBackup(st, kv, "2026-12-03", { now: T + 1 });
  assert.equal(r.ok, false); assert.match(r.error, /nothing was restored: KV is down/);
  const after = st.dump(); delete after.backupLast; delete before.backupLast;
  assert.deepEqual(after, before);
  // not a Roster backup
  kv.failPut = ""; await kv.put("backup:2026-12-04", new Uint8Array(await new Response(new Blob(['{"x":1}']).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()), { metadata: { at: 1 } });
  assert.equal((await restoreBackup(st, kv, "2026-12-04", { now: T })).status, 422);
});

/* ---------- 30 nights ---------- */

test("prune keeps the newest 30 nightly copies (with their parts) and pre-restore copies of the last 30 days", async () => {
  const st = storageMock({ state: roster(), rev: 1 }), kv = kvMock({ page: 7 });
  for (let d = 0; d < 35; d++) await runBackup(st, kv, { now: T + d * DAY, partMax: d === 2 ? 50 : PART_MAX }); // night 3 was split
  assert.ok([...kv.m.keys()].every((k) => !k.startsWith("backup:2026-12-05:")), "the split night's parts went with it");
  const nightly = (await listBackups(kv)).filter((b) => b.kind === "nightly").map((b) => b.date);
  assert.equal(nightly.length, 30);
  assert.equal(nightly[0], istDate(T + 34 * DAY)); assert.equal(nightly[29], istDate(T + 5 * DAY));
  // pre-restore copies: one from 31 days ago goes, one from 29 days ago stays
  const now = T + 35 * DAY;
  await runBackup(st, kv, { now: now - 31 * DAY, name: "pre-restore:" + (now - 31 * DAY), prune: false });
  await runBackup(st, kv, { now: now - 29 * DAY, name: "pre-restore:" + (now - 29 * DAY), prune: false });
  const gone = await pruneBackups(kv, now);
  assert.deepEqual(gone, ["pre-restore:" + (now - 31 * DAY)]);
  assert.equal((await listBackups(kv)).length, 31);
});

/* ---------- over 20 MiB ---------- */

test("a copy over 20 MiB gzipped is split into parts under 25 MiB each; listing, download and restore put it back together", async () => {
  const big = randomBytes(21 * MiB).toString("base64"); // random: gzip only undoes the base64, so about 21 MiB
  const st = storageMock({ state: roster(), rev: 7, photos: { Ann: big } }), kv = kvMock();
  const r = await runBackup(st, kv, { now: T });
  assert.equal(r.ok, true); assert.ok(r.bytes > PART_MAX, "the copy is over 20 MiB: " + r.bytes);
  const idx = kv.m.get("backup:2026-12-03");
  assert.equal(idx.metadata.parts, 2); assert.equal(idx.metadata.bytes, r.bytes);
  assert.equal(kv.m.get("backup:2026-12-03:0").value.byteLength, PART_MAX);
  assert.equal(kv.m.get("backup:2026-12-03:1").value.byteLength, r.bytes - PART_MAX);
  assert.ok([...kv.m.values()].every((e) => e.value.byteLength <= 25 * MiB));
  assert.deepEqual((await listBackups(kv)).map((b) => [b.date, b.parts]), [["2026-12-03", 2]]);
  const store = { backupNow: () => null, getItem: async () => null };
  const dl = await handleBackups(new Request("https://x/api/backups/download?date=2026-12-03"), { BACKUPS: kv }, store, new URL("https://x/api/backups/download?date=2026-12-03"));
  assert.equal(dl.status, 200);
  assert.equal(JSON.parse(await dl.text()).data.photos.Ann, big);
  await st.put("photos", {});
  assert.equal((await restoreBackup(st, kv, "2026-12-03", { now: T + 1 })).ok, true);
  assert.equal(st.m.get("photos").Ann, big);
  // a smaller copy the same night: the old parts go
  await st.put("photos", {});
  await runBackup(st, kv, { now: T + 2 });
  assert.deepEqual([...kv.m.keys()].filter((k) => k.startsWith("backup:2026-12-03")).sort(), ["backup:2026-12-03"]);
  assert.equal(kv.m.get("backup:2026-12-03").metadata.parts, undefined);
});

/* ---------- failures ---------- */

test("a failed backup is noted in backupLast with the error, keeping when the last good one was; lastBackup reads it", async () => {
  const st = storageMock({ state: roster(), rev: 3 }), kv = kvMock();
  assert.equal(await lastBackup({ getItem: async (k) => (await st.get(k)) ?? null }), null);
  await runBackup(st, kv, { now: T });
  kv.failPut = "KV PUT failed: 500 Internal Server Error";
  const r = await runBackup(st, kv, { now: T + DAY });
  assert.deepEqual(r, { ok: false, error: "KV PUT failed: 500 Internal Server Error" });
  const last = await lastBackup({ getItem: async (k) => (await st.get(k)) ?? null });
  assert.deepEqual(last, { at: T + DAY, ok: false, error: "KV PUT failed: 500 Internal Server Error", bytes: 0, date: "2026-12-04", okAt: T });
  // no KV bound at all
  const r2 = await runBackup(st, undefined, { now: T + 2 * DAY });
  assert.equal(r2.ok, false); assert.match(st.m.get("backupLast").error, /BACKUPS/);
  // and a good one after
  kv.failPut = "";
  assert.equal((await runBackup(st, kv, { now: T + 3 * DAY })).ok, true);
  assert.deepEqual(await lastBackup({ getItem: async (k) => (await st.get(k)) ?? null }), { at: T + 3 * DAY, ok: true, error: "", bytes: st.m.get("backupLast").bytes, date: "2026-12-06", okAt: T + 3 * DAY });
});

/* ---------- the Worker: cron and /api/backups ---------- */

function setup() {
  const st = storageMock({ state: JSON.stringify({ slots: [], cfg: { leaders: { Welcome: "Hem" }, pool: { Welcome: ["Hem", "Sue"] }, people: ["Hem", "Sue"] } }), rev: 5, hubLinks: { "u-hem": "Hem", "u-sue": "Sue" } });
  const kv = kvMock(), env = { SESSION_SECRET: "s", HUB_PROJECT_ID: "p", BACKUPS: kv };
  const obj = new worker.RosterStore(); obj.ctx = { storage: st }; obj.env = env; // the stand-in DurableObject class keeps nothing
  env.ROSTER = { idFromName: () => "hcc", get: () => obj };
  return { st, kv, env, obj };
}
const cookie = async (claims) => "roster_session=" + await makeSession("s", { role: "member", teams: [], ...claims });
const ADMIN = { sub: "u-adm", name: "Office", email: "info@hyderabadchristiancenter.com" }, LEADER = { sub: "u-hem", name: "Hem", email: "hem@x.com" }, VOL = { sub: "u-sue", name: "Sue", email: "sue@x.com" };
async function call(env, method, path, who, body) {
  const headers = { "content-type": "application/json" }; if (who) headers.cookie = await cookie(who);
  return worker.default.fetch(new Request("https://x" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
}

test("the 2 AM cron (30 20 * * *) backs up and nothing else; every other cron, */15 included, is still the WhatsApp heartbeat", async () => {
  const calls = [], waits = [], stub = { waTick: async (n) => { calls.push("tick"); return {}; }, backupNow: async (by) => { calls.push("backup:" + by); return { ok: true }; } };
  const env = { ROSTER: { idFromName: () => "hcc", get: () => stub } }, ctx = { waitUntil: (p) => waits.push(p) };
  await worker.default.scheduled({ cron: "30 20 * * *" }, env, ctx); await Promise.all(waits);
  assert.deepEqual(calls, ["backup:nightly"]);
  for (const cron of ["*/15 * * * *", "30 2 * * 3", "0 14 * * 6"]) await worker.default.scheduled({ cron }, env, ctx);
  await Promise.all(waits);
  assert.deepEqual(calls, ["backup:nightly", "tick", "tick", "tick"]);
  assert.equal(BACKUP_CRON, "30 20 * * *");
  const cfg = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  assert.deepEqual(cfg.triggers.crons, ["*/15 * * * *", "30 20 * * *"]);
  assert.deepEqual(cfg.kv_namespaces.find((k) => k.binding === "BACKUPS"), { binding: "BACKUPS", id: "56627cf8a9844da785e127843857b447" });
  // the real nightly run, through the Durable Object
  const s = setup(), w2 = [];
  await worker.default.scheduled({ cron: BACKUP_CRON }, s.env, { waitUntil: (p) => w2.push(p) }); await Promise.all(w2);
  assert.equal((await listBackups(s.kv)).length, 1);
  assert.equal((await s.obj.lastBackup()).ok, true);
});

test("/api/backups is for admins only: signed out, a volunteer and a team leader get 403 on every route", async () => {
  const { env, kv, st } = setup();
  const routes = [["GET", "/api/backups"], ["GET", "/api/backups/last"], ["POST", "/api/backups/now", {}], ["GET", "/api/backups/download?date=2026-12-03"], ["POST", "/api/backups/restore", { date: "2026-12-03", confirm: "RESTORE" }]];
  for (const who of [null, VOL, LEADER]) for (const [m, p, b] of routes) assert.equal((await call(env, m, p, who, b)).status, 403, (who ? who.name : "signed out") + " " + m + " " + p);
  assert.equal(kv.m.size, 0); assert.equal(st.m.has("backupLast"), false);
});

test("an admin backs up now, lists, downloads and restores through /api/backups", async () => {
  const { env, st, kv } = setup();
  let r = await call(env, "GET", "/api/backups", ADMIN); assert.equal(r.status, 200); assert.deepEqual(await r.json(), []);
  r = await call(env, "POST", "/api/backups/now", ADMIN, {}); assert.equal(r.status, 200);
  const made = await r.json(); assert.equal(made.ok, true); assert.equal(made.date, istDate(Date.now()));
  const list = await (await call(env, "GET", "/api/backups", ADMIN)).json();
  assert.equal(list.length, 1); assert.deepEqual(Object.keys(list[0]).slice(0, 5), ["date", "kind", "at", "bytes", "keys"]);
  assert.equal(list[0].date, made.date); assert.equal(list[0].bytes, made.bytes);
  const last = await (await call(env, "GET", "/api/backups/last", ADMIN)).json(); assert.equal(last.ok, true); assert.equal(last.bytes, made.bytes);
  const dl = await call(env, "GET", "/api/backups/download?date=" + made.date, ADMIN);
  assert.equal(dl.status, 200); assert.match(dl.headers.get("content-type"), /^application\/json/); assert.match(dl.headers.get("content-disposition"), new RegExp("attachment; filename=\"roster-backup-" + made.date + ".json\""));
  const doc = await dl.json(); assert.equal(doc.rev, 5); assert.deepEqual(doc.data.hubLinks, { "u-hem": "Hem", "u-sue": "Sue" });
  assert.equal((await call(env, "GET", "/api/backups/download?date=2026-01-01", ADMIN)).status, 404);
  assert.equal((await call(env, "GET", "/api/backups/download?date=nope", ADMIN)).status, 400);
  // restore: RESTORE must be typed
  await st.put({ state: JSON.stringify({ slots: [{ id: "new" }] }), rev: 6 });
  assert.equal((await call(env, "POST", "/api/backups/restore", ADMIN, { date: made.date })).status, 400);
  assert.equal((await call(env, "POST", "/api/backups/restore", ADMIN, { date: made.date, confirm: "restore" })).status, 400);
  assert.equal((await call(env, "POST", "/api/backups/restore", ADMIN, { date: "2026-01-01", confirm: "RESTORE" })).status, 404);
  r = await call(env, "POST", "/api/backups/restore", ADMIN, { date: made.date, confirm: "RESTORE" });
  assert.equal(r.status, 200); const done = await r.json(); assert.equal(done.ok, true); assert.equal(done.rev, 7); assert.match(done.pre, /^pre-restore:\d+$/);
  const state = await (await call(env, "GET", "/api/state", ADMIN)).json();
  assert.equal(state.rev, 7); assert.deepEqual(state.data.slots, []);
  assert.deepEqual((await (await call(env, "GET", "/api/backups", ADMIN)).json()).map((b) => b.kind), ["pre-restore", "nightly"]);
  assert.ok(kv.m.has("backup:" + done.pre));
  // without KV the routes say so
  delete env.BACKUPS; assert.equal((await call(env, "GET", "/api/backups", ADMIN)).status, 503);
  for (const k of ["backupNow", "backupRestore", "lastBackup"]) assert.equal(typeof worker.RosterStore.prototype[k], "function", k);
});
