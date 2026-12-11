DHANLAKSHMI MAHAEVENTS — PREASSIGNED VEHICLE SLOTS SQL MIGRATION GUIDE
=======================================================================

1. EXACT SQL MIGRATION FILENAMES
-----------------------------------------------------------------------
Forward migration (apply this file):
  20261209_001_preassigned_vehicle_slots.up.sql

Rollback migration (for emergency rollback only):
  20261209_001_preassigned_vehicle_slots.down.sql

2. EXACT ORIGINAL PROJECT PATHS
-----------------------------------------------------------------------
  migrations/20261209_001_preassigned_vehicle_slots.up.sql
  migrations/20261209_001_preassigned_vehicle_slots.down.sql

(Both files in this folder are byte-for-byte copies from migrations/, and
are also included inside the deployment ZIP under both migrations/ and
database_migrations/.)

3. WHAT THIS MIGRATION CHANGES
-----------------------------------------------------------------------
A. Creates table `preassigned_prize_slots` (InnoDB, utf8mb4_unicode_ci):
   - Stores the 5 preassigned vehicle slots (ALTO Slots 1-3, THAR Slots 1-2).
   - Generated STORED columns: `active_loan_key`, `active_customer_id`,
     `active_scope_key` (non-NULL only while status IN ('RESERVED','AWARDED')).
   - Unique constraints:
       * uq_preassigned_prize_slot (`prize_key`, `slot_number`)
       * uq_preassigned_active_loan (`active_loan_key`)
       * uq_preassigned_active_customer (`active_customer_id`)
       * uq_preassigned_active_scope (`active_scope_key`)
   - Indexes: `idx_pps_status`, `idx_pps_scope_lookup`, `idx_pps_batch`.

B. Creates table `preassigned_prize_slot_audits`:
   - Audit log tracking ASSIGN, CHANGE, CLEAR, CANCEL, AWARD, and
     REVERT_TO_RESERVED actions with old/new status, loan, customer, scope,
     batch_id, reason, admin_id, and timestamps.

C. Seeds 5 initial slot rows (via INSERT IGNORE, all UNASSIGNED):
   - ('ALTO', 44, 1, 'RSM', 'MAIN', 'UNASSIGNED')
   - ('ALTO', 44, 2, 'RSM', 'MAIN', 'UNASSIGNED')
   - ('ALTO', 44, 3, 'RSM', 'MAIN', 'UNASSIGNED')
   - ('THAR', 42, 1, 'ZSM', 'THAR', 'UNASSIGNED')
   - ('THAR', 42, 2, 'ZSM', 'THAR', 'UNASSIGNED')

D. Alters existing table `winners` (guarded via information_schema checks):
   - Adds column `preassigned_slot_id` INT NULL DEFAULT NULL
     (AFTER `reference_coupon_ids`)
   - Adds column `is_preassigned` TINYINT(1) NOT NULL DEFAULT 0
     (AFTER `preassigned_slot_id`)
   - Adds index `idx_winners_preassigned_slot` (`preassigned_slot_id`)

E. Alters existing table `winners_reverted` (guarded via information_schema):
   - Adds column `preassigned_slot_id` INT NULL DEFAULT NULL
     (AFTER `reference_coupon_ids`)
   - Adds column `is_preassigned` TINYINT(1) NOT NULL DEFAULT 0
     (AFTER `preassigned_slot_id`)

No existing winner rows, coupon assignments, or prize quantities are altered
or deleted.

4. REQUIRED MIGRATION EXECUTION ORDER
-----------------------------------------------------------------------
This migration is Step 38 (the latest migration) in
`migrations/MIGRATION_ORDER.md`.

Dependencies that MUST already be present in the target database before
running Step 38:
  - Steps 01–37 in `migrations/MIGRATION_ORDER.md`
  - Specifically requires:
      * Step 31 (`20261202_001_phase3_draw_proofs_and_revert_history.up.sql`):
        creates `winners_reverted`
      * Step 33 (`20261203_002_winners_unique_customer.up.sql`):
        adds `winners.uq_winners_customer`
      * Step 34 (`20261203_003_winners_hierarchy_snapshot.up.sql`):
        adds `reference_coupon_ids` to `winners` and `winners_reverted`
      * Step 35 (`20261204_001_zsm_separate_sub_draw.up.sql`):
        adds `draw_batches.sub_draw` and configures THAR split sub-draw

No additional SQL migrations are required after Step 38 for the latest
preassigned vehicle functionality.

Deployment order with application code:
  1. Stop the running Node process (`pm2 stop bjdhanlakshmi`) and take a
     full database backup.
  2. Check whether Step 38 is already applied (see section 5 below).
  3. If not yet applied, execute `20261209_001_preassigned_vehicle_slots.up.sql`.
  4. Unpack `Dhanlakshmi_FINAL_LATEST_DEPLOYMENT.zip` (preserving `.env` and
     `uploads/` / `persistent_uploads/`) and start/restart PM2.

5. PRE-EXECUTION TARGET DATABASE CHECK
-----------------------------------------------------------------------
While `20261209_001_preassigned_vehicle_slots.up.sql` is written to be
idempotent (`CREATE TABLE IF NOT EXISTS`, `INSERT IGNORE`, and guarded
`information_schema` `ALTER TABLE` statements), you MUST inspect the target
database BEFORE running it:

  SHOW TABLES LIKE 'preassigned_prize%';
  SHOW COLUMNS FROM winners LIKE '%preassigned%';
  SHOW COLUMNS FROM winners_reverted LIKE '%preassigned%';

Current status observed in local environments (for reference only — DO NOT
assume target server state matches):
  - Local test DB (`dhanlakshmi_local_test`): ALREADY applied (5 UNASSIGNED slots).
  - Local live snapshot (`dhanlakshmi_live_local`): NOT applied yet.
  - Remote/live production server DB: NOT accessible from this workspace —
    MUST be checked directly on the server before running this SQL.
