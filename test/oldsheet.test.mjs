// The Google Sheet sync was removed (Dec 2). Its saved data is deleted once, by the first WhatsApp heartbeat after the deploy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8")
  .replace('import { DurableObject } from "cloudflare:workers";', "class DurableObject {}")
  .replace(/"\.\/(sevenshifts|hub|hubpeople|auth|rename|remove|cards|interests|suggest|gsheet|addsvc|phonefill|merge|extend|wanotice|gapalert|wa|backup|alerts)\.js"/g, (m, n) => JSON.stringify(new URL("../src/" + n + ".js", import.meta.url).href));
const worker = await import("data:text/javascript," + encodeURIComponent(src));
const { dropOldSheetData } = worker;
// what src/sheets.js kept (the code is gone; the names are from its last version) and the done flag
const OLD_SHEET_KEYS = ["sheetCfg", "sheetBase", "sheetIssues", "sheetUnmatched", "sheetNotes", "sheetDiffs", "sheetLog", "sheetUndo",
  "sheetHeld", "sheetRuns", "sheetStatus", "sheetLock", "sheetKeyErr", "gTok"];
const OLD_SHEET_DONE = "oldSheetCleared";

// Same contract as RosterStore.
function mem() {
  const items = {};
  return {
    getItem: async (k) => items[k] ?? null,
    putItem: async (k, v) => { items[k] = v; },
    listKeys: async (prefix) => Object.keys(items).filter((k) => k.startsWith(prefix)).sort(),
    deleteKeys: async (keys) => { for (const k of keys) delete items[k]; },
    items,
  };
}
const KEEP = { state: "{}", rev: 3, contacts: { Ann: { phone: "9000000000" } }, waCfg: { on: true }, waLog: {}, hubPeople: {}, photos: {} };

test("every key the sheet sync kept goes, and any other sheet… key; nothing else is touched", async () => {
  const s = mem();
  Object.assign(s.items, structuredClone(KEEP));
  for (const k of OLD_SHEET_KEYS) s.items[k] = { x: 1 };
  s.items.sheetSomethingOld = [1];
  assert.equal(await dropOldSheetData(s), true);
  assert.deepEqual(Object.keys(s.items).sort(), [...Object.keys(KEEP), OLD_SHEET_DONE].sort());
  for (const k of Object.keys(KEEP)) assert.deepEqual(s.items[k], KEEP[k], k);
});

test("it runs once: after the flag is saved, it reads one key and deletes nothing", async () => {
  const s = mem(); s.items.sheetCfg = { url: "x" };
  assert.equal(await dropOldSheetData(s), true);
  s.items.sheetCfg = { url: "y" };
  let deletes = 0; const del = s.deleteKeys; s.deleteKeys = async (k) => { deletes++; return del(k); };
  assert.equal(await dropOldSheetData(s), false);
  assert.equal(deletes, 0); assert.deepEqual(s.items.sheetCfg, { url: "y" });
});

test("an empty store: nothing to delete, the flag is still saved", async () => {
  const s = mem();
  assert.equal(await dropOldSheetData(s), true);
  assert.deepEqual(Object.keys(s.items), [OLD_SHEET_DONE]);
});

/* the Durable Object's heartbeat does it, and a failure there never stops the reminders */
function store(items, { failDelete = false } = {}) {
  const storage = {
    get: async (k) => (Array.isArray(k) ? new Map(k.filter((x) => items.has(x)).map((x) => [x, items.get(x)])) : items.get(k)),
    put: async (k, v) => { if (typeof k === "object") for (const [a, b] of Object.entries(k)) items.set(a, b); else items.set(k, v); },
    list: async ({ prefix }) => new Map([...items.keys()].filter((k) => k.startsWith(prefix)).sort().map((k) => [k, items.get(k)])),
    delete: async (keys) => { if (failDelete) throw new Error("storage down"); for (const k of [].concat(keys)) items.delete(k); },
    setAlarm: async () => {}, deleteAlarm: async () => {} };
  const ro = Object.create(worker.RosterStore.prototype); ro.ctx = { storage }; ro.env = {};
  return ro;
}

test("the WhatsApp heartbeat clears the old sheet data first", async () => {
  const items = new Map([["sheetCfg", { url: "x" }], ["sheetLog", []], ["gTok", { t: "old" }], ["contacts", {}]]);
  const ro = store(items), real = globalThis.fetch; globalThis.fetch = async () => { throw new Error("must not send"); };
  try { await ro.waTick(Date.UTC(2026, 11, 2, 2, 30)); } finally { globalThis.fetch = real; }
  assert.equal(items.has("sheetCfg") || items.has("sheetLog") || items.has("gTok"), false);
  assert.ok(items.get(OLD_SHEET_DONE)); assert.ok(items.has("contacts"));
});

test("a failed clean-up is logged and the heartbeat still runs", async () => {
  const items = new Map([["sheetCfg", { url: "x" }]]), ro = store(items, { failDelete: true });
  let ran = false; const logs = [], log = console.log; console.log = (m) => logs.push(String(m));
  const real = globalThis.fetch; globalThis.fetch = async () => { throw new Error("must not send"); };
  try { await ro.waTick(Date.UTC(2026, 11, 2, 2, 30)); ran = true; } finally { console.log = log; globalThis.fetch = real; }
  assert.ok(ran); assert.ok(logs.some((m) => /Old sheet data not cleared: storage down/.test(m)), logs.join("\n"));
  assert.equal(items.has(OLD_SHEET_DONE), false, "tried again at the next heartbeat");
});
