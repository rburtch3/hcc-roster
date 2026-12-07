// Suggest a change (Dec 7). Owner: "how can I add comments to things that i want to change in the app so u can fix",
// then "add it and then have suggested changes to to linear backlog".
// An admin taps Suggest on any screen, types what to change and can add a screenshot. Roster keeps the note (the list
// "suggestions" in the store; the picture in KV SUGGEST as photo:<id>) and files it in Linear: team HYD, project
// HCC Roster, status Backlog, label Improvement, with the screen it came from and the picture.
// Linear needs the Worker secret LINEAR_API_KEY (a Linear personal API key). Without it, or when Linear fails, a note
// waits; the 15-minute heartbeat tries again (suggestRetry), so nothing is lost.
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const LINEAR = {
  api: "https://api.linear.app/graphql",
  team: "5bd3b2a2-3a87-4583-83df-db5dacf3af39", // Hyderabadchristiancenter (HYD)
  project: "26759507-a648-4925-90a4-c45f85976f22", // HCC Roster
  state: "661d1393-ba2f-4aa7-bf91-c4f676645236", // Backlog
  label: "1ad78c13-8e7a-430d-b2c3-6a236d287c32", // Improvement
};
export const KEEP = 300; // notes kept in the list (the oldest go first)
export const MAX_TEXT = 4000;
export const MAX_PHOTO = 3 * 1024 * 1024; // bytes, after the app shrinks it
const MAX_TRIES = 20;

/** The issue title: the note's first line, up to 80 letters. */
export function titleOf(text) {
  const line = String(text || "").trim().split(/\n/)[0].replace(/\s+/g, " ");
  return line.length > 80 ? line.slice(0, 77).trimEnd() + "…" : line || "Suggested change";
}
/** The issue text: the note, then where it came from. */
export function bodyOf(s, appUrl, photoUrl) {
  const where = s.path ? (appUrl || "").replace(/\/+$/, "") + s.path : "";
  return [String(s.text || "").trim(), "",
    "---", "**Screen:** " + (s.screen || "?") + (where ? " ([open](" + where + "))" : ""),
    "**From:** " + (s.by || "an admin") + " on " + (s.device || "?"),
    "**Sent from Roster:** " + new Date(s.at).toISOString().replace("T", " ").slice(0, 16) + " UTC",
    ...(photoUrl ? ["", "![screenshot](" + photoUrl + ")"] : [])].join("\n");
}
function b64ToBytes(b64) { const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }

