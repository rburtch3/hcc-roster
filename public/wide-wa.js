/* Roster: the laptop WhatsApp reminders (Dec 3).
   Owns the screen keys pushed from More: "waAdmin" (the list), "waRule" (one reminder's editor: { s: "waRule", id }
   with id "new" for a new one), "waNext" (one coming send: id is its moment, "2026-12-05T19:30") and "waPast" (one
   past send: id is the run's id). All four are for admins only (ADMIN_ONLY). Shared helpers come from /wide.js.
   Phones and narrow windows keep the phone screens: only the wide ones are registered here.

   Owner (Dec 3): "update all settings and screens to have a laptop view in the app". On a laptop the four screens are
   one page: a column on the left (the on/off switch, the reminders, Coming up, Past sends and Tests) and the picked one
   on the right. The editor on the right is the phone's own editor, so its taps, Save and Delete do exactly what they do
   on a phone (POST /api/wa/rule). A coming send shows who gets it, with the message as a WhatsApp bubble. A past send
   is a table of its messages; a row opens the message, the same sheet as on a phone. Numbers in lists are masked.
   A pick on the left takes the place of the one open on the right, so the address, ‹ and Back have one step per pick.
   Each pick starts fresh, as the phone does when it goes back to the list first. Esc closes the right side. */
