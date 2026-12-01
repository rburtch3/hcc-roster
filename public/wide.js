/* Roster: laptop screens, the shared parts (Dec 2).
   Owner: "build new views for the laptop that are diff than the mobile view". public/index.html loads this file right
   after its main script, then one file per screen: wide-dash.js, wide-sched.js, wide-reqs.js, wide-people.js.
   Everything runs inside the main script through RosterIn, so it uses the app's own S, A, SHEETS, SCREENS and render,
   and wraps them the same way the layers in index.html do. This file fills WIDE with the helpers the screen files use.

   The rule: a laptop screen is drawn only on a window 900px or wider (gridWide()), in the admin view (admins and team
   leaders; leaders keep every scoping rule because the screens use the same data and actions), and only for a screen a
   file has registered with WIDE.register. Every other time the phone screen is drawn exactly as before. The top bar
   (Laptop top bar, Dec 2) stays: a laptop screen fills the window under it, as the Grid fills the window. */
RosterIn(function(){
"use strict";

WIDE.reg = {};      /* screen key -> { fn, base, opts }: the laptop screens registered so far */
WIDE.cur = null;    /* what the last draw showed as a laptop screen: { key, fill }, or null */
WIDE.sorts = {};    /* table id -> { k, dir }: how each table is sorted */
WIDE.q = {};        /* search box id -> its text */
WIDE.sheetW = {};   /* sheet name -> width in px, for a sheet that needs more room than 480px */
/* the kinds of request in the order they are listed, with the names the phone's Requests uses */
WIDE.KINDS = [["swap", "Swap"], ["giveaway", "Give away"], ["cant", "Can't serve"], ["pickup", "Hand up"], ["blockout", "Blockout"]];
WIDE.KIND = {}; WIDE.KINDS.forEach(function(k){ WIDE.KIND[k[0]] = k[1]; });
var wideDrawn = null;

(function(){ var st = document.createElement("style"); st.textContent =
  /* the frame: full width under the top bar, a light grey ground with white cards on it */
  'body.wideOn .screen{left:0;right:0;width:auto;transform:none;box-shadow:none}'
  + 'body.wideOn #body{padding:20px 24px 48px;background:#F7F7F8;scrollbar-width:auto}'
  + 'body.wideOn #body.wfill{padding:0;overflow:hidden;display:flex;flex-direction:column}'
  + '.wwrap{max-width:1680px;margin:0 auto}'
  /* sheets are centred dialogs, the same as on the Grid */
  + 'body.wideOn .sheet-bg{align-items:center;justify-content:center}'
  + 'body.wideOn .sheet{width:480px;max-width:calc(100% - 32px);max-height:84vh;border-radius:16px;padding-bottom:20px}'
  + 'body.wideOn .sheet .grab{display:none}'
  + 'body.wideOn .toast{left:auto;right:24px;bottom:24px;max-width:520px}'
  /* the title row and the toolbar under it */
  + '.whd{min-height:56px;gap:12px;padding:0 24px;border-bottom:1px solid var(--line);background:#fff}'
  + '.whd h3{flex:none;text-align:left;font:600 20px/26px var(--font)}'
  + '.whd .wsub{min-width:0;color:var(--muted);font:400 14px/20px var(--font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.whd .wsp,.wbar .wsp{flex:1}'
  + '.wbar{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 24px;border-bottom:1px solid var(--line);background:#fff}'
  + '.wsearch{box-sizing:border-box;width:260px;max-width:100%;height:32px;padding:0 10px;border:1px solid #D9D9DF;border-radius:8px;background:#fff;font:400 14px/20px var(--font);color:var(--ink)}'
  + '.wsearch:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}'
  /* section labels: the same .lbl, a little smaller on a wide page */
  + 'body.wideOn .lbl{margin:24px 2px 10px;font:600 17px/22px var(--font)}'
  + 'body.wideOn .wcols .lbl:first-child,body.wideOn .wpane>.lbl:first-child,body.wideOn .wwrap>.lbl:first-child{margin-top:0}'
  /* columns */
  + '.wcols{display:grid;gap:20px;align-items:start;grid-template-columns:repeat(auto-fill,minmax(var(--wc,340px),1fr))}'
  + '.wcols.wn2{grid-template-columns:repeat(2,minmax(0,1fr))}.wcols.wn3{grid-template-columns:repeat(3,minmax(0,1fr))}'
  + '.wcol{min-width:0}'
  /* panes side by side (master and detail): each scrolls on its own */
  + '.wsplit{flex:1;min-height:0;display:grid}'
  + '.wpane{min-width:0;min-height:0;overflow:auto;padding:16px 20px 32px;background:#F7F7F8}'
  + '.wpane+.wpane{border-left:1px solid var(--line)}'
  + '.wpane.wm{background:#fff}'
  + '.wpane.wcq{container-type:inline-size}'
  + '.wempty{padding:48px 16px;text-align:center;color:var(--muted)}'
  /* number tiles */
  + '.wstats{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}'
  + '.wstat{background:#fff;border:1px solid var(--line);border-radius:12px;padding:12px 16px;min-width:0}'
  + '.wstat b{display:block;font:600 28px/34px var(--font);color:var(--ink)}.wstat span{display:block;font:400 13px/18px var(--font);color:var(--muted)}'
  + '.wstat.ok b{color:var(--ok)}.wstat.warn b{color:var(--warn)}.wstat.late b{color:var(--late)}.wstat.acc b{color:var(--accent)}'
  + '.wstat[data-a]{cursor:pointer}.wstat[data-a]:hover{border-color:var(--accent)}'
  /* tables */
  + '.wtw{background:#fff;border:1px solid var(--line);border-radius:12px}'
  + '.wt{width:100%;border-collapse:separate;border-spacing:0;font:400 14px/20px var(--font);color:var(--ink)}'
  + '.wt th{position:sticky;top:0;z-index:1;background:#F7F7F8;text-align:left;font:600 12px/16px var(--font);text-transform:uppercase;letter-spacing:.04em;color:var(--muted);padding:9px 12px;border-bottom:1px solid var(--line);white-space:nowrap}'
  /* the scroll boxes have padding at the top (#body 20px, a pane 16px): stick to their very top edge, not under it */
  + 'body.wideOn #body .wt th{top:-20px}body.wideOn #body .wpane .wt th{top:-16px}'
  + '.wt th:first-child{border-top-left-radius:12px}.wt th:last-child{border-top-right-radius:12px}'
  + '.wt th[data-a]{cursor:pointer;user-select:none;-webkit-user-select:none}.wt th[data-a]:hover,.wt th[aria-sort]{color:var(--ink)}'
  + '.wt th .wsa{display:inline-block;width:12px;margin-left:2px;color:var(--accent)}'
  /* a right-aligned column: the arrow sits before the label, so the label lines up with the numbers under it */
  + '.wt th.wr .wsa{margin:0 2px 0 0}'
  + '.wt td{padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:middle;overflow-wrap:anywhere}'
  + '.wt tbody tr:last-child td{border-bottom:0}'
  + '.wt td.wr,.wt th.wr{text-align:right}.wt td.wmu{color:var(--muted)}.wt td.wnw{white-space:nowrap}'
  + '.wt tbody tr[data-a]{cursor:pointer}.wt tbody tr[data-a]:hover td{background:#FAFAFC}'
  + '.wt tbody tr.won td{background:var(--accent-soft)}'
  + '.wt tbody tr:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}'
  + '.wt .wtempty{padding:28px 12px;text-align:center;color:var(--muted)}'
  /* a row in a list that is the one open on the right */
  + 'body.wideOn .row.won{background:var(--accent-soft)}'
  + 'body.wideOn [data-wnav]:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}'
  + '.wstats+*,.wcols+*,.wtw+*{margin-top:20px}';
  /* after the app's own styles (they are in the body), so these win where both set the same thing */
  document.body.appendChild(st); })();

/* ---------------- when ---------------- */
/* true when key is drawn as a laptop screen now: a wide window, the admin view, a registered screen, and
   - a tab screen ("admin:dash"): nothing pushed on top of it, unless it was registered with { stack: true };
   - a pushed screen ("person"): it is the top of the stack, and (if given) the tab under it is one of opts.tabs;
   - and opts.when(o), if given, says yes. */
function wideOn(key, o){
  if (!loaded || !S || S.view !== "admin" || !gridWide()) return false;
  var r = WIDE.reg[key]; if (!r) return false;
  var st = S.stack || [], top = st[st.length - 1];
  if (key.indexOf(":") > 0) { if (key !== "admin:" + S.tab.admin) return false; if (st.length && !r.opts.stack) return false; }
  else { if (!top || top.s !== key) return false; if (r.opts.tabs && r.opts.tabs.indexOf(S.tab.admin) < 0) return false; }
  if (r.opts.when && !r.opts.when(o || top)) return false;
  return true; }
WIDE.on = wideOn;

/* registers the laptop screen for key. fn(o, phone) returns what a screen returns ({ head, body }; WIDE.page makes
   one), or null to draw the phone screen this time. phone(o) is the phone screen, to borrow from. If fn throws, the
   phone screen is drawn and the error is in the console. One file owns each key: a second register is an error.
   opts.mine: fn runs inside onlyMine, so a team leader's S.slots holds only their own teams' spots, as on the phone's
   Dashboard and Schedule. It is on by default for "admin:dash" and "admin:sched" (their phone screens do the same);
   { mine: false } turns it off for a screen that shows other teams' spots read-only, as the Grid does. */
function registerWide(key, fn, opts){
  if (WIDE.reg[key]) throw new Error("wide: " + key + " is already registered");
  var base = SCREENS[key]; if (typeof base !== "function") throw new Error("wide: no screen " + key);
  opts = opts || {}; if (opts.mine == null) opts.mine = key === "admin:dash" || key === "admin:sched";
  WIDE.reg[key] = { fn: fn, base: base, opts: opts };
  SCREENS[key] = function(o){
    if (!wideOn(key, o)) return base.apply(this, arguments);
    var out = null; try { out = opts.mine ? onlyMine(function(){ return fn(o, base); }) : fn(o, base); } catch (e) { console.error(e); out = null; }
    if (!out) return base.apply(this, arguments);
    out.noTabs = true; wideDrawn = { key: key, fill: !!(out.wide && out.wide.fill) }; return out; }; }
WIDE.register = registerWide;
/* the phone screen for key (the one before WIDE.register wrapped it) */
WIDE.phone = function(key, o){ var r = WIDE.reg[key]; return (r ? r.base : SCREENS[key])(o || (key.indexOf(":") > 0 ? undefined : { s: key })); };
/* the id of the pushed screen key when it is on top ("person" -> "Suresh"), or null */
WIDE.sel = function(key){ var st = S.stack || [], top = st[st.length - 1]; return top && top.s === key ? (top.id == null ? "" : top.id) : null; };

/* ---------------- building blocks ---------------- */
/* data-* attributes from an object: { a: "push", s: "person", id: "Suresh" } -> ' data-a="push" data-s="person" data-id="Suresh"' */
function wAttrs(d){ var h = ""; if (!d) return h; Object.keys(d).forEach(function(k){ if (d[k] == null || d[k] === false) return; h += ' data-' + k + '="' + esc(d[k]) + '"'; }); return h; }
WIDE.attrs = wAttrs;
/* a toolbar button (the Grid's look); primary: the blue one */
WIDE.btn = function(label, d, o){ o = o || {}; return '<button class="' + (o.primary ? 'gpall' : 'gbtn') + '"' + wAttrs(d) + (o.disabled ? ' disabled' : '') + (o.title ? ' title="' + esc(o.title) + '"' : '') + '>' + esc(label) + '</button>'; };
/* a segmented switch (the Grid's tabs): items [[value, label]], cur the value showing, d the action for each */
WIDE.seg = function(items, cur, d){ return '<div class="gtabs" role="tablist">' + items.map(function(it){ var x = {}; for (var k in d) x[k] = d[k]; x.v = it[0];
  return '<button role="tab"' + wAttrs(x) + (it[0] === cur ? ' aria-current="true"' : '') + '>' + esc(it[1]) + '</button>'; }).join("") + '</div>'; };
/* a search box. Typing redraws the screen (focus and caret kept); WIDE.q[id] is its text. "/" jumps to it. */
WIDE.search = function(id, ph){ return '<input type="search" class="wsearch" id="' + esc(id) + '" data-wq="' + esc(id) + '" placeholder="' + esc(ph || "Search") + '" value="' + esc(WIDE.q[id] || "") + '" autocomplete="off">'; };
WIDE.match = function(id, text){ var q = String(WIDE.q[id] || "").trim().toLowerCase(); return !q || String(text || "").toLowerCase().indexOf(q) >= 0; };

/* the page: a title row (title, sub, tools on the right), an optional toolbar row, and the content.
   o.fill: the content fills the window and scrolls inside itself (use with WIDE.split); otherwise the page scrolls.
   Returns what a screen returns. */
WIDE.page = function(o){ o = o || {};
  var head = '<div class="hd whd"><h3>' + esc(o.title || "") + '</h3>' + (o.sub ? '<span class="wsub">' + esc(o.sub) + '</span>' : '') + '<span class="wsp"></span>' + (o.tools || '') + '</div>'
    + (o.bar ? '<div class="wbar">' + o.bar + '</div>' : '');
  var body = o.body || '';
  if (!o.fill && o.wrap !== false) body = '<div class="wwrap">' + body + '</div>';
  return { head: head, body: body, foot: o.foot || '', wide: { fill: !!o.fill } }; };
/* panes side by side, each scrolling on its own. panes: [{ html, w: "380px" (default "minmax(0,1fr)"), key, master, cls,
   cq }]. cq: true makes the pane a CSS container (container-type:inline-size), so @container rules can hide columns
   by the pane's width.
   key keeps the pane's scroll across redraws while it stays the same: give the detail pane a key with what it shows
   ("person:Suresh") so another person opens at the top. */
WIDE.panes = function(panes){ var cols = panes.map(function(p){ return p.w || "minmax(0,1fr)"; }).join(" ");
  return '<div class="wsplit" style="grid-template-columns:' + cols + '">' + panes.map(function(p, i){
    return '<div class="wpane' + (p.master ? ' wm' : '') + (p.cq ? ' wcq' : '') + (p.cls ? ' ' + p.cls : '') + '" data-wkeep="' + esc(p.key || ("pane" + i)) + '">' + (p.html || '') + '</div>'; }).join("") + '</div>'; };
/* master and detail: a list on the left, what is picked on the right */
WIDE.split = function(master, detail, o){ o = o || {};
  return WIDE.panes([{ html: master, w: o.w || "380px", key: o.mkey || "master", master: true }, { html: detail, key: o.dkey || "detail" }]); };
/* columns of cards: n fixed columns (2 or 3), or as many as fit at o.min px each (default 340) */
WIDE.cols = function(list, o){ o = o || {};
  return '<div class="wcols' + (o.n ? ' wn' + o.n : '') + '"' + (o.min ? ' style="--wc:' + (+o.min) + 'px"' : '') + '>' + list.map(function(h){ return '<div class="wcol">' + h + '</div>'; }).join("") + '</div>'; };
/* number tiles: [{ n, label, tone: "ok"|"warn"|"late"|"acc", d: { a: "tab", v: "reqs" } }] */
WIDE.stats = function(list){ return '<div class="wstats">' + list.map(function(t){
  return '<div class="wstat' + (t.tone ? ' ' + t.tone : '') + '"' + (t.d ? wAttrs(t.d) + ' role="button" tabindex="0"' : '') + (t.title ? ' title="' + esc(t.title) + '"' : '') + '><b>' + esc(t.n) + '</b><span>' + esc(t.label) + '</span></div>'; }).join("") + '</div>'; };
WIDE.empty = function(t){ return '<div class="wempty">' + esc(t) + '</div>'; };

/* a table with sortable headers.
   o.id: a name for the table (its sort is remembered on this computer)
   o.cols: [{ k, label, html(r) -> cell html, sort(r) -> value to sort by (omit: not sortable), cls ("wr" right, "wmu" muted,
     "wnw" no wrap), w (a width) }]
   o.rows: the data; o.sort / o.dir: the first sort (key, 1 up or -1 down)
   o.row(r) -> { a, s, id, v, on (the picked row), title }: what clicking the row does (an existing action)
   o.empty: words when there are no rows */
WIDE.sortOf = function(id, k0, dir0){ var s = WIDE.sorts[id];
  if (!s) { try { s = JSON.parse(LS.get("roster.wsort." + id) || "null"); } catch (e) { s = null; } }
  if (!s || !s.k) s = { k: k0 || "", dir: dir0 || 1 }; WIDE.sorts[id] = s; return s; };
function wCmp(a, b){ if (a == null || a === "") return b == null || b === "" ? 0 : 1; if (b == null || b === "") return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }); }
WIDE.sortRows = function(rows, cols, s){ var c = cols.filter(function(x){ return x.k === s.k && x.sort; })[0]; if (!c) return rows.slice();
  return rows.map(function(r, i){ return [c.sort(r), i, r]; }).sort(function(x, y){ var d = wCmp(x[0], y[0]);
    if (d && (x[0] == null || x[0] === "" || y[0] == null || y[0] === "")) return d; /* blanks last both ways */
    return (d * s.dir) || (x[1] - y[1]); }).map(function(x){ return x[2]; }); };
