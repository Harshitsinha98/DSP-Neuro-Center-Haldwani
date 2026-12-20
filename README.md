# DSP Neuro Center, Haldwani

Patient website with online token booking, a staff portal for bookings and patient records,
and WhatsApp confirmations and reminders.

| App | Path | Stack | Live at |
|---|---|---|---|
| Patient website (Hindi + English) | `apps/website` | Astro 7, React islands, Tailwind 4, Motion | `dspneurocenter.in` |
| Staff portal (installable PWA) | `apps/portal` | React 19, React Router, Tailwind 4, Motion | `portal.dspneurocenter.in` |
| API + reminder cron | `apps/api` | Cloudflare Workers, Hono, D1 (SQLite), R2 | `/api/*` on both hosts |
| Shared logic | `packages/shared` | Slot/token maths, IST time, permissions | — |

Original clinic photos are in `image/`; `npm run images` turns the selected ones into WebP for the site.

## What it does

- **Booking.** Patients pick a service, a day and a time slot. Each slot holds a fixed number of
  patients (default 15 min × 3), and tokens follow time order (`OPD-07`). Online booking closes
  30 minutes before a slot. Patients can reschedule or cancel from their private link.
- **WhatsApp confirmation.** The patient sends one pre-filled WhatsApp message; the webhook verifies
  the number and replies with the token for free. Unconfirmed bookings show up for reception to call.
- **Reminders.** A cron every 15 minutes sends day-before, same-day, follow-up and missed-follow-up
  messages, each re-checked before sending.
- **Roles.** Admin (everything), Doctor (everything except WhatsApp setup and audit log), Staff
  (only what the admin/doctor ticks; never diagnosis, accounts or settings). Admin and doctor can
  create staff; only admin can create doctors and admins.
- **Records.** Visits (complaints, diagnosis, prescription, advice, follow-up date), vitals with BMI,
  and photos/PDFs taken straight from the phone camera, compressed on the device and stored in R2.
  Nothing is hard-deleted; every change goes to the audit log.
- **Editable without code.** Timings, sessions, slot length, patients per slot, holidays, services,
  fees (hidden by default, master switch + per service), reminder timing, clinic phones.

## Local development

```bash
npm install
cp apps/api/.dev.vars.example apps/api/.dev.vars
npm run db:migrate:local -w @dsp/api
node apps/api/scripts/create-admin.mjs --name "Your Name" --phone 98XXXXXXXX   # prints a temporary password

npm run dev:api        # http://localhost:8787
npm run dev:website    # http://localhost:4321  (proxies /api)
npm run dev:portal     # http://localhost:5173  (proxies /api)
```

## Tests

```bash
npm test                              # shared unit tests (slots, tokens, IST, permissions)
npm run smoke                         # fresh local DB + end-to-end API checks
```

## Going live

See [docs/SETUP.md](docs/SETUP.md) for the accounts to create, the credentials needed, the
WhatsApp (CodeSkate Tech Provider) flow and deploy commands.
