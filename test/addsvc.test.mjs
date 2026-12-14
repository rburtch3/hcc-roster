import test from "node:test";
import assert from "node:assert/strict";
import { addWeeklyService, addServiceOnce } from "../src/addsvc.js";

const TUE = { code: "Tue Cleanup", name: "Tuesday Cleanup", day: 2, like: "Sat Cleanup" };
const roster = () => ({
  cfg: {
    services: { "Sun AM": { name: "Sunday Morning", call: "10:00 AM", time: "11:00 AM" }, "Wed PM": { name: "Wednesday Evening", call: "7:00 PM", time: "8:00 PM" }, "Sat Cleanup": { name: "Saturday Cleanup", call: "9:00 PM", time: "9:00 PM" } },
    roles: { Media: { "Sun AM": ["Sound"] }, Cleanup: { "Wed PM": ["Mop"], "Sat Cleanup": ["Cleanup", "Cleanup"] } },
  },
  services: [{ id: "2026-12-19|Sat Cleanup", date: "2026-12-19", svc: "Sat Cleanup", published: true }, { id: "2027-01-31|Sun AM", date: "2027-01-31", svc: "Sun AM", published: true }],
  slots: [{ id: "2026-12-19|Sat Cleanup|Cleanup|Cleanup|0", sid: "2026-12-19|Sat Cleanup", team: "Cleanup", role: "Cleanup", person: "Paul", status: "confirmed" }],
});

test("Tue Cleanup goes in just before Sat Cleanup, with its times and positions", () => {
  const { data, made } = addWeeklyService(roster(), TUE, "2026-12-14");
  assert.deepEqual(Object.keys(data.cfg.services), ["Sun AM", "Wed PM", "Tue Cleanup", "Sat Cleanup"]);
  assert.deepEqual(data.cfg.services["Tue Cleanup"], { name: "Tuesday Cleanup", call: "9:00 PM", time: "9:00 PM", day: "Tuesday" });
  assert.deepEqual(Object.keys(data.cfg.roles.Cleanup), ["Wed PM", "Tue Cleanup", "Sat Cleanup"]);
  assert.deepEqual(data.cfg.roles.Cleanup["Tue Cleanup"], ["Cleanup", "Cleanup"]);
  assert.equal(data.cfg.roles.Media["Tue Cleanup"], undefined);
  /* every Tuesday from today to the last roster date (31 Jan): 15 Dec ... 26 Jan */
  const tues = data.services.filter((v) => v.svc === "Tue Cleanup");
  assert.deepEqual(tues.map((v) => v.date), ["2026-12-15", "2026-12-22", "2026-12-29", "2027-01-05", "2027-01-12", "2027-01-19", "2027-01-26"]);
  assert.equal(made, 7);
  assert.ok(tues.every((v) => v.published === false && v.id === v.date + "|Tue Cleanup"));
  /* drafts with two open Cleanup spots each; nothing else changed */
  const sl = data.slots.filter((x) => x.sid === "2026-12-15|Tue Cleanup");
  assert.deepEqual(sl.map((x) => x.id), ["2026-12-15|Tue Cleanup|Cleanup|Cleanup|0", "2026-12-15|Tue Cleanup|Cleanup|Cleanup|1"]);
  assert.ok(sl.every((x) => x.person === null && x.status === "open"));
  assert.equal(data.slots[0].person, "Paul");
  /* dates stay in order */
  const ds = data.services.map((v) => v.date); assert.deepEqual(ds, ds.slice().sort());
});

test("at least four weeks of dates when the roster ends sooner", () => {
  const r = roster(); r.services = r.services.slice(0, 1);
  const { data } = addWeeklyService(r, TUE, "2026-12-14");
  assert.deepEqual(data.services.filter((v) => v.svc === "Tue Cleanup").map((v) => v.date), ["2026-12-15", "2026-12-22", "2026-12-29", "2027-01-05"]);
});

test("not added twice, or when a service already has that name", () => {
  const { data } = addWeeklyService(roster(), TUE, "2026-12-14");
  assert.equal(addWeeklyService(data, TUE, "2026-12-14"), null);
  const r = roster(); r.cfg.services["Tues Clean"] = { name: "tuesday cleanup", time: "9:00 PM" };
  assert.equal(addWeeklyService(r, TUE, "2026-12-14"), null);
});

function fakeStore(text) {
  const items = {}; let rev = 1, data = text, conflict = 0;
  return {
    items, get data() { return data; }, conflictNext() { conflict = 1; },
    async get() { return { rev, data }; },
    async put(r, t) { if (conflict) { conflict = 0; rev++; return { ok: false }; } if (r !== rev) return { ok: false }; data = t; rev++; return { ok: true, rev }; },
    async getItem(k) { return items[k]; }, async putItem(k, v) { items[k] = v; },
  };
}

test("addServiceOnce: once, flagged, and tried again after a lost save", async () => {
  const now = Date.parse("2026-12-14T06:00:00Z");
  const st = fakeStore(JSON.stringify(roster()));
  st.conflictNext();
  assert.equal(await addServiceOnce(st, TUE, "addedTueCleanup", now), false);
  assert.equal(st.items.addedTueCleanup, undefined);
  assert.equal(await addServiceOnce(st, TUE, "addedTueCleanup", now), true);
  assert.ok(st.items.addedTueCleanup);
  assert.ok(JSON.parse(st.data).cfg.services["Tue Cleanup"]);
  const before = st.data;
  assert.equal(await addServiceOnce(st, TUE, "addedTueCleanup", now), false);
  assert.equal(st.data, before);
  /* no roster yet: not flagged */
  const empty = fakeStore("");
  assert.equal(await addServiceOnce(empty, TUE, "f", now), false);
  assert.equal(empty.items.f, undefined);
});
