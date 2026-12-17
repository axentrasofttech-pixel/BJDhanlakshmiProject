# Deploy steps — Dhanlakshmi release (feature/draw-hardening)

For the person deploying on the production server. Run the steps in order and do not skip
any. Steps marked **MANDATORY** lock users out or break draws if skipped.

Placeholders used below:

| Placeholder | Meaning |
|---|---|
| `<APP_DIR>` | folder the Node app runs from (the folder with `dist/`, `package.json`, `.env`) |
| `<DB_HOST>` `<DB_USER>` `<DB_NAME>` | production database connection (as in the current `.env`) |
| `<ZIP>` | `dhanlakshmi_release_<date>_<commit>.zip` |
| `<TS>` | a timestamp, e.g. `$(date +%Y%m%d_%H%M)` |

Production database: MariaDB 11.8. Every SQL file in this release was tested on a restored
copy of the production dump, on MySQL 8.0 and on MariaDB 10.4.

What the ZIP contains:

| Path | Purpose |
|---|---|
| `dist/` | built app (`dist/server.cjs` and the frontend) |
| `public/` | runtime assets: logo, fonts, coupon template, signature |
| `package.json`, `package-lock.json` | dependency manifest |
| `.npmrc` | `legacy-peer-deps=true`, which `npm ci` needs here (without it: ERESOLVE) |
| `ecosystem.config.cjs` | PM2 process definition (step 9) |
| `scripts/hash-admin-passwords.cjs`, `scripts/import-zsm-allocation.cjs` | compiled helper scripts, no `tsx` needed |
| `migrations/` | source migrations, for reference |
| `deploy_migrations.sql` | schema upgrade (step 6) |
| `rollback_migrations.sql` | schema rollback (step 10) |
| `allocation_zsm472.sql` | ZSM 472 allocation, fallback for step 8 |
| `docs/allocation_zsm472.csv` | ZSM 472 allocation data |
| `.env.production.example` | env template (step 5) |
| `DEPLOY_STEPS.md` | this file |

---

## 1. Maintenance window

1. Announce the window. No draws, coupon issuing or admin changes run during it.
2. Stop the app so nothing writes to the database during the backup and migration:
   ```bash
   pm2 stop bjdhanlakshmi        # or the process name in use: pm2 ls
   ```

## 2. Full database backup + verify (MANDATORY)

```bash
mysqldump -h <DB_HOST> -u <DB_USER> -p --single-transaction --routines --triggers --events \
  --default-character-set=utf8mb4 <DB_NAME> | gzip > ~/backup_<DB_NAME>_<TS>.sql.gz
```
Verify the backup before going on:
```bash
gzip -t ~/backup_<DB_NAME>_<TS>.sql.gz && echo "gzip OK"
zcat ~/backup_<DB_NAME>_<TS>.sql.gz | tail -1                    # must end with "-- Dump completed on ..."
zcat ~/backup_<DB_NAME>_<TS>.sql.gz | grep -c "^CREATE TABLE"    # must equal the table count below
mysql -h <DB_HOST> -u <DB_USER> -p -N -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='<DB_NAME>'"
```
Keep the file private: it contains customer data and the current admin credentials.
Copy it off the server as well, for example by downloading it.

## 3. Back up the application folder and `.env`

```bash
cp -a <APP_DIR> <APP_DIR>.bak_<TS>
cp -a <APP_DIR>/.env ~/env_backup_<TS>
```
Find out where uploads live (QR codes, payment proofs, coupons):
* `PERSISTENT_UPLOADS_DIR` in `.env`, or by default `../persistent_uploads` next to `<APP_DIR>`.
  These stay where they are.
* If the old app also has an `uploads/` folder inside `<APP_DIR>`, it is **not** in the ZIP.
  Copy it into the new folder in step 4.

## 4. Unpack the release + install production dependencies

```bash
mkdir <APP_DIR>.new && cd <APP_DIR>.new
unzip /path/to/<ZIP>
[ -d <APP_DIR>/uploads ] && cp -a <APP_DIR>/uploads ./uploads     # only if it exists
ls -a .npmrc                     # must exist (legacy-peer-deps=true); unzip keeps dot-files
npm ci --omit=dev
```
Node.js 20 or newer is required. The release was tested with Node 22 and npm 10.
If `npm ci` stops with `ERESOLVE`, `.npmrc` is missing from the folder; copy it from the ZIP.

## 5. Production `.env` (MANDATORY)

```bash
cp .env.production.example .env
```
Fill in every `<placeholder>`. Copy unchanged values (DB connection, Razorpay, AiSensy,
MSGClub, `PERSISTENT_UPLOADS_DIR`) from `~/env_backup_<TS>`. Then check:

* `NODE_ENV=production`, `APP_ENV=production`, `ALLOW_TEST_COUPONS=false`
* `WINNER_NOTIFICATIONS_ENABLED=false`
* `NOTIFICATIONS_DISABLED=false`. Coupon SMS/WhatsApp to customers must keep working;
  `true` stops **all** customer messages.
* `JWT_SECRET`: a NEW random value of at least 32 characters (the command is in the file).
  All users have to log in again once.
