# Google Sheet sync: setup

Roster can sync with your own Google Sheet, **HCC Roster**
(https://docs.google.com/spreadsheets/d/1EurMUiLd2psZQgiEMoxImnNgFv7eFlw5cZgK_lMByFc/edit). Roster reads the sheet as it is laid out now and never rearranges it.

What Roster syncs:

- The tabs **Sun AM**, **Sun PM** and **Wed PM**: the name under each date, for each team and role row.
- The **Cleanup** tab: the "Deepak & Prasanna" names for each Saturday (only when Roster has a Saturday cleanup service).
- Only today and later. Past dates are never read or written.

What Roster never touches: the People, Roles, Services, Job Cards, Blockouts and Status tabs. Roster doesn't read them or write to them.

How it works:

- **Compare only** (the start). Roster reads the sheet and lists where it and Roster differ, for example "Sheet: Mona · Roster: Gracie". You pick **Use sheet** or **Use Roster** for each one. Nothing else changes, in Roster or in the sheet.
- **Two-way** (after the differences are settled). Every 5 minutes, changes made in the sheet come into Roster, and changes made in Roster go into the sheet.
  - A change from the sheet is a **draft**. Nobody is told until someone taps **Publish** in Roster. WhatsApp reminders skip drafts.
  - When the sheet and Roster both changed the same spot, **Roster's name is kept**. The sheet's name is kept in a note on the cell, and it shows in Roster under **Needs a look**.
  - A name Roster doesn't know (a typo) or a formula is **not saved**. The cell gets a note saying why.
  - If more than 15 cells change at once (a paste or a sort, for example), Roster holds them back and asks you: **Bring in** or **Ignore**.
  - A new date in Roster after the sheet's last date gets a new column at the right end.
  - Rows are never added, moved or deleted. Rows Roster can't match (for example Accounting) are listed and left alone.
- Before Roster writes to a tab for the first time, it saves a hidden copy named "Roster backup <tab> <date>".
- Roster writes only names and its own notes (they start with "Roster:"). It never writes phone numbers or emails into the sheet.
- Every sync is listed under **History**, and you can **Undo** one that brought changes in.

Who can see the names: anyone you share the sheet with sees every team's names. Roster already shows these names to everyone in the app.

The code is in `src/sheets.js`. It uses a Google "service account": a robot Google address that can open only the sheets you share with it.

---

## Steps

Do one step, then report back.

### 1. Turn on the Google Sheets API

Sign in to Google as info@hyderabadchristiancenter.com. Open https://console.cloud.google.com/apis/library/sheets.googleapis.com?project=hcc-follow-up-72300 and click **Enable**.

If Google says you have no access to that project, make a new free project at https://console.cloud.google.com/projectcreate named `hcc-roster-sheets`. Then use `hcc-roster-sheets` in place of `hcc-follow-up-72300` in every link below.

### 2. Make Roster's robot address

Open https://console.cloud.google.com/iam-admin/serviceaccounts/create?project=hcc-follow-up-72300.

- Name: `roster-sheets`.
- Click **Create and continue**.
- Skip the roles: give it none.
- Click **Done**.

### 3. Make its key

Open https://console.cloud.google.com/iam-admin/serviceaccounts?project=hcc-follow-up-72300 and click **roster-sheets**. Then click **Keys > Add key > Create new key > JSON > Create**. A `.json` file downloads.

Keep this file secret. Anyone who has it can edit every sheet shared with Roster.

If Google says key creation is blocked by a policy, stop here and report back. Someone with the **Organization Policy Administrator** role must turn the policy off for this project only:

- https://console.cloud.google.com/iam-admin/orgpolicies/iam-disableServiceAccountKeyCreation?project=hcc-follow-up-72300 (**Manage policy > Override parent's policy > Off**).
- In newer Google Workspace accounts, also https://console.cloud.google.com/iam-admin/orgpolicies/iam-managed-disableServiceAccountKeyCreation?project=hcc-follow-up-72300.
- A Workspace super admin doesn't have that role by default. They add it to themselves at https://console.cloud.google.com/iam-admin/iam (pick the organization at the top, then **Grant access**).

The quick way around it: sign in with a personal Gmail account (it has no organization, so no policy), and do steps 1 to 3 in a new project made at https://console.cloud.google.com/projectcreate.

### 4. Put the key into Cloudflare

Open https://dash.cloudflare.com/?to=/:account/workers/services/view/hcc-roster/production/settings and go to **Variables and Secrets > Add**.

- Type: **Secret**.
- Name: `GOOGLE_SA_KEY`.
- Value: open the `.json` file in a text editor, copy all of it, and paste it.
- Click **Deploy**.

Then delete the `.json` file from Downloads and empty the Bin.

### 5. Check Roster sees the key

Open https://hcc-roster.flat-glade-359b.workers.dev/admin/more/sheetAdmin (or Roster > More > **Google Sheet**). The "Not set up yet" card must be gone, and Roster's Google address must show. It ends in `.iam.gserviceaccount.com`. Tap **Copy**.

### 6. Share your sheet with Roster

Open https://docs.google.com/spreadsheets/d/1EurMUiLd2psZQgiEMoxImnNgFv7eFlw5cZgK_lMByFc/edit, signed in as the sheet's owner. Click **Share**.

- Paste Roster's address.
- Choose **Editor**.
- Untick **Notify people**.
- Click **Share**.

While the Share box is open, click the gear icon and untick **Editors can change permissions and share**. Roster can't see who the sheet is shared with, so this keeps the list in your hands. Help: https://support.google.com/docs/answer/2494822.

If Google says it can't share outside your organization: the church's Google Workspace blocks sharing with outside addresses, and the robot address counts as outside. A Workspace admin can allow it at https://admin.google.com under **Apps > Google Workspace > Drive and Docs > Sharing settings**.

### 7. Connect it in Roster

Open https://hcc-roster.flat-glade-359b.workers.dev/admin/more/sheetAdmin (or Roster > More > **Google Sheet**), paste the sheet's link, and tap **Connect**.

Roster shows the tabs it found: "Found: Sun AM, Sun PM, Wed PM, Cleanup. Not synced: People, Roles, Services, Job Cards, Blockouts, Status." It starts in **Compare only**. Nothing is written anywhere yet.

### 8. Settle the differences

Still in **Google Sheet** (https://hcc-roster.flat-glade-359b.workers.dev/admin/more/sheetAdmin), go through **Differences**. For each one, tap **Use sheet** or **Use Roster**. **Use sheet for all** and **Use Roster for all** do them all at once.

- **Use sheet** puts the name into Roster as a draft. Publish it in Roster's Schedule as usual.
- **Use Roster** writes Roster's name into that cell of the sheet.

Also look at **Needs a look**. It lists rows and dates Roster can't match, and names Roster doesn't know.

### 9. Turn on Two-way

In **Google Sheet** (https://hcc-roster.flat-glade-359b.workers.dev/admin/more/sheetAdmin), choose **Two-way** and confirm. If any differences are left, Roster asks whether Roster's names should win them. The confirm says how many of them would empty a name in the sheet.

In Two-way, a spot the sheet and Roster were never in step on (a new date or a new spot) is never written over: if Roster's spot is open the sheet's name comes in as a draft, and if both have a different name it waits under **Differences** for you.

Then test it:

1. In the sheet, change one name a few weeks ahead. In Roster, tap **Sync now**. The change must show in Roster's schedule as a draft.
2. In Roster, change a different spot, then tap **Sync now**. The sheet cell must change.
3. Try **Undo** on the first change under **History**.
4. Publish in Roster as usual.

### 10. Optional: only leaders edit their own team's rows

In **Google Sheet** (https://hcc-roster.flat-glade-359b.workers.dev/admin/more/sheetAdmin), tap **Who can edit** and turn on **Only team leaders edit their rows**. It takes effect in Two-way.

- Roster protects each team's rows from today's date on. Only Roster, the admins and that team's leaders can edit them.
- Roster uses the emails saved in Roster. The screen lists the leaders who have no email saved: they can't edit until you add one, and the email must be a Google account.
- Leaders must also be shared on the sheet as Editor (step 6).
- The sheet's owner can always edit everything. That's a Google rule.
- Team leaders see **Open the roster sheet** in Roster's More.

---

## If something goes wrong

- **Undo** one sync under **History**. The changes were drafts, so nobody was told.
- Switch back to **Compare only**: Roster stops writing at once.
- **Disconnect**: Roster stops reading and writing. The sheet stays as it is.
- In the sheet: **File > Version history** shows every change, and the hidden "Roster backup" tabs hold the sheet as it was before Roster's first write (**View > Hidden sheets** shows them).
- Delete the `GOOGLE_SA_KEY` secret in Cloudflare (step 4 link): all of Roster's Google access stops.
- "Can't open the sheet": after 3 failures in a row the sync pauses. Check the sheet is still shared with Roster's address, then tap **Start syncing again**.
- "Stopped after 3 failed syncs. Google said: ...": Google refused Roster's changes 3 times in a row. Read what Google said, fix it in the sheet (for example a cell someone protected), then tap **Start syncing again**.
- "Roster's key can't be read": the secret was pasted cut short. Paste the whole JSON file again (step 4).
- "Google refused Roster's key": the key was deleted or is wrong. Make a new one (step 3), replace the secret (step 4), and delete the old key on the **Keys** page.

## For developers

- Settings: the secret `GOOGLE_SA_KEY` (the whole JSON key file). `GOOGLE_TOKEN_URL` and `GOOGLE_SHEETS_BASE` only point local tests at a fake Google; never set them in Cloudflare.
- The sync runs inside the RosterStore Durable Object (`sheetOp`), from its own cron `*/5 * * * *` (`wrangler.jsonc`), and from the admin screen.
- Routes (admins only, except `/api/sheet/link` for team leaders): `GET`/`PUT /api/sheet`, `POST /api/sheet/connect`, `/sync`, `/resolve`, `/held`, `/issue`, `/undo`, `/disconnect`, `GET /api/sheet/link`.
- Tests: `test/sheets.test.mjs` (with a fake Google).
