# BJ Dhanlakshmi Mahaevents — Final Production Deployment Guide

**Package:** `Dhanlakshmi_FINAL_DEPLOYMENT_LATEST.zip`  
**Hostinger Target Directory:** `/www/wwwroot/dhanlakshmimahaevents`  
**Runtime:** Node.js 20.x / 22.x LTS (`dist/server.cjs`)  
**Process Manager:** PM2 (`ecosystem.config.cjs`, app name `bjdhanlakshmi`, default port `5002`)

> [!IMPORTANT]
> This deployment package excludes `.env`, production secrets, database dumps, local uploads, backups, and `node_modules`. Do **not** overwrite the live server's `.env` or persistent upload directories during extraction.

---

## 1. Pre-Deployment Verification & Backups (MANDATORY)

Connect via SSH before modifying any production files or database schema:

```bash
ssh root@YOUR_SERVER_IP
cd /www/wwwroot
mkdir -p /www/backups
```

### 1.1 Back up the existing application directory and `.env`

```bash
TS=$(date +%Y%m%d_%H%M%S)
tar --exclude='node_modules' -czvf /www/backups/dhanlakshmimahaevents_app_${TS}.tar.gz dhanlakshmimahaevents/
cp -a /www/wwwroot/dhanlakshmimahaevents/.env /www/backups/dhanlakshmimahaevents_env_${TS}.backup
chmod 600 /www/backups/dhanlakshmimahaevents_env_${TS}.backup
```

Also note your persistent uploads directory (`PERSISTENT_UPLOADS_DIR` in `.env`, defaulting to `/www/wwwroot/persistent_uploads` when unset in production) and confirm any local `uploads/` folder inside `/www/wwwroot/dhanlakshmimahaevents/uploads` is backed up inside the archive above.

### 1.2 Check current PM2 process name & pause traffic

```bash
pm2 ls
pm2 stop bjdhanlakshmi   # Or the active process name shown by `pm2 ls`
```

### 1.3 Full database backup (MANDATORY)

```bash
mysqldump -h <DB_HOST> -u <DB_USER> -p --single-transaction --routines --triggers --events \
  --default-character-set=utf8mb4 <DB_NAME> | gzip > /www/backups/db_${TS}.sql.gz

gzip -t /www/backups/db_${TS}.sql.gz && echo "DB backup gzip OK"
zcat /www/backups/db_${TS}.sql.gz | tail -1   # Should end with "-- Dump completed on ..."
```

---

## 2. Database Migration Verification & Execution

> [!CAUTION]
> **NEVER blindly re-run old migration scripts against live data.** Inspect which tables/columns already exist on your production MariaDB/MySQL database before running any SQL file.

See `migrations/MIGRATION_ORDER.md` and `release/DEPLOY_STEPS.md` for full history. Key migrations to verify in production before starting the updated app:

### 2.1 Pre-checks on production database

Run read-only inspection queries first:

```sql
-- 1. Check whether sub_draw & preassigned vehicle tables/columns exist
SHOW COLUMNS FROM draw_batches LIKE 'sub_draw';

SELECT TABLE_NAME
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN (
    'zsm_prize_inventory',
    'draw_batch_proofs',
    'winners_reverted',
    'winner_notifications_pending',
    'winner_sms_log',
    'preassigned_prize_slots',
    'preassigned_prize_slot_audits'
  );

-- 2. Check winners columns for snapshot + preassigned slot tracking
SELECT COLUMN_NAME
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'winners'
  AND COLUMN_NAME IN ('loan_number', 'location_id', 'zsm_id', 'reference_coupon_ids', 'preassigned_slot_id', 'is_preassigned');

-- 3. Pre-check required before enforcing unique winner customer constraint (20261203_002)
SELECT customer_id, COUNT(*) AS win_count
FROM winners
GROUP BY customer_id
HAVING COUNT(*) > 1;
-- Expected: 0 rows
```

### 2.2 Applying missing migrations (if not already applied)

