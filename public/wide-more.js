/* Roster: the laptop More and its settings (Dec 3).
   Owner (Dec 3): "update all settings and screens to have a laptop view in the app".
   On a laptop, More is a settings page: the phone's More list on the left, and the screen picked from it on the right.
   The left list is the phone's own More, drawn by the phone code with all its layers, so each person sees exactly the
   rows their phone shows (admins, team leaders). Picking a row opens it on the right; the address shows it
   (/admin/more/notes), so ‹, Back and links work. Sheet rows (Templates, Sign out) open their sheet as on the phone.
   The right side is the phone screen itself (its body and the buttons from its title bar), so every button does what
   it does on a phone.
   Owns: "admin:more" and the settings screens profile, admins, accessReqs, linkMe, invite, svcTimes, notifSettings,
   calsync, emerg, phonesAdd, notes and backups (Dec 3). Also avail and myReqs (the leader's "You" rows) when no other file has them.
   Rows for screens other files own (Team, WhatsApp reminders, lists, ...) just open that screen; its owner draws it.
   Phones, narrow windows and the volunteer view keep the phone screens. */
RosterIn(function(){
"use strict";

var WM_OWN = ["profile", "admins", "accessReqs", "linkMe", "invite", "svcTimes", "notifSettings", "calsync", "emerg", "phonesAdd", "notes", "backups", "alerts", "suggests", "gsheet", "reports", /* reports: HYD-181 */
  "moreNew", "moreServices", "moreMsgs", "moreApp"]; /* the phone's menus in More (HYD-237), for a window made wider or a shared link */
var WM_SPARE = ["avail", "myReqs"]; /* drawn here too, unless another file registered them first */

(function(){ var st = document.createElement("style"); st.textContent =
  /* the list on the left: the phone's More, tighter */
  'body.wideOn .wm-nav{padding-bottom:16px}'
  + 'body.wideOn .wm-nav .lbl{margin:18px 4px 6px;font:600 12px/16px var(--font);letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}'
  + 'body.wideOn .wm-nav>.lbl:first-child{margin-top:0}'
  + 'body.wideOn .wm-nav .row{min-height:0;padding:9px 12px;gap:10px}'
  + 'body.wideOn .wm-nav .row .t{font:500 15px/20px var(--font)}body.wideOn .wm-nav .row .s{font:400 13px/18px var(--font)}'
  + 'body.wideOn .wm-nav .row:hover,body.wideOn .wm-nav .card.tap:hover{background:#FAFAFC}'
  + 'body.wideOn .wm-nav .row.won,body.wideOn .wm-nav .card.won{background:var(--accent-soft)}'
  + 'body.wideOn .wm-nav .row.won .t{color:var(--accent);font-weight:600}'
  + 'body.wideOn .wm-nav .chev{display:none}'
  /* a long sign-in email wraps instead of running off the list */
  + 'body.wideOn .wm-nav .m{min-width:0;flex:1}body.wideOn .wm-nav .t,body.wideOn .wm-nav .s{overflow-wrap:anywhere}'
  + 'body.wideOn .wm-nav .card{margin-bottom:12px;padding:12px 14px}'
  + 'body.wideOn .wm-nav .card.tap{cursor:pointer}'
  /* the card at the top (who you are) and the leader's note: smaller than on a phone (their sizes are inline) */
  + 'body.wideOn .wm-nav .card .t{font:600 15px/20px var(--font)!important}'
  + 'body.wideOn .wm-nav .card .small{font-size:13px;line-height:18px}'
  + 'body.wideOn .wm-nav .card .ava,body.wideOn .wm-nav .card .av{width:40px!important;height:40px!important;font-size:14px!important;flex:none}'
  /* the screen on the right: the phone screen, in a readable column */
  + '.wm-det{max-width:720px;margin:0 auto}'
  + '.wm-dh{display:flex;align-items:center;gap:8px;min-height:36px;margin:0 2px 14px}'
  + '.wm-dh h2{margin:0;flex:1;min-width:0;font:600 22px/28px var(--font);color:var(--ink)}'
  + 'body.wideOn .wm-body>.lbl:first-child{margin-top:0}'
  + '.wm-hello{max-width:520px;margin:0 auto;padding:56px 16px;text-align:center;color:var(--muted)}'
  + '.wm-hello b{display:block;margin-bottom:6px;font:600 20px/26px var(--font);color:var(--ink)}';
  document.body.appendChild(st); })();

/* ---------------- helpers ---------------- */
function wmFrag(html){ var t = document.createElement("template"); t.innerHTML = html || ""; return t.content; }
function wmHtml(frag){ var d = document.createElement("div"); d.appendChild(frag); return d.innerHTML; }
/* the screen open on the right: the top of the stack, or null on More itself */
function wmTop(){ var st = S.stack || []; return st.length ? st[st.length - 1] : null; }

/* the left list: the phone's More, as the phone draws it for this person. A row that opens a screen opens it here in
   place of the one open now (A.wmGo); sheet rows and everything else stay as they are. */
function wmNav(sel){ var ph = WIDE.phone("admin:more"); if (!ph || !ph.body) return "";
  var f = wmFrag(ph.body);
  [].forEach.call(f.querySelectorAll('[data-a="push"][data-s]'), function(el){ el.setAttribute("data-a", "wmGo"); });
  [].forEach.call(f.querySelectorAll(".row[data-a], .card[data-a]"), function(el){
    el.setAttribute("tabindex", "0"); el.setAttribute("data-wnav", "");
    if (sel && el.getAttribute("data-a") === "wmGo" && el.getAttribute("data-s") === sel.s && (el.getAttribute("data-id") || "") === (sel.id == null ? "" : String(sel.id))) {
      el.classList.add("won"); el.setAttribute("aria-current", "true"); } });
  /* the same screen can be in the list twice (the top card and a row): mark only the row */
  var on1 = f.querySelectorAll(".won"); if (on1.length > 1) [].forEach.call(on1, function(el){ if (el.classList.contains("card")) { el.classList.remove("won"); el.removeAttribute("aria-current"); } });
  return '<div class="wm-nav">' + wmHtml(f) + '</div>'; }

/* the right side: a phone screen's title, the buttons from its title bar, and its body */
function wmDet(key, o){ var r = WIDE.phone(key, o); if (!r || !r.body) return null;
  var h = wmFrag(r.head || ""), t = h.querySelector("h3"), title = t ? t.textContent.trim() : "", tools = "";
  [].forEach.call(h.querySelectorAll("[data-a]"), function(b){ if (b.getAttribute("data-a") === "back") return;
    var x = b.cloneNode(false); x.className = "gbtn"; x.removeAttribute("style");
    x.textContent = b.getAttribute("aria-label") || b.textContent.trim(); tools += x.outerHTML; });
  return { title: title, html: '<div class="wm-det"><div class="wm-dh"><h2>' + esc(title) + '</h2>' + tools + '</div><div class="wm-body">' + r.body + '</div></div>', foot: r.foot || "" }; }

function wmPage(key, o){ var sel = key ? o : null, det = key ? wmDet(key, o) : null; if (key && !det) return null;
  var right = det ? det.html : '<div class="wm-hello"><b>More</b>Pick a setting on the left.</div>';
  var nav = wmNav(sel);
  var w = window.innerWidth < 1200 ? "300px" : "340px";
  return WIDE.page({ title: "More", sub: det ? det.title : "", fill: true, foot: det ? det.foot : "",
    body: WIDE.split(nav, right, { w: w, mkey: "wmNav", dkey: "wm:" + (key || "") + ":" + (o && o.id != null ? o.id : "") }) }); }

/* ---------------- actions ---------------- */
/* opens d.s (with d.id) from the list: it takes the place of what is open, so the trail has one step per pick */
A.wmGo = function(d, el){ if (!d.s || !SCREENS[d.s]) return; var e = { s: d.s }; if (d.id != null && d.id !== "") e.id = d.id;
  var kb = !!(el && document.activeElement === el);
  S.stack = [e]; S.sheet = null; render();
  if (kb && WIDE.cur) { var n = app.querySelector('.wm-nav [data-a="wmGo"][data-s="' + CSS.escape(d.s) + '"]'); if (n) n.focus({ preventScroll: true }); } };

/* Esc closes the screen on the right */
function wmKeys(ev){ if (ev.key === "Escape" && S.stack && S.stack.length) { S.stack = []; S.sheet = null; render(); return true; } return false; }

/* ---------------- registering ---------------- */
WIDE.register("admin:more", function(){ return wmPage(null, null); }, { keys: wmKeys });
var WM_OPTS = { tabs: ["more"], keys: wmKeys };
function wmReg(k){ WIDE.register(k, function(o){ return wmPage(k, o || wmTop()); }, WM_OPTS); }
WM_OWN.forEach(wmReg);
/* the spare screens: claimed at the first draw, after every laptop file has run, if nobody else has them */
var wmSpareDone = false, baseRenderWmore = render;
render = function(){
  if (!wmSpareDone && document.readyState !== "loading") { wmSpareDone = true;
    WM_SPARE.forEach(function(k){ if (!WIDE.reg[k] && typeof SCREENS[k] === "function") { try { wmReg(k); } catch (e) { console.error(e); } } }); }
  return baseRenderWmore.apply(this, arguments); };
}, "wide-more.js");
