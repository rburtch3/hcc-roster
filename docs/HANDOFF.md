# Roster handoff

Notes for whoever (a person or Claude Code) picks Roster up next. Updated 26 Dec 2026.

## Where things are

- Repo `rburtch3/hcc-roster`. `main` is live; pushing to `main` deploys through Cloudflare Workers Builds.
- Cloudflare Worker `hcc-roster` on "Info@hyderabadchristiancenter.com's Account".
  Live: https://hcc-roster.flat-glade-359b.workers.dev
- Address to share: https://hcc-roster.web.app (Dec 26). It is a Firebase Hosting site, `hcc-roster` in project
  `hcc-follow-up-72300`, whose only content is a 302 that keeps the path. Invites and `APP_URL` use it. The older
  https://roster.hyderabadchristiancenter.com (Hostinger) forwards the home page only; the approved WhatsApp templates' button uses it.
- Data: one Durable Object (`RosterStore`). Workers KV holds nightly backups (`BACKUPS`) and suggestion
  screenshots (`SUGGEST`).
- Sign-in: Firebase project `hcc-follow-up-72300` (Google, SMS code, email link). Roles are kept in Roster, not in HCC Hub.
  The project is shared with HCC Hub: only add settings there. Email link needs Email/Password with "Email link" on
  (`signIn.email.passwordRequired: false`, switched on Dec 17, HYD-44). SMS goes only to India and US (+91, +1).
  Authorized domains include the workers.dev address; the short address only redirects, so it isn't needed.
- Change requests: Linear, team HYD, project "HCC Roster". The bug button in the app files them there.

## How the app is built

- `public/index.html` is one script. Later features are added as "layers" near the end of the file: a
  layer keeps the old function (`var baseX = SCREENS[k]`) and wraps it. New layers go just before
  `Promise.all([load(), loadMe()])`.
- `public/wide-*.js` are the laptop views. The laptop top bar (`#wtop`) sits outside `#app`.
- `src/worker.js`: routes, the Durable Object and the cron. The 15-minute cron runs one-off data fixes, then
  WhatsApp reminders, then the notice that reminders went out. Once a day it also keeps weekly services rolling
  (`src/extend.js`): when any has under 8 weeks of dates left, all get draft dates out to 12 weeks. The 20:30 UTC cron makes the nightly backup.

## What Roster does

- **More, for admins** (HYD-237, Dec 26): on a phone, the everyday rows (people, blockouts, service notes, reports), then four
  menus: New people, Services, Messages & alerts, App settings (screens `moreNew`, `moreServices`, `moreMsgs`, `moreApp`).
  `MORE_MENUS` and `moreLayout` in `public/index.html` say which row goes where; a row nobody placed shows under "More". The
  laptop's list shows every row under the same headings. Older addresses such as `/admin/more/backups` still work.
- **Going back** (HYD-236, Dec 26): the browser's history is the trail, and the phone's own edge swipe steps it. Don't add a
  swipe handler: a second one goes back two screens. Each step keeps its scroll spot, and a list's typed search
  (`SEARCH_BOX`) comes back with it.
- **Schedule**: services by date; team leaders fill spots; admins publish. A spot's Fill sheet (phone, and the
  laptop's "Spot details") has "⚑ Flag <name>" under "now <name>" (Dec 17): it opens a short reason box for the person on
  the spot; a flag shows there with Clear. An empty spot has no Flag. Flags are kept in `flags` by spot. An admin can cancel a published
  service and bring it back.
- **Open spots removed** (Dec 17): the volunteer screen "Open spots" (I can serve / raise your hand), its Home section,
  Give it away, the leaders' "hands up" counts and "Raised their hand" lists are gone, phone and laptop. Stored data is
  untouched: old `pickup` and `giveaway` requests still show in Requests, and the server still accepts them. Leaders'
  own lists of empty spots (laptop Dashboard "Open spots, next 4 weeks") are not that feature and stay.
- **Team leaders**: an admin changes, removes or adds a team's leader on the team's page (More > Services > Teams & Roles).
  One leader per team, in `cfg.leaders`; the name shows in brackets beside the team in the Grid and schedules.
- **Requests**: volunteers ask for cover or a swap. A swap goes to the teammate first, then the leader
  approves. The volunteer can stop a swap before the teammate answers.
