import test from "node:test";
import assert from "node:assert/strict";
import { extendWeekly, extendDaily } from "../src/extend.js";

/* like the live roster: four services from the Sheet (no "day"), Tue Cleanup with its day, all ending late Jan */
const roster = () => ({
  cfg: {
    services: {
      "Sun AM": { name: "Sunday Morning", call: "10:00 AM", time: "11:00 AM" },
      "Wed PM": { name: "Wednesday Evening", call: "7:00 PM", time: "8:00 PM" },
      "Tue Cleanup": { name: "Tuesday Cleanup", call: "9:00 PM", time: "9:00 PM", day: "Tuesday" },
      "Revival": { name: "Revival", call: "6:30 PM", time: "7:00 PM", oneoff: true },
    },
    roles: { Media: { "Sun AM": ["Sound", "Camera", "Camera"], "Revival": ["Sound"] }, Cleanup: { "Wed PM": ["Mop"], "Tue Cleanup": ["Cleanup"] } },
  },
  services: [
    { id: "2027-01-24|Sun AM", date: "2027-01-24", svc: "Sun AM", published: true },
    { id: "2027-01-31|Sun AM", date: "2027-01-31", svc: "Sun AM", published: true },
    { id: "2027-01-27|Wed PM", date: "2027-01-27", svc: "Wed PM", published: true },
    { id: "2027-01-26|Tue Cleanup", date: "2027-01-26", svc: "Tue Cleanup", published: false },
    { id: "2026-12-18|Revival", date: "2026-12-18", svc: "Revival", published: false },
  ],
  slots: [{ id: "2027-01-31|Sun AM|Media|Sound|0", sid: "2027-01-31|Sun AM", team: "Media", role: "Sound", person: "Paul", status: "confirmed" }],
});
const datesOf = (d, s) => d.services.filter((v) => v.svc === s).map((v) => v.date);

test("each weekly service goes on, a week at a time, to 12 weeks from today", () => {
  const { data, made } = extendWeekly(roster(), "2026-12-17");
  /* 12 weeks from 17 Dec is 11 Mar */
  assert.deepEqual(datesOf(data, "Sun AM").slice(-3), ["2027-02-21", "2027-02-28", "2027-03-07"]);
  assert.deepEqual(datesOf(data, "Sun AM").slice(0, 3), ["2027-01-24", "2027-01-31", "2027-02-07"]);
  assert.deepEqual(datesOf(data, "Wed PM").slice(-1), ["2027-03-10"]);
  assert.deepEqual(datesOf(data, "Tue Cleanup").slice(-1), ["2027-03-09"]);
  assert.deepEqual(made, { "Sun AM": 5, "Wed PM": 6, "Tue Cleanup": 6 });
  /* the one-off is left alone */
  assert.deepEqual(datesOf(data, "Revival"), ["2026-12-18"]);
  /* every date on the right weekday, in order */
  for (const v of data.services) if (v.svc === "Sun AM") assert.equal(new Date(v.date + "T00:00:00Z").getUTCDay(), 0);
  const ds = data.services.map((v) => v.date); assert.deepEqual(ds, ds.slice().sort());
});

test("new dates are drafts with every spot open, numbered like the app's", () => {
  const { data } = extendWeekly(roster(), "2026-12-17");
  const sv = data.services.find((v) => v.id === "2027-02-07|Sun AM");
  assert.deepEqual(sv, { id: "2027-02-07|Sun AM", date: "2027-02-07", svc: "Sun AM", published: false });
  const sl = data.slots.filter((x) => x.sid === sv.id);
  assert.deepEqual(sl.map((x) => x.id), ["2027-02-07|Sun AM|Media|Sound|0", "2027-02-07|Sun AM|Media|Camera|0", "2027-02-07|Sun AM|Media|Camera|1"]);
  assert.ok(sl.every((x) => x.person === null && x.status === "open" && x.dirty === true));
  /* what was there is unchanged */
  assert.equal(data.slots[0].person, "Paul");
  assert.equal(data.services.find((v) => v.id === "2027-01-31|Sun AM").published, true);
});

test("nothing when every weekly service still has 8 weeks of dates", () => {
  assert.equal(extendWeekly(roster(), "2026-11-25"), null);
  /* one service running low is enough to top them all up */
  const { made } = extendWeekly(roster(), "2026-12-03");
  assert.ok(made["Wed PM"] > 0 && made["Sun AM"] > 0);
});

test("a removed date in the middle is not put back; a service with no future dates starts from today", () => {
  const r = roster(); r.services = r.services.filter((v) => v.id !== "2027-01-24|Sun AM");
  r.services.push({ id: "2026-11-04|Fri Prayer", date: "2026-11-04", svc: "Fri Prayer", published: true });
  r.cfg.services["Fri Prayer"] = { name: "Friday Prayer", time: "7:00 PM" };
  const { data } = extendWeekly(r, "2026-12-17");
  assert.ok(!datesOf(data, "Sun AM").includes("2027-01-24"));
  /* 4 Nov 2026 is a Wednesday, so that's its day; the first new date is the next Wednesday from today */
  assert.equal(datesOf(data, "Fri Prayer")[1], "2026-12-23");
});

test("a service with no day and no dates is skipped", () => {
  const r = roster(); r.cfg.services.Odd = { name: "Odd", time: "7:00 PM" };
  const { data } = extendWeekly(r, "2026-12-17");
  assert.deepEqual(datesOf(data, "Odd"), []);
});

function fakeStore(text) {
  const items = {}; let rev = 1, data = text, conflict = 0, puts = 0;
  return {
    items, get data() { return data; }, get puts() { return puts; }, conflictNext() { conflict = 1; },
    async get() { return { rev, data }; },
    async put(r, t) { puts++; if (conflict) { conflict = 0; rev++; return { ok: false }; } if (r !== rev) return { ok: false }; data = t; rev++; return { ok: true, rev }; },
    async getItem(k) { return items[k] ?? null; }, async putItem(k, v) { items[k] = v; },
  };
}

test("extendDaily: once a day, tried again after a lost save, no save when nothing is low", async () => {
  const now = Date.parse("2026-12-17T06:00:00Z");
  const st = fakeStore(JSON.stringify(roster()));
  st.conflictNext();
  assert.equal(await extendDaily(st, now), null);
  assert.equal(st.items.extendCheckedOn, undefined);
  const m = await extendDaily(st, now);
  assert.equal(m["Sun AM"], 5);
  assert.equal(st.items.extendCheckedOn, "2026-12-17");
  const before = st.data, puts = st.puts;
  assert.equal(await extendDaily(st, now + 3600e3), null);
  assert.equal(st.data, before); assert.equal(st.puts, puts);
  /* the next day it looks again, but the dates now reach far enough: no save */
  assert.equal(await extendDaily(st, now + 864e5), null);
  assert.equal(st.puts, puts); assert.equal(st.items.extendCheckedOn, "2026-12-18");
  /* no roster yet: not flagged */
  const empty = fakeStore("");
  assert.equal(await extendDaily(empty, now), null);
  assert.equal(empty.items.extendCheckedOn, undefined);
});
