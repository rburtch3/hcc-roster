/* Roster: the laptop Dashboard (Dec 2).
   Owns the screen key "admin:dash" (the Dashboard tab). The bell's "notifs" screen may be registered here too if the
   laptop Dashboard shows notifications itself; nothing else owns it.
   Shared helpers (WIDE.register, WIDE.page, WIDE.cols, WIDE.stats, WIDE.table, ...) come from /wide.js; the guide for
   the four laptop screens explains them. Phones and narrow windows keep the phone Dashboard: register only the wide one.
   "admin:dash" runs inside onlyMine by default, so a team leader's S.slots holds only their own teams' spots.

   Owner: "build new views for the laptop that are diff than the mobile view". On a laptop the Dashboard is one wide
   overview: number tiles across the top; this week's services side by side (counts, a bar, the open spots, publish
   state, Schedule / Grid / Publish); then on the left the requests that need you, with Approve and Decline in the row,
   and the open spots in the weeks after (a sortable table); on the right swaps still waiting for a reply, who is away
   soon, events, checklists and quick links. Every button is an action the phone already has (approve, decline,
   acceptSwap, declineSwap, sheet:swapStop, sheet:fill, sheet:statList, openSvc, gridPub, push, tab); the one new action,
   wdGrid, only opens the Grid on a service's tab. A team leader sees only their teams' spots, requests and blockouts,
   exactly as on the phone (onlyMine, visibleReq, comingBlocks). */
