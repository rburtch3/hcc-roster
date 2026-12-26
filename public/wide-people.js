/* Roster: the laptop People and teams (Dec 2).
   Owns the screen keys pushed from More: "contacts" (Team: everyone who serves, by ministry), "person" (one person:
   { s: "person", id: name }), "blockouts" (Team Blockouts), "svcRoles" (Services and roles: the teams) and
   "teamRoles" (one team's positions: { s: "teamRoles", id: team }). svcRoles and teamRoles are for admins only
   (ADMIN_ONLY). "person" is also opened from other screens (Dashboard lists, Schedule); WIDE.register's { tabs } option
   limits where its laptop version is drawn.
   Shared helpers come from /wide.js; the guide for the four laptop screens explains them. Phones and narrow windows
   keep the phone screens: register only the wide ones.
   While a screen draws, a team leader's POOL and ROLES hold only their own teams (allTeamsOf(p) sees every team).

   Owner: "build new views for the laptop that are diff than the mobile view". On a laptop, More > Team is a table of
   everyone (teams, phone and email for admins, last and next serve, time away, status) with a search box, a team and a
   status filter and sortable columns. A row opens the person on the right: the phone's own person page, so Edit
   details, Edit teams, Invite, Shout-out and Level do exactly what they do on a phone. A switch at the
   top moves between People, Teams (admins: each team with its leader, people and positions) and Availability (who is
   away, and who is rostered while away). Up and Down (or j and k) move through a list, Enter opens, Esc closes the
   person. A team leader sees what the phone shows them: their own teams, no phone numbers or emails, no Teams. */
