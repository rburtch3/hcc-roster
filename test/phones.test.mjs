// Add phone numbers (Admin > More): the paste parser in public/index.html, run on its own.
// Every number here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { waNumber } from "../src/wa.js";

function parser() {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const a = html.indexOf("/* ---------- Add phone numbers (Dec 1)"), b = html.indexOf("/* ---------- end of the phone parser ---------- */", a);
  assert.ok(a > 0 && b > a, "parser block found");
  const ctx = {};
  vm.createContext(ctx); vm.runInContext(html.slice(a, b), ctx);
  return ctx;
}
const P = parser();
// results come from another realm: copied into this one so deepEqual compares values
const parse = (...a) => JSON.parse(JSON.stringify(P.phParse(...a)));
const PEOPLE = ["Ann Example", "Bob Sample", "Cara Test", "Dev Demo", "Élan Mock", "Faye Placeholder"];
const names = (l) => l.map((x) => x.name);

test("header row: columns found by their header text, whatever the order or case", () => {
  const paste = "Notes\tPHONE\tname\tActive (Y/N)\n\t91 90000 00001\tAnn Example\tY\nhi\t9000000002\tbob sample\tY";
  const r = parse(paste, PEOPLE, {});
  assert.equal(r.header, true);
  assert.deepEqual(names(r.fresh), ["Ann Example", "Bob Sample"]);
  assert.deepEqual(r.fresh.map((x) => x.phone), ["9000000001", "9000000002"]);
});

test("the whole People tab, as Google Sheets copies it", () => {
  const paste = ["Name\tPhone\tEmail\tActive (Y/N)\tNotes\tLink code (app fills)\tHub ID\tLeads teams",
    "Ann Example\t91 90000 00001\tann@example.com\tY\t\t\t\t",
    "Cara Test\t‪91 97000 00003‬\t\tY\t\"two\nlines\"\t\t\tUshers",
    "Dev Demo\t91 98000 00004\t\tN\t\t\t\t"].join("\n");
  const r = parse(paste, PEOPLE, {});
  assert.deepEqual(names(r.fresh), ["Ann Example", "Cara Test"]);
  assert.equal(r.fresh[1].phone, "9700000003");
  assert.equal(r.inactive, 1);
  assert.equal(r.missing.length, 0);
});

test("no header: column 1 is the name, column 2 the phone", () => {
  const r = parse("Ann Example\t9000000001\nBob Sample\t+91 90000-00002\n", PEOPLE, {});
  assert.equal(r.header, false);
  assert.deepEqual(r.fresh.map((x) => [x.name, x.phone]), [["Ann Example", "9000000001"], ["Bob Sample", "9000000002"]]);
});

test("invisible format marks (Cf) are stripped from numbers and names", () => {
  const marks = "‪‫‬‭‮​‌‍‎‏⁦⁧⁨⁩﻿";
  const r = parse(`﻿Ann${"​"} Example\t${marks}91 9000${"⁩"}0 00001${marks}`, PEOPLE, {});
  assert.deepEqual(r.fresh.map((x) => [x.name, x.phone]), [["Ann Example", "9000000001"]]);
  assert.equal(r.bad.length, 0);
});

test("Active N rows are skipped only when there is an Active column", () => {
  const withCol = parse("Name\tPhone\tActive\nAnn Example\t9000000001\tN\nBob Sample\t9000000002\tno\nCara Test\t9000000003\ty", PEOPLE, {});
  assert.deepEqual(names(withCol.fresh), ["Cara Test"]);
  assert.equal(withCol.inactive, 2);
  const noCol = parse("Ann Example\t9000000001\tN", PEOPLE, {});
  assert.deepEqual(names(noCol.fresh), ["Ann Example"]);
});

test("91 prefix, +91, 0 and 10 digits all save as the same 10 digits; other countries keep +", () => {
  const paste = ["Ann Example\t91 90000 00001", "Bob Sample\t+91 (0) 90000 00002", "Cara Test\t09000000003", "Dev Demo\t9000000004", "Élan Mock\t+1 415 555 0100", "Faye Placeholder\t0091 90000 00006"].join("\n");
  const r = parse(paste, PEOPLE, {});
  assert.deepEqual(r.fresh.map((x) => x.phone), ["9000000001", "9000000002", "9000000003", "9000000004", "+14155550100", "9000000006"]);
});