WIDE.table = function(o){ var s = WIDE.sortOf(o.id, o.sort, o.dir), rows = WIDE.sortRows(o.rows || [], o.cols, s);
  var h = '<div class="wtw"><table class="wt" id="wt-' + esc(o.id) + '"><thead><tr>' + o.cols.map(function(c){ var on1 = c.sort && s.k === c.k;
    return '<th' + (c.cls ? ' class="' + esc(c.cls) + '"' : '') + (c.w ? ' style="width:' + esc(c.w) + '"' : '')
      + (c.sort ? ' data-a="wideSort" data-id="' + esc(o.id) + '" data-v="' + esc(c.k) + '" tabindex="0"' + (on1 ? ' aria-sort="' + (s.dir > 0 ? 'ascending' : 'descending') + '"' : '') : '')
      + '>' + (c.sort && /(^|\s)wr(\s|$)/.test(c.cls || "") ? '<span class="wsa">' + (on1 ? (s.dir > 0 ? '▲' : '▼') : '') + '</span>' + esc(c.label)
        : esc(c.label) + (c.sort ? '<span class="wsa">' + (on1 ? (s.dir > 0 ? '▲' : '▼') : '') + '</span>' : '')) + '</th>'; }).join("") + '</tr></thead><tbody>';
  if (!rows.length) h += '<tr><td class="wtempty" colspan="' + o.cols.length + '">' + esc(o.empty || "Nothing here.") + '</td></tr>';
  rows.forEach(function(r){ var d = o.row ? o.row(r) || {} : {}, on1 = d.on, t = d.title; delete d.on; delete d.title;
    h += '<tr' + (d.a ? wAttrs(d) + ' tabindex="0" data-wnav' : '') + (on1 ? ' class="won" aria-current="true"' : '') + (t ? ' title="' + esc(t) + '"' : '') + '>'
      + o.cols.map(function(c){ return '<td' + (c.cls ? ' class="' + esc(c.cls) + '"' : '') + '>' + (c.html ? c.html(r) : esc(r[c.k])) + '</td>'; }).join("") + '</tr>'; });
  return h + '</tbody></table></div>'; };

