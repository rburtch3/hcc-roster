// Nightly backups of everything Roster keeps (owner, Dec 3: "back up the roster data every night").
// Every night at 2:00 AM India time (the cron BACKUP_CRON, 20:30 UTC) the Durable Object copies all of its storage into
// one JSON document, gzips it and saves it in Workers KV (binding BACKUPS) under "backup:YYYY-MM-DD" (India date), with
// metadata { at, bytes, keys, rev }. A copy over 20 MiB (KV takes at most 25 MiB a value) is split into parts
// "backup:DATE:0".."backup:DATE:n-1"; the "backup:DATE" key then holds { parts } and its metadata says parts: n.
// The newest 30 nightly copies are kept. Before a restore, a copy of how things are right then is saved as
// "backup:pre-restore:<ms>" (kept 30 days), so a restore can itself be undone from the same list.
// Each run, good or bad, is noted in the store under "backupLast" ({ at, ok, error, bytes, ... }); lastBackup() reads it.
//
// What is in a copy: every key in the store (the roster "state" and its "rev", contacts, photos, emergency, hubLinks,
// accessReq, admins, hubPeople, waCfg, waLog, waRuns, waMsg:*, ...), except
//   sessionSecret  the key that signs everyone's sign-in: a downloaded copy must not let anyone forge a sign-in, and a
//                  restore keeps today's key so nobody is signed out;
//   handoffs       sign-ins waiting 10 minutes for the installed app (they hold session cookies), stale by any restore;
//   backupLast     this file's own note of the last run.
// A restore also keeps the WhatsApp reminders' send records as they are now (every "wa..." key except the settings,
// waCfg): putting back an older send log would make Roster forget messages it already sent and send them again.

export const BACKUP_CRON = "30 20 * * *";
export const KEEP_NIGHTS = 30;
export const PRE_KEEP_MS = 30 * 864e5;
export const PART_MAX = 20 * 1024 * 1024;
export const NOT_BACKED_UP = ["sessionSecret", "handoffs", "backupLast"];
const PREFIX = "backup:";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, PRE_RE = /^pre-(restore|remove):\d{10,16}$/;
/** A copy's name as the API takes it: an India date, pre-restore:<ms>, or pre-remove:<ms> (before a person was removed). */
export const isBackupName = (s) => typeof s === "string" && (DATE_RE.test(s) || PRE_RE.test(s));
/** Kept as they are now by a restore (see the top of this file). */
export const keptOnRestore = (k) => NOT_BACKED_UP.includes(k) || (k.startsWith("wa") && k !== "waCfg");
export const istDate = (ms) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);

/* ---------- gzip ---------- */
export async function gzip(text) { return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()); }
export async function gunzip(bytes) { return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text(); }

/* ---------- the Durable Object's storage (ctx.storage: list, get, put, delete) ---------- */
/** Every key and value in the store, in key order, read in pages of 1000. */
export async function readAll(storage) {
  const out = {}; let after;
  for (;;) {
    const opt = { limit: 1000 }; if (after !== undefined) opt.startAfter = after;
    const page = await storage.list(opt);
    for (const [k, v] of page) { out[k] = v; after = k; }
    if (page.size < 1000) return out;
  }
}

