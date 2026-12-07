# Dhanlakshmi — server update (FINAL)

Update package for a server that runs release-20261204 or later.

## 1. Before
1. Stop the app: `pm2 stop all` (or your service manager).
2. Back up the database: `mysqldump -h <host> -u <user> -p <database> > backup_before_FINAL.sql`
3. Back up the current app folder (keep `.env` and `uploads/` where they are).

## 2. Database (once, before the new files)
```
mysql -h <host> -u <user> -p <database> < server_update_FINAL.sql
```
Idempotent: safe if parts already ran (for example `server_update_20261204.sql`).
It drops, truncates and deletes no data; stock values are only raised.

## 3. Files
1. Unzip over the app folder: `dist/`, `public/` (incl. `assets/videos/` and the mp3 files), `scripts/`,
   `migrations/`, `package.json`, `package-lock.json`, `.npmrc`, `ecosystem.config.cjs`.
   Do NOT delete `.env` or `uploads/`.
2. `npm ci --omit=dev`

## 4. .env (add or check)
```
DRAW_ENFORCE_LEVEL_ORDER=false
DRAW_BULK_RESET_ENABLED=false

# Winner SMS (Admin > Winners > Prize-wise). Sending stays OFF until both are set:
# WINNER_NOTIFICATIONS_ENABLED=true and NOTIFICATIONS_DISABLED not true.
WINNER_SMS_TEMPLATE="<the DLT-approved text, with {name} {prize} {location} {loan_no}>"
WINNER_SMS_DLT_TEMPLATE_ID=<its DLT template id>
# WINNER_SMS_RATE_PER_SEC=5
```
The SMS uses the existing MSGCLUB_AUTH_KEY / MSGCLUB_SENDER_ID / MSGCLUB_ENTITY_ID.

## 5. Start and check
1. `pm2 start ecosystem.config.cjs` (or `npm start`).
2. Open the admin panel; hard-refresh once (Ctrl+F5).
3. Draw screen: the Diamond list shows "Diamond — Sandip Karale" / "Diamond1 — Praveen Mishra";
   the Thar draws show as locked until both Diamonds' 116-prize draws are complete.
4. Winners page: Export Excel has the Silver / Gold / Platinum / Diamond columns.

## Rollback
Restore the backup of the app folder and start it again. The SQL only adds a column / index,
marks the Thar rule and raises stock; the previous release ignores them.