RosterIn(function(){
"use strict";

var WD_LATER = 4; /* weeks of open spots listed after this week */

(function(){ var st = document.createElement("style"); st.textContent =
  /* this week: one card per service */
  '.wd-svc{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 16px 12px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box;min-width:0}'
  + '.wd-svc.wd-next{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}'
  + '.wd-sh{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 8px;margin-top:2px}'
  + '.wd-sn{font:600 16px/21px var(--font);color:var(--ink)}'
  + '.wd-sd{font:400 13px/18px var(--font);color:var(--muted)}.wd-sd b{font-weight:600;color:var(--accent)}'
  + '.wd-nums{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}'
  + '.wd-n{border:1px solid var(--line);border-radius:10px;background:#fff;padding:6px 4px;text-align:center;font:inherit;color:inherit;cursor:pointer}'
  + '.wd-n:hover{border-color:var(--accent)}.wd-n b{display:block;font:600 20px/24px var(--font)}.wd-n span{font:400 12px/15px var(--font);color:var(--muted)}'
  + '.wd-n.ok b{color:var(--ok)}.wd-n.warn b{color:var(--warn)}.wd-n.late b{color:var(--late)}'
  + '.wd-svc .bar{height:6px}'
  + '.wd-ev{font:500 13px/18px var(--font);color:var(--accent);background:var(--accent-soft);border-radius:8px;padding:4px 8px}'
  + '.wd-ol{border-top:1px solid var(--line);margin:0 -16px;flex:1}'
  + '.wd-ol .row{min-height:0;padding:6px 16px;gap:8px}.wd-ol .row .t{font:500 14px/19px var(--font)}.wd-ol .row .s{font:400 12px/16px var(--font)}'
  + '.wd-ol .wd-more{display:block;padding:6px 16px 0;font:500 13px/18px var(--font);color:var(--accent);cursor:pointer;background:none;border:0}'
  + '.wd-ol .wd-all{padding:10px 16px 4px;font:400 13px/18px var(--font);color:var(--ok)}'
  + '.wd-sf{display:flex;gap:6px;flex-wrap:wrap;align-items:center;border-top:1px solid var(--line);margin:0 -16px;padding:10px 16px 0}'
  + '.wd-sf .wsp{flex:1}'
  + '.wd-fill{border:0;border-radius:6px;background:var(--accent-soft);color:var(--accent);font:600 12px/16px var(--font);padding:4px 10px;cursor:pointer;white-space:nowrap}'
  + '.wd-fill:hover{background:var(--accent);color:#fff}'
  /* the two columns under the cards */
  + '.wd-main{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:24px;align-items:start}'
  + '@media (max-width:1199px){.wd-main{grid-template-columns:minmax(0,1fr) 290px;gap:20px}}'
  + '.wd-main>div{min-width:0}'
  + 'body.wideOn .wd-main .lbl{display:flex;align-items:center;gap:10px}'
  + 'body.wideOn .wd-main .lbl .wd-c{font:400 14px/20px var(--font);color:var(--muted)}'
  + 'body.wideOn .wd-main .lbl .wsp{flex:1}'
  + 'body.wideOn .wd-main .lbl a{font:500 14px/20px var(--font);color:var(--accent)}'
  /* a request in the Needs you list: the row opens it, its buttons act on it */
  + '.wd-rq{cursor:pointer}.wd-rq:hover{background:#FAFAFC}'
  + '.wd-rq .s q{font-style:normal;color:var(--ink)}'
  + '.wd-acts{display:flex;gap:6px;flex:none;align-items:center}'
  + '.wd-week .wcols{grid-template-columns:repeat(auto-fit,minmax(220px,1fr));align-items:stretch}.wd-week .wcol{display:flex}.wd-week .wd-svc{flex:1}'
  + '.wd-side .row{min-height:0;padding:9px 14px;gap:10px}.wd-side .row .t{font:500 14px/19px var(--font)}.wd-side .row .s{font:400 13px/17px var(--font)}'
  + '.wd-side .row.tap,.wd-rq{cursor:pointer}.wd-side .row.tap:hover{background:#FAFAFC}'
  + '.wd-side .grp .empty{padding:16px;font-size:14px}'
  + '.wd-links{display:grid;grid-template-columns:1fr 1fr;gap:8px}'
  + '.wd-links button{display:flex;justify-content:space-between;align-items:center;gap:6px;border:1px solid var(--line);background:#fff;border-radius:10px;padding:9px 12px;font:500 14px/19px var(--font);color:var(--ink);cursor:pointer;text-align:left}'
  + '.wd-links button:hover{border-color:var(--accent);color:var(--accent)}.wd-links button span{color:var(--muted);font-weight:400}'
  + '.wd-tools{display:flex;align-items:center;gap:12px}.wd-tools .wx{font:400 14px/20px var(--font);color:var(--muted)}.wd-tools .wx svg{width:20px;height:20px}'
  + '.wd-dot{display:inline-block;min-width:18px;margin-left:6px;padding:0 5px;border-radius:9px;background:var(--badge);color:#fff;font:600 11px/18px var(--font);text-align:center;box-sizing:border-box}'
  + '.wd-otw .wt td{padding:7px 12px}.wd-tsv{font:400 12px/16px var(--font);color:var(--muted)}.wd-otw .wt td .chip{font-size:11px}';
  document.body.appendChild(st); })();

/* ---------------- data ---------------- */
function wdName(sv){ var c = SVC[sv.svc]; return (c && c.name) || gridSvcName(sv.svc); }
function wdTime(sv){ var c = SVC[sv.svc] || {}; return c.time || ""; }
function wdFilled(x){ return !!x.person && x.status !== "declined" && x.status !== "open"; }
function wdOpen(x){ return !x.person || x.status === "open"; }
function wdCant(x){ return !!x.person && x.status === "declined"; }
/* the spots of a service: S.slots is a leader's own teams only here (onlyMine) */
function wdSlots(sv){ return S.slots.filter(function(x){ return x && x.sid === sv.id; }); }
function wdTeamOrder(){ var o = {}; Object.keys(ROLES).forEach(function(t, i){ o[t] = i; }); return o; }
function wdSortSpots(l){ var o = wdTeamOrder(); return l.slice().sort(function(a, b){ var d = (o[a.team] == null ? 99 : o[a.team]) - (o[b.team] == null ? 99 : o[b.team]); return d || String(a.role).localeCompare(String(b.role), undefined, { numeric: true }); }); }
/* the services of the next 7 days (today's included); later: the weeks after that */
function wdWeek(){ var end = isoAdd(TODAY, 6); return upc().filter(function(sv){ return sv.date <= end; }); }
function wdLater(){ var a = isoAdd(TODAY, 7), b = isoAdd(TODAY, 7 * (WD_LATER + 1) - 1); return upc().filter(function(sv){ return sv.date >= a && sv.date <= b; }); }
/* Needs you: pendingReqs(), as the phone's Needs you and the Requests count (it already leaves out other teams'
   requests for a leader, and swaps still waiting for the teammate). Those swaps are listed apart as "Waiting for a
   reply": nobody can approve them yet, but they can be stopped (as under Requests). */
function wdWaiting(r){ return r.kind === "swap" && r.stage < 2; }
function wdReqs(){ return pendingReqs().filter(function(r){ return liveReq(r); }); }
function wdWaits(){ return S.requests.filter(function(r){ return r && r.state === "pending" && wdWaiting(r) && r.to !== ME && visibleReq(r) && liveReq(r); }); }
var WD_KIND = WIDE.KIND; /* one name for each kind, shared with Requests (wide.js) */
function wdTitle(r){ try { return reqTitle(r); } catch (e) { return [r.from || "Request", ""]; } }
function wdPub(sv, sl){ var d = sl.filter(function(x){ return x.dirty; }).length;
  if (!sv.published) return { chip: '<span class="chip c-warn">Not published' + (d ? ' · ' + d : '') + '</span>', d: d, need: true };
  if (d) return { chip: '<span class="chip c-warn">Draft · ' + d + ' change' + (d === 1 ? '' : 's') + '</span>', d: d, need: true };
  return { chip: '<span class="chip c-ok">Published</span>', d: 0, need: false }; }
/* Publish is offered as the Grid offers it: changes to publish, or (admins) a service never published */
function wdCanPub(sv, p){ return sv.date >= TODAY && gridCanPublish() && (p.d > 0 || (!sv.published && !gridScope())); }

/* ---------------- this week: one card per service ---------------- */
function wdSvcCard(sv, next){
  var sl = wdSlots(sv), f = sl.filter(wdFilled).length, op = sl.filter(wdOpen), ct = sl.filter(wdCant), tot = sl.length || 1, p = wdPub(sv, sl);
  var n = daysFrom(sv.date), day = n === 0 ? "Today" : n === 1 ? "Tomorrow" : "";
  var h = '<div class="wd-svc' + (next ? ' wd-next' : '') + '">'
    + '<div><div class="wd-sn">' + esc(wdName(sv)) + '</div><div class="wd-sh"><span class="wd-sd">' + (day ? '<b>' + day + '</b> · ' : '') + esc(dShort(sv.date)) + (wdTime(sv) ? ' · ' + esc(wdTime(sv)) : '') + '</span>' + p.chip + '</div></div>'
    + evOn(sv.date).map(function(e){ return '<div class="wd-ev">' + esc(e.title) + (e.note ? ' · ' + esc(e.note) : '') + '</div>'; }).join("")
    + '<div class="bar" title="' + f + ' of ' + sl.length + ' filled"><i style="width:' + (f / tot * 100) + '%;background:var(--ok)"></i><i style="width:' + (op.length / tot * 100) + '%;background:var(--warn)"></i><i style="width:' + (ct.length / tot * 100) + '%;background:var(--late)"></i></div>';
  /* the counts: the next service's open the phone's lists (statList is about that service); the others open Schedule */
  var num = function(cls, v, label, st){ var d = next ? { a: "sheet", s: "statList", id: st } : { a: "openSvc", id: sv.id };
    return '<button class="wd-n ' + cls + '"' + WIDE.attrs(d) + ' title="' + esc(next ? label + ": see who" : "Open in Schedule") + '"><b>' + v + '</b><span>' + esc(label) + '</span></button>'; };
  h += '<div class="wd-nums">' + num("ok", f, "Filled", "confirmed") + num("warn", op.length, "Open", "open") + num("late", ct.length, "Can't", "declined") + '</div>';
  /* the spots to fill: each opens the spot's own sheet (pick someone, flag, note), as Schedule does */
  var need = wdSortSpots(op.concat(ct)), show = need.slice(0, 5);
  h += '<div class="wd-ol">' + (need.length ? '<div class="wd-g">' + show.map(function(x){ var hn = on("bids") && !x.person ? hands(x).length : 0;
      return '<div class="row tap" tabindex="0" data-wnav data-a="sheet" data-s="fill" data-id="' + esc(x.id) + '" title="Fill this spot"><div class="m"><div class="t">' + esc(x.role) + '</div><div class="s">' + esc(x.team) + (wdCant(x) ? ' · ' + esc(x.person) + ' can\'t' : '') + '</div></div>'
        + (hn ? '<span class="chip c-acc">' + hn + ' hand' + (hn > 1 ? 's' : '') + ' up</span>' : wdCant(x) ? '<span class="chip c-late">Can\'t</span>' : '') + '<span class="wd-fill" aria-hidden="true">Fill</span></div>'; }).join("") + '</div>'
      + (need.length > show.length ? '<button class="wd-more" data-a="openSvc" data-id="' + esc(sv.id) + '">' + (need.length - show.length) + ' more to fill ›</button>' : '')
    : '<div class="wd-all">' + (sl.length ? 'Every spot is filled.' : 'No spots for your teams.') + '</div>') + '</div>';
  h += '<div class="wd-sf">' + WIDE.btn("Schedule", { a: "openSvc", id: sv.id }, { title: "Open in Schedule" }) + WIDE.btn("Grid", { a: "wdGrid", id: sv.id }, { title: "Open in the Grid" })
    + '<span class="wsp"></span>' + (wdCanPub(sv, p) ? WIDE.btn("Publish", { a: "gridPub", id: sv.id }, { primary: true, title: "Publish " + dShort(sv.date) + " " + wdName(sv) }) : '') + '</div>';
  return h + '</div>'; }

/* ---------------- requests ---------------- */
function wdReqRow(r){ var t = wdTitle(r), x = r.slot && slot(r.slot), waiting = wdWaiting(r), acts = '';
  if (waiting && r.to === ME) acts = WIDE.btn("Accept", { a: "acceptSwap", id: r.id }, { primary: true }) + WIDE.btn("Can't swap", { a: "declineSwap", id: r.id });
  else if (waiting) acts = '<span class="chip c-mut">Waiting for ' + esc(r.to) + '</span>' + (canStopSwap(r) ? WIDE.btn("Stop", { a: "sheet", s: "swapStop", id: r.id }, { title: "Stop this swap" }) : '');
  else acts = WIDE.btn("Approve", { a: "approve", id: r.id }, { primary: true }) + WIDE.btn("Decline", { a: "decline", id: r.id });
  var twice = r.kind === "pickup" && x && servingAt(x.sid, r.from);
  return '<div class="row wd-rq" tabindex="0" data-wnav data-a="push" data-s="reqDetail" data-id="' + esc(r.id) + '" title="Open this request"><span class="av">' + esc(initials(r.from || "?")) + '</span>'
    + '<div class="m"><div class="t">' + esc(t[0]) + '</div><div class="s">' + esc(t[1]) + (r.note ? ' · <q>' + esc(r.note) + '</q>' : '') + (twice ? ' · <span style="color:var(--warn)">already serves then</span>' : '') + '</div></div>'
    + '<span class="chip c-acc">' + esc(WD_KIND[r.kind] || "Request") + '</span><div class="wd-acts">' + acts + '</div></div>'; }

/* ---------------- open spots in the weeks after this one ---------------- */
function wdLaterTable(){ var svs = wdLater(), byId = {}, rows = [];
  svs.forEach(function(sv){ byId[sv.id] = sv; });
  S.slots.forEach(function(x){ var sv = x && byId[x.sid]; if (sv && (wdOpen(x) || wdCant(x)) && WIDE.match("wdq", [dShort(sv.date), wdName(sv), sv.svc, x.team, x.role].join(" "))) rows.push({ x: x, sv: sv }); });
  var o = wdTeamOrder(), svOrd = Object.keys(SVC);
  var cols = [
    { k: "date", label: "Date", w: "170px", cls: "wnw", sort: function(r){ return r.sv.date + "|" + ("0" + svOrd.indexOf(r.sv.svc)).slice(-2) + "|" + ("0" + (o[r.x.team] == null ? 99 : o[r.x.team])).slice(-2) + "|" + r.x.role; },
      html: function(r){ return esc(dShort(r.sv.date)) + '<div class="wd-tsv">' + esc(wdName(r.sv)) + '</div>'; } },
    { k: "team", label: "Team", sort: function(r){ return r.x.team; }, html: function(r){ return esc(r.x.team); } },
    { k: "role", label: "Role", sort: function(r){ return r.x.role; }, html: function(r){ return esc(r.x.role); } },
    { k: "st", label: "Status", w: "130px", sort: function(r){ return wdCant(r.x) ? 1 : 0; }, html: function(r){ var hn = on("bids") && !r.x.person ? hands(r.x).length : 0;
      return (wdCant(r.x) ? '<span class="chip c-late">' + esc(r.x.person) + ' can\'t</span>' : hn ? '<span class="chip c-acc">' + hn + ' hand' + (hn > 1 ? 's' : '') + ' up</span>' : '<span class="chip c-warn">Open</span>')
        + (r.sv.published ? '' : ' <span class="chip c-mut">Draft</span>'); } },
    { k: "go", label: "", w: "64px", cls: "wr", html: function(){ return '<span class="wd-fill" aria-hidden="true">Fill</span>'; } } ];
  return '<div class="wd-otw">' + WIDE.table({ id: "wdLater", sort: "date", dir: 1, cols: cols, rows: rows,
    row: function(r){ return { a: "sheet", s: "fill", id: r.x.id, title: "Fill " + r.x.role + ", " + dShort(r.sv.date) }; },
    empty: WIDE.q.wdq ? "No open spot matches." : "Every spot is filled for the next " + WD_LATER + " weeks." }) + '</div>'; }

/* ---------------- the right-hand column ---------------- */
function wdSide(waits){
  var h = '<div class="lbl">Waiting for a reply<span class="wsp"></span><span class="wd-c">' + waits.length + '</span></div><div class="grp wd-g">'
    + (waits.length ? waits.map(function(r){ var t = wdTitle(r);
      return '<div class="row tap" tabindex="0" data-wnav data-a="push" data-s="reqDetail" data-id="' + esc(r.id) + '" title="Open this request"><span class="av">' + esc(initials(r.from || "?")) + '</span><div class="m"><div class="t">' + esc(t[0]) + '</div><div class="s">' + esc(r.to) + ' hasn\'t replied · ' + esc(t[1]) + '</div></div>'
        + (canStopSwap(r) ? WIDE.btn("Stop", { a: "sheet", s: "swapStop", id: r.id }, { title: "Stop this swap" }) : '') + '</div>'; }).join("")
      : '<div class="empty">No one to hear back from.</div>') + '</div>';
  /* serving in the next 14 days with no number WhatsApp can use (index.html numsCard; nothing until it has loaded) */
  h += numsCard(true);
  /* away soon: blockouts that start within the next weeks (a leader: people on their teams only) */
  var lim = isoAdd(TODAY, 7 * WD_LATER), bl = comingBlocks().filter(function(o){ return !o.b.fromIso || o.b.fromIso <= lim; }), bs = bl.slice(0, 8);
  h += '<div class="lbl">Away soon<span class="wsp"></span><a data-a="push" data-s="blockouts">All</a></div><div class="grp wd-g">'
    + (bs.length ? bs.map(function(o){ var b = o.b;
      return '<div class="row tap" tabindex="0" data-wnav data-a="push" data-s="person" data-id="' + esc(o.p) + '">' + ava(o.p, 32) + '<div class="m"><div class="t">' + esc(o.p) + '</div><div class="s">' + esc(b.from + (b.to && b.to !== b.from ? " to " + b.to : "") + (b.reason ? " · " + b.reason : "")) + '</div></div></div>'; }).join("")
      + (bl.length > bs.length ? '<div class="row tap" data-a="push" data-s="blockouts"><div class="m"><div class="s" style="color:var(--accent)">' + (bl.length - bs.length) + ' more ›</div></div></div>' : '')
      : '<div class="empty">No one is away in the next ' + WD_LATER + ' weeks.</div>') + '</div>';
  /* events coming up */
  if (on("events")) { var evs = (S.events || []).filter(function(e){ return e && e.date >= TODAY && e.date <= lim; }).sort(function(a, b){ return a.date < b.date ? -1 : 1; });
    if (evs.length) h += '<div class="lbl">Events</div><div class="grp wd-g">' + evs.map(function(e){ return '<div class="row"><div class="m"><div class="t">' + esc(e.title) + '</div><div class="s">' + esc(dShort(e.date)) + (e.note ? ' · ' + esc(e.note) : '') + '</div></div></div>'; }).join("") + '</div>'; }
  /* the phone Dashboard's checklists and onboarding, when those are on */
  var dsv = dashSvc(), ks = dsv && on("checklists") ? (S.checklists || []).filter(function(k){ return k.svc === dsv.svc; }) : [];
  if (ks.length) h += '<div class="lbl">Checklists, ' + esc(dShort(dsv.date)) + '</div><div class="grp wd-g">' + ks.map(function(k){ var done = k.items.filter(function(_, i){ return S.ticks[dsv.id + "|" + k.id + "|" + i]; }).length;
    return '<div class="row tap" tabindex="0" data-wnav data-a="push" data-s="checklistsAdmin"><div class="m"><div class="t">' + esc(k.title) + '</div><div class="s">' + esc(k.team) + ' · by ' + esc(k.due) + '</div></div><span class="chip ' + (done === k.items.length ? 'c-ok' : 'c-mut') + '">' + done + '/' + k.items.length + '</span></div>'; }).join("") + '</div>';
  if (on("onboarding") && (S.todos || []).length) { var td = S.todos[0], need = Object.keys(POOL).filter(function(tm){ return td.teams.indexOf(tm) >= 0; }).reduce(function(a, tm){ POOL[tm].forEach(function(p){ if (a.indexOf(p) < 0) a.push(p); }); return a; }, []), dn = need.filter(function(p){ return (S.todoDone[td.id] || {})[p]; }).length;
    h += '<div class="lbl">Onboarding</div><div class="grp wd-g"><div class="row tap" tabindex="0" data-wnav data-a="push" data-s="todosAdmin"><div class="m"><div class="t">' + esc(td.title) + '</div><div class="s">' + dn + ' of ' + need.length + ' have confirmed</div></div></div></div>'; }
  /* quick links: the same places the top bar and More lead to */
  var nreq = wdReqs().length, links = [["Schedule", { a: "tab", v: "sched" }], ["Grid", { a: "tab", v: "grid" }], ["Requests", { a: "tab", v: "reqs" }, nreq || ""], ["Messaging", { a: "tab", v: "msgs" }],
    ["Team", { a: "push", s: "contacts" }], ["Availability", { a: "push", s: "blockouts" }], ["Service notes", { a: "push", s: "notes" }], ["Invite people", { a: "push", s: "invite" }]];
  if (isAdmin()) links.push(["WhatsApp reminders", { a: "push", s: "waAdmin" }]); /* admin only, as in More */
  h += '<div class="lbl">Go to</div><div class="wd-links">' + links.map(function(l){ return '<button' + WIDE.attrs(l[1]) + '>' + esc(l[0]) + (l[2] ? '<span>' + l[2] + '</span>' : '') + '</button>'; }).join("") + '</div>';
  return h; }

/* ---------------- the page ---------------- */
function wdDraw(o, phone){
  wxLoad();
  var week = wdWeek(), sc = scoped(), next = dashSvc();
  if (sc) week = week.filter(function(sv){ return wdSlots(sv).length; }); /* a leader: only services their teams serve at */
  var needs = wdReqs(), waits = wdWaits();
  if (isAdmin()) loadAcc(); var nacc = isAdmin() && ACC ? ACC.requests.length : 0;
  /* the tiles: this week's open and can't spots, what needs you, services to publish, people away */
  var wsl = []; week.forEach(function(sv){ wsl = wsl.concat(wdSlots(sv)); });
  var wOpen = wsl.filter(function(x){ return wdOpen(x) || wdCant(x); }), firstOpen = wOpen.length ? wOpen[0].sid : (week[0] && week[0].id);
  var pubs = week.concat(wdLater()).filter(function(sv){ return wdCanPub(sv, wdPub(sv, wdSlots(sv))); }).length;
  var away = comingBlocks().filter(function(x){ return !x.b.fromIso || x.b.fromIso <= isoAdd(TODAY, 6); }).length;
  var pct = wsl.length ? Math.round(wsl.filter(wdFilled).length / wsl.length * 100) : 100;
  var tiles = WIDE.stats([
    { n: pct + "%", label: "Filled this week", tone: "ok", d: firstOpen ? { a: "openSvc", id: firstOpen } : null, title: "Open in Schedule" },
    { n: wOpen.length, label: "To fill this week", tone: wOpen.length ? "warn" : "ok", d: firstOpen ? { a: "openSvc", id: firstOpen } : null, title: "Open in Schedule" },
    { n: needs.length + nacc, label: "Need you", tone: needs.length + nacc ? "late" : "ok", d: { a: "tab", v: "reqs" }, title: "Open Requests" },
    { n: pubs, label: "To publish", tone: pubs ? "acc" : "ok", d: { a: "tab", v: "grid" }, title: "Open the Grid" },
    { n: away, label: "Away this week", d: { a: "push", s: "blockouts" }, title: "Availability and blockouts" } ]);
  var cards = week.length ? '<div class="wd-week">' + WIDE.cols(week.map(function(sv){ return wdSvcCard(sv, !!next && sv.id === next.id); }), { min: 270 }) + '</div>'
    : '<div class="grp">' + WIDE.empty(sc ? "Your teams don't serve in the next 7 days." : "No services in the next 7 days.") + '</div>';
  /* left: what needs you, then the open spots in the weeks after */
  var left = '<div class="lbl">Needs you<span class="wd-c">' + (needs.length + nacc) + '</span><span class="wsp"></span><a data-a="tab" data-v="reqs">All requests</a></div><div class="grp wd-g">'
    + (nacc ? '<div class="row wd-rq" tabindex="0" data-wnav data-a="push" data-s="accessReqs" title="Check who they are"><span class="chip c-warn">' + nacc + '</span><div class="m"><div class="t">' + (nacc > 1 ? nacc + " people want" : "1 person wants") + ' to join</div><div class="s">Check who they are</div></div></div>' : '')
    + needs.map(wdReqRow).join("") + (needs.length || nacc ? '' : '<div class="empty">All caught up.</div>') + '</div>'
    + '<div class="lbl">Open spots, next ' + WD_LATER + ' weeks<span class="wsp"></span>' + WIDE.search("wdq", "Find a team, role or date") + '</div>' + wdLaterTable();
  var who = hubName(), sub = greet() + (who ? ", " + who.split(" ")[0] : "") + " · " + todayLong() + (sc ? " · Your teams: " + sc.join(", ") : "");
  var nb = unread(), tools = '<div class="wd-tools">' + wx(TODAY) + '<button class="gbtn" data-a="push" data-s="notifs" aria-label="Notifications' + (nb ? ', ' + nb + ' new' : '') + '">Notifications' + (nb ? '<span class="wd-dot">' + nb + '</span>' : '') + '</button></div>';
  return WIDE.page({ title: "Dashboard", sub: sub, tools: tools,
    /* the error alerts' red banner (index.html, "Error alerts"): admins only, empty when nothing is broken */
    body: (typeof alertBanner === "function" ? alertBanner() : "") + tiles + '<div class="lbl">This week</div>' + cards + '<div class="wd-main"><div>' + left + '</div><div class="wd-side">' + wdSide(waits) + '</div></div>' }); }

WIDE.register("admin:dash", wdDraw);

/* Grid on this service's tab (and its weeks), the same place the top bar's Grid opens */
A.wdGrid = function(d){ var sv = svc(d.id); if (!sv) return;
  var t = gridTabs().filter(function(x){ return x.kinds.indexOf(sv.svc) >= 0; })[0];
  if (t) { GRID.tab = t.id; LS.set("roster.gridTab", t.id); }
  GRID.cur = GRID.end = null; GRID.start = sv.date > isoAdd(TODAY, GRID.weeks * 7 - 1) ? sv.date : null;
  A.tab({ v: "grid" }); };
}, "wide-dash.js");