/* ---------------- actions ---------------- */
/* a header click: sort by that column, again for the other way */
A.wideSort = function(d){ var s = WIDE.sorts[d.id] || { k: "", dir: 1 };
  s = s.k === d.v ? { k: d.v, dir: -s.dir } : { k: d.v, dir: 1 }; WIDE.sorts[d.id] = s; LS.set("roster.wsort." + d.id, JSON.stringify(s));
  render.same = true; render();
  /* the redraw replaced the header: the same one gets the keyboard back, so Tab and Enter carry on from there */
  var th = app.querySelector('th[data-a="wideSort"][data-id="' + CSS.escape(String(d.id)) + '"][data-v="' + CSS.escape(String(d.v)) + '"]');
  if (th && !S.sheet) th.focus({ preventScroll: true }); };
/* open d.s (with d.id) on the right of a master and detail screen: it takes the place of the one open now, so the trail
   (address, ‹ and the browser's Back) has one step per pick instead of a pile of screens */
A.wideSel = function(d){ var st = S.stack, top = st[st.length - 1], e = { s: d.s }; if (d.id != null && d.id !== "") e.id = d.id;
  if (top && top.s === d.s) st[st.length - 1] = e; else st.push(e); S.sheet = null; render(); };

/* ---------------- keyboard ---------------- */
function wTyping(el){ return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable); }
document.addEventListener("keydown", function(ev){
  if (!WIDE.cur || document.body.classList.contains("gridOn") || ev.defaultPrevented) return;
  var t = ev.target, k = ev.key;
  if (S.sheet) { if (k === "Escape") { ev.preventDefault(); A.closeSheet(); } return; } /* a sheet closes like a dialog */
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (wTyping(t)) { if (k === "Escape" && t.dataset && t.dataset.wq) { ev.preventDefault(); if (t.value) { t.value = ""; WIDE.q[t.dataset.wq] = ""; render.same = true; render(); } else t.blur(); } return; }
  var r = WIDE.reg[WIDE.cur.key]; if (r && r.opts.keys && r.opts.keys(ev) === true) { ev.preventDefault(); return; }
  if (k === "/") { var q = document.querySelector("#app .wsearch"); if (q) { ev.preventDefault(); q.focus(); q.select(); } return; }
  /* Enter or Space on a row or tile that does something: as a click */
  if ((k === "Enter" || k === " ") && t && t.dataset && t.dataset.a && !/^(BUTTON|A|LABEL)$/.test(t.tagName) && app.contains(t)) { ev.preventDefault(); t.click(); return; }
  /* ↑ ↓ (or j k) move between the rows of the list that has the focus */
  var dn = k === "ArrowDown" || k === "j", up = k === "ArrowUp" || k === "k";
  if (dn || up) { var list = [].slice.call(app.querySelectorAll("[data-wnav]")); if (!list.length) return;
    var cur = t && t.closest ? t.closest("[data-wnav]") : null;
    if (cur) { var box = cur.closest(".wpane,.wtw,.grp") || app; list = list.filter(function(el){ return box.contains(el); }); }
    var i = list.indexOf(cur), n = i < 0 ? (dn ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, i + (dn ? 1 : -1)));
    ev.preventDefault(); list[n].focus(); list[n].scrollIntoView({ block: "nearest" }); } });