async function gql(env, query, variables, fetchFn) {
  const r = await fetchFn(LINEAR.api, { method: "POST", headers: { "content-type": "application/json", authorization: env.LINEAR_API_KEY }, body: JSON.stringify({ query, variables }) });
  let j = null; try { j = await r.json(); } catch {}
  if (!r.ok || !j || j.errors) throw new Error("Linear: " + ((j && j.errors && j.errors[0] && j.errors[0].message) || "HTTP " + r.status));
  return j.data;
}
/** Uploads the picture to Linear; returns its address there. */
async function uploadPhoto(env, bytes, id, fetchFn) {
  const d = await gql(env, "mutation($c:String!,$f:String!,$s:Int!){fileUpload(contentType:$c,filename:$f,size:$s){success uploadFile{uploadUrl assetUrl headers{key value}}}}",
    { c: "image/jpeg", f: "roster-" + id + ".jpg", s: bytes.byteLength }, fetchFn);
  const u = d && d.fileUpload && d.fileUpload.uploadFile; if (!u) throw new Error("Linear: no upload address");
  const h = { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000" }; for (const x of u.headers || []) h[x.key] = x.value;
  const r = await fetchFn(u.uploadUrl, { method: "PUT", headers: h, body: bytes });
  if (!r.ok) throw new Error("Linear: picture upload HTTP " + r.status);
  return u.assetUrl;
}
/** Files one note in Linear. Returns { id, identifier, url }. */
export async function fileInLinear(env, s, fetchFn = fetch) {
  if (!env.LINEAR_API_KEY) throw new Error("Linear isn't connected yet (the Worker secret LINEAR_API_KEY)");
  let photoUrl = "";
  if (s.photo && env.SUGGEST) { const b = await env.SUGGEST.get("photo:" + s.id, "arrayBuffer"); if (b) photoUrl = await uploadPhoto(env, new Uint8Array(b), s.id, fetchFn); }
  const d = await gql(env, "mutation($i:IssueCreateInput!){issueCreate(input:$i){success issue{id identifier url}}}",
    { i: { teamId: LINEAR.team, projectId: LINEAR.project, stateId: LINEAR.state, labelIds: [LINEAR.label], title: titleOf(s.text), description: bodyOf(s, env.APP_URL, photoUrl) } }, fetchFn);
  const is = d && d.issueCreate && d.issueCreate.issue; if (!is) throw new Error("Linear: the issue wasn't made");
  return is;
}

async function send(env, store, s, fetchFn) {
  try { const is = await fileInLinear(env, s, fetchFn); Object.assign(s, { status: "sent", linear: is.identifier, url: is.url, error: "", sentAt: Date.now() }); }
  catch (e) { Object.assign(s, { status: "waiting", error: String((e && e.message) || e).slice(0, 300), tries: (s.tries || 0) + 1 }); }
  return s;
}
async function saveOne(store, s) { const all = (await store.getItem("suggestions")) || []; const i = all.findIndex((x) => x.id === s.id); if (i >= 0) all[i] = s; else all.unshift(s); await store.putItem("suggestions", all.slice(0, KEEP)); }

/**
 * /api/suggest (admins: the Worker checks). POST { text, path, screen, device, photo? (base64 JPEG, no data: prefix) }
 * saves the note and files it in Linear: { ok, item }. GET: { items, linear } (linear: whether LINEAR_API_KEY is set).
 * POST /api/suggest/retry: tries the waiting ones now.
 */
export async function handleSuggest(request, env, store, who, { now = Date.now(), fetchFn = fetch } = {}) {
  const url = new URL(request.url), p = url.pathname.replace(/\/+$/, "");
  if (request.method === "GET" && p === "/api/suggest") return json({ items: (await store.getItem("suggestions")) || [], linear: !!env.LINEAR_API_KEY });
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (p === "/api/suggest/retry") return json({ ok: true, ...(await suggestRetry(env, store, { fetchFn, force: true })) });
  if (p !== "/api/suggest") return new Response("Not found", { status: 404 });
  let b; try { b = await request.json(); } catch { return json({ ok: false, error: "Bad JSON" }, 400); }
  const text = String((b && b.text) || "").trim();
  if (!text) return json({ ok: false, error: "Type what to change." }, 400);
  if (text.length > MAX_TEXT) return json({ ok: false, error: "That's too long. Keep it under " + MAX_TEXT + " letters." }, 400);
  let photo = null;
  if (b.photo) {
    if (typeof b.photo !== "string" || !/^[A-Za-z0-9+/=]+$/.test(b.photo)) return json({ ok: false, error: "That picture can't be read." }, 400);
    photo = b64ToBytes(b.photo);
    if (photo.byteLength > MAX_PHOTO) return json({ ok: false, error: "That picture is too big." }, 400);
  }
  const id = now.toString(36) + Math.random().toString(36).slice(2, 6);
  const s = { id, at: now, text, path: String(b.path || "").slice(0, 300), screen: String(b.screen || "").slice(0, 120), device: String(b.device || "").slice(0, 20),
    by: (who && (who.email || who.name)) || "", photo: false, status: "waiting", error: "", tries: 0 };
  if (photo) {
    if (!env.SUGGEST) return json({ ok: false, error: "Pictures can't be saved right now. Send it without one." }, 503);
    await env.SUGGEST.put("photo:" + id, photo, { metadata: { at: now } }); s.photo = true;
  }
  await saveOne(store, s);
  await send(env, store, s, fetchFn);
  await saveOne(store, s);
  return json({ ok: true, item: s });
}

/** The heartbeat: files the notes still waiting (up to 5 a time; one that failed MAX_TRIES times waits for a retry by hand). */
export async function suggestRetry(env, store, { fetchFn = fetch, force = false } = {}) {
  if (!env.LINEAR_API_KEY) return { tried: 0, sent: 0 };
  const all = (await store.getItem("suggestions")) || [];
  const todo = all.filter((s) => s.status === "waiting" && (force || (s.tries || 0) < MAX_TRIES)).slice(-5);
  let sent = 0;
  for (const s of todo) { if (force) s.tries = 0; await send(env, store, s, fetchFn); if (s.status === "sent") sent++; await saveOne(store, s); }
  return { tried: todo.length, sent };
}
