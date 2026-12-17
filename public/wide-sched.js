/* Roster: the laptop Schedule (Dec 2).
   Owns the screen key "admin:sched" (the Schedule tab: S.adminSid is the service showing, S.adminDay the picked day;
   both are in the address as ?svc= and ?day=). "detail" (a spot's details) is unowned and may be registered here.
   The Grid ("admin:grid") is not this file's: it stays as it is.
   Shared helpers come from /wide.js; the guide for the four laptop screens explains them. Phones and narrow windows
   keep the phone Schedule: register only the wide one.
   "admin:sched" runs inside onlyMine by default, so a team leader's S.slots holds only their own teams' spots; register
   with { mine: false } to show other teams read-only, as the Grid does (then check gridCan(team) before any change).

   The laptop Schedule is three panes side by side:
   - left: a month calendar (a dot on days with services, hollow for a draft) and that month's services, each with its
     Draft / Published badge and how many spots are open. A day or a service opens it, the same as the phone's week
     strip (A.wkDay, A.wkToday) and service buttons (A.openSvc).
   - middle: the service picked, with the phone's buttons (Copy last week, Templates, Auto-fill open, Add event banner,
     Publish, Discard draft) and one card per team holding its spots: who, the status, Draft, flags, notes, hands up,
     and a warning when the person is away or on two spots at that service.
   - right: the spot picked. Its team's people first, as in Fill a spot: Available, Already serving, Away; a search
     finds anyone else at church. A click on a name is the phone's A.assign (person, confirmed, draft), then the next
     open spot is picked. "Spot details" opens the phone's own Fill a spot sheet (flag, note).
   A team leader sees and fills only their own teams' spots, as on the phone (onlyMine); admin-only buttons are hidden.
   The spot picked is not in the address: the service and day are (?svc=, ?day=), as on the phone. */