document.addEventListener("input", function(ev){ var t = ev.target; if (!t || !t.dataset || !t.dataset.wq || !app.contains(t)) return;
  WIDE.q[t.dataset.wq] = t.value; render.same = true; render(); });

/* ---------------- the top bar ---------------- */
/* the top bar marks nothing while a screen is pushed (the phone column). A laptop screen fills the window like a tab,
   so the tab it was opened from stays marked. wideDrawn is set while the screen draws, before the bar is made. */
var baseWtopHtmlWide = wtopHtml;
wtopHtml = function(){ var h = baseWtopHtmlWide.apply(this, arguments);
  if (!wideDrawn || !S.stack || !S.stack.length || h.indexOf('aria-current="page"') >= 0) return h;
  return h.replace('data-a="tab" data-v="' + S.tab.admin + '">', 'data-a="tab" data-v="' + S.tab.admin + '" aria-current="page">'); };

/* ---------------- drawing ---------------- */
/* after each draw: the body class that makes the screen full width, the panes' scroll, the box being typed in */
var baseRenderWide = render;
render = function(){
  var was = WIDE.cur, keep = {}, ae = document.activeElement, foc = null, nav = null;
  if (was) { [].forEach.call(app.querySelectorAll("[data-wkeep]"), function(el){ keep[el.dataset.wkeep] = el.scrollTop; });
    if (ae && ae.id && wTyping(ae) && app.contains(ae)) foc = { id: ae.id, a: ae.selectionStart, b: ae.selectionEnd, sheet: !!S.sheet };
    else if (ae && ae.hasAttribute && ae.hasAttribute("data-wnav") && app.contains(ae)) nav = { key: was.key, a: ae.dataset.a, s: ae.dataset.s, id: ae.dataset.id, v: ae.dataset.v }; }
  wideDrawn = null;
  baseRenderWide();
  var d = wideDrawn, on1 = !!d && !document.body.classList.contains("gridOn");
  WIDE.cur = on1 ? d : null;
  document.body.classList.toggle("wideOn", on1);
  var b = document.getElementById("body"); if (b) b.classList.toggle("wfill", on1 && d.fill);
  if (!on1) return;
  [].forEach.call(app.querySelectorAll("[data-wkeep]"), function(el){ var y = keep[el.dataset.wkeep]; if (y) el.scrollTop = y; });
  if (S.sheet && WIDE.sheetW[S.sheet.s]) { var sh = app.querySelector(".sheet"); if (sh) sh.style.width = WIDE.sheetW[S.sheet.s] + "px"; }
  if (foc && foc.sheet === !!S.sheet) { var el = document.getElementById(foc.id);
    if (el && el !== document.activeElement && app.contains(el)) { el.focus({ preventScroll: true }); try { el.setSelectionRange(foc.a, foc.b); } catch (e) {} } }
  /* a row that had the keyboard was replaced by the redraw: the same row (same action and id) on the same screen gets
     it back, so ↑ ↓ carry on from there instead of from the top. Not when a sheet opened or focus went somewhere. */
  if (nav && !S.sheet && nav.key === d.key) { var now = document.activeElement;
    if (!now || now === document.body || !document.body.contains(now)) {
      var same = [].filter.call(app.querySelectorAll("[data-wnav]"), function(x){ return x.dataset.a === nav.a && x.dataset.s === nav.s && x.dataset.id === nav.id && x.dataset.v === nav.v; })[0];
      if (same) same.focus({ preventScroll: true }); } } };
}, "wide.js");