RosterIn(function(){
"use strict";

var wpTeam = "";       /* the team filter on People: "" every team, "-" no team, or a team's name */
var wpStat = "all";    /* the status filter on People: all, away, nosign (admins), lead (with levels on) */
var WP_BELOW = { contacts: 1, blockouts: 1, teamRoles: 1 }; /* a person opens on the right of these */

(function(){ var st = document.createElement("style"); st.textContent =
  /* the people table: columns that give way when the pane is narrow (a person open on the right, a small laptop) */
  '.wp-cq{container-type:inline-size}'
  + '@container (max-width:1180px){.wp-h1{display:none}}'
  + '@container (max-width:1000px){.wp-h2{display:none}}'
  + '@container (max-width:820px){.wp-h3{display:none}}'
  + '@container (max-width:640px){.wp-h4{display:none}}'
    + '.wp-cq .wt td{overflow-wrap:break-word}'
  + '.wp-nm{display:flex;align-items:center;gap:10px;min-width:0;white-space:nowrap}.wp-nm b{font-weight:600}'
  + '.wp-1{white-space:nowrap}'
  + '.wp-nm .ava{font-size:12px}'
  + '.wp-two{display:block;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.wp-chips{display:flex;flex-wrap:wrap;gap:4px}.wp-chips .chip{white-space:nowrap}'
  + '.wp-sel{width:auto;min-width:150px;padding-right:6px}'
  + '.wp-count{margin:0 2px 10px;color:var(--muted);font:400 13px/18px var(--font)}'
  /* the person on the right */
  + '.wp-dbar{display:flex;align-items:center;gap:8px;margin:-4px -4px 6px}.wp-dbar .wsp{flex:1}'
  + '.wp-det{max-width:520px;margin:0 auto}'
  /* a team: its people beside its positions, one under the other when narrow */
  + '.wp-team{display:grid;gap:20px;align-items:start;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}'
  + '@container (max-width:760px){.wp-team{grid-template-columns:minmax(0,1fr)}}'
  + '.wp-team>div{min-width:0}'
  + '.wp-thd{display:flex;align-items:center;gap:12px;margin:0 2px 4px}.wp-thd .tic{flex:none;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;color:rgba(30,30,40,.72);font:600 18px/1 var(--font)}'
  + '.wp-thd b{display:block;font:600 20px/26px var(--font)}.wp-thd span{display:block;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.wp-tic{flex:none;width:28px;height:28px;border-radius:50%;display:inline-grid;place-items:center;color:rgba(30,30,40,.72);font:600 13px/1 var(--font)}'
  + 'body.wideOn .wp-pool .row{min-height:0;padding:8px 12px;gap:10px;cursor:pointer}'
  + 'body.wideOn .wp-pool .row:hover{background:#FAFAFC}'
  + '.wp-pool .row .t{font:500 15px/20px var(--font)}.wp-pool .row .s{font:400 13px/18px var(--font)}'
  + '.wp-pool .btn.sm{width:auto;padding:0 12px;min-height:32px}'
  + '.wp-add{display:flex;gap:8px;align-items:center;padding:10px 12px}.wp-add select{flex:1;min-width:0;height:36px}'
  + 'body.wideOn .wp-pos .row{min-height:0;padding:6px 12px;gap:10px}body.wideOn .wp-pos .row .t{font:500 15px/20px var(--font)}'
  + 'body.wideOn .wp-pos .btn.sm{min-height:32px;padding:0 12px!important}body.wideOn .wp-pos .field{min-height:36px!important;height:36px}'
  + 'body.wideOn .wp-pos .lbl.sm{margin:14px 2px 6px;font:600 12px/16px var(--font);letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}'
  + 'body.wideOn .wp-tlist .row{min-height:0;padding:10px 12px;gap:10px;cursor:pointer}'
  + 'body.wideOn .wp-tlist .row:hover{background:#FAFAFC}'
  + '.wp-tlist .row .t{font:600 15px/20px var(--font)}.wp-tlist .row .s{font:400 13px/18px var(--font)}';
  document.body.appendChild(st); })();

/* ---------------- data ---------------- */
/* everyone on Team, as the phone lists them (people and every team's leader) */
function wpPeople(){ return everyone().concat(Object.keys(LEADERS).map(function(t){ return LEADERS[t]; }))
  .filter(function(p, i, a){ return p && a.indexOf(p) === i; }).sort(function(x, y){ return x.toLowerCase() < y.toLowerCase() ? -1 : 1; }); }
/* each person's last serve before today and next serve from today, and how many are coming (declined ones left out) */
function wpServes(){ var m = {};
  S.slots.forEach(function(x){ if (!x.person || x.status === "declined") return; var sv = svc(x.sid); if (!sv) return;
    var e = m[x.person] || (m[x.person] = { last: null, next: null, n: 0 });
    if (sv.date < TODAY) { if (!e.last || sv.date > e.last.sv.date) e.last = { x: x, sv: sv }; }
    else { e.n++; if (!e.next || sv.date < e.next.sv.date) e.next = { x: x, sv: sv }; } });
  return m; }
function wpBlocks(p){ return (S.blockouts[p] || []).filter(function(b){ return !b.toIso || b.toIso >= TODAY; })
  .sort(function(a, b){ return (a.fromIso || "") < (b.fromIso || "") ? -1 : 1; }); }
function wpAway(p){ return wpBlocks(p).some(function(b){ return b.fromIso && b.fromIso <= TODAY && (b.toIso || b.fromIso) >= TODAY; }); }
function wpRange(b){ return b.from + (b.to && b.to !== b.from ? " to " + b.to : ""); }
/* the services a person has said they don't usually serve */
function wpOff(p){ var r = S.regularBy && S.regularBy[p]; return r ? Object.keys(SVC).filter(function(k){ return r[k] === false; }) : []; }
function wpTeamsLine(p){ var t = teamsOf(p), l = leadsOf(p);
  return (l.length ? "Leads " + l.join(", ") + (t.length ? " · " : "") : "") + (t.join(", ") || (l.length ? "" : scoped() ? "Not on your teams" : "No team yet")); }
function wpSignedIn(p){ return !!(ACC && ACC.linked && ACC.linked.indexOf(p) >= 0); }
function wpLevel(p){ return on("levels") ? levelOf(p) : ""; }
function wpLvlName(l){ return l === "leader" ? "Leader" : l === "assistant" ? "Asst. leader" : l === "volunteer" ? "Volunteer" : ""; }
function wpTic(t, cls){ var i = Object.keys(ROLES).indexOf(t); return '<span class="' + (cls || 'wp-tic') + '" style="background:' + TCOL[(i < 0 ? 0 : i) % TCOL.length] + '">' + esc(t.charAt(0)) + '</span>'; }
function wpServe(e){ return e ? dShort(e.sv.date) + " · " + e.sv.svc : ""; }

/* ---------------- the switch between People, Teams and Availability ---------------- */
function wpNav(cur){ var it = [["contacts", "People"]]; if (isAdmin()) it.push(["svcRoles", "Teams & Roles"]); it.push(["blockouts", "Team Blockouts"]);
  return WIDE.seg(it, cur, { a: "wpGo" }); }
/* opens one of the three in place of what is open now (one step in the trail) */
A.wpGo = function(d){ if (!d.v || !SCREENS[d.v]) return; S.stack = [{ s: d.v }]; S.sheet = null; render(); var b = document.getElementById("body"); if (b) b.scrollTop = 0; };
/* closes the person (or team) on the right: up a level, as ‹ on a page opened from a link */
A.wpClose = function(){ if (S.stack.length > 1) S.stack.pop(); else S.stack = S.tab.admin === "more" ? [{ s: "contacts" }] : []; /* from the Dashboard: back to it */
  S.sheet = null; render(); };

/* ---------------- People ---------------- */
function wpStatRank(p){ return (wpAway(p) ? 0 : 10) + (allTeamsOf(p).length || leadsOf(p).length ? 0 : 5); }
function wpList(serves){ var sc = scoped();
  return wpPeople().filter(function(p){
    if (!WIDE.match("wpq", p + (isAdmin() ? " " + (ct(p).phone || "") + " " + (ct(p).email || "") : ""))) return false;
    if (wpTeam === "-") { if (allTeamsOf(p).length || leadsOf(p).length) return false; }
    else if (wpTeam && teamsOf(p).indexOf(wpTeam) < 0 && leadsOf(p).indexOf(wpTeam) < 0) return false;
    if (wpStat === "away" && !wpBlocks(p).length) return false;
    if (wpStat === "nosign" && (!isAdmin() || wpSignedIn(p))) return false;
    if (wpStat === "lead" && wpLevel(p) === "volunteer") return false;
    if (wpStat === "mine" && sc && !teamsOf(p).length && !leadsOf(p).some(function(t){ return sc.indexOf(t) >= 0; })) return false;
    if (NUMS_ONLY && NUMS && !numsLacks(p)) return false; /* "No number": index.html's WhatsApp numbers layer */
    return true; }); }
function wpTable(serves, sel){ var adm = isAdmin(), cols = [
    { k: "name", label: "Name", sort: function(p){ return p; }, html: function(p){ var l = wpLevel(p);
      return '<span class="wp-nm">' + ava(p, 28) + '<span><b>' + esc(p) + '</b>' + (l && l !== "volunteer" ? '<span class="lvl">' + esc(wpLvlName(l)) + '</span>' : '') + '</span></span>'; } },
    { k: "teams", label: "Teams", sort: function(p){ return teamsOf(p).concat(leadsOf(p)).join(", "); }, html: function(p){ return esc(wpTeamsLine(p)); }, cls: "wmu" } ];
  if (adm) cols.push(
    { k: "phone", label: "Phone", sort: function(p){ return ct(p).phone || ""; }, html: function(p){ return CONTACTS === null ? '<span class="wp-two">…</span>' : esc(ct(p).phone || ""); }, cls: "wnw wp-h3" },
    { k: "email", label: "Email", sort: function(p){ return ct(p).email || ""; }, html: function(p){ return esc(ct(p).email || ""); }, cls: "wp-h1" });
  cols.push(
    { k: "last", label: "Last served", sort: function(p){ var e = serves[p]; return e && e.last ? e.last.sv.date : ""; },
      html: function(p){ var e = serves[p]; return e && e.last ? esc(wpServe(e.last)) : '<span class="wp-two">Not yet</span>'; }, cls: "wnw wp-h2" },
    { k: "next", label: "Next serving", sort: function(p){ var e = serves[p]; return e && e.next ? e.next.sv.date : ""; },
      html: function(p){ var e = serves[p]; if (!e || !e.next) return '<span class="wp-two">Nothing yet</span>';
        return '<span class="wp-1">' + esc(wpServe(e.next)) + '</span><span class="wp-two">' + esc(e.next.x.role) + (e.n > 1 ? " · " + e.n + " coming" : "") + '</span>'; } },
    { k: "avail", label: "Away", sort: function(p){ var b = wpBlocks(p)[0]; return b ? b.fromIso || "" : ""; },
      html: function(p){ var b = wpBlocks(p), off = wpOff(p), h = "";
        if (b.length) h += esc(wpRange(b[0])) + (b.length > 1 ? '<span class="wp-two">and ' + (b.length - 1) + ' more</span>' : '');
        if (off.length) h += '<span class="wp-two">Not ' + esc(off.join(", ")) + '</span>';
        return h; }, cls: "wp-h4" },
    { k: "status", label: "Status", sort: function(p){ return wpStatRank(p) + (adm && !wpSignedIn(p) ? 1 : 0); }, html: function(p){ var c = [];
        if (wpAway(p)) c.push('<span class="chip c-warn">Away now</span>');
        if (!allTeamsOf(p).length && !leadsOf(p).length) c.push('<span class="chip c-mut">No team</span>');
        if (adm && ACC) c.push(wpSignedIn(p) ? '<span class="chip c-ok">Signed in</span>' : '<span class="chip c-mut">Not signed in</span>');
        c.push(numsTag(p)); /* No number, Number not usable or WhatsApp off */
        return '<span class="wp-chips">' + c.join("") + '</span>'; }, cls: "wp-h4" });
  var rows = wpList(serves);
  return { n: rows.length, html: WIDE.table({ id: "wpPeople", sort: "name", cols: cols, rows: rows,
    row: function(p){ return { a: "wideSel", s: "person", id: p, on: p === sel, title: "Open " + p }; }, empty: "Nobody matches." }) }; }
function wpPeopleBar(){ var sc = scoped(), teams = Object.keys(POOL);
  var sel = '<select class="wsearch wp-sel" data-wpf="team" aria-label="Team"><option value="">' + (sc ? "All people" : "Every team") + '</option>'
    + teams.map(function(t){ return '<option value="' + esc(t) + '"' + (wpTeam === t ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join("")
    + (sc ? '' : '<option value="-"' + (wpTeam === "-" ? ' selected' : '') + '>No team yet</option>') + '</select>';
  var st = [["all", "All"]]; if (sc) st.push(["mine", "My teams"]); st.push(["away", "Away"]);
  if (isAdmin()) st.push(["nosign", "Not signed in"]); if (on("levels")) st.push(["lead", "Leaders"]);
  if (!st.some(function(x){ return x[0] === wpStat; })) wpStat = "all";
  var nn = numsMissing(); if (nn) st.push(["nonum", "No number (" + nn.length + ")"]);
  return wpNav("contacts") + WIDE.search("wpq", "Find a person") + sel + WIDE.seg(st, NUMS_ONLY && nn ? "nonum" : wpStat, { a: "wpStat" }); }
A.wpStat = function(d){ NUMS_ONLY = d.v === "nonum"; wpStat = NUMS_ONLY ? "all" : d.v || "all"; render.same = true; render(); };
document.addEventListener("change", function(ev){ var t = ev.target; if (!t || !t.dataset || t.dataset.wpf !== "team" || !app.contains(t)) return;
  wpTeam = t.value; render.same = true; render(); });
function wpPeopleTools(){ return isAdmin() ? WIDE.btn("Add phone numbers", { a: "push", s: "phonesAdd" }) + WIDE.btn("Invite people", { a: "push", s: "invite" }) + WIDE.btn("Add a person", { a: "sheet", s: "addPerson" }, { primary: true })
  : WIDE.btn("Invite people", { a: "push", s: "invite" }); }

/* the person on the right: the phone's person page, with a way to close it */
function wpPersonPane(p){ var ph = WIDE.phone("person", { s: "person", id: p }); if (!ph || !ph.body) return WIDE.empty("Can't show " + p + ".");
  var past = S.slots.filter(function(x){ var sv = svc(x.sid); return x.person === p && x.status !== "declined" && sv && sv.date < TODAY; })
    .sort(function(a, b){ return svc(a.sid).date > svc(b.sid).date ? -1 : 1; }).slice(0, 5);
  var rec = past.length ? '<div class="lbl">Served before</div><div class="grp">' + past.map(function(x){ var sv = svc(x.sid);
    return '<div class="row"><div class="m"><div class="t">' + esc(dShort(sv.date) + " · " + sv.svc) + '</div><div class="s">' + esc(x.team + " · " + x.role) + '</div></div></div>'; }).join("") + '</div>' : '';
  var body = ph.body, i = body.indexOf('<div class="lbl">Availability</div>'); body = i < 0 ? body + rec : body.slice(0, i) + rec + body.slice(i);
  return '<div class="wp-det"><div class="wp-dbar"><span class="wsp"></span>' + WIDE.btn("Close", { a: "wpClose" }, { title: "Close (Esc)" }) + '</div>' + body + '</div>'; }

function wpDrawPeople(sel){ if (isAdmin()) { loadContacts(); loadAcc(); }
  var serves = wpServes(), t = wpTable(serves, sel), all = wpPeople().length;
  var list = (typeof intBlock === "function" ? intBlock(intMyTeams(), { wide: 1 }) : '') /* areas of interest (HYD-182) */
    + '<div class="wp-count">' + (t.n === all ? all + " people" : t.n + " of " + all + " people") + '</div>' + t.html;
  var body = sel != null ? WIDE.panes([{ html: list, key: "wpPeople", master: true, cls: "wp-cq" }, { html: wpPersonPane(sel), w: "min(460px,40vw)", key: "person:" + sel }])
    : WIDE.panes([{ html: list, key: "wpPeople", master: true, cls: "wp-cq" }]);
  return WIDE.page({ title: "Team Members & Ministry Workers", sub: scoped() ? "Your teams: " + scoped().join(", ") : "", tools: wpPeopleTools(), bar: wpPeopleBar(), fill: true, body: body }); }

/* ---------------- Availability ---------------- */
/* the serves still to come that fall inside a blockout */
function wpAwaySpots(p, b){ var to = b.toIso || b.fromIso, from = b.fromIso > TODAY ? b.fromIso : TODAY;
  return S.slots.filter(function(x){ if (x.person !== p || x.status === "declined") return false; var sv = svc(x.sid); return sv && b.fromIso && sv.date >= from && sv.date <= to; })
    .sort(function(a, c){ return svc(a.sid).date < svc(c.sid).date ? -1 : 1; }); }
function wpDrawAvail(sel){ var sc = scoped(), l = comingBlocks().filter(function(x){ return WIDE.match("wpq", x.p + " " + (x.b.reason || "")); });
  var tbl = WIDE.table({ id: "wpAway", sort: "from", cols: [
      { k: "name", label: "Name", sort: function(x){ return x.p; }, html: function(x){ return '<span class="wp-nm">' + ava(x.p, 28) + '<b>' + esc(x.p) + '</b></span>'; } },
      { k: "teams", label: "Teams", sort: function(x){ return teamsOf(x.p).join(", "); }, html: function(x){ return esc(wpTeamsLine(x.p)); }, cls: "wmu wp-h3" },
      { k: "from", label: "Away", sort: function(x){ return x.b.fromIso || ""; }, html: function(x){ return esc(wpRange(x.b)) + (x.b.fromIso && x.b.fromIso <= TODAY ? ' <span class="chip c-warn">Now</span>' : ''); }, cls: "wnw" },
      { k: "why", label: "Reason", sort: function(x){ return x.b.reason || ""; }, html: function(x){ return esc(x.b.reason || ""); }, cls: "wmu wp-h4" },
      { k: "clash", label: "Rostered then", sort: function(x){ return wpAwaySpots(x.p, x.b).length; }, html: function(x){ var s = wpAwaySpots(x.p, x.b);
        return s.length ? '<span class="chip c-late">' + s.length + ' spot' + (s.length > 1 ? 's' : '') + '</span><span class="wp-two">' + esc(s.slice(0, 2).map(function(y){ return dShort(svc(y.sid).date) + " " + svc(y.sid).svc; }).join(", ")) + '</span>' : '<span class="wp-two">None</span>'; } } ],
    rows: l, row: function(x){ return { a: "wideSel", s: "person", id: x.p, on: x.p === sel, title: "Open " + x.p }; }, empty: "No blockouts coming up." });
  /* people who said they don't usually serve a service (a team leader: their own teams' people) */
  var offs = wpPeople().filter(function(p){ if (!wpOff(p).length || !WIDE.match("wpq", p)) return false; return !sc || allTeamsOf(p).some(function(t){ return sc.indexOf(t) >= 0; }); });
  var tbl2 = WIDE.table({ id: "wpOff", sort: "name", cols: [
      { k: "name", label: "Name", sort: function(p){ return p; }, html: function(p){ return '<span class="wp-nm">' + ava(p, 28) + '<b>' + esc(p) + '</b></span>'; } },
      { k: "teams", label: "Teams", sort: function(p){ return teamsOf(p).join(", "); }, html: function(p){ return esc(wpTeamsLine(p)); }, cls: "wmu wp-h3" },
      { k: "off", label: "Doesn't usually serve", sort: function(p){ return wpOff(p).join(", "); }, html: function(p){ return esc(wpOff(p).map(function(k){ return (SVC[k] && SVC[k].name) || k; }).join(", ")); } } ],
    rows: offs, row: function(p){ return { a: "wideSel", s: "person", id: p, on: p === sel, title: "Open " + p }; }, empty: "Everyone serves every service." });
  var list = '<div class="wp-count">Dates people have said they can\'t serve. Each person sets their own in More, Availability.</div>' + tbl
    + '<div class="lbl">Services they skip</div>' + tbl2;
  var body = sel != null ? WIDE.panes([{ html: list, key: "wpAway", master: true, cls: "wp-cq" }, { html: wpPersonPane(sel), w: "min(460px,40vw)", key: "person:" + sel }])
    : WIDE.panes([{ html: list, key: "wpAway", master: true, cls: "wp-cq" }]);
  return WIDE.page({ title: "Team Blockouts", sub: l.length ? l.length + " blockout" + (l.length === 1 ? "" : "s") + " coming up" : "No blockouts coming up", bar: wpNav("blockouts") + WIDE.search("wpq", "Find a person"), fill: true, body: body }); }

/* ---------------- Teams (admins) ---------------- */
function wpTeams(){ return Object.keys(ROLES).concat(Object.keys(POOL)).filter(function(t, i, a){ return a.indexOf(t) === i; }); }
function wpOpenSpots(t){ return S.slots.filter(function(x){ if (x.team !== t || x.person) return false; var sv = svc(x.sid); return sv && sv.date >= TODAY; }).length; }
function wpTeamTable(){ var cols = [
    { k: "team", label: "Team", sort: function(t){ return t; }, html: function(t){ return '<span class="wp-nm">' + wpTic(t) + '<b>' + esc(t) + '</b></span>'; } },
    { k: "lead", label: "Leader", sort: function(t){ return LEADERS[t] || ""; }, html: function(t){ return esc(LEADERS[t] || ""); } },
    { k: "n", label: "People", sort: function(t){ return (POOL[t] || []).length; }, html: function(t){ return String((POOL[t] || []).length); }, cls: "wr", w: "90px" } ];
  Object.keys(SVC).forEach(function(k){ cols.push({ k: "s:" + k, label: k, sort: function(t){ return ((ROLES[t] || {})[k] || []).length; },
    html: function(t){ var n = ((ROLES[t] || {})[k] || []).length; return n ? String(n) : '<span class="wp-two">–</span>'; }, cls: "wr", w: "90px" }); });
  cols.push({ k: "open", label: "Open spots", sort: function(t){ return wpOpenSpots(t); }, html: function(t){ var n = wpOpenSpots(t); return n ? '<span class="chip c-warn">' + n + '</span>' : '<span class="wp-two">0</span>'; }, cls: "wr", w: "110px" });
  return WIDE.table({ id: "wpTeams", sort: "team", cols: cols, rows: wpTeams(), row: function(t){ return { a: "wideSel", s: "teamRoles", id: t, title: "Open " + t }; }, empty: "No teams yet." }); }
function wpTeamList(sel){ return '<div class="grp wp-tlist">' + wpTeams().map(function(t){
  return '<div class="row' + (t === sel ? ' won' : '') + '" tabindex="0" data-wnav' + WIDE.attrs({ a: "wideSel", s: "teamRoles", id: t }) + (t === sel ? ' aria-current="true"' : '') + '>' + wpTic(t)
    + '<div class="m"><div class="t">' + esc(t) + '</div><div class="s">' + (POOL[t] || []).length + ' people' + (LEADERS[t] ? ' · ' + esc(LEADERS[t]) : '') + '</div></div></div>'; }).join("") + '</div>'; }
/* one team: its people (open, edit their teams, take off, add) and its positions (the phone's Add and Remove) */
function wpTeamDet(t, psel){ var pool = (POOL[t] || []).slice().sort(function(x, y){ return x.toLowerCase() < y.toLowerCase() ? -1 : 1; });
  var others = everyone().filter(function(p){ return pool.indexOf(p) < 0; });
  var ppl = '<div class="lbl">People<span class="small" style="text-transform:none;letter-spacing:0">' + pool.length + '</span></div><div class="grp wp-pool">'
    + (pool.length ? pool.map(function(p){ var l = wpLevel(p), lead = LEADERS[t] === p;
      return '<div class="row' + (p === psel ? ' won' : '') + '" tabindex="0" data-wnav' + WIDE.attrs({ a: "wideSel", s: "person", id: p }) + (p === psel ? ' aria-current="true"' : '') + '>' + ava(p, 32)
        + '<div class="m"><div class="t">' + esc(p) + (lead ? '<span class="lvl">Leads</span>' : l && l !== "volunteer" ? '<span class="lvl">' + esc(wpLvlName(l)) + '</span>' : '') + '</div><div class="s">' + esc([(typeof skillsOf === "function" ? skillsOf(t, p) : []).join(", "), allTeamsOf(p).filter(function(x){ return x !== t; }).join(", ")].filter(Boolean).join(" · ")) + '</div></div>'
        + (typeof skillsOf === "function" && teamPositions(t).length ? '<button class="btn sm sec" data-a="skillsOpen" data-id="' + esc(p) + '" data-k="' + esc(t) + '" title="Positions ' + esc(p) + ' can do on ' + esc(t) + '">Positions</button>' : '')
        + '<button class="btn sm sec" data-a="sheet" data-s="editTeams" data-id="' + esc(p) + '">Teams</button>'
        + '<button class="btn sm sec" data-a="wpRmFromTeam" data-id="' + esc(t) + '" data-p="' + esc(p) + '" title="Take ' + esc(p) + ' off ' + esc(t) + '">Remove</button></div>'; }).join("")
      : '<div class="row"><div class="m"><div class="s">No one on ' + esc(t) + ' yet.</div></div></div>')
    + '<div class="wp-add"><select class="field" id="wpAddSel" aria-label="Person to add"><option value="">Add someone to ' + esc(t) + '…</option>'
    + others.map(function(p){ return '<option value="' + esc(p) + '">' + esc(p) + '</option>'; }).join("") + '</select>'
    + '<button class="btn sm" data-a="wpAddToTeam" data-id="' + esc(t) + '">Add</button></div></div>'
    + '<p class="small" style="margin:8px 4px 0">Taking someone off a team keeps the serves they already have.</p>';
  ppl = (typeof intBlock === "function" ? intBlock([t], { wide: 1 }) : '') + ppl; /* areas of interest (HYD-182), above the people */
  if (typeof ldBlock === "function") ppl = ldBlock(t) + ppl; /* its leader first */
  var pos = WIDE.phone("teamRoles", { s: "teamRoles", id: t, noLead: 1 }).body;
  return '<div class="wp-cq"><div class="wp-thd">' + wpTic(t, "tic") + '<div><b>' + esc(t) + '</b><span>' + (LEADERS[t] ? 'Led by ' + esc(LEADERS[t]) + ' · ' : '') + pool.length + ' people · ' + wpOpenSpots(t) + ' open spots coming up</span></div></div>'
    + '<div class="wp-team"><div>' + ppl + '</div><div class="wp-pos"><div class="lbl">Positions</div>' + pos.replace(/^\s*<div class="lbl">/, '<div class="lbl sm">').replace(/<div class="lbl">/g, '<div class="lbl sm">') + '</div></div></div>'; }
/* the same change as ticking or unticking the team in Edit teams and saving (setTeams, as A.saveTeams) */
A.wpAddToTeam = function(d){ if (!isAdmin()) { toast("Ask an admin to change teams."); return; }
  var el = document.getElementById("wpAddSel"), p = el ? el.value : "", t = d.id; if (!p) { toast("Pick a person first."); return; }
  if (!POOL[t]) return; if (PEOPLE.indexOf(p) < 0) PEOPLE.push(p); setTeams(p, teamsOf(p).concat([t]));
  toast(p + " added to " + t + "."); render.same = true; render(); };
A.wpRmFromTeam = function(d){ if (!isAdmin()) { toast("Ask an admin to change teams."); return; }
  var p = d.p, t = d.id; if (!p || !POOL[t]) return; if (PEOPLE.indexOf(p) < 0) PEOPLE.push(p);
  setTeams(p, teamsOf(p).filter(function(x){ return x !== t; }));
  toast(p + " taken off " + t + "."); render.same = true; render(); };
function wpTeamTools(){ return WIDE.btn("Add a team", { a: "sheet", s: "addTeam" }, { primary: true }); }
function wpDrawTeams(){ var ts = wpTeams();
  return WIDE.page({ title: "Teams & Roles", sub: ts.length + " teams", tools: wpTeamTools(), bar: wpNav("svcRoles") + '<span class="wsp"></span><span class="small">Service times are under More, Service times.</span>',
    body: wpTeamTable() + '<p class="small" style="margin:10px 4px 0">Open a team to change its leader, people and positions. Adding a position puts an open spot on every upcoming service of that kind.</p>' }); }
function wpDrawTeam(t, psel){
  var body = psel != null ? WIDE.panes([{ html: wpTeamDet(t, psel), key: "team:" + t, master: true }, { html: wpPersonPane(psel), w: "min(460px,40vw)", key: "person:" + psel }])
    : WIDE.panes([{ html: wpTeamList(t), w: "300px", key: "wpTeamList", master: true }, { html: wpTeamDet(t, null), key: "team:" + t }]);
  return WIDE.page({ title: "Teams", sub: t, tools: wpTeamTools(), bar: wpNav("svcRoles"), fill: true, body: body }); }

/* ---------------- registering ---------------- */
/* opened from More, or from the Dashboard's links (Team, Availability, Away soon): the laptop screen either way */
var MORE = { tabs: ["more", "dash"], keys: wpKeys };
function wpBelow(){ var st = S.stack || []; return st.length > 1 ? st[st.length - 2].s : ""; }
WIDE.register("contacts", function(){ return wpDrawPeople(null); }, MORE);
WIDE.register("blockouts", function(){ return wpDrawAvail(null); }, MORE);
WIDE.register("svcRoles", function(){ return isAdmin() ? wpDrawTeams() : null; }, MORE);
WIDE.register("teamRoles", function(o){ return isAdmin() && o && POOL[o.id] ? wpDrawTeam(o.id, null) : null; }, MORE);
WIDE.register("person", function(o){ var p = o && o.id, b = wpBelow(); if (!p) return null;
  if (b === "blockouts") return wpDrawAvail(p);
  if (b === "teamRoles") { var tr = S.stack[S.stack.length - 2]; return isAdmin() && POOL[tr.id] ? wpDrawTeam(tr.id, p) : null; }
  return wpDrawPeople(p); }, { tabs: ["more", "dash"], keys: wpKeys, when: function(){ var b = wpBelow(); return !b || !!WP_BELOW[b]; } });

/* Esc closes the person on the right */
function wpKeys(ev){ if (ev.key === "Escape" && WIDE.sel("person") != null) { A.wpClose(); return true; } return false; }

/* after a row opens something, the keyboard stays on that row (the redraw replaced it), so ↑ ↓ carry on from there */
var baseRenderWpeople = render;
render = function(){ var ae = document.activeElement, k = null;
  if (ae && ae.hasAttribute && ae.hasAttribute("data-wnav") && app.contains(ae) && ae.closest(".wp-cq,.wp-tlist,.wp-pool")) k = { a: ae.dataset.a, s: ae.dataset.s, id: ae.dataset.id };
  baseRenderWpeople();
  if (!k || !WIDE.cur || S.sheet) return; var n = document.activeElement; if (n && n !== document.body && app.contains(n)) return;
  var el = [].filter.call(app.querySelectorAll("[data-wnav]"), function(x){ return x.dataset.a === k.a && x.dataset.s === k.s && x.dataset.id === k.id; })[0];
  if (el) el.focus({ preventScroll: true }); };
}, "wide-people.js");