RosterIn(function(){
"use strict";

var WS = {
  spot: null,     /* the id of the spot open in the picker, or null */
  month: null,    /* "YYYY-MM": the month the calendar shows */
  monSel: null,   /* the picked day the calendar last followed (picking another day moves the calendar to its month) */
  focus: null,    /* after the next draw, focus this: a data-wfoc value, or "#id" */
  reveal: false,  /* after the next draw, scroll the picked spot into view */
  order: []       /* the spots in the order the middle pane shows them (for "the next open spot") */
};

(function(){ var st = document.createElement("style"); st.textContent =
  /* the calendar */
  'body.wideOn .wscal{background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 10px 8px}'
  + '.wscalh{display:flex;align-items:center;gap:4px;margin:0 0 6px}.wscalh b{flex:1;min-width:0;font:600 15px/20px var(--font);padding-left:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.wscalh .gbtn{padding:2px 7px;font-size:12px}'
  + '.wscalg{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px}'
  + '.wscalg .wsdw{text-align:center;font:600 11px/18px var(--font);color:var(--muted);text-transform:uppercase;letter-spacing:.03em}'
  + '.wscd{border:0;background:none;border-radius:8px;height:36px;padding:2px 0 0;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:1px;font:400 14px/18px var(--font);color:var(--ink)}'
  + '.wscd:hover{background:var(--track)}.wscd.out{color:#B4B4BC}.wscd.today{color:var(--accent);font-weight:600}'
  + '.wscd[aria-current]{background:var(--band);box-shadow:inset 0 0 0 1px var(--accent);font-weight:600;color:#1D1D1F}'
  + '.wscd i{width:5px;height:5px;border-radius:50%}.wscd i.on{background:var(--accent)}.wscd i.dr{background:transparent;box-shadow:inset 0 0 0 1.5px var(--badge)}'
  + '.wscd:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}'
  /* the month's services */
  + 'body.wideOn .wslist .row{box-sizing:border-box;min-height:52px;padding:7px 12px;gap:10px}'
  + 'body.wideOn .wslist .row:hover{background:#FAFAFC}body.wideOn .wslist .row.won{background:var(--accent-soft)}'
  + '.wsdc{flex:none;width:38px;text-align:center}.wsdc small{display:block;font:600 11px/14px var(--font);color:var(--muted);text-transform:uppercase}.wsdc b{display:block;font:600 19px/22px var(--font)}'
  + 'body.wideOn .wslist .row .t{font:600 14px/19px var(--font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}body.wideOn .wslist .row .s{font:400 12px/17px var(--font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.wslist .row.wspast .t,.wslist .row.wspast .wsdc b{color:var(--muted)}'
  + '.wslist .row .s .chip{font-size:11px;line-height:14px;padding:1px 6px;margin-right:2px;vertical-align:0}'
  + '.wsleft.wpane{padding:14px 14px 28px}'
  /* the service */
  + '.wshead{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px 18px}'
  + '.wshead h2{margin:0;font:700 22px/28px var(--font);display:flex;align-items:center;gap:10px;flex-wrap:wrap}'
  + '.wshead .wssub{margin-top:2px;font:400 14px/20px var(--font);color:var(--muted)}'
  + '.wshrow{display:flex;align-items:flex-start;gap:16px}.wshrow>div:first-child{flex:1;min-width:0}'
  + '.wsnums{display:flex;gap:18px;text-align:right}.wsnums b{display:block;font:600 22px/26px var(--font)}.wsnums span{font:400 12px/16px var(--font);color:var(--muted)}'
  + '.wsnums .ok b{color:var(--ok)}.wsnums .warn b{color:var(--warn)}.wsnums .late b{color:var(--late)}'
  + '.wsacts{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px}.wsacts .wsp{flex:1}'
  + '.wsdays{margin-top:12px}'
  + 'body.wideOn .wsmid .evb{margin:12px 0 0}'
  + '.wspassed{margin:10px 2px 0;font:400 13px/18px var(--font);color:var(--muted)}'
  /* team cards and their spots */
  + '.wsmid .wcols{margin-top:16px;gap:14px}'
  + '.wsteam{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}'
  + '.wsth{display:flex;align-items:baseline;gap:8px;padding:10px 14px 8px;border-bottom:1px solid var(--line);background:#FBFBFC}'
  + 'body.wideOn .wsteam .row.ws-add{min-height:38px}.wsteam .ws-add .t{color:var(--accent)!important}'
  + '.wsth b{flex:1;font:600 15px/20px var(--font)}.wsth span{font:500 13px/18px var(--font);color:var(--muted)}.wsth span.full{color:var(--ok)}'
  + 'body.wideOn .wsteam .row{box-sizing:border-box;min-height:46px;padding:6px 6px 6px 12px;gap:10px;border-top:1px solid var(--line)}'
  + 'body.wideOn .wsteam .row:first-child{border-top:0}'
  + 'body.wideOn .wsteam .row.tap:hover{background:#FAFAFC}body.wideOn .wsteam .row.won{background:var(--accent-soft);box-shadow:inset 3px 0 0 var(--accent)}'
  + 'body.wideOn .wsteam .av{width:30px;height:30px;font-size:12px}'
  + 'body.wideOn .wsteam .row .t{font:600 14px/19px var(--font)}body.wideOn .wsteam .row .t.wsop{color:var(--warn)}'
  + 'body.wideOn .wsteam .row .s{font:400 13px/17px var(--font)}'
  + '.wsw{font:500 12px/16px var(--font);color:var(--late);margin-top:1px}'
  + '.wsteam .chip{font-size:11px;padding:2px 7px}'
  + '.wsdots{flex:none;border:1px solid transparent;background:none;border-radius:6px;width:26px;height:26px;font:700 13px/1 var(--font);color:#8A8A92;cursor:pointer;visibility:hidden}'
  + '.wsteam .row:hover .wsdots,.wsteam .row.won .wsdots,.wsdots:focus-visible{visibility:visible}.wsdots:hover{border-color:#D9D9DF;background:#fff;color:var(--ink)}'
  + '.wsck .t{font-weight:500 !important}'
  /* the picker */
  + '.wspick .wspc{background:#fff;border:1px solid var(--line);border-radius:12px;padding:14px 16px}'
  + '.wspk{font:500 12px/16px var(--font);color:var(--muted);text-transform:uppercase;letter-spacing:.04em}'
  + '.wspt{font:700 19px/24px var(--font);margin:2px 0 10px}'
  + '.wspnow{display:flex;align-items:center;gap:10px}.wspnow .m{flex:1;min-width:0}.wspnow .t{font:600 15px/20px var(--font)}'
  + '.wspline{margin-top:8px;font:400 13px/18px var(--font);color:var(--ink)}'
  + '.wspb{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}'
  + 'body.wideOn .wspick .wsearch{width:100%;margin:14px 0 0}'
  + 'body.wideOn .wspick .lbl{margin:16px 2px 8px;font:600 13px/18px var(--font);color:var(--muted);text-transform:uppercase;letter-spacing:.04em}'
  + 'body.wideOn .wspick .row{box-sizing:border-box;min-height:46px;padding:6px 12px;gap:10px}'
  + 'body.wideOn .wspick .row.tap:hover{background:#FAFAFC}'
  + 'body.wideOn .wspick .av{width:30px;height:30px;font-size:12px}'
  + 'body.wideOn .wspick .row .t{font:600 14px/19px var(--font)}body.wideOn .wspick .row .s{font:400 12px/16px var(--font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + 'body.wideOn .wspick .row.wscur{background:var(--accent-soft)}'
  + '.wspick .wsnone{padding:14px;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.wspick .wshint{color:var(--muted);font:400 14px/20px var(--font);padding:28px 8px 8px;text-align:center}';
  document.body.appendChild(st); })();

/* ---------------- bits ---------------- */
function wsName(code){ return (SVC[code] && SVC[code].name) || (typeof gridSvcName === "function" ? gridSvcName(code) : code); }
/* "Arrive 10:00 AM · Starts 11:00 AM" (the start is the time the list and the Dashboard show); just the start when
   volunteers come at the start */
function wsTime(code){ var x = SVC[code] || {}; if (!x.time) return x.call || "";
  return x.call && x.call !== x.time ? "Arrive " + x.call + " · Starts " + x.time : "Starts " + x.time; }
function wsOpen(x){ return !x.person || x.status === "open"; }
function wsFilled(x){ return !!x.person && x.status !== "declined" && x.status !== "open"; }
/* every team's spots, also while onlyMine has narrowed S.slots to a leader's teams */
function wsAll(){ return ALLSLOTS || S.slots; }
/* fn with every team's spots, as the phone's Fill a spot sheet sees them (it is not drawn inside onlyMine) */
function wsFull(fn){ if (!ALLSLOTS) return fn(); var keep = S.slots, all = ALLSLOTS; S.slots = all; ALLSLOTS = null;
  try { return fn(); } finally { ALLSLOTS = all; S.slots = keep; } }
/* why a name on a spot needs a look: away that day, or on another spot at the same service (the Grid's red names) */
function wsWhy(x, sv){ var p = x.person, out = []; if (!wsFilled(x)) return out;
  if (blockedOn(p, sv)) out.push("Away that day");
  var also = wsAll().filter(function(y){ return y !== x && y.sid === x.sid && y.person === p && y.status !== "declined"; });
  if (also.length) out.push("Also on " + also.map(function(y){ return y.role + (y.team !== x.team ? " (" + y.team + ")" : ""); }).join(", "));
  return out; }
/* the status chip, left out for a plain rostered spot (the name says it) and an open one ("Open" in orange says it) */
function wsChip(x){ var c = statusChip(x); return /c-ok">Rostered<|c-warn">Open</.test(c) ? '' : c; }
function wsDraft(x){ return x.dirty ? (on("drafts") ? ' <span class="chip c-warn">Draft</span>' : '<span class="unpub" title="Not published"></span>') : ''; }
/* a service's badge: Draft (never published), "n changes" (published, with changes not published yet), or Published */
function wsBadge(sv, dirty){ return !sv.published ? '<span class="chip c-warn">Draft</span>' : dirty ? '<span class="chip c-warn">' + dirty + ' change' + (dirty > 1 ? 's' : '') + '</span>' : '<span class="chip c-ok">Published</span>'; }
function wsMonthAdd(ym, n){ var d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); }
function wsWfoc(v){ return ' data-wfoc="' + esc(v) + '"'; }

/* ---------------- left: calendar and the month's services ---------------- */
function wsCal(day){
  if (WS.monSel !== day || !WS.month) { WS.month = day.slice(0, 7); WS.monSel = day; }
  var ym = WS.month, first = ym + "-01", d0 = dt(first), start = isoAddDays(first, -d0.getUTCDay()), dots = myDates();
  var h = '<div class="wscal"><div class="wscalh"><b>' + MONTHS[d0.getUTCMonth()] + (d0.getUTCFullYear() !== dt(TODAY).getUTCFullYear() ? ' ' + d0.getUTCFullYear() : '') + '</b>'
    + '<button class="gbtn" data-a="wsMonth" data-v="-1" aria-label="Last month" title="Last month">‹</button>'
    + '<button class="gbtn" data-a="wkToday" title="Go to today (T)">Today</button>'
    + '<button class="gbtn" data-a="wsMonth" data-v="1" aria-label="Next month" title="Next month">›</button></div><div class="wscalg">'
    + DOW.map(function(w){ return '<span class="wsdw">' + w.slice(0, 2) + '</span>'; }).join("");
  var last = isoAddDays(wsMonthAdd(ym, 1) + "-01", -1), weeks = Math.ceil((Math.round((dt(last) - dt(start)) / 864e5) + 1) / 7);
  for (var i = 0; i < weeks * 7; i++) { var iso = isoAddDays(start, i), dd = dt(iso);
    h += '<button class="wscd' + (iso.slice(0, 7) !== ym ? ' out' : '') + (iso === TODAY ? ' today' : '') + '" data-a="wkDay" data-v="' + iso + '"' + (iso === day ? ' aria-current="date"' : '')
      + ' aria-label="' + esc(dLong(iso)) + (dots[iso] === 2 ? ', draft service' : dots[iso] ? ', has services' : '') + '">' + dd.getUTCDate() + '<i' + (dots[iso] ? ' class="' + (dots[iso] === 2 ? 'dr' : 'on') + '"' : '') + '></i></button>'; }
  return h + '</div></div>'; }
function wsMonthList(){ var ym = WS.month, list = S.services.filter(function(sv){ return sv.date.slice(0, 7) === ym; });
  var h = '<div class="lbl">Services in ' + MONTHS[+ym.slice(5, 7) - 1] + '</div>';
  if (!list.length) return h + '<div class="grp"><div class="wempty" style="padding:20px 12px">No services this month.</div></div>';
  return h + '<div class="grp wslist">' + list.map(function(sv){ var sl = S.slots.filter(function(x){ return x.sid === sv.id; }), dirty = sl.filter(function(x){ return x.dirty; }).length,
      open = sl.filter(wsOpen).length, cant = sl.filter(function(x){ return x.status === "declined"; }).length, d = dt(sv.date), past = sv.date < TODAY;
    return '<div class="row tap' + (sv.id === S.adminSid ? ' won' : '') + (past ? ' wspast' : '') + '" data-a="openSvc" data-id="' + esc(sv.id) + '" tabindex="0" data-wnav' + wsWfoc("svc:" + sv.id) + (sv.id === S.adminSid ? ' aria-current="true"' : '') + '>'
      + '<div class="wsdc"><small>' + DOW[d.getUTCDay()] + '</small><b>' + d.getUTCDate() + '</b></div>'
      + '<div class="m"><div class="t">' + esc(wsName(sv.svc)) + '</div><div class="s">' + wsBadge(sv, dirty) + ' ' + (sl.length ? (open ? open + ' open' : 'All filled') + (cant ? ' · ' + cant + ' can\'t' : '') : '') + '</div></div></div>'; }).join("") + '</div>'; }

/* ---------------- middle: the service ---------------- */
function wsSpotRow(x, sv){ var can = gridCan(x.team), h = on("bids") && !x.person ? hands(x).length : 0, fl = on("flags") ? (S.flags || {})[x.id] : "", why = wsWhy(x, sv);
  var right = h ? '<span class="chip c-acc">' + h + ' hand' + (h > 1 ? 's' : '') + ' up</span>' : wsChip(x);
  var tip = [x.role + " · " + x.team].concat(why); if (fl) tip.push("Flag: " + fl); if (x.note) tip.push("Note: " + x.note); if (x.dirty) tip.push("Draft: not published yet");
  return '<div class="row' + (can ? ' tap' : '') + ' wss' + (x.id === WS.spot ? ' won' : '') + '"' + (can ? ' data-a="wsSpot" data-id="' + esc(x.id) + '" tabindex="0" data-wnav' + wsWfoc("spot:" + x.id) : '') + (x.id === WS.spot ? ' aria-current="true"' : '') + ' title="' + esc(tip.join("\n")) + '">'
    + '<span class="av' + (wsFilled(x) ? '' : ' g') + '">' + (x.person ? initials(x.person) : '+') + '</span>'
    + '<div class="m"><div class="t' + (x.person ? '' : ' wsop') + '">' + esc(x.person || "Open") + wsDraft(x) + '</div>'
    + '<div class="s">' + (fl ? '<span class="flag">⚑ ' + esc(fl) + '</span> · ' : '') + esc(x.role) + (on("notes") && x.note ? ' · Note: ' + esc(x.note) : '') + '</div>'
    + (why.length ? '<div class="wsw">' + esc(why.join(" · ")) + '</div>' : '') + '</div>'
    + right + (can ? '<button class="wsdots" data-a="sheet" data-s="fill" data-id="' + esc(x.id) + '" title="Spot details: flag, note, more" aria-label="Spot details">…</button>' : '') + '</div>'; }
function wsTeamCard(team, sl, sv){ var ks = ckFor(team, sv.svc), n = sl.filter(function(x){ return x.person && x.status !== "declined"; }).length;
  return '<div class="wsteam"><div class="wsth"><b>' + esc(team) + '</b><span' + (sl.length && n === sl.length ? ' class="full"' : '') + '>' + n + '/' + sl.length + '</span></div>'
    + sl.map(function(x){ return wsSpotRow(x, sv); }).join("")
    + (sv.date >= TODAY && gridCan(team) ? '<div class="row tap ws-add" data-a="sheet" data-s="addSpot" data-id="' + esc(sv.id + "|" + team) + '" tabindex="0" data-wnav title="Add a spot to ' + esc(team) + '"><div class="m"><div class="t">+ Add spot</div></div></div>' : '')
    + ks.map(function(k){ var done = k.items.filter(function(_, i){ return S.ticks[sv.id + "|" + k.id + "|" + i]; }).length;
      return '<div class="row tap wsck" data-a="push" data-s="checklistsAdmin" tabindex="0" data-wnav><div class="m"><div class="t">' + esc(k.title) + ' checklist</div><div class="s">By ' + esc(k.due) + '</div></div><span class="chip ' + (done === k.items.length ? 'c-ok' : 'c-mut') + '">' + done + '/' + k.items.length + ' done</span><span class="chev">›</span></div>'; }).join("")
    + '</div>'; }
function wsService(sv, day){ var admin = isAdmin(), list = svcsOn(day);
  var sl = S.slots.filter(function(x){ return x.sid === sv.id; }), dirty = sl.filter(function(x){ return x.dirty; }).length;
  var filled = sl.filter(function(x){ return x.person && x.status !== "declined"; }).length, open = sl.filter(wsOpen).length, cant = sl.filter(function(x){ return x.status === "declined"; }).length;
  var pubOn = dirty || !sv.published;
  var h = '<div class="wshead"><div class="wshrow"><div><h2>' + esc(wsName(sv.svc)) + ' ' + wsBadge(sv, dirty) + '</h2>'
    + '<div class="wssub">' + esc(dLong(sv.date)) + ' · ' + esc(wsTime(sv.svc)) + (sv.published ? '' : ' · Volunteers can\'t see it yet') + '</div></div>'
    + '<div class="wsnums"><div class="ok"><b>' + filled + '</b><span>Filled</span></div><div class="' + (open ? 'warn' : '') + '"><b>' + open + '</b><span>Open</span></div><div class="' + (cant ? 'late' : '') + '"><b>' + cant + '</b><span>Can\'t</span></div></div></div>'
    + (list.length > 1 ? '<div class="wsdays"><div class="gtabs" role="tablist" style="display:inline-flex">' + list.map(function(x){ return '<button role="tab" data-a="openSvc" data-id="' + esc(x.id) + '"' + (x.id === sv.id ? ' aria-current="true"' : '') + '>' + esc(wsName(x.svc)) + (x.published ? '' : ' · Draft') + '</button>'; }).join("") + '</div></div>' : '')
    + '<div class="wsacts">' + WIDE.btn("Copy last week", { a: "sheet", s: "copy" })
    + (on("templates") ? WIDE.btn("Templates", { a: "sheet", s: "templates" }) : '')
    + WIDE.btn("Auto-fill open", { a: "autofill" }, { title: "Fill open spots with people who are free" })
    + (on("events") ? WIDE.btn("Add event banner", { a: "sheet", s: "addEvent" }) : '')
    + '<span class="wsp"></span>'
    + (admin && !sv.published ? '<button class="gbtn" data-a="sheet" data-s="discardSvc" style="color:var(--late)">Discard draft</button>' : '')
    + WIDE.btn(pubOn ? 'Publish' + (dirty ? ' (' + dirty + ')' : '') : 'Published', { a: "sheet", s: "publish" }, { primary: true, disabled: !pubOn, title: pubOn ? "Tell volunteers" : "No changes to publish" })
    + '</div></div>';
  h += evBanner(sv.date);
  if (sv.date < TODAY) h += '<p class="wspassed">This date has passed.</p>';
  var order = [], cards = [];
  Object.keys(ROLES).forEach(function(team){ var ts = sl.filter(function(x){ return x.team === team; }); if (!ts.length && !spotEmptyTeam(sv, team)) return; /* its last spot removed: still there, with "+ Add spot" */
    ts.forEach(function(x){ order.push(x.id); }); cards.push(wsTeamCard(team, ts, sv)); });
  /* spots on a team no longer in the set-up still show, as their own card */
  var seen = {}; order.forEach(function(id){ seen[id] = 1; });
  var rest = sl.filter(function(x){ return !seen[x.id]; }), rt = [];
  rest.forEach(function(x){ if (rt.indexOf(x.team) < 0) rt.push(x.team); });
  rt.forEach(function(team){ var ts = rest.filter(function(x){ return x.team === team; }); ts.forEach(function(x){ order.push(x.id); }); cards.push(wsTeamCard(team, ts, sv)); });
  WS.order = order;
  h += cards.length ? WIDE.cols(cards, { min: 250 }) : WIDE.empty(scoped() && !isAdmin() ? "No spots for your teams at this service." : "No spots at this service.");
  return h; }
function wsNoService(day){ return '<div class="wshead"><h2>' + esc(dLong(day)) + '</h2><div class="wssub">No services on this day.</div>'
  + (isAdmin() ? '<div class="wsacts">' + WIDE.btn("+ Add a service", { a: "sheet", s: "newOneOff" }, { primary: true }) + '</div>' : '') + '</div>'; }

/* ---------------- right: the picker ---------------- */
function wsPickRow(x, sv, p, st, other){
  var lab = { free: ["Available", "c-ok"], busy: ["Serving", "c-warn"], blocked: ["Away", "c-late"] }[st], cur = p === x.person;
  var also = st === "busy" ? wsAll().filter(function(y){ return y !== x && y.sid === sv.id && y.person === p && y.status !== "declined"; })[0] : null;
  var sub = other ? (allTeamsOf(p).length ? allTeamsOf(p).join(" · ") : "Not on a team yet")
    : also ? "Serving as " + also.role + (also.team !== x.team ? " (" + also.team + ")" : "")
    : wk(p) ? "Serving " + wk(p) + (wk(p) === 1 ? " time" : " times") + " this week" : st === "blocked" ? "Blocked out that day" : lastServedText(p, sv);
  return '<div class="row tap' + (cur ? ' wscur' : '') + '" data-a="wsAssign" data-id="' + esc(x.id) + '" data-p="' + esc(p) + '" data-wst="' + st + '" tabindex="0" data-wnav' + wsWfoc("p:" + p) + ' title="' + esc(cur ? p + " is on this spot" : "Put " + p + " on this spot") + '">'
    + '<span class="av' + (st === "free" && !other ? '' : ' g') + '">' + initials(p) + '</span><div class="m"><div class="t">' + esc(p) + (cur ? ' ✓' : '') + '</div><div class="s">' + esc(sub) + '</div></div>'
    + '<span class="chip ' + lab[1] + '">' + lab[0] + '</span></div>'; }
function wsStateOf(p, x, sv){ return blockedOn(p, sv) ? "blocked" : (servingAt(sv.id, p) && x.person !== p) ? "busy" : "free"; }
function wsPicker(x, sv){ return wsFull(function(){
  var pool = POOL[x.team] || [], q = String(WIDE.q.wsq || "").trim(), fl = on("flags") ? (S.flags || {})[x.id] : "";
  var h = '<div class="wspc"><div class="wspk">' + esc(x.team) + '</div><div class="wspt">' + esc(x.role) + '</div>'
    + '<div class="wspnow"><span class="av' + (wsFilled(x) ? '' : ' g') + '">' + (x.person ? initials(x.person) : '+') + '</span><div class="m"><div class="t">' + esc(x.person || "Open") + wsDraft(x) + '</div></div>' + statusChip(x) + '</div>'
    + (fl ? '<div class="wspline"><span class="flag">⚑ ' + esc(fl) + '</span></div>' : '')
    + (on("notes") && x.note ? '<div class="wspline">Note: ' + esc(x.note) + '</div>' : '')
    + (wsWhy(x, sv).length ? '<div class="wsw" style="margin-top:8px">' + esc(wsWhy(x, sv).join(" · ")) + '</div>' : '')
    + '<div class="wspb">' + WIDE.btn("Spot details", { a: "sheet", s: "fill", id: x.id }, { title: "Flag and note for the volunteer" })
    + (typeof jcCan === "function" && jcCan(x.team) ? WIDE.btn(jcGet(x.team, x.role) ? "Job card" : "Add job card", { a: "jobEdit", k: x.team, v: x.role }, { title: "What " + x.role + " volunteers do (HYD-178)" }) : '')
    + (x.person ? WIDE.btn("Leave open", { a: "clearSlot", id: x.id }) : (typeof spotRemovable === "function" && spotRemovable(x) ? '<button class="gbtn" data-a="rmSpot" data-id="' + esc(x.id) + '" style="color:var(--late)">Remove this spot</button>' : ''))
    + WIDE.btn("Close", { a: "wsSpot", id: x.id }, { title: "Close the picker (Esc)" }) + '</div></div>';
  var hs = on("bids") && !x.person ? hands(x) : [];
  if (hs.length) h += '<div class="lbl">Raised their hand</div><div class="grp">' + hs.map(function(r){ return '<div class="row"><span class="av">' + initials(r.from) + '</span><div class="m"><div class="t">' + esc(r.from) + '</div><div class="s">Asked to serve this spot</div></div><button class="btn sm" data-a="assignHand" data-id="' + esc(r.id) + '">Pick</button></div>'; }).join("") + '</div>';
  h += WIDE.search("wsq", "Find a person");
  /* position skills (HYD-180): with no search, teammates not marked for this position wait behind "Show more" */
  var skAll = !!q || WS.skAll === x.id, skOff = typeof canDoRole === "function" ? pool.filter(function(p){ return p !== x.person && !canDoRole(x.team, p, x.role); }) : [];
  var order = { free: 0, busy: 1, blocked: 2 }, mine = pool.filter(function(p){ return WIDE.match("wsq", p) && (skAll || skOff.indexOf(p) < 0); }).map(function(p){ return { p: p, st: wsStateOf(p, x, sv) }; });
  if (on("picker")) mine.sort(function(a, b){ return order[a.st] - order[b.st]; });
  h += '<div class="lbl">' + esc(x.team) + '</div>' + (mine.length ? '<div class="grp">' + mine.map(function(e){ return wsPickRow(x, sv, e.p, e.st, false); }).join("") + '</div>'
    : '<div class="grp"><div class="wsnone">' + (q ? 'No one on ' + esc(x.team) + ' called “' + esc(q) + '”.' : skOff.length ? 'No one on ' + esc(x.team) + ' is marked for ' + esc(x.role) + ' yet.' : 'No one on ' + esc(x.team) + ' yet.') + '</div></div>');
  if (skOff.length && !q) h += '<div class="wshint" style="margin-top:6px">' + (skAll ? 'Showing everyone on ' + esc(x.team) + '.'
    : (mine.length ? 'Showing people marked for ' + esc(x.role) + '. ' : '') + '<button class="gbtn" data-a="wsSkAll" data-id="' + esc(x.id) + '">Show ' + skOff.length + ' more on ' + esc(x.team) + '</button>') + '</div>';
  if (q) { var rest = everyone().filter(function(p){ return pool.indexOf(p) < 0 && WIDE.match("wsq", p); }).slice(0, 30);
    h += '<div class="lbl">Not on ' + esc(x.team) + '</div>' + (rest.length ? '<div class="grp">' + rest.map(function(p){ return wsPickRow(x, sv, p, wsStateOf(p, x, sv), true); }).join("") + '</div>' : '<div class="grp"><div class="wsnone">No one else by that name.</div></div>'); }
  return h; }); }
function wsPickNone(sv){ var open = S.slots.filter(function(x){ return x.sid === sv.id && (wsOpen(x) || x.status === "declined") && gridCan(x.team); });
  var h = '<div class="wshint">Pick a spot to fill it.</div>';
  if (!open.length) return h + '<div class="grp"><div class="wsnone">Every spot here is filled.</div></div>';
  var byOrder = {}; WS.order.forEach(function(id, i){ byOrder[id] = i; });
  open.sort(function(a, b){ return (byOrder[a.id] || 0) - (byOrder[b.id] || 0); });
  return h + '<div class="lbl">Needs someone (' + open.length + ')</div><div class="grp">' + open.map(function(x){
    return '<div class="row tap" data-a="wsSpot" data-id="' + esc(x.id) + '" tabindex="0" data-wnav' + wsWfoc("need:" + x.id) + '><span class="av g">+</span><div class="m"><div class="t">' + esc(x.role) + '</div><div class="s">' + esc(x.team) + (x.status === "declined" && x.person ? ' · ' + esc(x.person) + ' can\'t' : '') + '</div></div>' + statusChip(x) + '</div>'; }).join("") + '</div>'; }

/* ---------------- the screen ---------------- */
function wsDraw(){
  var day = adminDaySel(), sv = svc(S.adminSid), has = !!sv && sv.date === day;
  if (WS.spot) { var x0 = slot(WS.spot); if (!has || !x0 || x0.sid !== sv.id || !gridCan(x0.team) || S.slots.indexOf(x0) < 0) WS.spot = null; }
  var left = wsCal(day) + wsMonthList();
  var mid = has ? wsService(sv, day) : (WS.order = [], wsNoService(day));
  var x = WS.spot ? slot(WS.spot) : null;
  var right = !has ? WIDE.empty("No service picked.") : x ? wsPicker(x, sv) : wsPickNone(sv);
  var sc = scoped(), lead = sc && !isAdmin();
  return WIDE.page({ title: "Schedule", sub: lead ? "Your teams: " + sc.join(", ") : (has ? dLong(sv.date) + " · " + wsName(sv.svc) : dLong(day)), fill: true,
    tools: isAdmin() ? WIDE.btn("+ Add service", { a: "sheet", s: "newSvc" }, { title: "A service every week" }) + WIDE.btn("+ One-off", { a: "sheet", s: "newOneOff" }, { title: "A service on certain dates only" }) : '',
    body: WIDE.panes([
      { html: left, w: "clamp(240px, 18vw, 300px)", key: "ws-cal", master: true, cls: "wsleft" },
      { html: mid, key: "ws-svc:" + (has ? sv.id : day), cls: "wsmid" },
      { html: right, w: "clamp(280px, 22vw, 360px)", key: "ws-pick:" + (x ? x.id : ""), cls: "wspick" } ]),
    foot: '<div class="gfoot"><b>Click</b> a spot, then a name to fill it · <b>Type</b> to find a name, <b>Enter</b> picks the first free name · <b>↑ ↓</b> move · <b>← →</b> other services · <b>T</b> today · <b>Esc</b> closes the picker · Changes are drafts until you publish</div>' }); }

WIDE.register("admin:sched", wsDraw, { keys: function(ev){ var k = ev.key;
  if (k === "Escape" && WS.spot) { var id = WS.spot; WS.spot = null; WS.focus = "spot:" + id; render.same = true; render(); return true; }
  if (k === "ArrowLeft" || k === "ArrowRight") { var t = ev.target; if (t && t.closest && t.closest(".gtabs")) return false;
    var all = S.services, i = all.map(function(s){ return s.id; }).indexOf(S.adminSid), n = all[i + (k === "ArrowLeft" ? -1 : 1)];
    if (i >= 0 && n) { A.openSvc({ id: n.id }); return true; } return false; }
  if (k === "t" || k === "T") { A.wkToday(); return true; }
  return false; } });
WIDE.sheetW.tplEdit = 600;
/* Add spot (the app's sheet): a spot added to the service showing is picked, so a name can go on it straight away */
var baseAddSpotWs = A.addSpot;
A.addSpot = function(d, el){ var had = {}, onIt = !!WIDE.cur && WIDE.cur.key === "admin:sched";
  S.slots.forEach(function(y){ if (y) had[y.id] = 1; });
  var r = baseAddSpotWs(d, el);
  if (onIt) { var x = S.slots.filter(function(y){ return y && !had[y.id] && y.sid === S.adminSid; })[0];
    if (x) { WS.spot = x.id; WIDE.q.wsq = ""; WS.focus = "#wsq"; WS.reveal = true; render.same = true; render(); } }
  return r; };

/* ---------------- actions (navigation in this screen only; changes use the app's own actions) ---------------- */
/* the calendar's month arrows */
A.wsSkAll = function(d){ WS.skAll = d.id; render.same = true; render(); };
A.wsMonth = function(d){ WS.month = wsMonthAdd(WS.month || adminDaySel().slice(0, 7), +d.v || 0); render.same = true; render(); };
/* pick a spot (again: close the picker) */
A.wsSpot = function(d){ var keyb = !!(document.activeElement && document.activeElement.dataset && document.activeElement.dataset.wfoc);
  WS.spot = WS.spot === d.id ? null : d.id; WIDE.q.wsq = "";
  WS.focus = WS.spot ? "#wsq" : (keyb ? "spot:" + d.id : null); render.same = true; render(); };
/* the next spot after id (in the order on screen) that still needs someone */
function wsNextOpen(id){ var o = WS.order, i = o.indexOf(id); if (i < 0) return null;
  for (var k = 1; k < o.length; k++) { var y = slot(o[(i + k) % o.length]); if (y && y.id !== id && (wsOpen(y) || y.status === "declined") && gridCan(y.team)) return y.id; }
  return null; }
/* a name in the picker: the phone's A.assign (outside the Fill a spot sheet it saves at once: person, confirmed, draft),
   then the next open spot is picked */
A.wsAssign = function(d, el){ var x = slot(d.id); if (!x || !d.p || !gridCan(x.team)) return;
  if (x.person === d.p) { toast(d.p + " is already on this spot."); return; } /* as Fill a spot: picking the same person changes nothing */
  var next = wsOpen(x) || x.status === "declined" ? wsNextOpen(x.id) : null;
  WS.spot = next || x.id; WIDE.q.wsq = ""; WS.focus = next ? "#wsq" : "spot:" + x.id; WS.reveal = true;
  A.assign({ id: x.id, p: d.p }, el); };

/* ---------------- the keyboard in the picker's search box ---------------- */
document.addEventListener("keydown", function(ev){
  if (!WIDE.cur || WIDE.cur.key !== "admin:sched" || S.sheet) return;
  var t = ev.target; if (!t || t.id !== "wsq") return;
  var rows = function(){ return [].slice.call(app.querySelectorAll('.wspick [data-a="wsAssign"]')); };
  /* Enter puts the first name on, if they are free. Someone already serving then, or away, only gets the focus and a
     word: a second Enter (or a click) puts them on all the same */
  if (ev.key === "Enter") { ev.preventDefault(); var r = rows()[0]; if (!r) return;
    var st = r.getAttribute("data-wst"); if (st !== "busy" && st !== "blocked") { r.click(); return; }
    r.focus(); r.scrollIntoView({ block: "nearest" });
    toast(r.getAttribute("data-p") + (st === "busy" ? " already serves at this service." : " is away that day.") + " Enter again to add anyway."); return; }
  if (ev.key === "ArrowDown") { ev.preventDefault(); var f = rows()[0]; if (f) f.focus(); return; }
  if (ev.key === "Escape" && !t.value && WS.spot) { var s = app.querySelector('[data-wfoc="spot:' + CSS.escape(WS.spot) + '"]'); if (s) { ev.preventDefault(); ev.stopImmediatePropagation(); s.focus(); } } }, true);

/* ---------------- after each draw: the focus and the picked spot in view ---------------- */
var baseRenderWsched = render;
render = function(){ var ae = document.activeElement, had = ae && ae.dataset && app.contains(ae) ? ae.dataset.wfoc : null;
  baseRenderWsched();
  if (!WIDE.cur || WIDE.cur.key !== "admin:sched" || S.sheet) { if (!S.sheet) { WS.focus = null; WS.reveal = false; } return; }
  var want = WS.focus || had; WS.focus = null;
  if (want) { var el = want.charAt(0) === "#" ? document.getElementById(want.slice(1)) : app.querySelector('[data-wfoc="' + CSS.escape(want) + '"]');
    if (el && el !== document.activeElement && app.contains(el)) el.focus({ preventScroll: true }); }
  if (WS.reveal) { WS.reveal = false; var s = app.querySelector(".wsmid .wss.won"); if (s) s.scrollIntoView({ block: "nearest" }); } };
}, "wide-sched.js");
