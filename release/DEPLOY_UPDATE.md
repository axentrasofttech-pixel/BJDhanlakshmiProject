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

# Winner SMS (Admin > Winners > Prize-wise), MsgClub template "Dhan-BJ-Winners"
# (DLT 1177179750642076885, sender DLMEVB, Service Implicit, Marathi / Unicode).
# Sending stays OFF until WINNER_NOTIFICATIONS_ENABLED=true, NOTIFICATIONS_DISABLED is not true,
# WINNER_SMS_TEMPLATE_ID is the id below and WINNER_PRIZE_COLLECTION_DATE is set.
# Dealer contact = the winner's dealer (shop contact_no); WINNER_SMS_CONTACT_NUMBER is only the
# optional fallback for shops without a valid number.
WINNER_SMS_TEMPLATE_ID=1177179750642076885
WINNER_PRIZE_COLLECTION_DATE=<text, max 30 characters, e.g. 25 December 2026; empty = sending refused>
WINNER_SMS_CONTACT_NUMBER=<optional 10-digit fallback>
MSGCLUB_WINNER_ROUTE_ID=<MsgClub route for this template; leave empty to use MSGCLUB_ROUTE_ID>
# WINNER_SMS_RATE_PER_SEC=5
```
Remove the old keys if present: WINNER_SMS_COLLECTION_DATE, MSGCLUB_WINNER_DLT_TEMPLATE_ID,
WINNER_SMS_DLT_TEMPLATE_ID (old template 1177179663944744225; no longer read). Before the bulk send,
use "Send test SMS" in the SMS dialog to one number and check delivery. Nothing is sent 9 PM - 9 AM
IST; sends asked for then are scheduled for 9 AM (kept in memory: a restart before 9 AM drops them).
The SMS uses the existing MSGCLUB_AUTH_KEY / MSGCLUB_SENDER_ID (DLMEVB) / MSGCLUB_ENTITY_ID.

## 5. Start and check
1. `pm2 start ecosystem.config.cjs` (or `npm start`).
2. Open the admin panel; hard-refresh once (Ctrl+F5).
3. Draw screen: the Diamond list shows "Diamond — Sandip Karale" / "Diamond1 — Praveen Mishra";
   the Thar draws show as locked until both Diamonds' 116-prize draws are complete.
4. Winners page: Export Excel has the Silver / Gold / Platinum / Diamond columns.

## Rollback
Restore the backup of the app folder and start it again. The SQL only adds a column / index,
marks the Thar rule and raises stock; the previous release ignores them.
