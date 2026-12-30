# Setup: accounts, credentials and go-live

This is everything needed to take the code live. Steps marked **(you)** need the
clinic or CodeSkate owner; the rest is done by the developer.

## 1. Accounts to create

| # | Account | Who | Why | Cost |
|---|---|---|---|---|
| 1 | **Cloudflare** (dash.cloudflare.com) | you | Hosts both websites, the API, the database (D1), the file storage (R2) and the reminder cron | Free tier |
| 2 | **Domain `dspneurocenter.in`** | you | Google Business Profile already links to this domain, and it is currently unregistered. Buy it from GoDaddy, Hostinger, BigRock or Namecheap (Cloudflare Registrar does not sell `.in`), then change its nameservers to the two Cloudflare gives you | ~₹800–1,200 / year |
| 3 | **Meta Business portfolio for the clinic** (business.facebook.com) | clinic | The clinic's WhatsApp account lives in the clinic's own portfolio, not in CodeSkate's | Free |
| 4 | **WhatsApp number** | clinic | Either the existing WhatsApp Business app number (coexistence), or a number that is not on WhatsApp (new SIM / landline) | ₹0 or ~₹160 / month for a SIM |
| 5 | **Payment method in WhatsApp Manager** | clinic | Meta bills the clinic directly for template messages (Tech Providers cannot share a credit line) | ~₹0.115 + GST per reminder |

No SMS/DLT account is needed: confirmations and reminders go over WhatsApp.

## 2. Credentials the developer needs

Share these privately (not in chat history or email threads that others read).

**Cloudflare**
- Add the developer as a member of the Cloudflare account (*Manage account → Members*) with the
  *Administrator* role, **or** create an API token with these permissions and share it:
  - Account · Workers Scripts · Edit
  - Account · Workers R2 Storage · Edit
  - Account · D1 · Edit
  - Account · Cloudflare Pages · Edit
  - Zone · Workers Routes · Edit (zone: dspneurocenter.in)
  - Zone · DNS · Edit (zone: dspneurocenter.in)
- The **Account ID** (right sidebar on the Cloudflare dashboard).

**CodeSkate Meta app (Tech Provider)**
- `META_APP_ID` and `META_APP_SECRET` of the CodeSkate app (*App settings → Basic*).
- A new **Embedded Signup configuration** for the clinic: *WhatsApp → Embedded Signup Builder* →
  create a configuration → copy its **Configuration ID** (`META_ES_CONFIG_ID`).
  Permissions: `whatsapp_business_management`, `whatsapp_business_messaging`.
- In *App settings → Basic → App domains* add `portal.dspneurocenter.in`, and in
  *Facebook Login for Business → Settings → Allowed domains for the JavaScript SDK* add
  `https://portal.dspneurocenter.in`. The Connect button on the portal will not open otherwise.

**People**
- Name and mobile number of the first admin (and the doctor, if different). Their temporary
  passwords are generated and shown once.

The developer generates two more secrets itself: `TOKEN_ENCRYPTION_KEY` (encrypts the WhatsApp
token at rest) and `WHATSAPP_VERIFY_TOKEN` (webhook handshake).

## 3. How WhatsApp works with the CodeSkate Tech Provider app

```
Patient ──books on website──▶ API (Cloudflare Worker) ──▶ D1 database
   │                                   ▲
   └─ taps "Confirm on WhatsApp" ──▶ Meta ──webhook (override)──┘
                                        ▲
             reminders (cron, every 15 min) ── Graph API ──┘
```

1. **Connect (one time, ~5 minutes).** Admin opens *Portal → Settings → WhatsApp → Connect with
   Facebook*. This is Meta's Embedded Signup running under the CodeSkate app. The clinic owner
   logs in with Facebook, picks or creates the clinic's business portfolio, and adds the number.
   - *Existing WhatsApp Business app number*: choose that option; the phone app keeps working.
   - *New number*: choose a 6-digit PIN in the portal first; Meta verifies the number by SMS or call.
2. **What the API does on connect** (`apps/api/src/routes/whatsapp.ts`):
   exchanges the signup code for a business token, registers the number (cloud-API numbers only),
   then calls `POST /{waba-id}/subscribed_apps` with `override_callback_uri`
   = `https://dspneurocenter.in/api/whatsapp/webhook`.
   The override sends only this clinic's events to this API; CodeSkate's own webhook keeps working.
   The token is stored AES-256-GCM encrypted.
