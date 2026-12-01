/* Roster: the laptop Requests (Dec 2).
   Owns the screen keys "admin:reqs" (the Requests tab: S.reqFilter is pending, approved or declined; in the address as
   ?rf=) and "reqDetail" (one request, pushed: { s: "reqDetail", id: request id }).
   Shared helpers come from /wide.js; the guide for the four laptop screens explains them. Phones and narrow windows
   keep the phone Requests: register only the wide one.
   S.requests is already narrowed to what this person may see while a screen draws (visibleReq, liveReq).

   Owner: "build new views for the laptop that are diff than the mobile view". On a laptop, Requests is an inbox: the
   list on the left (Needs you, Waiting, Done or All; one kind of request; a search box), and the open request on the
   right. The right side is the phone's own request page (its words, checks and buttons, so Approve, Decline, Accept,
   Can't swap, Stop this swap and Ask do exactly what they do on a phone), with a timeline, the spot and the people
   beside it. Up and Down (or j and k) move through the list; Enter opens the request. */
RosterIn(function(){
"use strict";

var WR_KINDS = WIDE.KINDS, WR_KIND = WIDE.KIND; /* the same names as the Dashboard and the phone's Requests (wide.js) */
var wrF = null;      /* the list showing: "needs", "waiting", "done" or "all" (null: not drawn yet) */
var wrRF = null;     /* S.reqFilter when the list was last drawn: a change from outside (an address, the phone) moves the list */
var wrK = "all";     /* the kind showing, or "all" */
var wrIds = [];      /* the ids in the list as last drawn, top to bottom */
var wrOpen = null;   /* the request open on the right as last drawn, or null */

(function(){ var st = document.createElement("style"); st.textContent =
  /* the list */
  '.wr-list{display:flex;flex-direction:column;gap:2px}'
  + 'body.wideOn .wr-list .row{align-items:flex-start;gap:10px;min-height:0;padding:10px 12px;border-radius:10px;cursor:pointer}'
  + 'body.wideOn .wr-list .row:hover{background:#FAFAFC}body.wideOn .wr-list .row.won{background:var(--accent-soft)}'
  + '.wr-list .row+.row::before{left:58px;right:12px}.wr-list .row.won::before,.wr-list .row.won+.row::before,.wr-list .row:hover::before,.wr-list .row:hover+.row::before{display:none}'
  + '.wr-list .row .t{font:600 15px/20px var(--font)}.wr-list .row .s{font:400 13px/18px var(--font)}'
  + '.wr-list .wr-note{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.wr-list .wr-r{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:4px}'
  + '.wr-count{margin:0 4px 8px;color:var(--muted);font:400 13px/18px var(--font)}'
  /* the open request: the phone's page on the left, timeline, spot and people on the right */
  + '.wr-det{max-width:1120px;margin:0 auto;display:grid;gap:20px;align-items:start;grid-template-columns:minmax(0,1fr)}'
  + '@media (min-width:1280px){.wr-det{grid-template-columns:minmax(0,1fr) 340px}}'
  + '.wr-det>div{min-width:0}'
  + '.wr-meta{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 2px 12px;color:var(--muted);font:400 13px/18px var(--font)}'
  + 'body.wideOn .wr-main .btns{grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}'
  + 'body.wideOn .wr-main .btns>.chip{justify-self:start}'
  + 'body.wideOn .wr-side .lbl:first-child{margin-top:0}'
  + '.wr-tl{list-style:none;margin:0;padding:14px 16px 2px}'
  + '.wr-tl li{position:relative;padding:0 0 14px 24px}'
  + '.wr-tl li::before{content:"";position:absolute;left:0;top:4px;width:12px;height:12px;border-radius:50%;background:var(--track);border:2px solid var(--field);box-sizing:border-box;z-index:1}'
  + '.wr-tl li.on::before{background:var(--ok);border-color:var(--ok)}.wr-tl li.now::before{background:#fff;border-color:var(--accent)}'
  + '.wr-tl li.no::before{background:var(--late);border-color:var(--late)}'
  + '.wr-tl li::after{content:"";position:absolute;left:5px;top:16px;bottom:0;width:2px;background:var(--line)}.wr-tl li:last-child::after{display:none}'
  + '.wr-tl b{display:block;font:600 14px/20px var(--font)}.wr-tl span{display:block;font:400 13px/18px var(--font);color:var(--muted)}'
  + 'body.wideOn .wr-side .row{min-height:0;padding:10px 14px}'
  + 'body.wideOn .wr-side .row .t{font:600 14px/20px var(--font)}body.wideOn .wr-side .row .s{font:400 13px/18px var(--font)}'
  + 'body.wideOn .wr-side .row.wr-sh{padding:10px 14px 0;color:var(--muted);font:600 12px/16px var(--font);letter-spacing:.04em;text-transform:uppercase}'
  + '.wr-side .row.wr-sh+.row::before{display:none}'
  + '.wr-side .wr-k{flex:none;width:72px;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.wr-side .wr-v{flex:1;min-width:0;font:400 14px/20px var(--font);overflow-wrap:anywhere}';
  document.body.appendChild(st); })();

/* ---------------- which list a request is in ---------------- */
function wrWaiting(r){ return r.state === "pending" && r.kind === "swap" && r.stage < 2 && r.to !== ME; }
function wrNeeds(r){ return r.state === "pending" && !wrWaiting(r); }
function wrDone(r){ return r.state === "approved" || r.state === "declined"; }
var WR_IN = { needs: wrNeeds, waiting: wrWaiting, done: wrDone, all: function(){ return true; } };
function wrVisible(){ return (S.requests || []).filter(function(r){ return r && visibleReq(r); }); }
/* S.reqFilter (the phone's Pending / Approved / Declined, ?rf= in the address) and this list follow each other.
   An address with a request open has no ?rf=, so it is not read as a change while a request is open. */
function wrSync(){ var rf = S.reqFilter;
  if (wrF == null) wrF = rf === "approved" || rf === "declined" ? "done" : "needs";
  else if (rf !== wrRF && !(S.stack || []).length) { if (rf === "approved" || rf === "declined") wrF = "done"; else if (wrF === "done") wrF = "needs"; }
  wrRF = rf; }

/* ---------------- bits ---------------- */
function wrSafeTitle(r){ try { return reqTitle(r); } catch (e) { return [r.from || "Request", ""]; } }
function wrSpot(r){ var x = r && r.slot && slot(r.slot), sv = x && svc(x.sid); return x && sv ? { x: x, sv: sv } : null; }
function wrSvcName(sv){ return (SVC[sv.svc] && SVC[sv.svc].name) || sv.svc; }
function wrAsked(r){ var m = /^r(\d{12,14})$/.exec(String(r.id || "")); return m ? +m[1] : 0; }
function wrStateChip(r){
  if (wrWaiting(r)) return '<span class="chip c-mut">Waiting</span>';
  if (r.state === "pending") return '<span class="chip c-warn">Needs you</span>';
  return '<span class="chip ' + (r.state === "approved" ? 'c-ok' : 'c-late') + '">' + (r.state === "approved" ? 'Approved' : 'Declined') + '</span>'; }
function wrHay(r){ var t = wrSafeTitle(r), sp = wrSpot(r);
  return [t[0], t[1], r.from, r.to, r.note, r.reason, r.range, WR_KIND[r.kind], sp && sp.x.team, sp && sp.x.role].join(" "); }

/* the list on the left */
function wrRow(r, sel){ var t = wrSafeTitle(r), on1 = r.id === sel, sub = t[1] || "";
  return '<div class="row' + (on1 ? ' won' : '') + '" tabindex="0" data-wnav data-wr-row="' + esc(r.id) + '"' + WIDE.attrs({ a: "wideSel", s: "reqDetail", id: r.id })
    + (on1 ? ' aria-current="true"' : '') + ' title="Open this request">' + ava(r.from, 36)
    + '<div class="m"><div class="t">' + esc(t[0]) + '</div>' + (sub ? '<div class="s">' + esc(sub) + '</div>' : '')
    + (r.note ? '<div class="s wr-note">"' + esc(r.note) + '"</div>' : '') + '</div>'
    + '<div class="wr-r"><span class="chip c-acc">' + esc(WR_KIND[r.kind] || "Request") + '</span>' + (wrF === "needs" || wrF === "waiting" ? '' : wrStateChip(r)) + '</div></div>'; }

/* what happened so far, top to bottom */
function wrTimeline(r){ var at = wrAsked(r), items = [], who = r.by ? " by " + r.by : "";
  items.push(["on", "Asked by " + r.from, at ? whenOf(at, "") : ""]);
  if (r.kind === "swap") {
    if (r.stage >= 2) items.push(["on", r.to + " accepted", ""]);
    else if (r.state === "declined") items.push(r.by ? ["no", "Stopped" + who, r.reason ? "Reason: " + r.reason : ""] : ["no", r.to + " can't swap", ""]);
    else if (r.state === "pending") items.push(["now", "Waiting for " + r.to, "Then a leader approves"]);
    if (r.stage >= 2 || r.state === "approved") items.push(r.state === "approved" ? ["on", "Approved" + who, ""] : r.state === "declined" ? ["no", "Declined" + who, r.reason ? "Reason: " + r.reason : ""] : ["now", "A leader approves", "Needs you"]);
    else if (r.state === "pending") items.push(["", "A leader approves", ""]);
  } else if (r.state === "approved") items.push(["on", "Approved" + who, ""]);
  else if (r.state === "declined") items.push(["no", "Declined" + who, r.reason ? "Reason: " + r.reason : ""]);
  else items.push(["now", "A leader answers", "Needs you"]);
  return '<div class="grp"><ul class="wr-tl">' + items.map(function(i){ return '<li class="' + i[0] + '"><b>' + esc(i[1]) + '</b>' + (i[2] ? '<span>' + esc(i[2]) + '</span>' : '') + '</li>'; }).join("") + '</ul></div>'; }
function wrKV(k, v){ return '<div class="row"><span class="wr-k">' + esc(k) + '</span><div class="wr-v">' + v + '</div></div>'; }
/* the spot the request is about */
function wrSpotCard(r){ var sp = wrSpot(r);
  if (!sp) return r.kind === "blockout" ? '<div class="lbl">Dates</div><div class="grp">' + wrKV("Away", esc(r.range || "")) + (r.reason ? wrKV("Why", esc(r.reason)) : '') + '</div>' : '';
  var x = sp.x, sv = sp.sv, fl = (S.flags || {})[x.id], now = x.person && x.status !== "declined" && x.status !== "open" ? x.person : "";
  return '<div class="lbl">The spot</div><div class="grp">'
    + wrKV("Service", esc(wrSvcName(sv)) + '<div class="small">' + esc(dLong(sv.date)) + (SVC[sv.svc] && SVC[sv.svc].time ? ' · ' + esc(SVC[sv.svc].time) : '') + '</div>')
    + wrKV("Team", esc(x.team)) + wrKV("Spot", esc(x.role))
    + wrKV("On it now", now ? esc(now) + (x.status === "pending" ? ' <span class="chip c-mut">Not confirmed</span>' : '') : '<span class="chip c-warn">Open</span>')
    + (fl ? wrKV("Flag", esc(fl)) : '') + (x.note ? wrKV("Note", esc(x.note)) : '')
    + '<div class="row tap" tabindex="0" data-a="openSvc" data-id="' + esc(sv.id) + '" role="button"><div class="m"><div class="t" style="color:var(--accent)">Open in Schedule</div></div><span class="chev">›</span></div>'
    + '</div>'; }
/* a person on the request: their teams, their next serves, and their other requests */
function wrPerson(p, r, label){ if (!p) return '';
  var sc = scoped(), next = S.slots.filter(function(x){ var sv = svc(x.sid); return x.person === p && x.status !== "declined" && sv && sv.date >= TODAY && (!sc || sc.indexOf(x.team) >= 0); })
    .sort(function(a, b){ return svc(a.sid).date < svc(b.sid).date ? -1 : svc(a.sid).date > svc(b.sid).date ? 1 : 0; }).slice(0, 4);
  var other = wrVisible().filter(function(q){ return q.id !== r.id && (q.from === p || q.to === p); }).slice(0, 5);
  return '<div class="lbl">' + esc(label) + '</div><div class="grp">'
    + '<div class="row">' + ava(p, 36) + '<div class="m"><div class="t">' + esc(p) + '</div><div class="s">' + esc(teamsOf(p).join(", ") || "No team") + '</div></div></div>'
    + '<div class="row wr-sh">Coming up</div>'
    + (next.length ? next.map(function(x){ var sv = svc(x.sid); return '<div class="row"><div class="m"><div class="s">' + esc(dShort(sv.date) + " · " + wrSvcName(sv)) + '</div><div class="t">' + esc(x.role) + ' <span class="s">' + esc(x.team) + '</span></div></div></div>'; }).join("") : '<div class="row"><div class="m"><div class="s">No serves coming up</div></div></div>')
    + (other.length ? '<div class="row wr-sh">Other requests</div>' : '') + other.map(function(q){ var t = wrSafeTitle(q); return '<div class="row tap" tabindex="0"' + WIDE.attrs({ a: "wideSel", s: "reqDetail", id: q.id }) + ' role="button"><div class="m"><div class="t">' + esc(t[0]) + '</div><div class="s">' + esc(t[1] || "") + '</div></div>' + wrStateChip(q) + '<span class="chev">›</span></div>'; }).join("")
    + '</div>'; }
/* the open request: the phone's own page (its checks and buttons) with the rest beside it */
function wrDetail(sel){
  var r = sel ? req(sel) : null;
  if (!r || !visibleReq(r)) return WIDE.empty(sel ? "This request is gone." : wrIds.length ? "Pick a request on the left." : "No requests here.");
  var page = WIDE.phone("reqDetail", { s: "reqDetail", id: r.id }), at = wrAsked(r);
  var meta = '<div class="wr-meta"><span class="chip c-acc">' + esc(WR_KIND[r.kind] || "Request") + '</span>' + wrStateChip(r) + (at ? '<span>Asked ' + esc(whenOf(at, "")) + '</span>' : '') + '</div>';
  var side = '<div class="lbl">Timeline</div>' + wrTimeline(r) + wrSpotCard(r) + wrPerson(r.from, r, r.kind === "swap" ? "Asked by" : "Who asked") + (r.kind === "swap" ? wrPerson(r.to, r, "Swap with") : '');
  return '<div class="wr-det"><div class="wr-main">' + meta + ((page && page.body) || '') + '</div><div class="wr-side">' + side + '</div></div>'; }

/* ---------------- the screen ---------------- */
function wrDraw(){
  wrSync();
  var all = wrVisible(), sel = WIDE.sel("reqDetail"), sc = scoped();
  var n = { needs: all.filter(wrNeeds).length, waiting: all.filter(wrWaiting).length, done: all.filter(wrDone).length, all: all.length };
  var kinds = WR_KINDS.filter(function(k){ return k[0] === wrK || all.some(function(r){ return r.kind === k[0]; }); });
  var list = all.filter(function(r){ return WR_IN[wrF](r) && (wrK === "all" || r.kind === wrK) && WIDE.match("wrq", wrHay(r)); });
  wrIds = list.map(function(r){ return r.id; }); wrOpen = sel;
  var empty = WIDE.q.wrq && String(WIDE.q.wrq).trim() ? "No request matches." : wrK !== "all" ? "No " + (WR_KIND[wrK] || "").toLowerCase() + " requests here."
    : { needs: "Nothing needs you. All caught up.", waiting: "No swaps waiting.", done: "Nothing answered yet.", all: "No requests yet." }[wrF];
  var master = (list.length ? '<div class="wr-count">' + list.length + (list.length === 1 ? ' request' : ' requests') + '</div><div class="wr-list" role="list">' + list.map(function(r){ return wrRow(r, sel); }).join("") + '</div>' : WIDE.empty(empty));
  var bar = WIDE.seg([["needs", "Needs you" + (n.needs ? " " + n.needs : "")], ["waiting", "Waiting" + (n.waiting ? " " + n.waiting : "")], ["done", "Done"], ["all", "All"]], wrF, { a: "wrFilter" })
    + (kinds.length > 1 || wrK !== "all" ? WIDE.seg([["all", "All kinds"]].concat(kinds), wrK, { a: "wrKind" }) : '')
    + '<span class="wsp"></span>' + WIDE.search("wrq", "Find a request");
  var sub = (n.needs ? n.needs + (n.needs === 1 ? " needs you" : " need you") : "Nothing needs you") + (n.waiting ? " · " + n.waiting + " waiting" : "") + (sc ? " · Your teams: " + sc.join(", ") : "");
  return WIDE.page({ title: "Requests", sub: sub, bar: bar, fill: true,
    body: WIDE.split(master, wrDetail(sel), { w: "clamp(340px, 30vw, 460px)", mkey: "wr-list:" + wrF + ":" + wrK, dkey: "wr:" + (sel || "") }) }); }

WIDE.register("admin:reqs", function(){ return wrDraw(); });
/* a request opened from Requests or the Dashboard opens in the inbox; one opened from My requests stays the phone page */
WIDE.register("reqDetail", function(){ return wrDraw(); }, { tabs: ["reqs", "dash"], keys: wrKeys, when: function(){ return (S.stack || []).length === 1; } });
/* Esc closes the open request: up a level, as on People (from the Dashboard, back to the Dashboard) */
function wrKeys(ev){ if (ev.key !== "Escape" || WIDE.sel("reqDetail") == null) return false;
  S.stack.pop(); S.sheet = null; render(); return true; }

/* ---------------- actions ---------------- */
/* which list shows. The phone's filter follows: Done is the phone's Approved (or Declined, if that was showing). */
A.wrFilter = function(d){ if (!WR_IN[d.v]) return; wrF = d.v;
  S.reqFilter = d.v === "done" ? (S.reqFilter === "declined" ? "declined" : "approved") : "pending"; wrRF = S.reqFilter; render(); };
A.wrKind = function(d){ wrK = d.v === "all" || WR_KIND[d.v] ? d.v : "all"; render.same = true; render(); };

/* ---------------- focus ---------------- */
/* a redraw replaces the list, so the row that had the focus gets it back; when the open request was answered (it
   page closes), its row gets the focus, or the row that took its place when it left the list: ready for Enter */
function wrRowEl(id){ var l = app.querySelectorAll(".wr-list [data-wr-row]"); for (var i = 0; i < l.length; i++) if (l[i].getAttribute("data-wr-row") === id) return l[i]; return null; }
function wrMine(){ return !!WIDE.cur && (WIDE.cur.key === "admin:reqs" || WIDE.cur.key === "reqDetail"); }
var baseRenderWreqs = render;
render = function(){
  var was = wrMine(), ae = document.activeElement, rowId = null, sel0 = null, ids0 = null;
  if (was) { if (ae && ae.getAttribute && ae.getAttribute("data-wr-row") != null && app.contains(ae)) rowId = ae.getAttribute("data-wr-row");
    sel0 = wrOpen; ids0 = wrIds.slice(); } /* an action changes S.stack before it redraws: what was open is the last draw's */
  var out = baseRenderWreqs.apply(this, arguments);
  if (was && wrMine() && !S.sheet) { var el = null, now = document.activeElement, idle = !now || now === document.body;
    if (rowId != null) el = wrRowEl(rowId);
    else if (idle && sel0 && WIDE.sel("reqDetail") == null && wrIds.length) {
      var i = ids0.indexOf(sel0), nxt = null; for (var j = Math.max(i, 0); j < ids0.length && !nxt; j++) if (wrIds.indexOf(ids0[j]) >= 0) nxt = ids0[j];
      el = wrRowEl(nxt || wrIds[wrIds.length - 1]); }
    if (el && el !== document.activeElement) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }); } }
  return out; };
}, "wide-reqs.js");