/* ---------- Workers KV ---------- */
async function kvKeys(kv, prefix) {
  const out = []; let cursor;
  do { const r = await kv.list({ prefix, cursor }); out.push(...r.keys); cursor = r.list_complete ? undefined : r.cursor; } while (cursor);
  return out;
}
/** Saves the gzipped copy under backup:<name>, in parts when it is over partMax; parts left from an older copy go. */
async function writeCopy(kv, name, gz, meta, partMax) {
  const key = PREFIX + name, old = (await kvKeys(kv, key + ":")).map((k) => k.name);
  let parts = 0;
  if (gz.byteLength > partMax) {
    parts = Math.ceil(gz.byteLength / partMax);
    for (let i = 0; i < parts; i++) await kv.put(key + ":" + i, gz.slice(i * partMax, (i + 1) * partMax));
    // the index last, so a list never shows a copy whose parts aren't all there
    await kv.put(key, JSON.stringify({ parts }), { metadata: { ...meta, parts } });
  } else await kv.put(key, gz, { metadata: meta });
  for (const k of old) { const i = k.slice(key.length + 1); if (!(/^\d+$/.test(i) && +i < parts)) await kv.delete(k); }
}
/** The gzipped bytes of backup:<name> (its parts joined), or null. */
export async function readCopy(kv, name) {
  const key = PREFIX + name, { value, metadata } = await kv.getWithMetadata(key, "arrayBuffer");
  if (value === null || value === undefined) return null;
  if (!metadata || !metadata.parts) return new Uint8Array(value);
  const bufs = [];
  for (let i = 0; i < metadata.parts; i++) { const b = await kv.get(key + ":" + i, "arrayBuffer"); if (!b) throw new Error("part " + i + " of " + name + " is missing"); bufs.push(new Uint8Array(b)); }
  const out = new Uint8Array(bufs.reduce((n, b) => n + b.byteLength, 0)); let at = 0;
  for (const b of bufs) { out.set(b, at); at += b.byteLength; }
  return out;
}
/** The copies, newest first: [{ date, at, bytes, keys, rev, parts?, kind }]; date is the name the API takes. */
export async function listBackups(kv) {
  const out = [];
  for (const k of await kvKeys(kv, PREFIX)) {
    const name = k.name.slice(PREFIX.length); if (!isBackupName(name)) continue; // parts are listed under their copy
    const m = k.metadata || {};
    out.push({ date: name, kind: DATE_RE.test(name) ? "nightly" : name.startsWith("pre-remove:") ? "pre-remove" : "pre-restore", at: m.at || 0, bytes: m.bytes || 0, keys: m.keys || 0, rev: m.rev || 0, ...(m.by ? { by: m.by } : {}), ...(m.parts ? { parts: m.parts } : {}) });
  }
  return out.sort((a, b) => b.at - a.at || (a.date < b.date ? 1 : -1));
}
async function dropCopy(kv, name) { for (const k of await kvKeys(kv, PREFIX + name + ":")) await kv.delete(k.name); await kv.delete(PREFIX + name); }
/** Keeps the newest `keep` nightly copies and the pre-restore and pre-remove copies of the last 30 days. Returns the names dropped. */
export async function pruneBackups(kv, now, keep = KEEP_NIGHTS) {
  const all = await listBackups(kv), gone = [];
  const nightly = all.filter((b) => b.kind === "nightly").sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const b of nightly.slice(keep)) gone.push(b.date);
  for (const b of all) if (b.kind !== "nightly" && b.at < now - PRE_KEEP_MS) gone.push(b.date);
  for (const n of gone) await dropCopy(kv, n);
  return gone;
}

/* ---------- a backup ---------- */
/**
 * Copies the whole store to KV as backup:<name> (default: today's India date) and notes the run in "backupLast".
 * Never throws: returns { ok: true, date, at, bytes, keys, rev } or { ok: false, error }.
 */
export async function runBackup(storage, kv, { now = Date.now(), name = istDate(now), prune = true, partMax = PART_MAX, by = "" } = {}) {
  let prev = null; try { prev = (await storage.get("backupLast")) || null; } catch {}
  try {
    if (!kv) throw new Error("the backup store (KV binding BACKUPS) isn't set up");
    const all = await readAll(storage), data = {};
    for (const k of Object.keys(all)) if (!NOT_BACKED_UP.includes(k)) data[k] = all[k];
    const keys = Object.keys(data).length, rev = data.rev ?? 0;
    const text = JSON.stringify({ roster: "backup", v: 1, date: name, at: now, rev, keys, data });
    const gz = await gzip(text), meta = { at: now, bytes: gz.byteLength, keys, rev, ...(by && name.startsWith("pre-remove:") ? { by: String(by).slice(0, 120) } : {}) /* who was removed */ };
    await writeCopy(kv, name, gz, meta, partMax);
    if (prune) await pruneBackups(kv, now);
    const r = { ok: true, date: name, at: now, bytes: gz.byteLength, keys, rev };
    await storage.put("backupLast", { ...r, error: "", okAt: now, by });
    return r;
  } catch (e) {
    const error = String((e && e.message) || e).slice(0, 300);
    try { await storage.put("backupLast", { ok: false, at: now, error, date: name, bytes: 0, okAt: (prev && prev.okAt) || null, by }); } catch {}
    console.log("Roster backup " + name + " failed: " + error);
    return { ok: false, error };
  }
}

/* ---------- a restore ---------- */
/**
 * Puts the copy backup:<name> back in place of everything in the store. A copy of now is saved first (pre-restore:<ms>);
 * if that fails, nothing changes. The roster's rev goes above both the current one and the copy's, so every phone
 * loads the restored roster. Returns { ok, rev, pre, keys } or { ok: false, error, status }.
 */
