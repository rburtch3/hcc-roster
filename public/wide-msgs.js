/* Roster: the laptop Messaging, Notifications and Shout-outs (Dec 3).
   Owns the screen keys "admin:msgs" (the Messaging tab), "chat" (one chat, pushed: { s: "chat", id: chat id }),
   "shouts7" (Team shout-outs, pushed) and "notifs" (the bell's Notifications, pushed).
   Shared helpers come from /wide.js; the guide for the laptop screens explains them. Phones, narrow windows and the
   volunteer view keep the phone screens: only the wide ones are registered.

   Owner (Dec 3): "update all settings and screens to have a laptop view in the app". On a laptop, Messaging is an inbox:
   on the left every chat this person has on the phone (Announcements, Team shout-outs, team chats, the team Thanks
   chats where that is on, direct and group messages), with a search box; on the right the open chat with its composer,
   or the announcements, or the shout-outs. Every button is the phone's own action: openCh, dmWith, the "send" form,
   the compose / announce / shoutPick sheets, postAnn. In the composer Enter sends and Shift+Enter makes a new line.
   Notifications is a sortable list, with the phone's notification settings beside it. */
RosterIn(function(){
"use strict";

var wmDraft = {};       /* chat id -> what is typed in its composer and not sent yet (a redraw keeps it) */
var wmMsgKey = null;    /* the messages box as last drawn ("chat id:count"): a new chat or message scrolls to the end */
var wmChatOpen = null;  /* the chat open on the right as last drawn */
var WM_KEYS = { "admin:msgs": 1, chat: 1, shouts7: 1 };

(function(){ var st = document.createElement("style"); st.textContent =
  /* the list on the left */
  '.wm-q{margin:0 0 10px}.wm-q .wsearch{width:100%}'
  + 'body.wideOn .wm-list .lbl{margin:16px 6px 6px;font:600 12px/16px var(--font);letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}'
  + 'body.wideOn .wm-list .lbl:first-child{margin-top:4px}'
  + 'body.wideOn .wm-list .row{align-items:center;gap:12px;min-height:0;padding:8px 10px;border-radius:10px;cursor:pointer}'
  + 'body.wideOn .wm-list .row:hover{background:#FAFAFC}body.wideOn .wm-list .row.won{background:var(--accent-soft)}'
  + '.wm-list .row+.row::before{display:none}'
  + '.wm-list .row .m{min-width:0}.wm-list .row .t{font:600 15px/20px var(--font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.wm-list .row .s{font:400 13px/18px var(--font);color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.wm-list .wm-when{flex:none;align-self:flex-start;margin-top:2px;color:var(--muted);font:400 12px/16px var(--font);white-space:nowrap}'
  + '.wm-ic .cic,.wm-ic .av{width:36px;height:36px}.wm-ic .cic{font-size:16px}.wm-ic .cic svg{width:20px;height:20px}'
  + '.wm-ic{flex:none;display:flex}'
  + '.wm-ann{flex:none;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:#7A5AF8;color:#fff;font:600 16px/1 var(--font)}'
  /* the open chat: a title row, the messages (they scroll), the composer */
  + 'body.wideOn .wpane.wm-chatp{padding:0;overflow:hidden;display:flex;flex-direction:column;background:#fff}'
  + '.wm-chd{flex:none;display:flex;align-items:center;gap:12px;padding:12px 24px;border-bottom:1px solid var(--line)}'
  + '.wm-chd .t{font:600 17px/22px var(--font)}.wm-chd .s{font:400 13px/18px var(--font);color:var(--muted)}'
  + '.wm-msgs{flex:1;min-height:0;overflow:auto;padding:12px 24px 16px}'
  + '.wm-msgs>.wm-in{max-width:860px;margin:0 auto}'
  + 'body.wideOn .wm-msgs .bubble{width:fit-content;max-width:min(78%,620px);white-space:pre-wrap;overflow-wrap:anywhere}'
  + 'body.wideOn .wm-msgs .btns{max-width:360px;margin-left:auto;margin-right:auto}'
  + '.wm-compose{flex:none;padding:10px 24px 12px;border-top:1px solid var(--line);background:#fff}'
  + '.wm-cin{max-width:860px;margin:0 auto;display:flex;gap:8px;align-items:flex-end}'
  + '.wm-compose textarea{flex:1;box-sizing:border-box;resize:none;min-height:40px;max-height:168px;border:1px solid transparent;border-radius:20px;background:#F1F1F4;padding:9px 14px;font:400 15px/20px var(--font);color:var(--ink)}'
  + '.wm-compose textarea:focus{outline:none;border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px var(--accent-soft)}'
  + '.wm-compose button{flex:none;height:40px;padding:0 18px;border:0;border-radius:20px;background:var(--accent);color:#fff;font:600 15px/1 var(--font);cursor:pointer}'
  + '.wm-hint{max-width:860px;margin:4px auto 0;color:var(--muted);font:400 12px/16px var(--font)}'
  /* announcements and shout-outs on the right */
  + '.wm-col{max-width:760px;margin:0 auto}'
  + '.wm-colhd{display:flex;align-items:center;gap:12px;margin:0 2px 14px}.wm-colhd .t{flex:1;font:600 20px/26px var(--font)}'
  + 'body.wideOn .wm-col .card.ann{margin-bottom:12px}'
  /* the phone's full-width "Send a shout-out" button: button-sized here, on the left under the heading */
  + 'body.wideOn .wm-col .btns{max-width:320px;margin-left:0;margin-right:auto}'
  /* Notifications: the list, and the settings beside it */
  + '.wm-nt{display:grid;gap:20px;align-items:start;grid-template-columns:minmax(0,1fr)}'
  + '@media (min-width:1200px){.wm-nt.wm-two{grid-template-columns:minmax(0,1fr) 380px}}'
  + 'body.wideOn .wm-nt .lbl:first-child{margin-top:4px}'
  + '.wm-nt .wm-nb{font:600 14px/20px var(--font)}.wm-nt .wm-ns{color:var(--muted);font:400 13px/18px var(--font)}';
  document.body.appendChild(st); })();
WIDE.sheetW.announce = 600;

var WM_ANN_IC = '<span class="wm-ann" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M4 10v4h3l6 4V6L7 10z"/><path d="M16.5 9a4 4 0 0 1 0 6"/></svg></span>';
function wmMine(){ return !!WIDE.cur && !!WM_KEYS[WIDE.cur.key]; }
function wmAnnAt(a){ var m = /^a(\d{12,14})$/.exec(String((a && a.id) || "")); return m ? +m[1] : 0; }

/* ---------------- the list on the left ---------------- */
/* every chat the phone lists for this person, grouped. Drawn inside render, so a team leader's chans() holds only
   their own teams (POOL is narrowed), as on the phone. */
function wmItems(){
  var me = meName(), sel = WIDE.sel("chat"), shOn = WIDE.sel("shouts7") != null, st = S.stack || [];
  var groups = { top: [], team: [], thanks: [], dm: [] }, n = 0;
  var an = visibleAnns(), sh = visibleShouts();
  groups.top.push({ name: "Announcements", sub: an[0] ? an[0].title : "No announcements yet.", at: wmAnnAt(an[0]), i: n++,
    icon: WM_ANN_IC, d: { a: "wmAnn" }, on: !st.length && S.msgTab === "ann", hay: an.map(function(a){ return a.title + " " + a.text; }).join(" ") });
  chans().forEach(function(ch){
    if (ch.kind === "shouts") { var top = sh[0];
      groups.top.push({ name: ch.name, sub: top ? top.from + " thanked " + top.to + "." : "No shout-outs yet.", at: (top && top.at) || 0, i: n++, icon: chIcon(ch), d: { a: "wideSel", s: "shouts7" }, on: shOn });
      return; }
    var c = chatOf(ch.id), l = c && c.msgs[c.msgs.length - 1];
    (ch.kind === "thanks" ? groups.thanks : groups.team).push({ name: ch.name, sub: l ? l.who + ": " + l.t : "No messages yet.", at: lastAt(c), i: n++, icon: chIcon(ch), d: { a: "openCh", id: ch.id }, on: sel === ch.id });
  });
  S.chats.forEach(function(c){
    if (c.id.indexOf("ch:") === 0) return;
    if (c.dm && c.dm.indexOf(me) < 0) return;
    var l = c.msgs[c.msgs.length - 1], who = c.dm ? dmOther(c) : c.name;
    groups.dm.push({ name: who, sub: l ? l.who + ": " + l.t : "No messages yet.", at: lastAt(c), i: n++,
      icon: c.dm ? ava(who, 36) : '<span class="cic" style="background:#8A94A6">' + CH_ICON.team + '</span>', d: { a: "wideSel", s: "chat", id: c.id }, on: sel === c.id });
  });
  ["team", "thanks", "dm"].forEach(function(g){ groups[g].sort(function(a, b){ return (b.at - a.at) || (a.i - b.i); }); });
  return groups; }
function wmRow(it){
  return '<div class="row' + (it.on ? ' won' : '') + '" tabindex="0" data-wnav' + WIDE.attrs(it.d) + (it.on ? ' aria-current="true"' : '') + ' title="Open ' + esc(it.name) + '">'
    + '<span class="wm-ic">' + it.icon + '</span><div class="m"><div class="t">' + esc(it.name) + '</div><div class="s">' + esc(it.sub) + '</div></div>'
    + (it.at ? '<span class="wm-when">' + esc(whenOf(it.at, "")) + '</span>' : '') + '</div>'; }
function wmList(){
  var g = wmItems(), h = '', any = false;
  function sec(label, list){ list = list.filter(function(it){ return WIDE.match("wmq", it.name + " " + it.sub + " " + (it.hay || "")); });
    if (!list.length) return; any = true; h += (label ? '<div class="lbl">' + esc(label) + '</div>' : '') + list.map(wmRow).join(""); }
  sec("", g.top); sec("Team chats", g.team); sec("Thanks chats", g.thanks); sec("Direct messages", g.dm);
  return '<div class="wm-q">' + WIDE.search("wmq", "Find a chat") + '</div>' + (any ? '<div class="wm-list" role="list">' + h + '</div>' : WIDE.empty("No chat matches.")); }

/* ---------------- the right side ---------------- */
function wmChatSub(c){
  var id = String(c.id), k = /^ch:([a-z]+):(.*)$/.exec(id);
  if (c.dm) return "Direct message · " + (teamsOf(dmOther(c)).join(", ") || "No team");
  if (k && (k[1] === "team" || k[1] === "thanks") && POOL[k[2]]) return (k[1] === "thanks" ? "Thanks chat" : "Team chat") + " · " + POOL[k[2]].length + " people";
  if (id === "ch:all") return "Channel · everyone";
  if (k) return "Channel · " + ORG;
  return c.auto ? "Made from the schedule" : "Group chat"; }
function wmChat(id){
  var c = chatOf(id), ph = WIDE.phone("chat", { s: "chat", id: id }), n = c ? c.msgs.length : 0;
  if (!c) return { cls: "", html: WIDE.empty("This chat is gone.") };
  var title = c.dm ? dmOther(c) : c.name, ch = chans().filter(function(x){ return x.id === id; })[0];
  var icon = c.dm ? ava(title, 40) : ch ? chIcon(ch) : '<span class="cic" style="background:#8A94A6">' + CH_ICON.team + '</span>';
  var draft = wmDraft[id] || "";
  /* the phone's own line at the top ("Channel · ...", "Direct message", ...) repeats, less exactly, the title row above it:
     drop it here. A Thanks chat's line ("Say thanks to anyone on ...") says something new, so it stays. */
  var pb = ((ph && ph.body) || '').replace(/^<p class="small" style="text-align:center;margin:6px 0 10px">(?:Channel · [^<]*|Direct message|Made from the schedule|Group chat)<\/p>/, '');
  return { cls: "wm-chatp", html: '<div class="wm-chd"><span class="wm-ic">' + icon + '</span><div class="m"><div class="t">' + esc(title) + '</div><div class="s">' + esc(wmChatSub(c)) + '</div></div></div>'
    + '<div class="wm-msgs" data-wkeep="wm-msgs:' + esc(id) + ':' + n + '" data-wm-msgs="' + esc(id + ":" + n) + '"><div class="wm-in">' + pb + '</div></div>'
    /* the phone's own "send" form: the app's submit handler reads its first input (name t) */
    + '<form class="wm-compose" data-a="send" data-id="' + esc(id) + '"><div class="wm-cin"><input type="hidden" name="t" value="">'
    + '<textarea id="wmText" data-wm-text="' + esc(id) + '" rows="1" placeholder="Message ' + esc(title) + '" aria-label="Message" autocomplete="off">' + esc(draft) + '</textarea>'
    + '<button type="submit" aria-label="Send">Send</button></div><div class="wm-hint">Enter sends. Shift+Enter adds a new line.</div></form>' }; }
function wmAnnPane(){
  var sh = visibleShouts(), an = visibleAnns();
  return '<div class="wm-col"><div class="wm-colhd"><div class="t">Announcements</div></div>'
    + sh.map(shoutCard).join("") + an.map(function(a){ return annCard(a); }).join("")
    + (!sh.length && !an.length ? WIDE.empty("No announcements yet.") : '') + '</div>'; }
function wmShoutPane(){
  var ph = WIDE.phone("shouts7", { s: "shouts7" });
  return '<div class="wm-col"><div class="wm-colhd"><div class="t">Team shout-outs</div></div>' + ((ph && ph.body) || '') + '</div>'; }

/* ---------------- the screen ---------------- */
function wmDraw(){
  var sel = WIDE.sel("chat"), sh = WIDE.sel("shouts7") != null, st = S.stack || [], sc = scoped(), det, dkey, cls = "";
  if (sel != null) { var r = wmChat(sel); det = r.html; cls = r.cls; dkey = "wm-chat:" + sel; }
  else if (sh) { det = wmShoutPane(); dkey = "wm-shouts"; }
  else if (!st.length && S.msgTab === "ann") { det = wmAnnPane(); dkey = "wm-ann"; }
  else { det = WIDE.empty("Pick a chat on the left."); dkey = "wm-none"; }
  wmChatOpen = sel;
  var tools = (on("shoutouts") ? WIDE.btn("Send a shout-out", { a: "sheet", s: "shoutPick" }) : '')
    + WIDE.btn("New message", { a: "sheet", s: "compose" }) + WIDE.btn("New announcement", { a: "sheet", s: "announce" }, { primary: true });
  return WIDE.page({ title: "Messaging", sub: sc ? "Your teams: " + sc.join(", ") : "", tools: tools, fill: true,
    body: WIDE.panes([{ html: wmList(), w: "clamp(300px, 28vw, 400px)", key: "wm-list", master: true }, { html: det, key: dkey, cls: cls }]) }); }

/* Esc closes the open chat or the shout-outs: up a level, back to the list */
function wmKeys(ev){ if (ev.key !== "Escape") return false; var st = S.stack || [], top = st[st.length - 1];
  if (!top || (top.s !== "chat" && top.s !== "shouts7")) return false; st.pop(); S.sheet = null; render(); return true; }
function wmOne(){ return (S.stack || []).length === 1; }
WIDE.register("admin:msgs", function(){ return wmDraw(); });
WIDE.register("chat", function(){ return wmDraw(); }, { tabs: ["msgs"], when: wmOne, keys: wmKeys });
WIDE.register("shouts7", function(){ return wmDraw(); }, { tabs: ["msgs"], when: wmOne, keys: wmKeys });

/* ---------------- Notifications ---------------- */
function wmNotifs(o, phone){
  phone(o); /* the phone screen marks them as seen: the same here */
  var all = myNotifs().map(function(n, i){ return { n: n, i: i, when: n.at ? whenOf(n.at, n.when) : (n.when || "") }; });
  var rows = all.filter(function(r){ return WIDE.match("wmnq", r.n.t + " " + r.n.s); });
  var list = WIDE.table({ id: "wm-notifs", sort: "when", dir: -1, cols: [
      { k: "what", label: "Notification", sort: function(r){ return r.n.t; }, html: function(r){ return '<div class="wm-nb">' + esc(r.n.t) + '</div>' + (r.n.s ? '<div class="wm-ns">' + esc(r.n.s) + '</div>' : ''); } },
      { k: "when", label: "When", sort: function(r){ return r.n.at || -r.i; }, html: function(r){ return esc(r.when); }, cls: "wr wnw wmu", w: "130px" } ],
    rows: rows, empty: all.length ? "No notification matches." : "Nothing yet." });
  var set = on("notify") ? WIDE.phone("notifSettings", { s: "notifSettings" }) : null;
  var body = '<div class="wm-nt' + (set ? ' wm-two' : '') + '"><div>' + list + '</div>' + (set ? '<div><div class="lbl">Settings</div>' + (set.body || '') + '</div>' : '') + '</div>';
  return WIDE.page({ title: "Notifications", sub: all.length + (all.length === 1 ? " notification" : " notifications"), bar: WIDE.search("wmnq", "Find a notification"),
    tools: on("notify") ? WIDE.btn("Settings", { a: "push", s: "notifSettings" }) : '', body: body }); }
WIDE.register("notifs", wmNotifs);

/* ---------------- actions ---------------- */
/* Announcements on the right: the phone's Announcements tab (msgTab), with no chat open on top of it */
A.wmAnn = function(){ var st = S.stack || []; while (st.length && (st[st.length - 1].s === "chat" || st[st.length - 1].s === "shouts7")) st.pop(); A.msgTab({ v: "ann" }); };
/* picking another chat while one is open takes its place (one step per pick), as A.wideSel does; the phone is unchanged */
function wmUnpile(){ if (!wmMine()) return; var st = S.stack || [], top = st[st.length - 1]; if (top && (top.s === "chat" || top.s === "shouts7")) st.pop(); }
var baseOpenChWm = A.openCh;
A.openCh = function(d){ if (d && d.id) wmUnpile(); return baseOpenChWm.apply(this, arguments); };
var baseDmWithWm = A.dmWith;
A.dmWith = function(d){ if (d && d.id && d.id !== meName() && meName()) wmUnpile(); return baseDmWithWm.apply(this, arguments); };
/* a new announcement posted while a chat is open: show the announcements, as the phone does after Post */
var basePostAnnWm = A.postAnn;
A.postAnn = function(){ var mine = wmMine(), n0 = S.announcements.length, out = basePostAnnWm.apply(this, arguments);
  if (mine && S.announcements.length > n0 && (S.stack || []).length) { S.stack = []; S.msgTab = "ann"; render(); }
  return out; };

/* ---------------- the composer ---------------- */
function wmGrow(ta){ if (!ta) return; ta.style.height = "auto"; ta.style.height = Math.min(168, ta.scrollHeight + 2) + "px"; }
document.addEventListener("input", function(ev){ var t = ev.target; if (!t || !t.dataset || t.dataset.wmText == null) return; wmDraft[t.dataset.wmText] = t.value; wmGrow(t); });
document.addEventListener("keydown", function(ev){ var t = ev.target; if (!t || !t.dataset || t.dataset.wmText == null) return;
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); var f = t.form; if (f && f.requestSubmit) f.requestSubmit(); return; }
  /* Esc leaves the box for the chat's row in the list, so ↑ ↓ and Esc work again */
  if (ev.key === "Escape" && !S.sheet) { ev.preventDefault(); t.blur(); var row = app.querySelector(".wm-list .row.won"); if (row) row.focus({ preventScroll: true }); } });
