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

## Access Claude has (cloud environment "RyanCloud")

- **Cloudflare:** an API token is saved as a network secret for `api.cloudflare.com`. Call the API directly; the proxy adds the token. The account is "Info@hyderabadchristiancenter.com's Account" and the Worker is `hcc-roster`.
- **Google Cloud / Firebase:** the robot `roster-sheets@hcc-roster-sheets.iam.gserviceaccount.com` has Owner on `hcc-follow-up-72300`, the Firebase project behind Roster sign-in. That project is owned by info@hyderabadchristiancenter.com.
  - Its private key is in the env var `GOOGLE_SA_PRIVATE_KEY`, as one line with literal `\n`. Build a key JSON in `/tmp` (mode 600) and run `gcloud auth activate-service-account`. Delete the file afterwards, and never print the key or commit it.
  - Unset `CLOUDSDK_AUTH_ACCESS_TOKEN` first, and set `CLOUDSDK_CORE_DISABLE_PROMPTS=1`.
  - Use `--billing-project=hcc-follow-up-72300` with gcloud, or the header `x-goog-user-project: hcc-follow-up-72300` with REST. The robot's home project has those APIs off.
