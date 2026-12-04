/* Roster: laptop views for the lists under More (Dec 3).
   Owner: "update all settings and screens to have a laptop view in the app".
   Owns the pushed screen keys:
   - "checklistsAdmin" (More > Checklists): a table of checklists on the left, the picked one on the right with its
     items, who ticked them this Sunday and the same "Add an item" box as the phone.
   - "eventsAdmin" (More > Events): the event banners by day on the left, the picked one on the right.
   - "todosAdmin" (More > Onboarding to-dos): the to-dos on the left, the picked one on the right with who has
     confirmed it.
   - "detail" (a spot's details, opened by its address in the leader and admin views): the service's spots on the
     left, the phone's own details of the picked spot on the right.
   - "avail" (More > You > Availability, for a leader or an admin with a Roster name): your blockout dates beside
     your serves coming up.
   The pick is the pushed screen's id ({ s: "checklistsAdmin", id: "k123" }), so it is in the address and ‹ and the
   browser's Back work. The phone screens ignore the id. Every button is the phone's own action or sheet: addCk,
   addItem, addEvent, addTodo, blockout, rmBlock, tick. The phone has no edit or delete for checklists, events or
   to-dos, so neither has the laptop. A team leader sees what the phone shows them: their own teams' checklists and
   to-dos. A screen whose feature is switched off is not drawn (screenOk closes it, as on the phone). */