/* before the app's submit handler (it is on #app, bubbling): the typed text goes into the form's input */
app.addEventListener("submit", function(ev){ var f = ev.target; if (!f || !f.classList || !f.classList.contains("wm-compose")) return;
  var ta = f.querySelector("textarea"), inp = f.querySelector('input[name="t"]'); if (!ta || !inp) return;
  inp.value = ta.value; if (ta.value.trim()) delete wmDraft[f.dataset.id]; }, true);

/* ---------------- drawing ---------------- */
/* after a draw: a chat just opened, or with a new message, shows its end; a chat just opened gets the composer */
var baseRenderWmsgs = render;
render = function(){
  var was = wmChatOpen;
  var out = baseRenderWmsgs.apply(this, arguments);
  if (!wmMine()) { wmMsgKey = null; return out; }
  var box = app.querySelector("[data-wm-msgs]"), ta = document.getElementById("wmText");
  if (box) { var k = box.getAttribute("data-wm-msgs"); if (k !== wmMsgKey) box.scrollTop = box.scrollHeight; wmMsgKey = k; } else wmMsgKey = null;
  if (ta) { wmGrow(ta);
    if (wmChatOpen !== was && !S.sheet) { var ae = document.activeElement; if (!ae || ae === document.body || (ae.closest && ae.closest(".wm-list"))) { ta.focus({ preventScroll: true }); var L = ta.value.length; try { ta.setSelectionRange(L, L); } catch (e) {} } } }
  return out; };
}, "wide-msgs.js");