export async function restoreBackup(storage, kv, name, { now = Date.now(), partMax = PART_MAX } = {}) {
  if (!kv) return { ok: false, status: 503, error: "the backup store (KV binding BACKUPS) isn't set up" };
  if (!isBackupName(name)) return { ok: false, status: 400, error: "no such backup" };
  let doc;
  try {
    const bytes = await readCopy(kv, name);
    if (!bytes) return { ok: false, status: 404, error: "no such backup" };
    doc = JSON.parse(await gunzip(bytes));
  } catch (e) { return { ok: false, status: 500, error: "couldn't read that backup: " + String((e && e.message) || e).slice(0, 200) }; }
  if (!doc || doc.roster !== "backup" || !doc.data || typeof doc.data !== "object" || Array.isArray(doc.data)) return { ok: false, status: 422, error: "that isn't a Roster backup" };
  const pre = "pre-restore:" + now, saved = await runBackup(storage, kv, { now, name: pre, prune: false, partMax, by: "restore" });
  if (!saved.ok) return { ok: false, status: 500, error: "couldn't save a copy of now first, so nothing was restored: " + saved.error };
  const cur = await readAll(storage);
  const rev = Math.max(Number(cur.rev) || 0, Number(doc.data.rev) || 0) + 1;
  const drop = Object.keys(cur).filter((k) => !keptOnRestore(k) && !(k in doc.data));
  const put = {}; for (const k of Object.keys(doc.data)) if (!keptOnRestore(k)) put[k] = doc.data[k];
  put.rev = rev;
  // storage calls only from here on (no other awaits), so the Durable Object commits them together
  for (let i = 0; i < drop.length; i += 128) await storage.delete(drop.slice(i, i + 128));
  const ks = Object.keys(put);
  for (let i = 0; i < ks.length; i += 128) await storage.put(Object.fromEntries(ks.slice(i, i + 128).map((k) => [k, put[k]])));
  return { ok: true, date: name, rev, pre, keys: ks.length };
}

/** The last backup run, for the alerts: { at, ok, error, bytes, date, okAt } (okAt: the last one that worked), or null. */
export async function lastBackup(store) {
  const b = await store.getItem("backupLast");
  return b ? { at: b.at || 0, ok: !!b.ok, error: b.error || "", bytes: b.bytes || 0, date: b.date || "", okAt: b.okAt || null } : null;
}

/* ---------- /api/backups (admins only: the Worker checks before calling this) ---------- */
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
/**
 * GET  /api/backups                         [{ date, at, bytes, keys, kind }], newest first
 * GET  /api/backups/last                    the last run: { at, ok, error, bytes, date, okAt } or null
 * POST /api/backups/now                     backs up now (today's copy is replaced)
 * GET  /api/backups/download?date=          the copy as a JSON file
 * POST /api/backups/restore { date, confirm: "RESTORE" }   saves a copy of now, then puts that copy back
 * store is the Durable Object (backupNow, backupRestore, getItem).
 */
export async function handleBackups(request, env, store, url) {
  const p = url.pathname.replace(/\/+$/, ""), kv = env.BACKUPS, m = request.method;
  if (p === "/api/backups") {
    if (m !== "GET") return new Response("Method not allowed", { status: 405 });
    if (!kv) return json({ error: "Backups aren't set up." }, 503);
    return json(await listBackups(kv));
  }
  if (p === "/api/backups/last") { if (m !== "GET") return new Response("Method not allowed", { status: 405 }); return json(await lastBackup(store)); }
  if (p === "/api/backups/now") {
    if (m !== "POST") return new Response("Method not allowed", { status: 405 });
    const r = await store.backupNow("admin"); return json(r, r.ok ? 200 : 500);
  }
  if (p === "/api/backups/download") {
    if (m !== "GET") return new Response("Method not allowed", { status: 405 });
    if (!kv) return json({ error: "Backups aren't set up." }, 503);
    const name = url.searchParams.get("date") || "";
    if (!isBackupName(name)) return json({ error: "date must be like 2026-12-03" }, 400);
    const gz = await readCopy(kv, name);
    if (!gz) return json({ error: "No backup for " + name }, 404);
    const file = "roster-backup-" + name.replace("pre-restore:", "before-restore-").replace("pre-remove:", "before-remove-") + ".json";
    return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip")), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": 'attachment; filename="' + file + '"', "cache-control": "no-store" } });
  }
  if (p === "/api/backups/restore") {
    if (m !== "POST") return new Response("Method not allowed", { status: 405 });
    let b; try { b = await request.json(); } catch { return json({ ok: false, error: "Bad JSON" }, 400); }
    if (!b || b.confirm !== "RESTORE") return json({ ok: false, error: 'Type RESTORE to confirm.' }, 400);
    if (!isBackupName(b.date)) return json({ ok: false, error: "date must be like 2026-12-03" }, 400);
    const r = await store.backupRestore(b.date);
    return json(r, r.ok ? 200 : r.status || 500);
  }
  return json({ error: "Not found" }, 404);
}
