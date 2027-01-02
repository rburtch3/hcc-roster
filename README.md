# HCC Roster

The HCC volunteer roster app. Share https://hcc-roster.web.app (it forwards to
https://hcc-roster.flat-glade-359b.workers.dev, where Roster runs; https://roster.hyderabadchristiancenter.com does too).

- `public/index.html` is the whole phone app (one script). `public/wide-*.js` add the laptop views.
- `src/worker.js` is the Cloudflare Worker. It keeps one shared copy of the roster in a Durable Object
  (`RosterStore`, binding `ROSTER`) and serves it at `/api/state`.
- Pushing to `main` deploys (Cloudflare Workers Builds). Other branches build too; their "failure" is normal.
- Tests: `npm test` (Node's test runner, `test/*.test.mjs`).

For how the app works today, what was changed and how to roll back, see `docs/HANDOFF.md`.

## Sign-in

Roster has its own sign-in page, `/signin` (`src/auth.js`): Google or an SMS code, through the church's
Firebase project `hcc-follow-up-72300` (`HUB_PROJECT_ID`). After sign-in Roster sets its own signed cookie
`roster_session` (365 days, renewed on use; `SESSION_SECRET` if set, else a key kept in the Durable Object).

- **Admins**: a list of verified emails or phone numbers kept in Roster (More > App settings > Admins), starting with
  info@hyderabadchristiancenter.com.
- **Team leaders**: whoever Roster's own data names as a team's leader.
- **Volunteers**: everyone else who is signed in and linked to a Roster name.
- **Who is who**: a saved link (sign-in to Roster name), else the one person whose saved phone (last 10
  digits) or email matches. Anyone else asks for their name, and an admin approves it.

There are no HCC Hub roles and no PIN screens any more (both removed on 17 Nov).

## Reminders and alerts (WhatsApp)

Reminders go out through the official WhatsApp Cloud API (`src/wa.js`); setup is in
`docs/whatsapp-setup.md`. A cron runs every 15 minutes. Reminders skip cancelled services and people who
are blocked out that day. After each run, admins and team leaders get one summary (`src/wanotice.js`).
Error alerts (`src/alerts.js`) use the approved template `roster_alert`.

## Other parts

- **Nightly backups** (`src/backup.js`): 2:00 AM India time into Workers KV `BACKUPS`, newest 30 kept.
  More > App settings > Backups restores one.
- **Suggest a change** (`src/suggest.js`): the bug button files a note in Linear (team HYD, project HCC
  Roster). Needs the Worker secret `LINEAR_API_KEY`.
- **Remove or rename a person** (`src/remove.js`, `src/rename.js`).
- **People from HCC Hub** (`src/hubpeople.js`): `POST /hub/people` links or adds people the Hub sends.
  `GET /hub/teams` lists teams.
- **7shifts sync**: `/7shifts.html` copies a week into 7shifts as draft shifts (`src/sevenshifts.js`).
  Needs the Worker secret `SEVENSHIFTS_TOKEN`.
- **Install on a phone**: `public/manifest.webmanifest` and `public/sw.js` (network first; `/api`, `/auth`
  and `/hub` are never cached).

## Secrets (Cloudflare dashboard, Worker `hcc-roster`)

`SESSION_SECRET`, `WA_TOKEN`, `WA_PHONE_ID`, `WA_WABA_ID`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN`,
`LINEAR_API_KEY`, `SEVENSHIFTS_TOKEN`. Never commit them.

## Roster from a Google Sheet

More > Google Sheet (admins, `src/gsheet.js`). One way, and only when an admin asks. "Put the roster in the sheet" writes a tab per
service ("Roster Sun AM", ...) from today on and touches no other tab. "Check the sheet" lists what was typed since; the picked
changes come in as drafts. It signs in to Google as `roster-app@hcc-roster-sheets.iam.gserviceaccount.com`, which has no project
roles and opens only sheets shared with it. Its JSON key is the Cloudflare secret `GOOGLE_SHEETS_KEY`.