test("what is saved reads back as the same WhatsApp number the reminders use", () => {
  for (const raw of ["91 96000 00001", "‪91 97000 00002‬", "9000000003", "+91-90000-00004", "09000000005", "+44 7700 900006", "0091 90000 00007"]) {
    const wa = P.phWa(raw);
    assert.equal(wa, waNumber(raw.replace(/[‪-‮]/g, "")), raw);
    assert.equal(waNumber(P.phStore(wa)), wa, raw);
  }
  for (const raw of ["", "12345", "91 40 0000 0000", "5000000000", "90000 00001 / 90000 00002"]) assert.equal(P.phWa(raw), waNumber(raw), raw);
});

test("blank numbers and blank names are skipped", () => {
  const r = parse("Name\tPhone\nAnn Example\t\nBob Sample\t   \n\t9000000003\n\n\t\nCara Test\t9000000003", PEOPLE, {});
  assert.deepEqual(names(r.fresh), ["Cara Test"]);
  assert.equal(r.blank, 2);
});

test("duplicates in the paste: the last one wins, with a warning", () => {
  const r = parse("Ann Example\t9000000001\nBob Sample\t9000000002\nann  example\t9000000009", PEOPLE, {});
  assert.deepEqual(r.fresh.map((x) => [x.name, x.phone]), [["Ann Example", "9000000009"], ["Bob Sample", "9000000002"]]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^Ann Example is in the paste 2 times\. Used the last one\.$/);
});

test("names match exactly after trim, collapsed spaces, NFC and case; nothing looser", () => {
  const decomposed = "Élan Mock"; // É as E + combining accent
  const r = parse(`  ANN   EXAMPLE \t9000000001\n${decomposed}\t9000000005\nAnn Exampl\t9000000007\nBob\t9000000002`, PEOPLE, {});
  assert.deepEqual(names(r.fresh), ["Ann Example", "Élan Mock"]);
  assert.deepEqual(names(r.missing), ["Ann Exampl", "Bob"]);
});

test("groups: new, different, same, not in Roster, doesn't look right", () => {
  const contacts = { "Bob Sample": { phone: "9000000002", email: "b@example.com" }, "Cara Test": { phone: "+91 90000 00003" }, "Dev Demo": { phone: "9000000099" }, "Ann Example": { email: "a@example.com" } };
  const paste = "Ann Example\t9000000001\nBob Sample\t91 90000 00002\nCara Test\t9000000003\nDev Demo\t9000000004\nZed Nobody\t9000000005\nFaye Placeholder\t12345";
  const r = parse(paste, PEOPLE, contacts);
  assert.deepEqual(names(r.fresh), ["Ann Example"]);
  assert.deepEqual(names(r.same), ["Bob Sample", "Cara Test"]);
  assert.deepEqual(r.diff.map((x) => [x.name, x.old, x.phone]), [["Dev Demo", "9000000099", "9000000004"]]);
  assert.deepEqual(names(r.missing), ["Zed Nobody"]);
  assert.deepEqual(r.bad.map((x) => [x.name, x.raw]), [["Faye Placeholder", "12345"]]);
});

test("a line with no tab still splits into a name and a number", () => {
  const r = parse("Ann Example 90000 00001\nBob Sample, +91 90000 00002", PEOPLE, {});
  assert.deepEqual(r.fresh.map((x) => [x.name, x.phone]), [["Ann Example", "9000000001"], ["Bob Sample", "9000000002"]]);
});

test("a stray quote in a cell doesn't swallow the rest of the paste", () => {
  const r = parse("Name\tPhone\tNotes\nAnn Example\t9000000001\t\"said hi\nBob Sample\t9000000002\t", PEOPLE, {});
  assert.deepEqual(names(r.fresh), ["Ann Example", "Bob Sample"]);
});

test("empty paste: nothing in any group", () => {
  const r = parse("  \n\t\n", PEOPLE, {});
  assert.equal(r.fresh.length + r.diff.length + r.same.length + r.missing.length + r.bad.length, 0);
});

test("a +91 landline keeps its country code, and reads back the same the next time", () => {
  const wa = P.phWa("+91 40 1234 5678");
  assert.equal(wa, "914012345678");
  assert.equal(P.phStore(wa), "+914012345678");
  assert.equal(waNumber(P.phStore(wa)), wa);
  assert.equal(P.phStore("919000000001"), "9000000001"); // a mobile still saves as its 10 digits
  const first = parse("Ann Example\t+91 40 1234 5678", PEOPLE, {});
  assert.deepEqual(first.fresh.map((x) => x.phone), ["+914012345678"]);
  const again = parse("Ann Example\t+91 40 1234 5678", PEOPLE, { "Ann Example": { phone: first.fresh[0].phone } });
  assert.deepEqual(names(again.same), ["Ann Example"]);
  assert.equal(again.diff.length, 0);
});