RosterIn(function(){
"use strict";

var WW_SUB = { waRule: 1, waNext: 1, waPast: 1 }; /* the screens that open on the right */
var wwPicked = {};                                 /* coming send moment -> the person whose message shows */

(function(){ var st = document.createElement("style"); st.textContent =
  /* the left column */
  'body.wideOn .ww-l .lbl{margin:20px 2px 8px}body.wideOn .ww-l>.lbl:first-child{margin-top:0}'
  + 'body.wideOn .ww-l .grp{border:1px solid var(--line);border-radius:12px}'
  + 'body.wideOn .ww-l .row{min-height:0;padding:10px 12px 10px 14px}'
  + 'body.wideOn .ww-l .row .t{font:600 14px/20px var(--font)}body.wideOn .ww-l .row .s{font:400 13px/18px var(--font)}'
  + 'body.wideOn .ww-l .row.tap:hover{background:#FAFAFC}body.wideOn .ww-l .row.won,body.wideOn .ww-l .row.won:hover{background:var(--accent-soft)}'
  + '.ww-l .row.won::before,.ww-l .row.won+.row::before{display:none}'
  + '.ww-l .small{font:400 13px/18px var(--font)}'
  /* the right side: a title row for what is open, then its content */
  + '.ww-ph{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 14px}'
  + '.ww-ph h4{margin:0;font:600 18px/24px var(--font)}.ww-ph .wsp{flex:1}'
  + '.ww-ph .ww-ps{color:var(--muted);font:400 14px/20px var(--font)}'
  + '.ww-r{max-width:1100px;margin:0 auto}'
  + 'body.wideOn .ww-r .lbl{margin:20px 2px 8px}body.wideOn .ww-r .lbl:first-child{margin-top:0}'
  + 'body.wideOn .ww-r .grp{border:1px solid var(--line);border-radius:12px}'
  /* text boxes and pickers: white on the grey pane, as on the phone's white page */
  + 'body.wideOn .ww-r .field{background:#fff;box-shadow:inset 0 0 0 1px var(--line)}'
  + 'body.wideOn .ww-r .btns{grid-template-columns:repeat(auto-fit,minmax(180px,max-content))}'
  /* the editor: what it is for on the left, its next send on the right, when the pane is wide enough */
  + '.ww-ed{display:grid;gap:8px 28px;grid-template-columns:minmax(0,1fr);align-items:start}'
  + '@container (min-width:900px){.ww-ed{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}'
  + '.ww-ed>div{min-width:0}.ww-ed .btns+p.small{text-align:left!important}' /* "Not saved yet." lines up with Save */
  + '.ww-ed .grp div:has(>.wa-bubble){background:#EFEAE2;padding:12px 14px!important;border-top:1px solid var(--line)}'
  /* a coming send: the people on the left, the picked one's message on the right */
  + '.ww-nx{margin-top:16px;display:grid;gap:0 20px;grid-template-columns:minmax(0,1fr);grid-template-areas:"list" "chat" "skip";align-items:start}'
  + '.ww-nx-l{grid-area:list}.ww-nx-c{grid-area:chat}.ww-nx-s{grid-area:skip}'
  + 'body.wideOn .ww-r .ww-nx-s .lbl:first-child,body.wideOn .ww-r .ww-nx-c .lbl:first-child{margin-top:20px}'
  /* on a wide pane the message stays beside the lists; on a narrow one it comes right after who gets it */
  + '@container (min-width:860px){.ww-nx{grid-template-columns:minmax(0,1fr) minmax(320px,440px);grid-template-rows:auto 1fr;grid-template-areas:"list chat" "skip chat"}body.wideOn .ww-r .ww-nx-c .lbl:first-child{margin-top:0}}'
  + '.ww-nx>div{min-width:0}'
  + '.ww-top p{margin:0 4px 4px}'
  /* WhatsApp's look: a beige ground, a white bubble with a small tail, the time in the corner */
  + '.ww-chat{border:1px solid var(--line);border-radius:12px;overflow:hidden;background:#EFEAE2}'
  + '.ww-chat-hd{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#F0F2F5;border-bottom:1px solid var(--line)}'
  + '.ww-chat-hd .m{min-width:0}.ww-chat-hd b{display:block;font:600 15px/20px var(--font)}.ww-chat-hd span{display:block;color:var(--muted);font:400 13px/18px var(--font)}'
  + '.ww-chat-bd{padding:16px 14px 18px}'
  + '.ww-chat .wa-bubble,.ww-ed .wa-bubble{position:relative;max-width:440px;background:#fff;border-radius:0 8px 8px 8px;box-shadow:0 1px .5px rgba(11,20,26,.13);padding:7px 10px 8px}'
  + '.ww-chat .wa-bubble::before,.ww-ed .wa-bubble::before{content:"";position:absolute;left:-7px;top:0;border-top:8px solid #fff;border-left:8px solid transparent}'
  + '.ww-chat .ww-tm{display:block;margin-top:2px;text-align:right;color:#667781;font:400 11px/15px var(--font)}'
  + '.ww-vals{margin:12px 0 0}.ww-vals .wa-vals{margin:4px 0 0}'
  + '.ww-chat-ft{display:flex;gap:8px;flex-wrap:wrap;padding:0 14px 14px}'
  /* a past send */
  + '.ww-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 14px}'
  + '.ww-why{display:block;margin-top:4px;color:var(--late);font:400 12px/16px var(--font)}'
  + '.ww-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 14px}'
  + '.ww-num{font-variant-numeric:tabular-nums}'
  /* the overview when nothing is picked */
  + '.ww-ov{max-width:760px;margin:0 auto}'
  + '.ww-test{display:grid;grid-template-columns:minmax(0,320px) auto;gap:8px;justify-content:start}';
  document.body.appendChild(st); })();
WIDE.sheetW.waMsg = 560;

/* ---------------- what is open ---------------- */
function wwTop(){ var st = S.stack || []; return st[st.length - 1] || null; }
/* the screen open on the right ({ s, id }), or null when only the list is open */
function wwOpen(){ var t = wwTop(); return t && WW_SUB[t.s] ? t : null; }
/* the phone drops drafts and previews when it goes back to the list; a pick here does the same */
function wwFresh(){ WAR = {}; WAN = {}; WAP = {}; WAM = {}; WAPF = {}; }
function wwIs(s, id){ var o = wwOpen(); return !!o && o.s === s && String(o.id) === String(id); }
/* a row on the left: the phone's row, opened on the right instead of pushed on top */
function wwRow(h, s, id){ var on1 = wwIs(s, id);
  return h.replace('class="row tap" data-a="push"', 'class="row tap' + (on1 ? ' won' : '') + '" tabindex="0" data-wnav' + (on1 ? ' aria-current="true"' : '') + ' data-a="wwSel"'); }
function wwRight(title, sub, tools, body){
  return '<div class="ww-r"><div class="ww-ph"><h4>' + esc(title) + '</h4>' + (sub ? '<span class="ww-ps">' + esc(sub) + '</span>' : '') + '<span class="wsp"></span>' + (tools || '')
    + WIDE.btn("Close", { a: "wwClose" }, { title: "Close (Esc)" }) + '</div>' + body + '</div>'; }
function wwReady(){ return !(WAD.missing || []).length && !!WAD.via; }

/* ---------------- the left column ---------------- */
function wwLeft(){
  var on = WAD.cfg.on, ready = wwReady(), rules = waRules(), up = WAD.upcoming || [], clock = waClock(), runs = WAD.runs || [], tests = WAD.testRuns || [];
  var h = '<div class="grp"><label class="row tap"><div class="m"><div class="t">Send reminders</div><div class="s">' + (on ? 'On' + (ready && clock.ok ? ' · ' + esc(clock.t) : '') : 'Off. Nothing goes out.') + '</div></div><input type="checkbox" class="tog" data-a="waOn"' + (on ? ' checked' : '') + '></label></div>'
    + (on && ready && !clock.ok ? '<p class="small wa-warn" style="margin:6px 4px 0">' + esc(clock.t) + '</p>' : '')
    + '<p class="small" style="margin:6px 4px 0">Each person can turn theirs off in Notifications.</p>';
  h += '<div class="lbl">Reminders</div>' + (rules.length ? '<div class="grp">' + rules.map(function(r){ return wwRow(waRuleRow(r), "waRule", r.id); }).join("") + '</div>'
      : '<div class="grp"><div class="row"><div class="m"><div class="s">No reminders yet. Add one to start.</div></div></div></div>')
    + (rules.length >= 10 ? '<p class="small" style="margin:8px 4px 0">You can have up to 10 reminders. Delete one to add another.</p>' : '')
  h += waGapBlock(); /* gap alerts (HYD-179): the phone's block, from index.html */
  h += '<div class="lbl">Coming up</div>'
    + (!ready ? '<p class="small" style="margin:0 4px 8px">Not set up yet, so nothing goes out.</p>' : !on ? '<p class="small wa-warn" style="margin:0 4px 8px">Reminders are off. Nothing goes out.</p>' : '')
    + (up.length ? '<div class="grp' + (on && ready ? '' : ' wa-old') + '">' + up.map(function(u){ var s = [(u.svcLabels || []).join(", "), waCount(u), u.notGetting ? u.notGetting + ' not getting one' : ''].filter(Boolean).join(" · ");
        return wwRow('<div class="row tap" data-a="push" data-s="waNext" data-id="' + esc(u.moment) + '"><div class="m"><div class="t">' + esc(waMoment(u.moment)) + '</div><div class="s">' + esc(s) + '</div>' + (u.ruleNames && u.ruleNames.length ? '<div class="s">' + esc(u.ruleNames.join(", ")) + '</div>' : '') + '</div><span class="chev">›</span></div>', "waNext", u.moment); }).join("") + '</div>'
      : '<div class="grp"><div class="row"><div class="m"><div class="s">Nothing coming up in the next 2 weeks.</div></div></div></div>');
  h += '<div class="lbl">Past sends</div>' + (runs.length ? '<div class="grp">' + runs.map(function(r){ return wwRow(waRunRow(r), "waPast", r.id); }).join("") + '</div>'
      : '<div class="grp"><div class="row"><div class="m"><div class="s">Nothing sent yet.</div></div></div></div>');
  if (tests.length) h += '<div class="lbl">Tests</div><div class="grp">' + tests.map(function(r){ return wwRow(waRunRow(r), "waPast", r.id); }).join("") + '</div>';
  return '<div class="ww-l">' + h + '</div>'; }

/* ---------------- the right side ---------------- */
/* nothing picked: how messages go out, set-up notes, the week's count and a test */
function wwOverview(){
  var unc = WAD.uncovered || [], br = WAD.bridge, ago = br ? Math.round((Date.now() - br.at) / 60000) : null, live = br && ago <= 3;
  var how = WAD.via === "bridge" ? '<div class="row"><div class="m"><div class="t">Baileys bridge (testing)</div><div class="s">' + (!br ? 'Not seen yet. Start it on the computer: node bridge.js in wa-bridge.' : live ? (br.connected ? 'Running, WhatsApp connected' + (br.me ? ' as ' + esc(String(br.me).split(":")[0].split("@")[0]) : '') : 'Running, but WhatsApp is not connected') + (br.note ? ' · ' + esc(br.note) : '') : 'Not running. Last seen ' + esc(waWhen(br.at)) + '. Reminders wait until it is back, and are dropped once their service has passed.') + '</div></div>' + (live && br.connected ? '<span class="chip c-ok">On</span>' : '<span class="chip c-late">Off</span>') + '</div>'
    : WAD.via === "cloud" ? '<div class="row"><div class="m"><div class="t">WhatsApp Cloud API</div><div class="s">Template ' + esc(WAD.template) + '. Meta charges about ₹0.12 a reminder.</div></div></div>' : '';
  var pickVia = WAD.can && WAD.can.cloud && WAD.can.bridge ? '<div class="pick" style="margin-top:8px">' + [["cloud", "Cloud API"], ["bridge", "Baileys bridge"]].map(function(v){ return '<button data-a="waVia" data-v="' + v[0] + '" aria-pressed="' + (WAD.via === v[0]) + '">' + v[1] + '</button>'; }).join("") + '</div>' : '';
  var h = ((WAD.missing || []).length ? '<div class="card" style="margin-bottom:12px"><div class="t">Not set up yet</div><p class="small" style="margin:4px 0 0">Add in Cloudflare: ' + esc(WAD.missing.join(", ")) + '. See docs/whatsapp-setup.md.</p></div>' : '')
    + (how ? '<div class="lbl">Sending through</div><div class="grp">' + how + '</div>' + pickVia : '')
    + (WAD.via === "cloud" && !WAD.hook ? '<p class="small" style="margin:6px 4px 0">Delivery receipts (delivered, read) are off until the webhook settings (WA_APP_SECRET, WA_VERIFY_TOKEN) are added.</p>' : '')
    + (WAD.week && WAD.week.messages ? '<p class="small" style="margin:10px 4px 0">About ' + WAD.week.messages + ' message' + (WAD.week.messages === 1 ? '' : 's') + ' in the next week' + (+WAD.week.rupees ? ', about ₹' + (WAD.week.rupees < 1 ? '1' : Math.round(WAD.week.rupees)) : '') + '.</p>' : '')
    + (unc.length ? '<p class="small wa-warn" style="margin:8px 4px 0">No reminder covers ' + esc(waUncovered(unc)) + '. Add ' + (unc.length === 1 ? 'it' : 'them') + ' to a reminder, or pick All services.</p>' : '');
  if (WAD.run && WAD.run.pending && WAD.run.pending.length) h += '<div class="card mt"><div class="t">Sending now</div><p class="small" style="margin:4px 0 0">' + (WAD.run.sent || 0) + ' sent, ' + WAD.run.pending.length + ' to go. ' + (WAD.run.via === "bridge" ? 'The bridge sends one every 20 to 45 seconds.' : 'The rest go out a minute apart.') + '</p></div>';
  h += '<div class="lbl">Send a test</div><div class="ww-test"><input class="field" id="waTestTo" type="tel" inputmode="tel" placeholder="Your WhatsApp number" autocomplete="tel"><button class="btn sm soft" data-a="waTest">Send</button></div>'
    + '<p class="small" style="margin:6px 4px 0">Sends the next reminder\'s message to this number, with "Test" as the name. A sample when nothing is coming up.</p>';
  if (WAD.tests) h += '<p class="small" style="margin:8px 4px 0">' + WAD.tests + ' test message' + (WAD.tests > 1 ? 's' : '') + ' waiting for the bridge.</p>';
  h += '<p class="small" style="margin:24px 4px 0">Pick a reminder, a coming send or a past send on the left.</p>';
  return '<div class="ww-r ww-ov">' + h + '</div>'; }

/* a reminder: the phone's editor, its next send beside it on a wide pane */
function wwRule(o){ var ph = WIDE.phone("waRule", o) || {}, b = ph.body || "", isNew = o.id === "new";
  var r = isNew ? null : waRules().filter(function(x){ return x.id === o.id; })[0];
  var title = isNew ? "New reminder" : "Edit reminder", sub = r ? r.name || (waInfo(r.id) || {}).svcLabel || "" : "";
  var cut = b.indexOf('<div class="lbl">Next send</div>');
  var body = cut > 0 ? '<div class="ww-ed"><div>' + b.slice(0, cut) + '</div><div>' + b.slice(cut).replace('<div class="lbl">Next send</div>', '<div class="lbl" style="margin-top:0">Next send</div>') + '</div></div>' : b;
  return wwRight(title, sub, '', body); }

/* a coming send: who gets it (with their message as WhatsApp shows it) and who doesn't, and why */
function wwNext(o){ var k = o.id, ph = WIDE.phone("waNext", o) || {}, p = WAN[k];
  if (!p || p.busy || p.error || !p.next || !WAD.cfg) return wwRight(waMoment(k), "", '', ph.body || "");
  var u = (WAD.upcoming || []).filter(function(x){ return x.moment === k; })[0] || {}, items = p.items || [], sk = p.skipped || [];
  var labs = ((WAD && WAD.rules) || []).filter(function(r){ return r.next && r.next.moment === k; }).map(function(r){ return r.label; });
  var what = [(u.ruleNames || p.mergedWith || []).join(", "), labs.filter(function(l, i){ return labs.indexOf(l) === i; }).join(", ")].filter(Boolean).join(" · ");
  var ready = wwReady();
  var top = '<div class="ww-top">' + (what ? '<p class="small" style="color:var(--ink)">' + esc(what) + '</p>' : '')
    + (u.svcLabels && u.svcLabels.length ? '<p class="small">' + esc(u.svcLabels.join(", ")) + '</p>' : '')
    + (!WAD.cfg.on ? '<p class="small wa-warn">Reminders are off. This goes out only if you send it now.</p>' : '')
    + (p.warnings || []).map(function(w){ return '<p class="small wa-warn">' + esc(w) + '</p>'; }).join("")
    + (!ready ? '<p class="small">Not set up yet, so this can\'t be sent.</p>' : '') + '</div>';
  var tools = ready && items.length ? '<button class="gpall" data-a="sheet" data-s="waRunNow" data-id="' + esc(k) + '">Send these now</button>' : '';
  var pick = wwPicked[k], it = items.filter(function(i){ return i.key === pick; })[0] || items[0] || null;
  var list = '<div class="lbl">Getting one (' + items.length + ')</div>' + WIDE.table({ id: "ww-next", sort: "name", rows: items,
    cols: [{ k: "name", label: "Name", sort: function(i){ return i.name; }, html: function(i){ return '<b>' + esc(i.name) + '</b>'; }, cls: "wnw" },
      { k: "serves", label: "Serves", sort: function(i){ return (i.serves || []).join(" · "); }, html: function(i){ return esc((i.serves || []).join(" · ")); }, cls: "wmu" }],
    row: function(i){ return { a: "wwPick", id: k, v: i.key, on: !!it && i.key === it.key, title: "See the message to " + i.name }; }, empty: "Nobody to send to yet." });
  var chat = it ? '<div class="lbl">Message</div><div class="ww-chat"><div class="ww-chat-hd">' + ava(it.name, 32) + '<div class="m"><b>' + esc(it.name) + '</b><span>Not sent yet' + (it.tpl ? ' · ' + esc(it.tpl) : '') + '</span></div></div>'
      + '<div class="ww-chat-bd">' + waBubble(it.text).replace(/<\/div>$/, '<span class="ww-tm">' + esc(fmtMins(+k.slice(11, 13) * 60 + +k.slice(14, 16))) + '</span></div>')
      + ((it.params || []).length ? '<div class="ww-vals"><div class="small">Values to send</div><div class="wa-vals">' + esc(waVals(it.params)) + '</div></div>' : '') + '</div>'
      + '<div class="ww-chat-ft"><button class="gbtn" data-a="waCopy" data-id="' + esc("next:" + it.key) + '">Copy text</button></div></div>' : '';
  var skip = sk.length ? '<div class="lbl">Not getting one (' + sk.length + ')</div>' + wwSkipTable(sk, "ww-nskip") : '';
  return wwRight(waMoment(k), waPeople(items.length), tools, top + '<div class="ww-nx"><div class="ww-nx-l">' + list + '</div><div class="ww-nx-c">' + chat + '</div><div class="ww-nx-s">' + skip + '</div></div>'); }

/* people who get nothing: their page opens, if they are still on the roster (as the phone's rows) */
function wwSkipTable(sk, id){ var all = everyone();
  return WIDE.table({ id: id, sort: "name", rows: sk,
    cols: [{ k: "name", label: "Name", sort: function(s){ return s.name; }, html: function(s){ return esc(s.name); } },
      { k: "why", label: "Why", sort: function(s){ return waWhy(s.why); }, html: function(s){ return esc(waWhy(s.why)); }, cls: "wmu" }],
    row: function(s){ return all.indexOf(s.name) >= 0 ? { a: "push", s: "person", id: s.name, title: "Open " + s.name } : {}; } }); }

/* a past send: its summary, then a table of its messages; a row opens the message (the phone's sheet) */
var WW_ST = { failed: 0, unknown: 1, pending: 2, waiting: 3, sent: 4, delivered: 5, read: 6 };
function wwPast(o){ var id = o.id; waLoadPast(id); var p = WAP[id];
  if (!p || p.busy || p.error) return wwRight("Past send", "", '', (WIDE.phone("waPast", o) || {}).body || "");
  var r = p.run, msgs = p.messages || [], sk = p.skipped || [], f = WAPF[id] || "all";
  var isBad = function(m){ return m.status === "failed" || m.status === "unknown" || m.status === "pending"; };
  var nOk = r.sent || 0, nFail = r.failed || 0, nUnk = r.unknown || 0, nRead = msgs.filter(function(m){ return m.status === "read"; }).length,
    nWait = msgs.filter(function(m){ return m.status === "waiting"; }).length, gone = !msgs.length && (nOk + nFail + nUnk) > 0;
  var line = [waRunName(r), r.kind === "test" ? "" : WA_BY[r.by] || "", r.via === "bridge" ? "Baileys bridge" : r.via === "cloud" ? "Cloud API" : ""].filter(Boolean).join(" · ");
  var h = '<div class="ww-top"><p class="small" style="color:var(--ink)">' + esc(line) + '</p>'
    + (waRunFor(r) ? '<p class="small">' + esc(waRunFor(r)) + '</p>' : '')
    + (p.legacy && !gone ? '<p class="small">Message text wasn\'t saved before this update. Status only.</p>' : '') + '</div>'
    + '<div class="ww-chips"><span class="chip c-acc">' + nOk + ' sent</span>' + (nRead ? '<span class="chip c-ok">' + nRead + ' read</span>' : '')
    + (nFail ? '<span class="chip c-late">' + nFail + ' failed</span>' : '') + (nUnk ? '<span class="chip c-warn">' + nUnk + ' not sure</span>' : '')
    + (nWait ? '<span class="chip c-mut">' + nWait + ' waiting</span>' : '') + (sk.length ? '<span class="chip c-mut">' + sk.length + ' not sent</span>' : '') + '</div>';
  var picks = [["all", "All"]]; if (msgs.some(isBad)) picks.push(["bad", "Failed"]); if (sk.length) picks.push(["not", "Not sent"]);
  if (picks.length > 1) h += '<div class="ww-bar">' + WIDE.seg(picks, f, { a: "waPastF", id: id }) + '</div>';
  var tools = p.canRetry ? '<button class="gpall" data-a="sheet" data-s="waRetry" data-id="' + esc(id) + '">Send again to ' + p.canRetry + ' failed</button>' : '';
  var shown = f === "not" ? [] : f === "bad" ? msgs.filter(isBad) : msgs;
  if (f !== "not") h += '<div class="lbl">' + (f === "bad" ? 'Failed or not sure' : 'Sent') + ' (' + shown.length + ')</div>' + WIDE.table({ id: "ww-past", sort: "name", rows: shown,
    cols: [{ k: "name", label: "Name", sort: function(m){ return m.name; }, html: function(m){ return '<b>' + esc(m.name) + '</b>'; }, cls: "wnw" },
      { k: "serves", label: "Serves", sort: function(m){ return (m.serves || []).join(", "); }, html: function(m){ return esc((m.serves || []).join(", ")); }, cls: "wmu" },
      { k: "status", label: "Status", sort: function(m){ return WW_ST[m.status] == null ? 9 : WW_ST[m.status]; }, html: function(m){
        var why = m.status === "failed" ? (m.error || "Failed") + (m.code ? " (" + m.code + ")" : "") : m.status === "unknown" || m.status === "pending" ? (waErr(m.code, m.error) || "Roster stopped while sending") : m.status === "waiting" ? "Waiting for the bridge" : "";
        return waChip(m.status) + (why ? '<span class="ww-why">' + esc(why) + '</span>' : ''); } },
      { k: "sent", label: "Sent", sort: function(m){ return m.t && m.t.sent ? m.t.sent : ""; }, html: function(m){ return m.t && m.t.sent ? esc(waSentAt(m.t.sent, r)) : ''; }, cls: "wnw" },
      { k: "to", label: "Number", html: function(m){ return '<span class="ww-num">' + esc(waMask(m.to)) + '</span>'; }, cls: "wnw wmu" }],
    row: function(m){ return { a: "sheet", s: "waMsg", id: m.key, title: "Open the message to " + m.name }; },
    empty: f === "bad" ? 'None failed.' : gone ? 'Details are kept for 60 days (3 weeks for sends before this update).' : 'Nobody was sent this.' });
  if (f !== "bad" && sk.length) h += '<div class="lbl">Not sent (' + sk.length + ')</div>' + wwSkipTable(sk, "ww-pskip");
  return wwRight((r.kind === "test" ? "Test · " : "") + waRunWhen(r), "", tools, h); }

/* ---------------- the screen ---------------- */
function wwDraw(o, phone){
  loadWa();
  var open = wwOpen();
  if (!open) wwFresh(); /* the list alone: as the phone's list, drafts and previews are dropped */
  if (!WAD || WAD.error || !WAD.cfg) {
    var pb = open ? WIDE.phone(open.s, open) : WIDE.phone("waAdmin", { s: "waAdmin" });
    return WIDE.page({ title: "WhatsApp reminders", body: (pb && pb.body) || "" }); }
  var right = !open ? wwOverview() : open.s === "waRule" ? wwRule(open) : open.s === "waNext" ? wwNext(open) : wwPast(open);
  var on = WAD.cfg.on, clock = waClock(), full = waRules().length >= 10;
  var sub = on ? "On" + (wwReady() && clock.ok ? " · " + clock.t : "") : "Off. Nothing goes out.";
  var tools = WIDE.btn("+ Add a reminder", { a: "wwSel", s: "waRule", id: "new" }, { primary: true, disabled: full, title: full ? "You can have up to 10 reminders" : "" });
  return WIDE.page({ title: "WhatsApp reminders", sub: sub, tools: tools, fill: true,
    body: WIDE.panes([{ html: wwLeft(), w: "clamp(340px, 30vw, 440px)", key: "ww-list", master: true },
      { html: right, key: "ww:" + (open ? open.s + ":" + open.id : ""), cq: true }]) }); }

var wwOpts = { tabs: ["more"], keys: wwKeys, when: function(){ return isAdmin(); } };
WIDE.register("waAdmin", wwDraw, wwOpts);
WIDE.register("waRule", wwDraw, wwOpts);
WIDE.register("waNext", wwDraw, wwOpts);
WIDE.register("waPast", wwDraw, wwOpts);
/* Esc closes what is open on the right: up a level, as ‹ on a phone */
function wwKeys(ev){ if (ev.key !== "Escape" || !wwOpen()) return false; A.wwClose(); return true; }

/* ---------------- actions ---------------- */
/* open a reminder, a coming send or a past send on the right, in place of the one open there */
A.wwSel = function(d){ if (!WW_SUB[d.s]) return; var st = S.stack, e = { s: d.s, id: d.id };
  if (wwIs(e.s, e.id)) return;
  var i = -1; for (var j = st.length - 1; j >= 0; j--) if (st[j].s === "waAdmin") { i = j; break; }
  wwFresh();
  if (i >= 0) st.length = i + 1; else if (wwOpen()) st.pop();
  st.push(e); S.sheet = null; render(); };
A.wwClose = function(){ if (!wwOpen()) return; S.stack.pop(); S.sheet = null; render(); };
/* whose message shows beside a coming send's list */
A.wwPick = function(d){ wwPicked[d.id] = d.v; render.same = true; render(); };
}, "wide-wa.js");