3. **Templates.** Click *Submit templates* once. Six Hindi utility templates are created
   (`dsp_booking_confirmed`, `dsp_reminder_tomorrow`, `dsp_reminder_today`, `dsp_followup_due`,
   `dsp_followup_missed`, `dsp_followup_validity`). Meta usually approves them within minutes to a day.
4. **Booking verification (free).** After booking, the patient taps *Confirm on WhatsApp*; WhatsApp
   opens with `… कोड: K7M2QX` typed in. When the message arrives, the webhook checks that the sender's
   number matches the booking, marks it confirmed, records WhatsApp opt-in and replies with the token.
   That reply is inside the 24-hour customer-service window, so Meta does not charge for it.
5. **Reminders (paid templates, ~₹0.115 each).** Day-before reminder at 6 pm, optional same-day
   reminder, follow-up reminder before the date the doctor sets, and a missed-follow-up nudge.
   Each one is re-checked right before sending and skipped if the booking was cancelled or the
   patient already booked again. All of this can be switched on/off in *Settings → Reminders*.
6. **Business verification.** Until the clinic's portfolio is verified by Meta, it can start
   conversations with 250 unique people per 24 hours. Verify with the clinic registration,
   GST or Udyam certificate when convenient.

**Privacy note.** Clinic messages pass through the CodeSkate Meta app, so CodeSkate acts as a data
processor for the clinic. Keep a short data-processing agreement between CodeSkate and the clinic.

## 4. Deploy (developer)

```bash
npm install
npx wrangler login                       # or export CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID

# Database and storage
npx wrangler d1 create dsp_neuro         # put the id into apps/api/wrangler.toml
npx wrangler r2 bucket create dsp-neuro-records
npm run db:migrate:remote -w @dsp/api

# Secrets
cd apps/api
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put TOKEN_ENCRYPTION_KEY
node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))" | npx wrangler secret put WHATSAPP_VERIFY_TOKEN
npx wrangler secret put META_APP_ID
npx wrangler secret put META_APP_SECRET
npx wrangler secret put META_ES_CONFIG_ID

# Uncomment `routes` in wrangler.toml, then:
npx wrangler deploy
node scripts/create-admin.mjs --name "Dr. Deepak Singh Panwar" --username drdeepak --phone 94101XXXXX --role doctor --remote
cd ../..

# Websites (Cloudflare Pages)
npm run build
npx wrangler pages deploy apps/website/dist --project-name dsp-website
npx wrangler pages deploy apps/portal/dist  --project-name dsp-portal
```

In the Cloudflare dashboard attach custom domains: `dspneurocenter.in` (and `www`) → `dsp-website`,
`portal.dspneurocenter.in` → `dsp-portal`. The Worker routes send `/api/*` on both hosts to the API,
so cookies stay first-party and no CORS is needed.