* `PAYMENT_ENCRYPTION_SECRET` and `DRAW_OPERATOR_PASSCODE` are set.
* `PRODUCTION_DATABASE_NAME` = `DB_NAME` = the database in `DATABASE_URL`.
* `WHATSAPP_API_KEY` and any Fidexon token are **not** present.

Then lock the file down:
```bash
chmod 600 .env
```

## 6. Database migrations (MANDATORY)

`deploy_migrations.sql` contains only what production is missing: migrations #25, #26, #27,
#29 (table only), #30, #31, #32, #33 and #34, plus `draw_revert_audit_logs` and the
`admins.pin` widening. It:

* only adds; there is no DROP, TRUNCATE or DELETE of data;
* is idempotent;
* needs no stored-procedure privilege.

It aborts **before changing anything** if `winners` holds the same customer twice.

```bash
mysql -h <DB_HOST> -u <DB_USER> -p <DB_NAME> < deploy_migrations.sql
```
Expected last line: `deploy_migrations.sql finished`.

phpMyAdmin alternative: select the database, go to **Import**, choose `deploy_migrations.sql`
and run it in one go.

If it stops with `Table '<db>.ABORT_winners_has_duplicate_customer_ids__see_DEPLOY_STEPS' doesn't exist`:
1. List the duplicates:
   ```sql
   SELECT customer_id, COUNT(*) FROM winners GROUP BY customer_id HAVING COUNT(*) > 1;
   ```
2. Resolve them with the business.
3. Re-run the file. Nothing was changed by the aborted run.

Verify:
```sql
-- 8 new tables
SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN
 ('draw_batch_proofs','draw_batches','draw_revert_audit_logs','phone_change_audits',
  'winner_notifications_pending','winners_reverted','zsm_draw_rules','zsm_prize_inventory');
-- expect 8 rows

-- new winners columns + one-win-per-customer key
SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners'
  AND COLUMN_NAME IN ('loan_number','batch_id','reveal_order','location_id','bsm_id','asm_id','rsm_id','zsm_id','reference_coupon_ids');
-- expect 9
SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners'
  AND INDEX_NAME = 'uq_winners_customer';
-- expect 1

-- draw rules seeded (5 BSM tiers for 472, 4 for 589, ASM/RSM/ZSM rules for both)
SELECT zsm_id, tier_level, COUNT(*) FROM zsm_draw_rules GROUP BY zsm_id, tier_level;
-- expect 472: BSM 5, ASM 1, RSM 1, ZSM 1; 589: BSM 4, ASM 1, RSM 1, ZSM 1  (15 rows total)

-- admins.pin can hold bcrypt hashes
SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins' AND COLUMN_NAME = 'pin';
-- expect 255
```
Existing tables keep their exact row counts; only the new tables gain rows.

## 7. Hash admin passwords (MANDATORY — admins are locked out without it)

Admin login accepts only bcrypt hashes. Production still stores the admin password as
plain text. Run this from `<APP_DIR>.new`, which holds the production `.env`:
```bash
mysqldump -h <DB_HOST> -u <DB_USER> -p --single-transaction <DB_NAME> admins > ~/admins_before_hash_<TS>.sql   # private
node scripts/hash-admin-passwords.cjs
```
Expected output:
* `Hashed credentials for admin id=… (…)` for each plain-text row;
* then `Done. Updated N admin account(s).`

The script is idempotent: rows that are already hashed are skipped.

Verify that both columns are hashed:
```sql
SELECT id, username, password LIKE '$2%' AS password_hashed, (pin IS NULL OR pin LIKE '$2%') AS pin_ok FROM admins;
-- every row: password_hashed = 1, pin_ok = 1
```
Admins keep their **current** password; only the storage changes. Step 11 changes the
superadmin password itself.

## 8. Load the ZSM 472 prize allocation (MANDATORY before any draw)

The approved allocation for ZSM 472 (Diamond / Sandip karale) is 25 prizes and 4,631 units.
It sets `allocated_quantity` only and never touches `drawn_quantity`.

**ZSM 589 is NOT loaded: its allocation is pending business approval.** ZSM 589 cannot run
draws until it is loaded (see step 11).

Recommended way, the importer. It validates everything and writes nothing on any error:
```bash
# dry run: prints the host and DB name, writes nothing
node scripts/import-zsm-allocation.cjs docs/allocation_zsm472.csv
# apply (--db must equal the connected DB name; a non-local DB host also needs --confirm-production,
# then the script waits 10 s — Ctrl+C aborts)
node scripts/import-zsm-allocation.cjs docs/allocation_zsm472.csv --apply --db <DB_NAME> --confirm-production
```
The importer reports that ZSM 589's allocation is below its requirement. That is expected
while 589 is pending.

Fallback, SQL. It runs the same validations and aborts before writing:
```bash
mysql -h <DB_HOST> -u <DB_USER> -p <DB_NAME> < allocation_zsm472.sql
```
Verify:
```sql
SELECT zsm_id, COUNT(*) prizes, SUM(allocated_quantity) allocated, SUM(drawn_quantity) drawn
FROM zsm_prize_inventory GROUP BY zsm_id;
-- expect: 472 | 25 | 4631 | 0     (no row for 589)
```