- **Team Blockouts**: people mark dates they are away. Reminders skip them.
- **Job cards** (HYD-178, `src/cards.js`): each position can have a card (key tasks, rehearsal time, why it matters,
  links). Admins and the team's leaders edit it from a spot's Fill sheet or Teams & Roles; volunteers see it on Serve
  details, and from a "Job card" link beside each of their own serves on Home and in Schedule > My serves (Dec 17;
  only when the position has a card). Kept in `cfg.cards`.
- **Areas of interest** (HYD-182): the first time a signed-in person with nothing saved opens Roster, they are asked
  which teams they'd like to serve on (plus an optional note), once; "Skip for now" is remembered. They change it from
  Your profile. Admins and team leaders see it on the person's page, and "Interested, not on team yet" (Team & Workers
  on a phone; People and each team on a laptop) adds them in one tap. Private (Dec 17): like phone numbers, kept
  apart from the roster in the store item `interests` (`src/interests.js`), never in `/api/state`. `GET /api/interests`
  gives admins and team leaders everyone's and anyone else only their own; `PUT { name, entry }` saves one person's
  (only that person or an admin). Old `interestsBy` in the roster moves to the item once (heartbeat, or the next save).
- **Reports** (HYD-181): More > Reports, for admins (every team, with a team filter) and team leaders
  (their teams only). For a date range: serves per person (scheduled, coming up, came, late, no-show, sick or called
  off, not marked, came rate), serves per month, and "Close to burnout" (in the last 4 weeks, served 3+ of the weeks
  and at least 1.5 times the average). Worked out in the page from services, spots and `attend`; nothing new is
  saved. Download CSV gives the per-person table.
- **Invites**: an admin sends a person a sign-in invite from that person's page.
- **WhatsApp reminders** (`src/wa.js`, setup in `docs/whatsapp-setup.md`): official Cloud API. After a run,
  admins and team leaders get one `roster_alert` summary: how many were sent and who was not, with why.
- **Gap alerts** (HYD-179, `src/gapalert.js`): a set number of days before a published service (default 3, 1 to 14),
  each team leader with empty spots on their team gets one WhatsApp for that service (the `roster_alert` template) with
  a link to the service. Once per service per team (`gapSent`), 9:00 AM to 9:30 PM India time, only while Send
  reminders is on. On/off and days: More > Messages & alerts > WhatsApp reminders (`waCfg.gap`).
- **Alerts** (`src/alerts.js`): sign-in, reminder or save errors go to admins on WhatsApp.
- **Backups** (`src/backup.js`): every night, 30 kept, restore from More > App settings > Backups. Removing a person saves a
  copy first.
- **Suggest a change** (`src/suggest.js`): needs the Worker secret `LINEAR_API_KEY`.
- **HCC Hub link** (`src/hubpeople.js`): the Hub sends people to `/hub/people`.

## Testing and going live

1. Work on a branch. Run `npm test`, then the browser tests (Playwright against `wrangler dev`).
2. When every test passes: save the current `main` as a branch `good-YYYY-MM-DD[x]`, then push to `main`.
3. Check the live app.

## Rolling back

Each go-live saved the `main` from before as a `good-*` branch, for example `good-2026-12-14b`. To roll back,
push that branch to `main`:

```bash
git push origin origin/good-2026-12-14b:main --force-with-lease
```

The newest rollback branches are listed with `git branch -r | grep good`.

## Still open (Dec 2026)

- Retire the old `hcc-rota` Worker and repo (ask Ryan before deleting anything).
- Test SMS and email sign-in on real phones (HYD-44; checked in a browser Dec 17, phone test is Ryan's).
- Duplicate people merged (Dec 17, `src/merge.js`): "Paul" and "PAUL PALLIKONDA" into "Paul Pallikonda", "Yamani"
  into "Yamini Govada", "Mona" into "Mona Lin", once from the heartbeat after a `pre-merge:` backup. The report is kept
  in the store item `mergedDupes1217`. There is no merge button: `mergeOnce` with a new group list and flag does it again.
- Phone numbers (HYD-42, Dec 17): the Sheet's numbers were filled in once by `src/phonefill.js` from the Worker
  secret `PHONE_FILL` (deleted after it ran). Who still has no number: the Dashboard's "No WhatsApp number" list.
