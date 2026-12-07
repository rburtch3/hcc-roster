import { test } from "node:test";
import assert from "node:assert/strict";
import { handleSuggest, suggestRetry, titleOf, bodyOf, LINEAR } from "../src/suggest.js";

function memStore(items = {}) { const it = { ...items }; return { async getItem(k) { return it[k] ?? null; }, async putItem(k, v) { it[k] = v; }, items: it }; }
function memKV() { const m = new Map(); return { async put(k, v) { m.set(k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v); }, async get(k) { return m.get(k) ?? null; }, m }; }
/* a fake Linear: records calls; fail = true answers with an error */
function fakeLinear({ fail = false } = {}) {
  const calls = []; let n = 0;
  const fn = async (url, init) => {
    if (url === LINEAR.api) {
      const b = JSON.parse(init.body); calls.push({ kind: b.query.includes("fileUpload") ? "upload" : "issue", vars: b.variables, auth: init.headers.authorization });
      if (fail) return new Response(JSON.stringify({ errors: [{ message: "Authentication required" }] }), { status: 400 });
      if (b.query.includes("fileUpload")) return Response.json({ data: { fileUpload: { success: true, uploadFile: { uploadUrl: "https://up.test/put", assetUrl: "https://uploads.linear.app/x.jpg", headers: [{ key: "x-amz-acl", value: "public-read" }] } } } });
      n++; return Response.json({ data: { issueCreate: { success: true, issue: { id: "i" + n, identifier: "HYD-" + (40 + n), url: "https://linear.app/hyd/issue/HYD-" + (40 + n) } } } });
    }
    calls.push({ kind: "put", url, headers: init.headers, size: init.body.byteLength }); return new Response("", { status: 200 });
  };
  return { fn, calls };
}
const req = (path, body, method = "POST") => new Request("https://x" + path, method === "GET" ? {} : { method, body: JSON.stringify(body) });
const WHO = { email: "info@hyderabadchristiancenter.com" };
const T = Date.parse("2026-12-07T05:00:00Z");

test("titleOf and bodyOf", () => {
  assert.equal(titleOf("  Move the card up\nmore words"), "Move the card up");
  assert.equal(titleOf("x".repeat(100)).length, 78); assert.equal(titleOf(""), "Suggested change");
  const b = bodyOf({ text: "Move it", screen: "Dashboard", path: "/admin/dash", by: "a@b", device: "phone", at: T }, "https://roster.test/", "https://img");
  assert.match(b, /^Move it\n/); assert.match(b, /\*\*Screen:\*\* Dashboard \(\[open\]\(https:\/\/roster\.test\/admin\/dash\)\)/); assert.match(b, /!\[screenshot\]\(https:\/\/img\)/);
});

test("a note with a picture is saved and filed in Linear: HYD, HCC Roster, Backlog, Improvement", async () => {
  const s = memStore(), kv = memKV(), L = fakeLinear(), env = { LINEAR_API_KEY: "lin_test", SUGGEST: kv, APP_URL: "https://roster.test" };
  const photo = Buffer.from([1, 2, 3, 4]).toString("base64");
  const r = await handleSuggest(req("/api/suggest", { text: "Make the button bigger", path: "/admin/more", screen: "More", device: "phone", photo }), env, s, WHO, { now: T, fetchFn: L.fn });
  assert.equal(r.status, 200); const j = await r.json();
  assert.equal(j.item.status, "sent"); assert.equal(j.item.linear, "HYD-41"); assert.equal(j.item.by, WHO.email); assert.equal(j.item.photo, true);
  assert.deepEqual(L.calls.map((c) => c.kind), ["upload", "put", "issue"]);
  assert.equal(L.calls[0].auth, "lin_test"); assert.equal(L.calls[1].headers["x-amz-acl"], "public-read"); assert.equal(L.calls[1].size, 4);
  const i = L.calls[2].vars.i;
  assert.deepEqual([i.teamId, i.projectId, i.stateId, i.labelIds], [LINEAR.team, LINEAR.project, LINEAR.state, [LINEAR.label]]);
  assert.equal(i.title, "Make the button bigger"); assert.match(i.description, /uploads\.linear\.app\/x\.jpg/); assert.match(i.description, /roster\.test\/admin\/more/);
  assert.equal((await s.getItem("suggestions"))[0].linear, "HYD-41");
  const list = await (await handleSuggest(req("/api/suggest", null, "GET"), env, s, WHO)).json();
  assert.equal(list.linear, true); assert.equal(list.items.length, 1);
});

test("no Linear key, or Linear fails: the note waits; the heartbeat files it later", async () => {
  const s = memStore(), kv = memKV(), L = fakeLinear();
  let r = await (await handleSuggest(req("/api/suggest", { text: "One" }), { SUGGEST: kv }, s, WHO, { now: T, fetchFn: L.fn })).json();
  assert.equal(r.item.status, "waiting"); assert.match(r.item.error, /LINEAR_API_KEY/); assert.equal(L.calls.length, 0);
  const bad = fakeLinear({ fail: true });
  r = await (await handleSuggest(req("/api/suggest", { text: "Two" }), { LINEAR_API_KEY: "k", SUGGEST: kv }, s, WHO, { now: T + 1, fetchFn: bad.fn })).json();
  assert.equal(r.item.status, "waiting"); assert.match(r.item.error, /Authentication required/);
  assert.deepEqual(await suggestRetry({}, s, { fetchFn: L.fn }), { tried: 0, sent: 0 }); // still no key
  assert.deepEqual(await suggestRetry({ LINEAR_API_KEY: "k", SUGGEST: kv }, s, { fetchFn: L.fn }), { tried: 2, sent: 2 });
  assert.deepEqual((await s.getItem("suggestions")).map((x) => [x.text, x.status]), [["Two", "sent"], ["One", "sent"]]);
});

test("bad notes are refused", async () => {
  const s = memStore(), env = { SUGGEST: memKV() };
  assert.equal((await handleSuggest(req("/api/suggest", { text: "  " }), env, s, WHO)).status, 400);
  assert.equal((await handleSuggest(req("/api/suggest", { text: "x".repeat(4001) }), env, s, WHO)).status, 400);
  assert.equal((await handleSuggest(req("/api/suggest", { text: "ok", photo: "not base64!" }), env, s, WHO)).status, 400);
  assert.equal((await handleSuggest(req("/api/suggest", { text: "ok", photo: "AAAA" }), {}, s, WHO)).status, 503);
  assert.equal(await s.getItem("suggestions"), null);
});