## 9. Switch over, start, smoke test

```bash
mv <APP_DIR> <APP_DIR>.old_<TS> && mv <APP_DIR>.new <APP_DIR>
cd <APP_DIR>
pm2 start ecosystem.config.cjs      # first time; afterwards: pm2 reload bjdhanlakshmi
pm2 save
pm2 logs bjdhanlakshmi --lines 50   # no FATAL; "Server running on http://localhost:<PORT>"
```
`ecosystem.config.cjs` sets `PORT=5002` for PM2, which overrides `.env`. Keep the reverse
proxy pointing at that port.

On startup the app runs a few schema "ensure" statements:
* `CREATE TABLE IF NOT EXISTS` for `admins`, `prizes` and `system_settings`;
* guarded `ALTER`s for columns that already exist;
* `INSERT IGNORE` of the 3 default `system_settings` keys. Existing values, such as the
  revenue adjustment, are kept.

It never inserts test data and never resets passwords. Tested on the production copy:
data checksums were unchanged across startup.

Smoke checklist (browser + curl):

- [ ] `curl -s https://<domain>/api/health` returns OK
- [ ] Admin login at `/admin` works with the existing password (proves step 7)
- [ ] `/admin/draws` opens; after NEXT, the location list loads in under about 1 s
- [ ] ZSM 472 BSM location: **Preview** shows the prize list and candidate count. Do **not** run
      a draw during the smoke test.
- [ ] Public pages (`/`, winners, `/api/public/stats`) show mobile numbers masked (`98******21`)
- [ ] Legacy draw endpoints return **410** for a logged-in admin. They answer 401 without a
      login, because the auth check runs first. In the browser console on `/admin`, while
      logged in:
      `fetch('/api/draw/preview/42',{headers:{Authorization:'Bearer '+localStorage.getItem('admin_token')}}).then(r=>r.status)` → `410`
- [ ] The backend bundle is not downloadable:
      `curl -s -o /dev/null -w "%{http_code}" https://<domain>/server.cjs` → `404`
      (same for `/server.cjs.map`)
- [ ] Issue one real coupon in the normal flow. The customer SMS/WhatsApp arrives, which proves
      `NOTIFICATIONS_DISABLED=false`.
- [ ] Retailer login, and the retailer agreement PDF downloads
- [ ] `pm2 logs` shows no errors for 10 minutes

End the maintenance window.

## 10. Rollback (if the smoke test fails)

Preferred, restoring everything as it was:
```bash
pm2 stop bjdhanlakshmi
mv <APP_DIR> <APP_DIR>.failed_<TS> && mv <APP_DIR>.old_<TS> <APP_DIR>   # old code + old .env
zcat ~/backup_<DB_NAME>_<TS>.sql.gz | mysql -h <DB_HOST> -u <DB_USER> -p <DB_NAME>
pm2 start bjdhanlakshmi
```
Restoring the backup also undoes the password hashing, which the old code needs as it was.

Schema-only rollback (`rollback_migrations.sql`) is for use right after deploy, before any
draw:
* It drops the tables and columns the deploy added, in reverse order. The header lists which
  data each step loses.
* It keeps `admins.pin` at 255 characters.
* It refuses to run if any draw batch exists. `SET @dl_force_rollback = 1;` in the same
  session overrides that; export first.
```bash
mysql -h <DB_HOST> -u <DB_USER> -p <DB_NAME> < rollback_migrations.sql
```
After a schema-only rollback the admin passwords stay hashed. Old code that compares plain
text will then reject them, so restore the `admins` table from `~/admins_before_hash_<TS>.sql`
as well.

## 11. After the deploy

- [ ] **Rotate / revoke the old credentials.** Revoke the Fidexon token and the old WhatsApp
      gateway key (`WHATSAPP_API_KEY`) at the provider. Both were in old `.env` files and
      builds, and this release uses neither.
- [ ] **Change the superadmin password** now: log in, open Profile, set a new strong password,
      log out, then log in with the new password. This release stores Profile password/PIN
      changes as bcrypt hashes; the old code stored them in plain text, which would have
      locked the admin out. The old password was stored in plain text in the database and in
      older dumps/backups, so restrict and expire the old backups.
- [ ] Keep `WINNER_NOTIFICATIONS_ENABLED=false` until the business approves winner
      announcements. Messages queue in `winner_notifications_pending` (status `BLOCKED`).
- [ ] **ZSM 589 allocation: PENDING business approval.** When approved:
  1. Put the quantities in a CSV (see `docs/allocation_template.csv`).
  2. Raise `prizes.total_quantity` where 472 + 589 together exceed it. Migration #29's
     doubled totals were deliberately not applied; the importer refuses allocations above
     `prizes.total_quantity`.
  3. Run the importer as in step 8.
- [ ] Keep the DB backup from step 2 until the campaign ends; delete the `admins_before_hash`
      dump once logins are confirmed.
- [ ] Remove `<APP_DIR>.old_<TS>` / `.bak_<TS>` after a few stable days.