- Ensure `20261204_001_zsm_separate_sub_draw.up.sql` (`sub_draw` + THAR breakdown), `20261207_001_winner_sms_log.up.sql`, and `20261208_001_winner_sms_provider_fields.up.sql` are already applied (verify via Step 2.1).
- **`20261209_001_preassigned_vehicle_slots` and `20261214_001_add_alto_slot_4` are no longer required.** The pre-assigned winner feature was removed: the application does not read or write `preassigned_prize_slots`, `preassigned_prize_slot_audits`, `winners.preassigned_slot_id` or `winners.is_preassigned`, and every draw is random (`HMAC-SHA256-REJECT-V2-LOAN`). Do not apply them to a database that does not have them. Where they are already applied, the schema is left in place (existing rows stay intact) until a separate DB clean-up decision.
- **Apply `20261217_001_draws_locked.up.sql` (DRAW LOCK).** It adds the row `system_settings.draws_locked = '1'`: draws are **LOCKED** after it runs. While locked, the server refuses every new draw batch (Silver, Gold, Platinum, Diamond 116 prizes, Thar; wheel, single-click and workflow paths) and every revert / Revert ALL / level reset with HTTP `423` "Draws are locked. Contact the administrator." A batch already IN_PROGRESS can still be resumed and finished, and everything can still be viewed and exported. The lock can **only** be changed in the database (no admin button, no API); the server reads it fresh on every draw/revert, so no restart is needed. A missing row also counts as locked, and the server re-creates the row as `'1'` at start-up if it is missing.

  ```sql
  -- Check
  SELECT setting_value, updated_at FROM system_settings WHERE setting_key = 'draws_locked';
  -- UNLOCK (allow draws and reverts), e.g. at the start of the live event
  UPDATE system_settings SET setting_value = '0' WHERE setting_key = 'draws_locked';
  -- LOCK again
  UPDATE system_settings SET setting_value = '1' WHERE setting_key = 'draws_locked';
  ```
- If upgrading from an older pre-2026-12-02 database, review `migrations/MIGRATION_ORDER.md` and `release/deploy_migrations.sql` + `release/server_update_FINAL.sql` before applying.
- **Note on `20261209_001_preassigned_vehicle_slots.up.sql`:** Creates `preassigned_prize_slots` (5 slots: Alto 1–3, Thar 1–2 initialized as `UNASSIGNED`) and `preassigned_prize_slot_audits`, plus additive columns on `winners` and `winners_reverted`. It does **not** touch existing winners, coupons, customers, or `zsm_prize_inventory`.

Verify after migration:

```sql
SELECT id, prize_key, prize_id, slot_number, draw_level, sub_draw, status
FROM preassigned_prize_slots
ORDER BY prize_key, slot_number;
-- Expected: 5 rows (ALTO Slots 1-3 at RSM/MAIN, THAR Slots 1-2 at ZSM/THAR)
```

---

## 3. Extract Deployment Package & Install Dependencies

```bash
cd /www/wwwroot/dhanlakshmimahaevents

# Verify package checksum before extraction
sha256sum Dhanlakshmi_FINAL_DEPLOYMENT_LATEST.zip

# Extract updated files (preserves existing .env, persistent_uploads, and uploads)
unzip -o Dhanlakshmi_FINAL_DEPLOYMENT_LATEST.zip

# Confirm critical build outputs & media assets exist
ls -la dist/server.cjs dist/index.html .npmrc ecosystem.config.cjs
ls -lh public/assets/videos/thar.mp4 public/assets/videos/alto.mp4 public/assets/videos/activa.mp4
ls -lh dist/assets/videos/thar.mp4 dist/assets/videos/alto.mp4 dist/assets/videos/activa.mp4

# Install production Node.js dependencies (.npmrc supplies legacy-peer-deps=true)
npm ci --omit=dev
```

*(If rebuilding directly on the server instead of using the prebuilt `dist/`, install full dependencies with `npm ci`, verify `.env` or shell `VITE_*` flags, and run `NODE_ENV=production VITE_RESELLER_FEATURE_ENABLED=false npm run build`.)*