**Backups.** D1 keeps point-in-time recovery (Time Travel: 7 days on the free plan, 30 on paid). The
nightly encrypted backup outside Cloudflare is described in [Backups & monitoring](#4j-backups--monitoring).
Files in R2 are never deleted by the app; "Archive" only hides them.

## 4b. Current live deployment (before the domain is attached)

| Part | Address |
|---|---|
| Patient website | https://dsp-website-ds4.pages.dev |
| Staff portal | https://dsp-portal-95g.pages.dev |
| API Worker | https://dsp-neuro-api.dspneurocenterhld.workers.dev |

The Pages sites forward `/api/*` to the Worker with a small function (`apps/*/functions/api/[[path]].ts`) and a service binding.
When `dspneurocenter.in` is on Cloudflare: uncomment `routes` in `apps/api/wrangler.toml`, set `PUBLIC_SITE_URL` / `PORTAL_URL`
to the real hosts, redeploy the Worker, attach the custom domains to the two Pages projects, and delete the two `functions/` folders.
Meta secrets are set (CodeSkate app, Embedded Signup config `4111602345799200`). For the Connect button to open on the temporary portal, `dsp-portal-95g.pages.dev` must be in the CodeSkate app's App domains and *Allowed domains for the JavaScript SDK*; the webhook override points to `https://dsp-website-ds4.pages.dev/api/whatsapp/webhook` until the domain is attached (reconnect WhatsApp after the domain switch so the override URL updates).

## 4b-1. Live domain (dspneurocenter.com)

- Bought at Namecheap, nameservers `guy.ns.cloudflare.com` / `princess.ns.cloudflare.com`.
- Cloudflare DNS: `dspneurocenter.com` and `www` → CNAME `dsp-website-ds4.pages.dev` (proxied); `portal` → CNAME `dsp-portal-95g.pages.dev` (proxied). Mail forwarding records (MX/TXT) from Namecheap left as they were.
- Pages custom domains: `dspneurocenter.com`, `www.dspneurocenter.com` → dsp-website; `portal.dspneurocenter.com` → dsp-portal. Each Pages project forwards `/api/*` to the Worker, so no Worker routes are needed.
- Worker vars: `PUBLIC_SITE_URL = https://dspneurocenter.com`, `PORTAL_URL = https://portal.dspneurocenter.com`. The old pages.dev addresses still work (links already sent, webhooks).
- Always Use HTTPS is on. Optional: Rules → Redirect Rules → "www to apex" (301 to `https://dspneurocenter.com${path}`).
- Bot check: keep it off for `/api/*` (Razorpay and Meta webhooks, the portal's background calls). See chat notes / Security → WAF custom rules.

## 4c. How patients get back to their token

1. **WhatsApp:** after the patient confirms, the reply contains the token, time and private booking link.
2. **Same phone:** every booking (and every booking link opened) is saved in the browser; *My booking* lists them.
3. **Any phone, no WhatsApp needed:** *My booking → Booking ID* + mobile number opens the booking.
4. **WhatsApp login:** once WhatsApp is connected and the `dsp_login_otp` authentication template is approved,
   *My booking* also offers mobile number + WhatsApp code; the patient stays signed in for 30 days and sees all bookings on that number.
5. **Calendar:** the ticket page has *Add to calendar* (.ics with a 2-hour alarm).

## 4d. Online OPD fee (Razorpay)

1. Create a Razorpay account for the clinic (razorpay.com → Sign up) and finish KYC (PAN, bank account, clinic address proof). Payments settle to that bank account.
2. Dashboard → Account & Settings → API Keys → Generate **Live** key. Copy the Key ID (`rzp_live_…`) and Key Secret.
3. Dashboard → Account & Settings → Webhooks → Add:
   - URL: `https://<website domain>/api/razorpay/webhook` (now `https://dsp-website-ds4.pages.dev/api/razorpay/webhook`)
   - Secret: any long random string
   - Events: `payment.captured`, `order.paid`, `payment.failed`, `qr_code.credited` (for the Razorpay QR at the counter)
4. Enter the keys in Portal → Settings → Services & fees → Razorpay keys (admin only; saved encrypted and checked with Razorpay before saving). Test mode keys (`rzp_test_…`) take no real money. Alternatively set the worker secrets (used only when nothing is saved in Settings):
   ```
   cd apps/api
   npx wrangler secret put RAZORPAY_KEY_ID
   npx wrangler secret put RAZORPAY_KEY_SECRET
   npx wrangler secret put RAZORPAY_WEBHOOK_SECRET
   ```
5. Portal → Settings → Services & fees: set the consultation fee, then turn on **Online OPD fee payment**.

Only consultations with a fee are payable online; follow-ups and tests are not. A paid booking is confirmed automatically. If a paid booking is cancelled the payment shows as **Refund due** in Reports → Collections, where an admin can refund it. At checkout the bill subtracts the online amount.

## 4e. Digital prescription

The doctor writes on the pad in Doctor console → Prescription. **Sign prescription** numbers it (`RX/26-27/0001`), saves it to the patient's file, sends the WhatsApp template `dsp_prescription_ready` (submit it in Settings → WhatsApp) and, if chosen, pops a **Print** card at reception. Pharmacy and test departments see it on their task. The letterhead text is in Settings → Prescription pad.

## 4f. More doctors

Staff → Add person → Doctor. Fill the letterhead (speciality, degrees, reg. no.), choose the rights (Visiting / Full), the referral fee (included in OPD, or a separate fee added to the same bill) and what of the patient file the doctor may open (all patients or only those sent to them; hide mobile, vitals, reports, other doctors' notes, tests or bills). The clinic's own doctor edits their letterhead from Staff → "My prescription letterhead". To give a doctor their own OPD, edit a service in Settings → Services and choose the doctor.

Referral: the doctor ticks "Refer to another doctor" in Finish (or reception uses "+ Department" → doctor). The referred doctor sees the patient under "Referred to you", taps "Call patient in" (reception is buzzed), writes their own prescription and finishes.

Prescription on WhatsApp: default "when the visit is over". One message per visit goes once no referral is open, nothing is unsigned and the patient has left the cabin. If forgotten, the 15-minute cron sends it 90 minutes after signing or after 7 pm. The desk card shows the status with "Send now" and "Send by hand".

## 4g. Pharmacy (Daksh Medical Store)

1. Pharmacy → Store & GST: GSTIN, drug licence numbers, pharmacist. These print on every bill.
2. Pharmacy → Stock → **Excel: import / download / clear** to bring in the current stock list (see 4l), or add medicines one by one.
3. Purchase entry for every distributor bill (batch, expiry, packs, free, rate, MRP).
4. Patients sent by the doctor appear on Counter → Make bill. Medicines come from the signed prescriptions, quantity from dose × days, batch first-to-expire. "Add to visit bill" puts the amount on the reception bill; or collect cash/UPI/card at the counter.
5. Order list → tick → purchase order → "Send to supplier" (WhatsApp) → "Goods received" opens purchase entry.
6. Reports: sales, GST (HSN-wise, credit notes deducted), expiry, stock value, Schedule H1 register.

## 4h. Tests and Lotus Diagnostic

- **Test list:** Settings → Tests & rates. 116 tests (Blood/Lab, X-ray, CT, MRI, USG, NCV/EMG/EEG; ECG is under Lab). Rates from the MRI rate card are filled in; the rest are blank, so the technician enters the amount and the last amount is suggested next time. "Ask Rt / Lt / Both" is on for one-side X-rays and joints. GST is 0% with SAC 9993 unless the CA says otherwise.
- **Doctor:** Investigations on the pad: type, or tap a group (Blood / X-ray / CT / MRI / USG / NCV) to tick through the whole list. Each test goes to its department when the doctor finishes.
- **Technician:** My tasks shows each test with an amount box (fixed rate pre-filled). "Add a test done here" adds e.g. MRI Contrast. "Test done" needs an amount for every test (0 if free).
- **Checkout:** the visit bill has one line per test. Saving it also makes the **Lotus Diagnostic bill** (`LD/26-27/0001`) for the test lines, with the visit discount shared in proportion. It prints as a *Bill of Supply* when all tests are at 0% GST, or a *Tax Invoice* with CGST/SGST otherwise. Print it, or send the patient a link on WhatsApp (`/lab-bill`). Physiotherapy and day-care stay on the clinic bill.
- **Lotus details:** Settings → Lotus Diagnostic (name, address, phones, GSTIN, note at the bottom).
- **Reports → Collections** lists the day's Lotus bills (already counted in the day total).

## 4i. Payment at the counter (UPI QR, Razorpay QR, cash, card)

- **Clinic UPI QR (no fee):** Settings → Payments → enter the clinic's UPI ID and check it with the ₹1 test QR. Reception and pharmacy then get **UPI QR**: a QR with the exact amount; tap **Received** once the soundbox or bank app shows the money (UTR optional).
- **Razorpay QR (confirms by itself, ~2% fee):** needs Razorpay keys, the **QR Codes** feature turned on by Razorpay support (Dashboard → Support → ask to enable "QR Codes" on the account), and the `qr_code.credited` webhook event. Then turn on "Offer Razorpay QR" in Settings → Payments. The QR is single-use for the exact amount and closes after 20 minutes; the bill saves by itself when the patient pays.
- **Cash, card, UPI (other):** as before. "UPI (other)" is for payments to the clinic's printed QR standee.

## 4j. Backups & monitoring

- **Nightly backup** (02:00 IST, GitHub Action `backup.yml`): the D1 database and every R2 file, encrypted, kept 30 days as a GitHub artifact. Needs the worker secret `BACKUP_TOKEN` and five GitHub secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `API_BASE`, `BACKUP_TOKEN`, `BACKUP_PASSPHRASE`). Setup, manual run and restore: [BACKUP.md](BACKUP.md).
- **Admin banner:** the portal warns the admin when reminders/cron stop, WhatsApp messages fail, or no backup ran for 2 days (`GET /api/system/status`).
- **Uptime alert:** a free UptimeRobot keyword monitor on `/api/health`; steps in [BACKUP.md → Monitoring](BACKUP.md#monitoring).

## 4k. Daily rules after the audit (tell the staff)

- **Send for tests:** Patients → open the patient → **Send for tests** (reception, doctors, admin). Pick tests, Rt/Lt/Both, "Referred by" (outside doctor's name prints on the Lotus bill). Uses today's visit if one is open, else makes a tests-only visit (token LAB-01, no consultation fee). The Desk "Arrived" card has the same button.
- **Tests:** technicians can **Remove** (with reason), move to **Another department**, or mark **Sample taken, report later**; those show under **Reports pending** until the report is uploaded and marked ready (the doctor gets "New results"). Share a report on WhatsApp from the patient file (link works 180 days).
- **Bill:** lines from tests, pharmacy and consultation are fixed; changing or removing one needs a reason. Discount needs a reason; reception can give up to 10% (Settings → Billing rules). UPI and card need the UTR / slip number. Only the admin cancels a bill; the visit then goes back to Checkout to bill again.
- **Complete without bill** when something was charged: admin only, with a reason. **Reports → Unbilled visits** lists them.
- **Day close:** Reports → Collections → Close day (reception), Pharmacy → Day close (pharmacy). After closing, only the admin can bill that day.
- **Firms:** DSP receipt lists clinic charges and "collected on behalf of" Lotus Diagnostic and Daksh Medical Store. **Reports → Firm settlement** shows what to transfer to each firm. Enter each firm's GSTIN (Settings → Lotus Diagnostic; Pharmacy → Store & GST, registration type Regular) and UPI IDs (Settings → Payments).
- **Online bookings:** WhatsApp consent is a separate tick. Unconfirmed bookings with WhatsApp consent are cancelled after 4 hours; bookings without it stay in "Unconfirmed" for reception to call.
- **Doctor leave:** Staff → doctor → Leave days. Holidays and leave days stop reminders; you can cancel that day's bookings with one WhatsApp each.
- **Phones:** each staff phone taps **Turn on alerts** once (web push for buzzes and new tasks).

## 4l. Pharmacy QR labels and barcodes (the simple flow)

1. **Import the medicines.** Pharmacy → Stock → **Excel: import / download / clear** opens one sheet with three choices:
   - **Download stock as Excel** (`dsp-stock-YYYY-MM-DD.xlsx`): every active medicine, one row per batch in stock (a medicine without stock gets one row without a batch), in exactly the import columns. It is the backup before clearing and the easiest template: fill it and import it back. A second sheet "How to fill" repeats the column list.
   - **Import from Excel**: choose an **.xlsx** or **CSV** (an old .xls: *Save as* .xlsx or CSV in Excel). The header row may sit under title lines (Marg exports). **Download template** gives an .xlsx with the headers and three example rows (a tablet strip, a capsule, a syrup). The preview shows new / updated medicines, batches, strips, value at MRP, the strips → tablets conversion and every row problem with its row number. Rows with a problem are skipped, the rest is imported. The admin chooses **Add to current stock** (default: the same batch already in stock gets the strips added) or **Replace all stock with this file** (all stock becomes 0 first, then the file; medicines not in the file stay with 0). Pharmacy staff can import the medicine list; stock in the file is added only when the admin imports it.
   - **Clear stock** (admin only): **Make all stock zero** (every batch to 0 with a "reset" move; medicines, QR codes, prices and history stay) or **Delete all medicines and stock** (medicines never used in a sale, purchase, return, order or stock count are deleted with their batches, QR / barcodes and moves; used ones are hidden with stock 0 so old bills and GST reports stay valid; printed QR labels of deleted medicines stop working). The sheet shows the counts first, offers **Download stock first**, and asks to type ZERO or DELETE.

   **What the Excel must contain** (column names are not case-sensitive, any order, extra columns are ignored; one row per batch):

   | Column | Needed? | What to write |
   |---|---|---|
   | Name | Required | Medicine name as on the strip, e.g. "Pregabid 75" |
   | Batch | For stock | Batch number on the strip |
   | Expiry | For stock | MM/YY, e.g. 04/29 (04/2029, Apr 2029, 30/04/29 and Excel dates also work) |
   | Stock (strips) | For stock | Full strips / packs in hand (bottles for a syrup) |
   | MRP | For stock | ₹ per strip / pack, as printed |
   | Salt | Recommended | e.g. Pregabalin |
   | Strength | Recommended | e.g. 75 mg |
   | Form | Recommended | tablet / capsule / syrup / injection / cream / drops / powder / other |
   | Pack | Recommended | Tablets per strip (1 for a bottle); missing → 10 for tablets / capsules, with a warning |
   | Box | Recommended | Strips per box (default 10) |
   | GST % | Recommended | 0 / 5 / 12 / 18 |
   | HSN | Recommended | e.g. 30049099 |
   | Company | Recommended | Maker, e.g. Intas |
   | Purchase rate | Recommended | ₹ per strip, before GST |
   | Schedule | Recommended | H / H1 / X or blank |
   | Rack | Recommended | Shelf / rack, e.g. A3 |
   | Reorder (strips) | Recommended | Order again at this many strips |
   | Loose | Recommended | Extra tablets besides the full strips |
   | Barcode | Recommended | Company barcode, if the strip has one |

   - **Stock is in strips.** Tablets saved = Stock (strips) × Pack + Loose (10 strips of 10 + Loose 4 = 104 tablets). The Stock tab shows stock the same way ("10 strips + 4 tab"). A file with an old **Qty / Quantity / Stock** column (no unit) is still read: the preview asks once whether it is in strips or tablets (default strips). A column named "Stock (tablets)" is read as tablets.
   - **Reorder is always in strips** (any "Reorder" header, also the old "Reorder level" / "Min"); it is saved as strips × Pack.
   - **Expiry:** expired batches and batches expiring this month get no stock (listed as warnings). If Excel turns a typed 04/29 into a date of this year, the row is refused with a note: type 04/2029, or start with an apostrophe ('04/29).
   - **Matching:** the company barcode first, then Name + Strength (not case-sensitive; a row without Strength takes the only medicine of that name). Values given in the file (MRP, Pack, Box, GST, HSN, Company, Salt, Form, Schedule, Rack, Reorder) update the medicine; empty cells change nothing. A hidden medicine in the file is shown again. Same medicine + batch twice in the file: added together.
   - API: `POST /api/pharmacy/import` `{rows, mode: 'add'|'replace', qtyUnit: 'unit'|'strip', dryRun, continues}` (rows may carry `strips` + `loose`; `qty` alone is units as before), `GET /api/pharmacy/stock/export`, `GET /api/pharmacy/stock/clear/preview`, `POST /api/pharmacy/stock/clear` `{mode: 'zero'|'delete', confirm: 'ZERO'|'DELETE'}` (admin).
2. **QR codes are made at once.** Every medicine gets two codes: a **STRIP** code and a **BOX** code (DK0000001…). The same happens for a medicine added by hand or from an unknown barcode, and for older medicines the first time they are opened.
3. **Print and stick.** After the import, tap **Print QR labels** (or Stock → **Print QR labels** at any time: search, tick medicines, filters *In stock / Added today / No company barcode*, strip and box copies per medicine). Choose **one label per batch** (prints Exp and batch; scanning sells exactly that batch) or **medicine only** (no batch; the bill takes the batch that expires first). Stick the STRIP label on each strip and the BOX label (black tag "BOX ×10") on the box. Labels after a supplier bill: Purchase entry → **Print labels**. Paper: 50×25 mm roll (default), 38×25 mm roll, A4 65-up or 24-up sheets; the **Barcode** style (Code 128) is still there for 1D-only scanners. Thermal printer: set the label size in the printer driver, Margins None, Scale 100 %.
4. **Scan with the phone.** Everyone's phone is the scanner: on a phone the Pharmacy screens show a big **Scan with camera** button, and inside a bill, stock count or purchase the camera keeps scanning until **Done**. A STRIP label adds one strip, a BOX label adds the whole box (strips per box × units). A 2D barcode reader (USB / Bluetooth, keyboard mode with Enter) works anywhere on the screen as before; **Phone as scanner** still sends a phone's scans to the counter computer.
- **Company barcodes** (EAN on the strip, GS1 QR / DataMatrix) keep working: the first scan asks which medicine it is, then it is known.
- **Counter bill, patient look-up:** type 2+ letters of the name or 4+ digits of the mobile. Patient records (UID, age, mobile, last visit and doctor) and earlier counter customers appear; picking a patient fills the name, mobile and the doctor of a visit in the last 30 days, links the bill to the record, and offers **Add medicines from prescription** when the patient has a signed prescription of the last 7 days that was not billed yet.
- **Stock:** scan to open a medicine; the medicine shows its strip and box QR codes with **Print**. **Count stock** for physical verification by scanning; shortages are written off with a reason, extra stock needs the admin.

## 5. Things still to confirm with the clinic

- Which timing is correct: letterhead (10–2, 4–6) or the infographic (10–7)? The site uses the letterhead; staff can change it in *Settings → Timings*.
- Fees: none are set. Enter them in *Settings → Services & fees*; they stay hidden until the master switch is turned on.
- Is +91 70555 95111 on WhatsApp? The website's WhatsApp button points to it.
- Original logo file (the site uses a placeholder mark).
- Patient consent for any photo that shows a patient; the website uses only photos without identifiable patients.
