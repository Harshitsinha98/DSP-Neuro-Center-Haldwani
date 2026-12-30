# Backups and monitoring

## What is backed up

Every night at 02:00 IST the GitHub Action **Nightly backup** (`.github/workflows/backup.yml`) takes:

| Part | How | In the archive |
|---|---|---|
| D1 database `dsp_neuro` (patients, visits, bills, prescriptions, pharmacy, settings, users) | `wrangler d1 export --remote`, schema then data | `db.sql` |
| R2 bucket `dsp-neuro-records` (uploaded reports, photos, PDFs) | API `/api/backup/r2*` through `apps/api/scripts/backup-r2.mjs`; size and MD5 of each file are checked | `r2/files/<key>`, `r2/manifest.json`, `r2/manifest.tsv` |

Both go into one `tar.gz`, which is encrypted with AES-256 (`openssl enc -aes-256-cbc -pbkdf2 -iter 200000`)
using `BACKUP_PASSPHRASE`. The job then decrypts and lists the archive to prove it is readable,
and deletes the unencrypted copy from the runner.

**Where:** as a GitHub Actions artifact on this repository (outside Cloudflare), named
`dsp-backup-YYYY-MM-DD-runN`. Open *Actions → Nightly backup → a run → Artifacts* to download it.

**How long:** 30 days. To change it, add a repository *variable* (not a secret) `BACKUP_RETENTION_DAYS`.
GitHub Free gives 500 MB of artifact storage for private repositories (Pro 1 GB, Team 2 GB).
Once the files grow, 30 copies may not fit. Either lower `BACKUP_RETENTION_DAYS` (7 is fine,
because D1 Time Travel also covers the last 7–30 days), or add a payment method (about $0.25 per GB per month).
If storage runs out, the upload step fails, so you will see it.

The D1 export blocks other database requests while it runs (a few seconds for this clinic). That is why it runs at night.

**Not backed up:** worker secrets (keep them in the password manager), the code (it is in Git),
and R2 custom metadata (patient id, uploader, category). The app does not read that metadata, and the
patient id is already in the file path and the `attachments` table.

## One-time setup

1. **Worker secret** (lets the backup job read R2 through the API):
   ```bash
   cd apps/api
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # copy the value
   npx wrangler secret put BACKUP_TOKEN                                      # paste it when asked
   ```
   It must be at least 32 characters. Without it, `/api/backup/*` answers 404.
2. **Cloudflare API token** for the D1 export: *My Profile → API Tokens → Create token → Custom*,
   permission **Account · D1 · Edit** (the export API needs Edit), limited to the clinic's account.
   Nothing else is needed: R2 is read through the API, not with this token.
3. **GitHub secrets**: *repository Settings → Secrets and variables → Actions → New repository secret*:

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the token from step 2 |
   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard, right sidebar |
   | `API_BASE` | `https://dsp-neuro-api.dspneurocenterhld.workers.dev` (later `https://portal.dspneurocenter.in`) |
   | `BACKUP_TOKEN` | same value as the worker secret in step 1 |
   | `BACKUP_PASSPHRASE` | a long random passphrase, at least 16 characters |

   **Keep `BACKUP_PASSPHRASE` offline too** (printed and kept in the clinic safe, plus the owner's password manager).
   GitHub cannot show a secret again, and without the passphrase the backups cannot be opened.
4. The workflow must be on the default branch (`main`) for the nightly schedule to run.
   Run it once by hand (below) and check that the portal stops warning "No complete backup has been recorded yet".

If a secret is missing, the job fails at the first step and names the missing secrets.
GitHub emails failed scheduled runs to the person who last edited the schedule in `backup.yml`.
The admin banner in the portal (`GET /api/system/status`) also warns after 2 days without a backup.

## Run it manually

*Actions → Nightly backup → Run workflow* (branch `main`). It takes a few minutes. Or with the GitHub CLI:
`gh workflow run backup.yml`.

## Restore

Do a practice restore after the first backup and then every 3 months, into a **new** database and
bucket, so the live data is never touched until you decide to switch.

Tested on 29 Dec 2026 against a local copy (`--local` instead of `--remote`): row counts for users, patients,
attachments and migrations matched, and the re-uploaded file was byte-identical. The openssl step was not part of
that test; the workflow decrypts every archive before uploading it.

```bash
# 1. Download the artifact zip from GitHub and unzip it; you get dsp-backup-YYYY-MM-DD.tar.gz.enc (+ .sha256)
sha256sum -c dsp-backup-*.tar.gz.enc.sha256
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in dsp-backup-*.tar.gz.enc -out backup.tar.gz   # asks for the passphrase
mkdir restore && tar -xzf backup.tar.gz -C restore && cat restore/INFO.txt

# 2. Database: create a new D1 database and load the dump (from the repo, with wrangler logged in)
cd apps/api
npx wrangler d1 create dsp_neuro_restore                    # note the database_id it prints
npx wrangler d1 execute dsp_neuro_restore --remote --file ../../restore/db.sql
npx wrangler d1 execute dsp_neuro_restore --remote --command "SELECT COUNT(*) FROM patients"

# 3. Files: upload every object (use a new bucket, or the old one if it is empty or lost)
npx wrangler r2 bucket create dsp-neuro-records-restore
BUCKET=dsp-neuro-records-restore
R=../../restore/r2
while IFS=$'\t' read -r key type size; do
  npx wrangler r2 object put "$BUCKET/$key" --file "$R/files/$key" --content-type "$type" --remote
done < "$R/manifest.tsv"
```

`db.sql` already contains the `d1_migrations` table, so do not run `db:migrate:remote` before loading it.
Afterwards, `npm run db:migrate:remote` only applies migrations newer than the backup.

**Point the worker at the restored data** by editing `apps/api/wrangler.toml` (keep the binding names `DB` and `FILES`):

```toml
[[d1_databases]]
binding = "DB"
database_name = "dsp_neuro_restore"
database_id = "<id printed by d1 create>"

[[r2_buckets]]
binding = "FILES"
bucket_name = "dsp-neuro-records-restore"
```

Then `npx wrangler deploy`. Also change `dsp_neuro` to the new name in `backup.yml` (export step) and in
`apps/api/package.json` (`db:migrate:remote`), so backups and migrations follow the new database.
For a mistake made in the last few days (wrong delete, bad import), D1 Time Travel is faster:
`npx wrangler d1 time-travel restore dsp_neuro --timestamp <ISO time before the mistake>`.

## Monitoring

**Portal banner.** `GET /api/system/status` (admin only) returns `cronLastRunAt`, `cronOk`, `whatsappFailed24h`,
`backupLastAt` and plain-English `warnings`: reminders/cron not run for 30+ minutes or failed,
WhatsApp messages failed in the last 24 hours, no complete backup for 2+ days.

**Uptime alert (free, no code).** Cloudflare's own Health Checks need a paid zone plan, so use UptimeRobot:

1. Sign up at uptimerobot.com (free: 50 monitors, 5-minute checks) with the clinic's email.
2. *Add New Monitor* → type **HTTP(s) - Keyword** → URL
   `https://dsp-neuro-api.dspneurocenterhld.workers.dev/api/health` (later `https://portal.dspneurocenter.in/api/health`)
   → keyword `"ok":true`, alert when the keyword is **not** present → interval 5 minutes.
3. Alert contacts: owner's email, and install the UptimeRobot app for push alerts.
4. Optional: add a second monitor for `https://dsp-website-ds4.pages.dev` (the patient website).

`/api/health` only shows the worker is answering. Cron, WhatsApp and backup problems show in the portal banner.
