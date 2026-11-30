# WhatsApp reminders: setup

Roster sends each person who serves a WhatsApp reminder through the official WhatsApp Cloud API (Meta):

- **Wednesday 08:00** (India time) for Wednesday evening.
- **Saturday 19:30** for Sunday morning and Sunday evening, in one message.

The code is in `src/wa.js`. The timer is under `triggers` in `wrangler.jsonc`. The admin screen is More > WhatsApp reminders.

Meta charges for each reminder: a "utility" template, about ₹0.12 each in India. Replies to people who message the number are free. Meta needs a card on file.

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
5. In **WhatsApp Manager > Message templates**, choose **Create template**:
   - Category: **Utility**.
   - Name: `serve_reminder`.
   - Language: **English** (code `en`).
   - Body, exactly:

     ```
     Hi {{1}}, this is HCC Roster with a reminder. You're serving {{2}}: {{3}}. Open {{4}} to see details or ask for cover.
     ```

   - Sample values:
     - {{1}} `Ravi`
     - {{2}} `tomorrow (Sunday 6 Dec)`
     - {{3}} `Sunday Morning: Usher, Ushers, arrive 9:30 AM, starts 10:00 AM`
     - {{4}} `https://hcc-roster.flat-glade-359b.workers.dev/vol/sched`
   - Submit. Approval usually takes minutes to a day.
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

- `WA_TEMPLATE`: if the template has another name.
- `WA_LANG`: if it isn't `en`.
- `WA_GRAPH`: the API version, default `v27.0`.

## 4. Webhook (delivery receipts)

In the Meta app, open **WhatsApp > Configuration > Webhook** and choose **Edit**:

- Callback URL: `https://hcc-roster.flat-glade-359b.workers.dev/api/wa/hook`
- Verify token: the same text as `WA_VERIFY_TOKEN`.

Then **Verify and save**. Under **Webhook fields**, subscribe to **messages**.

Switch the app to **Live** (top of the app dashboard). Meta asks for a privacy policy link; the church website's privacy page will do.

## 5. In Roster

1. Go to **More > WhatsApp reminders**. It should no longer say "Not set up yet".
2. **Send a test** to your own WhatsApp number. You should get the reminder.
3. Check who will get the next Wednesday and Saturday messages, and who won't and why.
4. Add the missing phone numbers on each person's page.
5. Switch **Send reminders** on.

## If something goes wrong

The admin screen shows each message: sent, delivered, read, or failed with Meta's reason.

| Error | Meaning | What to do |
|---|---|---|
| 132001 | Template not found or not approved | Check the name and language in steps 2.5 and 3 |
| 131026 | That number isn't on WhatsApp | Check the number on the person's page |
| 190 or 401 | Token expired or wrong | Make a new one, step 2.6 |
| 131048 / 131049 | Meta limited the number | Wait a day; keep messages to rostered people only |

If there is no connection or Meta is busy, Roster tries again a minute later, up to three times. Other failures stay failed: fix the cause, then use **Send … now** on the admin screen. It sends only to the people who haven't had that reminder. Nobody gets the same reminder twice.

People can turn reminders off in **More > Notifications > WhatsApp reminders**. Replies sent to the number are not read by Roster.
