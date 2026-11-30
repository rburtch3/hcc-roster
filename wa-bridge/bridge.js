// Roster's WhatsApp bridge (Baileys), for testing the serve reminders before the official WhatsApp Cloud API is set up.
// Owner, Nov 30: "use https://baileys.wiki/ for now as we test this reminder function".
//
// Roster works out who gets a reminder and when (Wednesday 08:00, Saturday 19:30 India time). This program runs on a
// computer that stays on, keeps a WhatsApp number linked (like WhatsApp Web), collects the reminders from Roster, sends
// them one at a time with a pause in between, and tells Roster how each one went. Nothing is sent unless Roster hands it out.
//
//   1. In wa-bridge/.env put:   WA_BRIDGE_TOKEN=<the same long random text saved in Cloudflare as WA_BRIDGE_TOKEN>
//      optional:                ROSTER_URL=https://hcc-roster.flat-glade-359b.workers.dev
//   2. npm install, then:       node bridge.js
//   3. First time: scan the QR with the bot phone (WhatsApp > Settings > Linked devices > Link a device).
//
// Use a spare number, never the church's main one: WhatsApp's terms don't allow unofficial clients and can ban the number.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const HERE = new URL(".", import.meta.url);
try { // wa-bridge/.env, if there is one
  for (const line of fs.readFileSync(new URL(".env", HERE), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}
const ROSTER = (process.env.ROSTER_URL || "https://hcc-roster.flat-glade-359b.workers.dev").replace(/\/+$/, "");
const TOKEN = process.env.WA_BRIDGE_TOKEN || "";
const GAP = [Number(process.env.GAP_MIN_S) || 20, Number(process.env.GAP_MAX_S) || 45]; // seconds between sends
const CAP = Number(process.env.DAILY_CAP) || 80; // most messages in one day
const POLL_MS = (Number(process.env.POLL_S) || 60) * 1000;
const FAKE = process.env.WA_FAKE === "1"; // tests only: pretends to be WhatsApp
if (!TOKEN) { console.log("Put WA_BRIDGE_TOKEN in wa-bridge/.env (the same value as in Cloudflare), then run again."); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false }), "·", ...a);
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

/* what this computer has sent, so a crash between sending and telling Roster never sends the same reminder twice */
const LEDGER = new URL("sent.jsonl", HERE), ledger = new Map();
let ledgerText = ""; try { ledgerText = fs.readFileSync(LEDGER, "utf8"); } catch {}
for (const l of ledgerText.split("\n")) { if (!l.trim()) continue; try { const e = JSON.parse(l); if (e && e.key) ledger.set(e.key, { ...ledger.get(e.key), ...e }); } catch { /* a damaged line (a crash mid-write) is skipped, not the rest */ } }
if (ledgerText && !ledgerText.endsWith("\n")) fs.appendFileSync(LEDGER, "\n");
function note(e) { ledger.set(e.key, { ...ledger.get(e.key), ...e }); fs.appendFileSync(LEDGER, JSON.stringify(e) + "\n"); }
const sentToday = () => [...ledger.values()].filter((e) => e.day === today() && e.ok).length;

async function roster(path, body) {
  const r = await fetch(ROSTER + "/api/wa/bridge/" + path, { method: "POST", headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(30000) });
  if (r.status === 401) throw new Error("Roster refused the token: check WA_BRIDGE_TOKEN here and in Cloudflare");
  if (!r.ok) throw new Error("Roster answered " + r.status);
  return r.json();
}

