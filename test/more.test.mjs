import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// The admin's More (HYD-237) and going back (HYD-236). The rules are run from public/index.html on their own.
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
function block(name, ctx = {}) {
  const a = html.indexOf("/* ---------- " + name + " ---------- */"), b = html.indexOf("/* ---------- end of the " + name + " ---------- */", a);
  assert.ok(a > 0 && b > a, name + " block found");
  vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return ctx;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const KEYS = ["grid", "contacts", "blockouts", "notes", "reports", "gsheet", "invite", "accessReqs", "phonesAdd", "todosAdmin", "svcRoles", "svcTimes", "templates",
  "checklistsAdmin", "eventsAdmin", "waAdmin", "alerts", "notifSettings", "admins", "backups", "suggests", "serve", "avail", "emerg", "calsync", "myReqs", "todosVol", "signOut"];
const more = (keys = KEYS) => plain(block("more layout rule").moreLayout(Object.fromEntries(keys.map((k) => [k, "<" + k + ">"]))));

test("More: every row is in exactly one place, so nothing is lost", () => {
  const l = more(), all = [...l.laptop, ...l.main, ...l.menus.flatMap((m) => m.keys), ...l.you, ...l.rest, "signOut"];
  assert.deepEqual([...all].sort(), [...KEYS].sort());
});

test("More: four menus and the everyday rows; a row nobody placed still shows", () => {
  const l = more([...KEYS, "brandNew"]);
  assert.deepEqual(l.main, ["contacts", "blockouts", "notes", "reports", "gsheet"]);
  assert.deepEqual(l.menus.map((m) => m.t), ["New people", "Services", "Messages & alerts", "App settings"]);
  assert.deepEqual(l.rest, ["brandNew"]);
});

test("More: a row that is switched off is left out, and so is a menu with nothing in it; the old name row stays out", () => {
  const l = more(["contacts", "svcRoles", "linkMe"]);
  assert.deepEqual(l.main, ["contacts"]); assert.deepEqual(l.menus.map((m) => m.keys), [["svcRoles"]]); assert.deepEqual(l.rest, []);
});

test("a typed search comes back with its screen, and goes once it is cleared", () => {
  const ctx = block("search kept rule"), el = (id, value) => ({ id, value });
  ctx.searchNote("team", [el("other", "x"), el("teamSearch", "an")]);
  assert.deepEqual(plain(ctx.searchFor("team")), { id: "teamSearch", val: "an" });
  assert.equal(ctx.searchFor("more"), null);
  ctx.searchNote("team", [el("teamSearch", " ")]);
  assert.equal(ctx.searchFor("team"), null);
});

test("an edge swipe is left to the phone: Roster's own swipe on top of it went back two screens", () => {
  const swipes = html.match(/addEventListener\("touchend"[\s\S]{0,400}?(A\.back\(|history\.(back|go)\()/g) || [];
  assert.deepEqual(swipes, []);
});
