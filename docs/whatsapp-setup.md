# WhatsApp reminders: setup

Roster sends each person who serves a WhatsApp reminder through the official WhatsApp Cloud API (Meta), at the times set in Roster under **More > Messages & alerts > WhatsApp reminders**. Each reminder says which services, which teams and when (the same day, the day before, 2, 3 or 7 days before at a time, or a number of hours before the arrive time). You can have up to 10. Reminders due at the same time go out as one message per person.

The two reminders Roster starts with are the ones it always sent:

- **Wednesday evening**: the same day at 8:00 AM (India time).
- **Sunday services**: the day before at 7:30 PM, for Sunday morning and Sunday evening in one message.

The code is in `src/wa.js`. Roster checks every 15 minutes for reminders that are due (`triggers` in `wrangler.jsonc`). If it misses a time, it still sends up to 2 hours late, but never after the person's arrive time; after that the send shows as "Missed" in Past sends.

Meta charges for each reminder: a "utility" template, about ₹0.12 each in India. Replies to people who message the number are free. Meta needs a card on file.

## For testing: the Baileys bridge

Until the Cloud API is set up, the reminders can go out from a spare WhatsApp number through `wa-bridge/bridge.js`. It uses [Baileys](https://baileys.wiki), an unofficial WhatsApp Web client. Roster works out who gets what and when; the bridge, running on a computer that stays on, collects the reminders and sends them one every 20 to 45 seconds.

WhatsApp's terms don't allow unofficial clients and can ban the number. Use a spare number, never the church's main one.

1. Make a long random token on your Mac:

   ```
   openssl rand -hex 24
   ```

2. In Cloudflare (**Workers & Pages > hcc-roster > Settings > Variables and Secrets**), add it as a **Secret** named `WA_BRIDGE_TOKEN`.
3. In Terminal, save the token in the `wa-bridge` folder, putting your token in place of PASTE_TOKEN. Use Terminal, not TextEdit or Finder, which can't save this file correctly:

   ```
   cd wa-bridge
   echo "WA_BRIDGE_TOKEN=PASTE_TOKEN" > .env
   ```

4. Run:

   ```
   cd wa-bridge
   npm install
   node bridge.js
   ```

5. Scan the QR code with the spare phone: **WhatsApp > Settings > Linked devices > Link a device**.
6. In Roster, open **More > Messages & alerts > WhatsApp reminders**. It shows "Baileys bridge (testing)" and "Running, WhatsApp connected".
7. **Send a test** to your own number. Then switch **Send reminders** on.

The bridge must be running at the times set in Roster under More > Messages & alerts > WhatsApp reminders, and the Mac must not be asleep. Reminders wait for it if it is off, and are dropped once the arrive time has passed. Run only one bridge at a time. It sends at most 80 messages a day. If the computer stops, run `node bridge.js` again: it never sends the same reminder twice.

When the Cloud API is set up too, the admin screen lets you choose which one sends.

## 1. The number

1. Use a SIM that is **not** on WhatsApp.
2. If the spare SIM has WhatsApp, delete that account first: WhatsApp > Settings > Account > Delete account.
3. Keep the SIM active. It receives the one-time code.

## 2. Meta

1. Go to https://business.facebook.com and create a business portfolio for the church.
2. Go to https://developers.facebook.com/apps, then **Create app** > **Business** > add the **WhatsApp** product. Connect it to the church's business portfolio.
3. Under **WhatsApp > API Setup**, choose **Add phone number** and enter the spare SIM's number.
   - Display name: `HCC Roster`. Meta approves the name.
   - Verify the number with the code Meta texts to it.
   - Copy the **Phone number ID** (the long number on that page, not the phone number). This is `WA_PHONE_ID`.
4. In **WhatsApp Manager > Payment settings**, add a card.
5. In **WhatsApp Manager > Message templates** (https://business.facebook.com/wa/manage/message-templates/), create **two** templates. A reminder covers one service (Wednesday) or two (Sunday morning and evening), and a template can't put a new line inside a filled-in value, so each service line is its own line in the template.

   For both: Category **Utility**, Language **English** (code `en`), and one **Visit website** button, **Static** URL: `See More Details` → `https://roster.hyderabadchristiancenter.com`

   **`serve_reminder`**, body exactly:

     ```
     Hi {{1}}, this is HCC Roster with a reminder.
     You're serving {{2}}:
     {{3}}
     To see more details or ask for cover, tap below.
     ```

   Sample values:
     - {{1}} `Ravi`
     - {{2}} `today (Wednesday 2 Dec)`
     - {{3}} `Wednesday Evening: Usher, Ushers | Please arrive 7:00 PM, starts 8:00 PM`

   **`serve_reminder_3`**, body exactly:

     ```
     Hi {{1}}, this is HCC Roster with a reminder.
     You're serving {{2}}:
     {{3}}
     {{4}}
     To see more details or ask for cover, tap below.
     ```

   Sample values:
     - {{1}} `Ravi`
     - {{2}} `tomorrow (Sunday 6 Dec)`
     - {{3}} `Sunday Morning: Usher, Ushers | Please arrive 9:30 AM, starts 10:00 AM`
     - {{4}} `Sunday Evening: Altar Worker (Man), Altar Workers | Please arrive 5:30 PM, starts 6:00 PM`

   Submit both. Approval usually takes minutes to a day. Two spots at the same service share one line, joined by " & ".
6. Create a token that does not expire:
   1. Go to **Business settings > Users > System users > Add**, with role Admin.
   2. Choose **Assign assets**: the app (full control) and the WhatsApp account (full control).
   3. Choose **Generate new token**:
      - App: this app.
      - Expiry: **Never**.
      - Permissions: `whatsapp_business_messaging` and `whatsapp_business_management`.
   4. Copy the token. This is `WA_TOKEN`.
7. Open **App settings > Basic** and copy the **App secret**. This is `WA_APP_SECRET`.

## 3. Cloudflare

Go to https://dash.cloudflare.com, then **Workers & Pages > hcc-roster > Settings > Variables and Secrets**. Add each of these as type **Secret**. Secrets stay when the app is redeployed.

| Name | Value |
|---|---|
| `WA_TOKEN` | the token from step 2.6 |
| `WA_PHONE_ID` | the Phone number ID from step 2.3 |
| `WA_APP_SECRET` | the App secret from step 2.7 |
| `WA_VERIFY_TOKEN` | any long random text you make up, for step 4 |

Optional, also as type **Secret** (a plain-text value would be removed the next time the app is deployed):

- `WA_TEMPLATE_1`, `WA_TEMPLATE_2`: if the templates have other names.
- `WA_LANG`: if it isn't `en`.
- `WA_GRAPH`: the API version, default `v27.0`.

## 4. Webhook (delivery receipts)

In the Meta app, open **WhatsApp > Configuration > Webhook** and choose **Edit**:

- Callback URL: `https://hcc-roster.flat-glade-359b.workers.dev/api/wa/hook`
- Verify token: the same text as `WA_VERIFY_TOKEN`.

Then **Verify and save**. Under **Webhook fields**, subscribe to **messages**.

Switch the app to **Live** (top of the app dashboard). Meta asks for a privacy policy link; the church website's privacy page will do.

## 5. In Roster

1. Go to **More > Messages & alerts > WhatsApp reminders**. It should no longer say "Not set up yet".
2. **Send a test** to your own WhatsApp number. You should get the reminder.
3. Under **Coming up**, tap each send to check who will get it, and who won't and why. Tap a reminder to change its services, teams or time.
4. Add the missing phone numbers on each person's page.
5. Switch **Send reminders** on.

## If something goes wrong

Under **Past sends**, tap a send, then a person: it shows the exact message they got, and when it was sent, delivered and read, or why it failed.

| Error | Meaning | What to do |
|---|---|---|
| 132001 | Template not found or not approved | Check the name and language in steps 2.5 and 3 |
| 131026 | That number isn't on WhatsApp | Check the number on the person's page |
| 190 or 401 | Token expired or wrong | Make a new one, step 2.6 |
| 131048 / 131049 | Meta limited the number | Wait a day; keep messages to rostered people only |

If Meta is busy, Roster tries again a minute later, up to three times. If Meta doesn't answer at all, the message shows as "Not sure": Meta may have sent it, so Roster doesn't send it again. Other failures stay failed: fix the cause, then open that send in **Past sends** and tap **Send again to … failed**. It sends only to the people whose message failed and whose arrive time hasn't passed. To send a coming reminder early, open it under **Coming up** and tap **Send these now**. Nobody gets the same reminder twice.

People can turn reminders off in **More > Notifications > WhatsApp reminders** (admins: More > Messages & alerts > Notifications). Replies sent to the number are not read by Roster.

## Gap alerts (empty spots)

A set number of days before each published service (3 by default; 1 to 14), each team leader whose team still has empty spots gets one WhatsApp for that service, with a link to it in Roster:

```
Roster alert: Sunday Morning, Sun 20 Dec: Media still needs Sound, Lights. Fill them: https://hcc-roster.flat-glade-359b.workers.dev/admin/sched?... Open Roster to check.
```

It uses the same `roster_alert` template as the alerts below, so there is nothing new to set up in Meta. It goes out once per service per team, between 9:00 AM and 9:30 PM India time, and only while **Send reminders** is on. Draft and cancelled services never send one. A leader with no usable number is skipped. Switch it on or off and pick the days in **More > Messages & alerts > WhatsApp reminders > Gap alerts**; the last sends and who was skipped show there too. The code is in `src/gapalert.js`.

## Alerts

Roster sends the admins you pick a WhatsApp when something breaks: sign-in, saving, the reminders or the nightly backup. The code is in `src/alerts.js`. There is no email: the church's domain isn't on Cloudflare and there is no mail provider.

What Roster watches:

| Alert | When |
|---|---|
| Reminder clock | The 15-minute heartbeat hasn't run for more than 45 minutes |
| WhatsApp reminders | The last reminder send had failures |
| WhatsApp key | Meta says the token or the account is broken (190, 131xxx account errors) |
| Saving | Saving the roster failed more than 3 times in 15 minutes |
| Sign-in | Sign-in failed on Roster's side more than 3 times in 15 minutes |
| Errors | Roster hit more than 5 errors in 15 minutes |
| Nightly backup | The backup failed, or there has been none for more than 26 hours |

Each alert is sent at most once every 6 hours while it stays broken, and once more ("fixed: …") when it recovers. Every alert also shows in Roster: a red banner on the admin's Dashboard, and the list under **More > Messages & alerts > Alerts**.

If the WhatsApp key itself is broken, the alert can't go out on WhatsApp. It still shows in Roster.

### The template

A message Roster starts needs an approved template. Roster can ask Meta for it: open **More > Messages & alerts > Alerts** and tap **Create template**. The status shows there (Pending, Approved or Rejected). Approval usually takes minutes, up to a day.

If **Create template** shows an error, make it by hand:

1. Go to https://business.facebook.com/wa/manage/message-templates/ and choose **Create template**.
2. Category **Utility**, name `roster_alert`, language **English** (code `en`).
3. Body, exactly:

   ```
   Roster alert: {{1}}. Open Roster to check.
   ```

4. Sample value for {{1}}: `saving failed 4 times in 15 minutes`
5. No header, footer or buttons. Submit.
6. In Roster, open **More > Messages & alerts > Alerts** and tap **Check status**.

Roster finds the WhatsApp Business Account from the token (`WA_TOKEN`). The token needs the `whatsapp_business_management` permission (step 2.6). If Roster says it can't find the account, add its ID as a **Secret** named `WA_WABA_ID` in Cloudflare (step 3). The ID is in https://business.facebook.com/settings/whatsapp-business-accounts/ next to the account's name.

### Who gets them

In **More > Messages & alerts > Alerts**, under **Who gets them**, switch on each admin who should get alerts. An admin can be picked only if their Roster page has a WhatsApp or phone number that WhatsApp can use (the same rule as the reminders). Then tap **Send a test alert**.