/* ---------- WhatsApp ---------- */
let sock = null, connected = false, me = "", retry = 0;
/* stops for good, after telling Roster why (the note reaches the admin screen) */
async function stop(code, msg, noteText) { say(msg); await roster("seen", { connected: false, note: noteText }).catch(() => {}); process.exit(code); }
async function connect() {
  if (FAKE) { let n = 0; sock = { onWhatsApp: async (j) => [{ exists: !/99$/.test(j), jid: j + "@s.whatsapp.net" }], sendMessage: async (jid, m) => { say("FAKE send to", jid, JSON.stringify(m.text)); return { key: { id: "FAKE" + (++n) } }; } }; connected = true; me = "fake"; return; }
  const { default: makeWASocket, DisconnectReason, useMultiFileAuthState, Browsers } = await import("@whiskeysockets/baileys");
  const { default: qrcode } = await import("qrcode-terminal");
  const { default: P } = await import("pino");
  const { state, saveCreds } = await useMultiFileAuthState(fileURLToPath(new URL("auth", HERE)));
  sock = makeWASocket({ auth: state, logger: P({ level: "silent" }), browser: Browsers.macOS("Roster reminders"), markOnlineOnConnect: false, syncFullHistory: false });
  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) { say("Scan this with the bot phone: WhatsApp > Settings > Linked devices > Link a device"); qrcode.generate(qr, { small: true }); }
    if (connection === "open") { connected = true; retry = 0; me = (sock.user && sock.user.id) || ""; say("WhatsApp connected as", me); }
    if (connection === "close") {
      connected = false; const code = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output && lastDisconnect.error.output.statusCode;
      if (code === DisconnectReason.loggedOut) return stop(3, "WhatsApp logged this computer out (401). Delete the wa-bridge/auth folder and run again to link.", "logged out: link again");
      if (code === DisconnectReason.connectionReplaced) return stop(4, "Another copy of the bridge (or WhatsApp Web) took over this number (440). Run only one bridge.", "replaced by another session");
      if (code === DisconnectReason.forbidden) return stop(5, "WhatsApp refused this number (403). It may be banned. Check the bot phone.", "WhatsApp refused the number (403)");
      if (code === DisconnectReason.restartRequired) { retry = 0; return connect().catch((e) => say("connect failed:", e.message)); }
      const wait = Math.min(5000 * 2 ** retry++, 5 * 60000); /* 5 s, 10 s, 20 s ... up to 5 minutes */
      say("WhatsApp connection closed (" + code + "), connecting again in " + Math.round(wait / 1000) + " s");
      roster("seen", { connected: false, note: "connection closed (" + code + "), retrying" }).catch(() => {});
      setTimeout(() => connect().catch((e) => say("connect failed:", e.message)), wait);
    }
  });
}

/* ---------- the work ---------- */
async function report(key) { const e = ledger.get(key); await roster("done", { key, ok: !!e.ok, id: e.id || "", error: e.error || "" }); note({ key, acked: true }); }
async function sendOne(it) {
  const had = ledger.get(it.key);
  if (had && had.ok) return report(it.key); // sent before a crash: just tell Roster, never send twice
  const [hit] = (await sock.onWhatsApp(it.to)) || [];
  if (!hit || !hit.exists) { note({ key: it.key, day: today(), ok: false, error: "not on WhatsApp" }); say("not on WhatsApp:", it.to); return report(it.key); }
  const wait = lastSendAt + (GAP[0] + Math.random() * (GAP[1] - GAP[0])) * 1000 - Date.now();
  if (wait > 0) await sleep(wait); /* a pause before every message, also the first of the next batch */
  if (!connected) throw new Error("WhatsApp disconnected before sending");
  const m = await sock.sendMessage(hit.jid, { text: it.text }); lastSendAt = Date.now();
  note({ key: it.key, day: today(), ok: true, id: (m && m.key && m.key.id) || "" }); say("sent", it.key);
  return report(it.key);
}
let busy = false, lastSendAt = 0;
async function tick() {
  if (busy) return; busy = true;
  try {
    for (const [key, e] of ledger) if (!e.acked && e.day) await report(key).catch(() => {}); // reports Roster missed
    if (!connected) { await roster("seen", { connected: false, note: "WhatsApp not connected" }); return; }
    if (sentToday() >= CAP) { await roster("seen", { connected: true, me, note: "daily limit of " + CAP + " reached" }); return; }
    const { items = [] } = await roster("claim", { max: 3, me });
    for (let i = 0; i < items.length; i++) {
      if (!connected || sentToday() >= CAP) break; // the rest go back to Roster after 10 minutes
      await sendOne(items[i]);
    }
    if (items.length) setTimeout(tick, 1000); // more may be waiting
  } catch (e) { say("problem:", e.message); }
  finally { busy = false; }
}

say("Roster WhatsApp bridge for", ROSTER, FAKE ? "(FAKE WhatsApp, test mode)" : "");
await connect();
await tick();
setInterval(tick, POLL_MS);
