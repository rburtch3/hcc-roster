# Working with the owner (Ryan, "Burner")

## How to answer

- Short answers, caveman style, unless he says "normal mode".
- When giving instructions to build or set something up, give one step at a time and stop, so he can do it, troubleshoot and report back.
- **Every instruction that sends him to a website or a settings page includes a clickable link to that exact page** (full https URL), not only a menu path. When the exact page needs a login or an ID that isn't known, link the closest page that is sure to work and give the menu path from there.
- Always call the app "Roster", never "Rota".

## How changes go live

- Work on a branch and test. When every test passes, go live without asking (owner, Dec 2: "auto go live after tests pass"). Afterwards, send him the live link and pictures. If any test fails, don't go live: fix it, or tell him what's blocked.
- Pushing to `main` deploys (Cloudflare Workers Builds).
- Non-`main` branch builds show "failure"; that's normal.
- Before each go-live, save the current `main` as a `good-YYYY-MM-DD[x]` branch for rollback.

## Facts

- Live app: https://hcc-roster.flat-glade-359b.workers.dev
- WhatsApp reminders use the official WhatsApp Cloud API (`src/wa.js`); setup is in `docs/whatsapp-setup.md`.