---

## 4. Production Environment Variables (`.env`)

Restore/preserve your live `/www/wwwroot/dhanlakshmimahaevents/.env` and verify all required variables against `.env.example` (never point production `.env` to a local database):

| Variable | Production Requirement |
|---|---|
| `NODE_ENV` | `production` |
| `APP_ENV` | `production` |
| `PORT` | `5002` (matches `ecosystem.config.cjs` & reverse proxy) |
| `APP_URL` | Live HTTPS URL (no trailing slash) |
| `DATABASE_URL` | `mysql://<prod_user>:<url_encoded_pw>@<prod_host>:3306/<prod_db>` |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Matching production DB settings |
| `PRODUCTION_DATABASE_NAME` | `<prod_db>` (safety guard against test-only operations) |
| `JWT_SECRET` | Strong 32+ char random secret |
| `PAYMENT_ENCRYPTION_SECRET` | Strong 64+ char random secret (distinct from `JWT_SECRET`) |
| `DRAW_OPERATOR_PASSCODE` | Secure operator passcode for `/admin/draws` and `/live-screen` (not `START123`) |
| `ALLOW_TEST_COUPONS` | `false` |
| `RESELLER_FEATURE_ENABLED`, `VITE_RESELLER_FEATURE_ENABLED` | `false` |
| `DRAW_BULK_RESET_ENABLED` | `false` during live event (`true` enables campaign-level reset buttons/API) |
| `DRAW_ENFORCE_LEVEL_ORDER` | `false` (default) or `true`; 116-prize lock before Thar is always enforced regardless |
| `NOTIFICATIONS_DISABLED` | `false` (keep customer coupon SMS/WhatsApp active) |
| `WINNER_NOTIFICATIONS_ENABLED` | `false` until winner SMS/WhatsApp dispatch is approved |
| `WINNER_SMS_TEMPLATE_ID` | `1177179750642076885` (MsgClub "Dhan-BJ-Winners", sender DLMEVB); any other value refuses winner SMS |
| `WINNER_PRIZE_COLLECTION_DATE` | Prize collection date as text, max 30 characters (e.g. `25 December 2026`); empty = winner SMS refused |
| `WINNER_SMS_CONTACT_NUMBER` | Optional 10-digit fallback dealer number for shops without a valid `contact_no` |
| `PERSISTENT_UPLOADS_DIR` | Persistent uploads path outside disposable web root (or blank for `../persistent_uploads`) |
| `RAZORPAY_*`, `AISENSY_*`, `MSGCLUB_*` | Production gateway credentials & DLT templates |

Lock permissions on `.env`:

```bash
chmod 600 /www/wwwroot/dhanlakshmimahaevents/.env
```

---

## 5. Start / Restart Application with PM2

The repository ships `ecosystem.config.cjs`:
- `name`: `bjdhanlakshmi`
- `script`: `dist/server.cjs`
- `env`: `NODE_ENV: 'production'`, `PORT: 5002`

First check your running PM2 process list so you preserve the existing PM2 configuration:

```bash
cd /www/wwwroot/dhanlakshmimahaevents
pm2 ls

# If 'bjdhanlakshmi' is already registered:
pm2 reload ecosystem.config.cjs --update-env || pm2 restart bjdhanlakshmi --update-env

# Or if PM2 was registered under a different process name, restart that exact process:
# pm2 restart <existing_pm2_name> --update-env

# If starting fresh:
# pm2 start ecosystem.config.cjs && pm2 save

pm2 status
pm2 logs bjdhanlakshmi --lines 50 --nostream
```

Confirm logs show `Server running on ...:5002` with zero startup or DB connection errors.

---

## 6. Post-Deployment Smoke Tests

Verify every critical workflow after PM2 restart:

1. **API & Bundle Protection:**
   - `curl -s https://YOUR_DOMAIN/api/health` → `200 OK`
   - `curl -s -o /dev/null -w "%{http_code}\n" https://YOUR_DOMAIN/server.cjs` → `404`
2. **Admin UI & Assigned Date Removal:**
   - Log in to `/admin` as Super Admin.
   - Check `/admin/customers`, `/admin/coupon-inventory` (details + distribution), `/admin/reports`, `/admin/hierarchy-tree`, and `/admin/winners`: verify **Assigned Date** / **Coupon Assigned** does not appear in tables, drawers, or Excel/PDF exports while Customer Name, Mobile, Loan Number, Coupon, Prize, Level, Location, Hierarchy, Batch ID, Declared Date, Issue Date, and Registered Date remain intact.
3. **Draw Revert (`/admin/draw-revert`) — random draw only:**
   - Open `/admin/draw-revert` directly as Super Admin and confirm the Draw Revert cards load cleanly (there is no vehicle-assignment section any more).
   - Confirm unauthenticated or Draw Operator access to `/admin/draw-revert` is denied (`401` / `403`).
   - The former vehicle-slot assignment endpoints no longer exist. Every winner at every level (Alto and Thar included) is selected by `HMAC-SHA256-REJECT-V2-LOAN` from the eligible pool.
4. **Independent Draw Login, Dual Reels & Thar Rules (`/admin/draws` & `/live-screen`):**
   - Open `/admin/draws` in an incognito window (no Admin login) and in a browser with an active Admin session: confirm the independent **Draw Operator Passcode** prompt appears in both cases.
   - Verify Diamond Thar remains locked until both Diamonds complete all 116 regular MAIN prizes.
   - Verify the Draw Page layout matches the original design with matching left & right fast-scrolling vertical loan-number reels displaying distinct non-duplicate numbers.
   - Confirm Thar draws show unmasked `BR...` loan numbers in both reels while non-Thar draws stay masked.
   - Confirm `/assets/videos/thar.mp4` and `/assets/videos/alto.mp4` return `200` and play only **after** the winner is declared and persisted.
5. **Draw Lock:**
   - `curl -s https://YOUR_DOMAIN/api/draw/lock-status` → `{"draws_locked":true,...}` right after the migration.
   - With the lock on, `/admin/draws` and `/admin/draw-revert` show the **Draws are locked** banner, START DRAW and every Revert button are disabled, and a direct API call (e.g. `POST /api/draw/batch/create`) answers `423`.
   - Run the UNLOCK SQL above only when draws should be allowed; `/api/draw/lock-status` shows `false` within seconds and the banner disappears (no restart).

---

## 7. Rollback Procedure

If a critical issue occurs during deployment:

```bash
# 1. Stop current PM2 process
pm2 stop bjdhanlakshmi

# 2. Restore backed-up application directory and .env
cd /www/wwwroot
mv dhanlakshmimahaevents dhanlakshmimahaevents.failed_$(date +%Y%m%d_%H%M%S)
tar -xzvf /www/backups/dhanlakshmimahaevents_app_<TS>.tar.gz -C /www/wwwroot/
cp -a /www/backups/dhanlakshmimahaevents_env_<TS>.backup /www/wwwroot/dhanlakshmimahaevents/.env

# 3. Restore database only if schema/data changed during the maintenance window
zcat /www/backups/db_<TS>.sql.gz | mysql -h <DB_HOST> -u <DB_USER> -p <DB_NAME>
# (Or if rolling back only migration 20261209_001 before any preassigned awards:)
# mysql -h <DB_HOST> -u <DB_USER> -p <DB_NAME> < /www/wwwroot/dhanlakshmimahaevents/migrations/20261209_001_preassigned_vehicle_slots.down.sql

# 4. Reinstall dependencies and restart PM2
cd /www/wwwroot/dhanlakshmimahaevents
npm ci --omit=dev
pm2 start ecosystem.config.cjs || pm2 restart bjdhanlakshmi
pm2 logs bjdhanlakshmi --lines 50 --nostream
```