RosterIn(function(){
"use strict";

(function(){ var st = document.createElement("style"); st.textContent =
  '.wl-det{max-width:680px;margin:0 auto}'
  + '.wl-hd{display:flex;align-items:flex-start;gap:12px;margin:0 2px 4px}.wl-hd .wsp{flex:1}'
  + '.wl-hd h2{margin:0;font:600 22px/28px var(--font);overflow-wrap:anywhere}'
  + '.wl-hd .wl-s{color:var(--muted);font:400 14px/20px var(--font);margin-top:2px}'
  + '.wl-hd .chip{flex:none;margin-top:4px}'
  + '.wl-note{margin:10px 2px 0;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.wl-txt{margin:12px 0 0;padding:12px 16px;background:#fff;border:1px solid var(--line);border-radius:12px;font:400 15px/21px var(--font);color:var(--ink);overflow-wrap:anywhere}'
  + 'body.wideOn .wl-items .row{min-height:0;padding:10px 14px}'
  + 'body.wideOn .wl-items .row .t{font:500 15px/20px var(--font)}body.wideOn .wl-items .row .s{font:400 13px/18px var(--font)}'
  + 'body.wideOn .wl-items form.row .btn.sm{width:auto;padding:0 14px}'
  + '.wl-nm{display:flex;align-items:center;gap:10px;min-width:0}.wl-nm b{font-weight:600;overflow-wrap:anywhere}'
  + '.wl-t{font-weight:600}'
  + '.wl-mt{display:block;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.wl-cq{container-type:inline-size}'
  + '@container (max-width:640px){.wl-h1{display:none}}'
  + '@container (max-width:480px){.wl-h2{display:none}}'
  /* the service's spots on the left of a spot's details */
  + 'body.wideOn .wl-spots .row{min-height:0;padding:8px 12px;gap:10px;cursor:pointer}'
  + 'body.wideOn .wl-spots .row:hover{background:#FAFAFC}'
  + 'body.wideOn .wl-spots .row.won{background:var(--accent-soft)}'
  + '.wl-spots .row .t{font:500 15px/20px var(--font)}.wl-spots .row .s{font:400 13px/18px var(--font)}'
  + '.wl-gh{padding:12px 12px 4px;font:600 12px/16px var(--font);letter-spacing:.04em;text-transform:uppercase;color:var(--muted);border-top:1px solid var(--line)}'
  + '.wl-gh:first-child{border-top:0}'
  + '.wl-pd{max-width:560px;margin:0 auto}'
  + '.wl-pd>.lbl:first-child{margin-top:0}'
  /* serves coming up beside the blockouts */
  + 'body.wideOn .wl-up .row{min-height:0;padding:10px 14px}'
  + '.wl-up .row .t{font:500 15px/20px var(--font)}.wl-up .row .s{font:400 13px/18px var(--font)}'
  + '.wl-sub{margin:0 2px 10px;color:var(--muted);font:400 13px/18px var(--font)}';
  document.body.appendChild(st); })();

/* registers a laptop screen unless another file already has it (a second register would throw and stop this file) */
function wlReg(key, fn, opts){
  if (WIDE.reg[key] || typeof SCREENS[key] !== "function") { console.warn("wide-lists: " + key + " skipped"); return; }
  WIDE.register(key, fn, opts); }
/* the row picked on the right: the pushed screen's id, else the first row */
function wlPick(list, key){ var sel = WIDE.sel(key); return list.filter(function(r){ return r.id === sel; })[0] || list[0] || null; }
/* the first row as the table shows it (its sort), so the one open on the right is the one marked at the top */
function wlFirst(list, key, tid, cols, k0){ return wlPick(WIDE.sortRows(list, cols, WIDE.sortOf(tid, k0, 1)), key); }
function wlPlural(n, one, many){ return n + " " + (n === 1 ? one : many); }
function wlSvcName(code){ return SVC[code] && SVC[code].name ? SVC[code].name : code; }

/* ---------------- Checklists ---------------- */
/* a team leader sees only their own teams' checklists, as on the phone */
function wlCks(){ var sc = scoped(); return S.checklists.filter(function(k){ return !sc || sc.indexOf(k.team) >= 0; }); }
/* this Sunday's ticks are kept under the Dashboard's service, as on the phone */
function wlDk(){ var ds = dashSvc(); return ds ? ds.id + "|" : "-|"; }
function wlCkDone(k, dk){ return k.items.filter(function(_, i){ return S.ticks[dk + k.id + "|" + i]; }).length; }
function wlCkDraw(){
  var list = wlCks(), cur = null, dk = wlDk();
  var tools = WIDE.btn("Add a checklist", { a: "sheet", s: "addCk" }, { primary: true });
  var note = '<p class="wl-note">Volunteers on that team see the list on their serve details and tick items off.</p>';
  if (!list.length) return WIDE.page({ title: "Checklists", tools: tools, body: WIDE.empty("No checklists yet.") + note });
  var cols = [
      { k: "title", label: "Checklist", sort: function(k){ return k.title; }, html: function(k){ return '<span class="wl-t">' + esc(k.title) + '</span>'; } },
      { k: "team", label: "Team", sort: function(k){ return k.team; }, html: function(k){ return esc(k.team); } },
      { k: "svc", label: "Service", sort: function(k){ return k.svc; }, html: function(k){ return esc(k.svc); }, cls: "wnw" },
      { k: "due", label: "Done by", sort: function(k){ return k.due || ""; }, html: function(k){ return esc(k.due || ""); }, cls: "wnw wmu wl-h1" },
      { k: "n", label: "Items", sort: function(k){ return k.items.length; }, html: function(k){ return String(k.items.length); }, cls: "wr wl-h2" },
      { k: "done", label: "This Sunday", sort: function(k){ return k.items.length ? wlCkDone(k, dk) / k.items.length : 0; },
        html: function(k){ var d = wlCkDone(k, dk); return '<span class="chip ' + (k.items.length && d === k.items.length ? 'c-ok' : 'c-mut') + '">' + d + '/' + k.items.length + '</span>'; }, cls: "wnw" } ];
  cur = wlFirst(list, "checklistsAdmin", "wl-ck", cols, "title");
  var table = WIDE.table({ id: "wl-ck", sort: "title", cols: cols, rows: list, row: function(k){ return { a: "wideSel", s: "checklistsAdmin", id: k.id, on: k === cur, title: "Open " + k.title }; } });
  var done = wlCkDone(cur, dk);
  var det = '<div class="wl-det"><div class="wl-hd"><div><h2>' + esc(cur.title) + '</h2><div class="wl-s">' + esc(cur.team) + ' · ' + esc(wlSvcName(cur.svc)) + (cur.due ? ' · by ' + esc(cur.due) : '') + '</div></div><span class="wsp"></span>'
    + '<span class="chip ' + (cur.items.length && done === cur.items.length ? 'c-ok' : 'c-mut') + '">' + done + '/' + cur.items.length + ' this Sunday</span></div>'
    + '<div class="lbl">Items</div><div class="grp wl-items">' + cur.items.map(function(t, i){ var tk = S.ticks[dk + cur.id + "|" + i];
      return '<div class="row"><div class="m"><div class="t">' + esc(t) + '</div><div class="s">' + (tk ? 'Done by ' + esc(tk.by) + ' · ' + esc(tk.at) : 'Not done yet') + '</div></div>' + (tk ? '<span class="chip c-ok">Done</span>' : '') + '</div>'; }).join("")
    + '<form class="row" data-a="addItem" data-id="' + esc(cur.id) + '"><input class="field" name="t" id="wlItem" placeholder="Add an item" aria-label="Add an item to ' + esc(cur.title) + '" style="min-height:40px;padding:8px 12px;background:var(--ground)"><button class="btn sm" type="submit">Add</button></form></div>'
    + note + '</div>';
  return WIDE.page({ title: "Checklists", sub: wlPlural(list.length, "checklist", "checklists"), tools: tools, fill: true,
    body: WIDE.panes([{ html: table, key: "wl-ck-list", master: true, cls: "wl-cq" }, { html: det, w: "minmax(360px,1fr)", key: "wl-ck:" + cur.id }]) }); }

/* ---------------- Events ---------------- */
function wlEvWhen(e){ return e.date === TODAY ? ["Today", "c-acc"] : e.date < TODAY ? ["Past", "c-mut"] : ["Coming up", "c-ok"]; }
function wlEvDraw(){
  var list = S.events.slice(), cur = null;
  var tools = WIDE.btn("Add an event", { a: "sheet", s: "addEvent" }, { primary: true });
  if (!list.length) return WIDE.page({ title: "Event Banners", tools: tools, body: WIDE.empty("No events yet.") });
  var cols = [
      { k: "date", label: "Day", sort: function(e){ return e.date; }, html: function(e){ return esc(dShort(e.date)); }, cls: "wnw" },
      { k: "title", label: "Event", sort: function(e){ return e.title; }, html: function(e){ return '<span class="wl-t">' + esc(e.title) + '</span>'; } },
      { k: "note", label: "Note", sort: function(e){ return e.note || ""; }, html: function(e){ return esc(e.note || ""); }, cls: "wmu wl-h1" },
      { k: "when", label: "When", sort: function(e){ return e.date < TODAY ? 2 : e.date === TODAY ? 0 : 1; }, html: function(e){ var w = wlEvWhen(e); return '<span class="chip ' + w[1] + '">' + w[0] + '</span>'; }, cls: "wnw wl-h2" } ];
  cur = wlFirst(list, "eventsAdmin", "wl-ev", cols, "date");
  var table = WIDE.table({ id: "wl-ev", sort: "date", cols: cols, rows: list, row: function(e){ return { a: "wideSel", s: "eventsAdmin", id: e.id, on: e === cur, title: "Open " + e.title }; } });
  var w = wlEvWhen(cur), svs = svcsOn(cur.date);
  var det = '<div class="wl-det"><div class="wl-hd"><div><h2>' + esc(cur.title) + '</h2><div class="wl-s">' + esc(dLong(cur.date)) + '</div></div><span class="wsp"></span><span class="chip ' + w[1] + '">' + w[0] + '</span></div>'
    + '<div class="lbl">Banner</div><div class="evb" style="margin:0"><b>' + esc(cur.title) + '</b>' + (cur.note ? '<span>' + esc(cur.note) + '</span>' : '') + '</div>'
    + '<p class="wl-note">Shows as a banner on that day for leaders and volunteers.</p>'
    + '<div class="lbl">Services that day</div>' + (svs.length ? '<div class="grp wl-items">' + svs.map(function(sv){
        return '<div class="row tap" data-a="openSvc" data-id="' + esc(sv.id) + '" tabindex="0" data-wnav><div class="m"><div class="t">' + esc(wlSvcName(sv.svc)) + '</div><div class="s">' + esc(dShort(sv.date)) + (sv.published === false ? ' · not published' : '') + '</div></div><span class="chev">›</span></div>'; }).join("") + '</div>'
      : '<div class="wl-sub">No service that day.</div>') + '</div>';
  return WIDE.page({ title: "Event Banners", sub: wlPlural(list.length, "event", "events"), tools: tools, fill: true,
    body: WIDE.panes([{ html: table, key: "wl-ev-list", master: true, cls: "wl-cq" }, { html: det, w: "minmax(360px,1fr)", key: "wl-ev:" + cur.id }]) }); }

/* ---------------- Onboarding to-dos ---------------- */
/* a team leader sees only to-dos for their own teams, as on the phone */
function wlTds(){ var sc = scoped(); return S.todos.filter(function(t){ return !sc || t.teams.some(function(x){ return sc.indexOf(x) >= 0; }); }); }
/* who should confirm a to-do: everyone on its teams (every team when it has none), as the phone counts them */
function wlNeed(t){ return Object.keys(POOL).filter(function(tm){ return !t.teams.length || t.teams.indexOf(tm) >= 0; })
  .reduce(function(a, tm){ POOL[tm].forEach(function(p){ if (a.indexOf(p) < 0) a.push(p); }); return a; }, []).sort(); }
function wlTdDraw(){
  var list = wlTds(), cur = null;
  var tools = WIDE.btn("Add a to-do", { a: "sheet", s: "addTodo" }, { primary: true });
  if (!list.length) return WIDE.page({ title: "Onboarding to-dos", tools: tools, body: WIDE.empty("No to-dos yet.") });
  var cnt = {}; list.forEach(function(t){ var n = wlNeed(t); cnt[t.id] = [n.filter(function(p){ return (S.todoDone[t.id] || {})[p]; }).length, n.length]; });
  var cols = [
      { k: "title", label: "To-do", sort: function(t){ return t.title; }, html: function(t){ return '<span class="wl-t">' + esc(t.title) + '</span>' + (t.text ? '<span class="wl-mt">' + esc(t.text) + '</span>' : ''); } },
      { k: "for", label: "For", sort: function(t){ return t.teams.join(", ") || "Everyone"; }, html: function(t){ return esc(t.teams.join(", ") || "Everyone"); }, cls: "wmu wl-h1" },
      { k: "done", label: "Confirmed", sort: function(t){ var c = cnt[t.id]; return c[1] ? c[0] / c[1] : 0; },
        html: function(t){ var c = cnt[t.id]; return '<span class="chip ' + (c[1] && c[0] === c[1] ? 'c-ok' : 'c-mut') + '">' + c[0] + ' of ' + c[1] + '</span>'; }, cls: "wnw" } ];
  cur = wlFirst(list, "todosAdmin", "wl-td", cols, "title");
  var table = WIDE.table({ id: "wl-td", sort: "title", cols: cols, rows: list, row: function(t){ return { a: "wideSel", s: "todosAdmin", id: t.id, on: t === cur, title: "Open " + t.title }; } });
  var need = wlNeed(cur), dn = S.todoDone[cur.id] || {}, c = cnt[cur.id];
  var people = WIDE.table({ id: "wl-tdp", sort: "st", cols: [
      { k: "name", label: "Name", sort: function(p){ return p; }, html: function(p){ return '<span class="wl-nm">' + ava(p, 28) + '<b>' + esc(p) + '</b></span>'; } },
      { k: "st", label: "Status", sort: function(p){ return dn[p] ? 1 : 0; }, html: function(p){ return dn[p] ? '<span class="chip c-ok">Done ' + esc(dn[p]) + '</span>' : '<span class="chip c-mut">Not yet</span>'; }, cls: "wnw" } ],
    rows: need, empty: "No one on these teams yet." });
  var det = '<div class="wl-det"><div class="wl-hd"><div><h2>' + esc(cur.title) + '</h2><div class="wl-s">For ' + esc(cur.teams.join(", ") || "everyone") + '</div></div><span class="wsp"></span>'
    + '<span class="chip ' + (c[1] && c[0] === c[1] ? 'c-ok' : 'c-mut') + '">' + c[0] + ' of ' + c[1] + ' confirmed</span></div>'
    + (cur.text ? '<div class="wl-txt">' + esc(cur.text) + '</div>' : '')
    + '<p class="wl-note">New volunteers on these teams see it on Home until they confirm.</p>'
    + '<div class="lbl">Who has confirmed</div>' + people + '</div>';
  return WIDE.page({ title: "Onboarding to-dos", sub: wlPlural(list.length, "to-do", "to-dos"), tools: tools, fill: true,
    body: WIDE.panes([{ html: table, key: "wl-td-list", master: true, cls: "wl-cq" }, { html: det, w: "minmax(380px,1fr)", key: "wl-td:" + cur.id }]) }); }

/* ---------------- A spot's details ---------------- */
/* the left: every spot on that service, by team (a team leader: their own teams and the spot's team).
   The right: the phone's own details of the picked spot, so its checklist ticks work the same. */
function wlDetailDraw(o, phone){
  var x = o && slot(o.id), sv = x && svc(x.sid); if (!sv) return null;
  var sc = scoped(), teams = [], by = {};
  S.slots.forEach(function(y){ if (y.sid !== x.sid) return; if (sc && sc.indexOf(y.team) < 0 && y.team !== x.team) return;
    if (!by[y.team]) { by[y.team] = []; teams.push(y.team); } by[y.team].push(y); });
  var master = '<div class="grp wl-spots">' + teams.map(function(t){ return '<div class="wl-gh">' + esc(t) + '</div>' + by[t].map(function(y){
      return '<div class="row' + (y.id === x.id ? ' won" aria-current="true' : '') + '" data-a="wideSel" data-s="detail" data-id="' + esc(y.id) + '" tabindex="0" data-wnav title="Open ' + esc(y.role) + '">'
        + '<div class="m"><div class="t">' + esc(y.role) + '</div><div class="s">' + esc(y.person || "Open spot") + '</div></div>' + statusChip(y) + '</div>'; }).join(""); }).join("") + '</div>';
  var ph = phone(o) || {};
  return WIDE.page({ title: "Serve details", sub: dLong(sv.date) + " · " + wlSvcName(sv.svc), fill: true,
    body: WIDE.split(master, '<div class="wl-pd">' + (ph.body || '') + '</div>', { w: "340px", mkey: "wl-sp:" + x.sid, dkey: "wl-d:" + x.id }) }); }

/* ---------------- Your availability ---------------- */
/* your blockout dates (Add and Remove are the phone's) beside your serves coming up, with the ones you are away for */
function wlDays(b){ var f = b.fromIso, t = b.toIso || b.fromIso; if (!f) return ""; return Math.round((dt(t) - dt(f)) / 864e5) + 1; }
function wlAvailDraw(o, phone){
  if (!ME) return null;
  phone(o); /* the phone screen drops blockouts that have passed: keep that */
  var l = myBlocks(), rows = l.map(function(b, i){ return { b: b, i: i }; });
  var table = WIDE.table({ id: "wl-bl", sort: "from", cols: [
      { k: "from", label: "From", sort: function(r){ return r.b.fromIso || ""; }, html: function(r){ return esc(r.b.from || ""); }, cls: "wnw" },
      { k: "to", label: "To", sort: function(r){ return r.b.toIso || r.b.fromIso || ""; }, html: function(r){ return esc(r.b.to || r.b.from || ""); }, cls: "wnw" },
      { k: "days", label: "Days", sort: function(r){ var d = wlDays(r.b); return d === "" ? "" : d; }, html: function(r){ return String(wlDays(r.b)); }, cls: "wr" },
      { k: "why", label: "Reason", sort: function(r){ return r.b.reason || ""; }, html: function(r){ return esc(r.b.reason || ""); }, cls: "wmu" },
      { k: "rm", label: "", html: function(r){ return WIDE.btn("Remove", { a: "rmBlock", i: r.i }, { title: "Remove this blockout" }); }, cls: "wr", w: "96px" } ],
    rows: rows, empty: "No dates blocked out." });
  var up = S.slots.filter(function(x){ var sv = svc(x.sid); return x.person === ME && x.status !== "declined" && sv && sv.date >= TODAY; })
    .sort(function(a, b){ var da = svc(a.sid).date, db = svc(b.sid).date; return da < db ? -1 : da > db ? 1 : 0; });
  var right = '<div class="lbl">Your serves coming up</div>' + (up.length ? '<div class="grp wl-up">' + up.slice(0, 12).map(function(x){ var sv = svc(x.sid), away = blockedOn(ME, sv);
      return '<div class="row"><div class="m"><div class="t">' + esc(dShort(sv.date)) + ' · ' + esc(sv.svc) + '</div><div class="s">' + esc(x.role) + ' · ' + esc(x.team) + '</div></div>'
        + (away ? '<span class="chip c-late">Away</span>' : statusChip(x)) + '</div>'; }).join("") + '</div>'
      + (up.some(function(x){ return blockedOn(ME, svc(x.sid)); }) ? '<p class="wl-note">You are on for a day you blocked out. Tell your leader or ask for cover.</p>' : '')
    : WIDE.empty("Nothing scheduled."));
  var left = '<div class="lbl">Blockout dates</div><p class="wl-sub">You won\'t be scheduled on these days. Leaders are told.</p>' + table;
  return WIDE.page({ title: "Availability", sub: "Dates you can't serve", tools: WIDE.btn("Block out dates", { a: "sheet", s: "blockout" }, { primary: true }),
    body: WIDE.cols([left, right], { n: 2 }) }); }

/* a spot's details opened on a service: the picked spot on the left is brought into view once (later picks on the same
   service keep the list where it is) */
var wlSpSeen = null, baseRenderWlists = render;
render = function(){
  var out = baseRenderWlists.apply(this, arguments);
  var pane = WIDE.cur && WIDE.cur.key === "detail" ? app.querySelector('[data-wkeep^="wl-sp:"]') : null;
  if (!pane) { if (!WIDE.cur || WIDE.cur.key !== "detail") wlSpSeen = null; return out; }
  if (pane.dataset.wkeep !== wlSpSeen) { wlSpSeen = pane.dataset.wkeep;
    var r = pane.querySelector(".row.won"); if (r) { var pr = pane.getBoundingClientRect(), rr = r.getBoundingClientRect();
      if (rr.top < pr.top || rr.bottom > pr.bottom) pane.scrollTop += rr.top - pr.top - Math.round(pane.clientHeight / 3); } }
  return out; };

wlReg("checklistsAdmin", wlCkDraw, { when: function(){ return on("checklists"); } });
wlReg("eventsAdmin", wlEvDraw, { when: function(){ return on("events"); } });
wlReg("todosAdmin", wlTdDraw, { when: function(){ return on("onboarding"); } });
wlReg("detail", wlDetailDraw, { when: function(o){ return !!(o && slot(o.id)); } });
wlReg("avail", wlAvailDraw, { when: function(){ return !!ME; } });
}, "wide-lists.js");
