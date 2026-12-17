// Job cards (HYD-178): what each position involves, cfg.cards = { team: { position: card } }, where
// card = { tasks, time, why, files: [{ label, url }] }. Admins and that team's leaders write them (guardRoster keeps
// who); every save is tidied here so only text and http(s) links are kept. public/index.html tidies the same way.

const LIM = { tasks: 2000, time: 200, why: 1000, label: 100, url: 500, files: 10 };
const isMap = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const txt = (v, n) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, n) : "");

/** True for an http or https address with no spaces or quotes. */
export function linkOk(u) { return typeof u === "string" && /^https?:\/\/[^\s<>"']+$/i.test(u.trim()) && u.trim().length <= LIM.url; }

/** One card tidied, or null when nothing is left in it. */
export function cleanCard(c) {
  if (!isMap(c)) return null;
  const out = {}, tasks = txt(c.tasks, LIM.tasks), time = txt(c.time, LIM.time).replace(/\s+/g, " "), why = txt(c.why, LIM.why);
  if (tasks) out.tasks = tasks;
  if (time) out.time = time;
  if (why) out.why = why;
  const files = (Array.isArray(c.files) ? c.files : []).filter((f) => isMap(f) && linkOk(f.url)).slice(0, LIM.files)
    .map((f) => ({ label: txt(f.label, LIM.label).replace(/\s+/g, " ") || f.url.trim(), url: f.url.trim() }));
  if (files.length) out.files = files;
  return Object.keys(out).length ? out : null;
}

/** Every card tidied; empty cards and teams with none are dropped. */
export function cleanCards(cards) {
  const out = {};
  if (!isMap(cards)) return out;
  for (const t of Object.keys(cards)) {
    if (!isMap(cards[t])) continue;
    const m = {};
    for (const p of Object.keys(cards[t])) { const c = cleanCard(cards[t][p]); if (c) m[p] = c; }
    if (Object.keys(m).length) out[t] = m;
  }
  return out;
}
