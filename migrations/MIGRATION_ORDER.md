# PRODUCTION MIGRATION ORDER & MariaDB 11.8.9 COMPATIBILITY GUIDE
**Project:** BJ Dhanlakshmi Events
**Target Database:** Hostinger MariaDB 11.8.9

## Authoritative Execution Order

Migrations must be executed in the following sequential order due to foreign key constraints and schema dependencies:

| Step | Migration File | Target Table(s) / Columns | Dependencies | Notes / Compatibility |
|---|---|---|---|---|
| **01** | `20260908_001_hierarchy_setup.up.sql` | `hierarchy_users`, `retailers.bsm_id` | Existing `retailers` table | `utf8mb4_unicode_ci` / InnoDB |
| **02** | `20260908_002_shop_assignment_audit.up.sql` | `shop_assignment_audits` | `retailers`, `hierarchy_users` | Audit trail for BSM shop assignments |
| **03** | `20260908_003_hierarchy_auth_email_pin.up.sql` | `hierarchy_users` | `hierarchy_users` | Nullable phone, unique email & name |
| **04** | `20260909_001_event_packages.up.sql` | `event_packages` | None | Seeds 6 initial event packages; `utf8mb4_unicode_ci` |
| **05** | `20260909_002_registration_payments.up.sql` | `registration_payments` | `event_packages`, `hierarchy_users` | Unified Razorpay payment tracking |
| **06** | `add_coupon_purchases_table.sql` | `coupon_purchases` | `retailers` | Tracks single coupon purchases |
| **07** | `20260911_001_location_system.up.sql` | `locations`, `bsm_locations`, `retailers.location_id`, `coupons.location_id` | `hierarchy_users`, `retailers`, `coupons` | Seeds 134 authoritative locations, BSM junction |
| **08** | `20260912_001_customer_coupon_loan_number.up.sql` | `customer_coupons.loan_number` | `customer_coupons` | Nullable loan number tracking per coupon transaction |
| **09** | `20260913_001_single_coupon_settings.up.sql` | `single_coupon_settings`, `coupon_purchases.package_id` | `coupon_purchases` | Seeds default coupon price (₹150 + 18% GST); makes `package_id` nullable |
| **10** | `20260913_002_contact_messages.up.sql` | `contact_messages` | None | Public website inquiry store |
| **11** | `20260913_003_hierarchy_operator_identity.up.sql` | `hierarchy_users.full_name` | `hierarchy_users` | Additive full_name column; reuses existing phone column & unique constraint for mobile |
| **12** | `20260913_004_manual_retailer_payment.up.sql` | `platform_payment_settings`, `manual_retailer_payments`, `retailers.transaction_id`, `retailers.payment_method` | `retailers` | Seeds active platform bank details from repository history; ON DELETE RESTRICT for audit safety |
| **13** | `20260914_001_admin_payment_method_settings.up.sql` | `platform_payment_settings.registration_payment_method`, `manual_retailer_payments` snapshots | `platform_payment_settings`, `manual_retailer_payments` | Configures RAZORPAY / MANUAL / BOTH setting; immutable payment snapshots |
| **14** | `20260914_002_manual_coupon_purchases.up.sql` | `coupon_purchases` payment_method, transaction_id, payment_proof, rejection_reason, snapshots | `coupon_purchases`, `platform_payment_settings` | Supports manual single-coupon payment flow, approval lifecycle, and snapshots |
| **15** | `20260918_001_coupon_bsm_ownership.up.sql` | `coupons.bsm_id` | `coupons`, `hierarchy_users`, `retailers` | Additive bsm_id column, index, backfill, and foreign key for permanent BSM ownership |
| **16** | `20261001_001_performance_indexes.up.sql` | Various indexes across high-traffic tables | None | Non-destructive index performance optimizations |
| **17** | `20261003_001_payment_details_visibility.up.sql` | `platform_payment_settings.show_qr_code`, `platform_payment_settings.show_upi_id` | `platform_payment_settings` | Independent show/hide visibility controls for QR Code and UPI ID |
| **18** | `20261004_001_customer_unique_loan_and_phone.up.sql` | `customers.loan_number`, `customers.mobile` | `customers` | Adds loan_number column, unique index uq_customers_loan_number, and mobile index |
| **19** | `20261009_001_coupons_inventory_performance_index.up.sql` | `coupons.created_at`, `coupons.id` | `coupons` | Composite index idx_coupons_created_at for 100k+ inventory sorting and pagination |
| **20** | `20261009_002_insert_missing_excel_locations.up.sql` | `locations` | `locations` | Inserts 121 missing expansion locations extracted from details1.xlsx |
| **21** | `20261010_001_zsm_independent_payment_settings.up.sql` | `zsm_payment_settings` | `hierarchy_users` | Dedicated ZSM-wise independent payment configuration table with unique constraint on zsm_id |
| **22** | `20261010_002_targeted_bsm_location_zsm_resolution.up.sql` | `locations.zsm_id` | `locations`, `hierarchy_users` | Resolves target BSM and location associations to respective ZSMs |
| **23** | `20261016_001_system_settings.up.sql` | `system_settings` | None | System-wide operational settings table (revenue adjustment, pause operations) |
| **24** | `20261016_002_add_updated_by_to_system_settings.up.sql` | `system_settings.updated_by` | `system_settings` | Audit tracking for system settings updates |
| **25** | `20261017_001_lucky_draw_batches_and_zsm_rules.up.sql` | `lucky_draw_batches`, `zsm_draw_rules` | `hierarchy_users` | Batch draw support, deterministic rules, and multi-tier draw governance |
| **26** | `20261023_add_loan_number_to_winners.sql` | `winners.loan_number` | `winners` | Adds loan_number column to winners record for complete customer tracking |
| **27** | `20261029_001_phone_change_audits.up.sql` | `phone_change_audits` | `customers` | Audit trail for phone number updates |
| **28** | `20261030_001_coupon_pages_performance_indexes.up.sql` | Various performance indexes | `coupons`, `customers` | High-volume query optimization for coupon and customer reports |
| **29** | `20261102_001_zsm_independent_prize_inventory.up.sql` | `prizes.zsm_id`, `prizes.assigned_location_id` | `prizes`, `hierarchy_users` | ZSM and territory-isolated prize inventory management |
| **30** | `20261117_001_retailer_agreement_acceptance.up.sql` | `retailers.agreement_accepted_at`, `retailers.agreement_version` | `retailers` | Idempotent audit columns for retailer agreement acceptance and version tracking |
| **31** | `20261202_001_phase3_draw_proofs_and_revert_history.up.sql` | `draw_batch_proofs`, `draw_batches.status` (+REVERTED, revert metadata), `winners_reverted` | `draw_batches`, `winners` | Verifiable draw proofs and revert history |
| **32** | `20261203_001_winner_notifications_pending.up.sql` | `winner_notifications_pending` | None | Queue of BLOCKED/SENT/FAILED winner messages (WINNER_NOTIFICATIONS_ENABLED gate) |
| **33** | `20261203_002_winners_unique_customer.up.sql` | `winners.uq_winners_customer` (UNIQUE customer_id) | `winners` | One win per customer for the whole campaign. PRE-CHECK: `SELECT customer_id, COUNT(*) FROM winners GROUP BY customer_id HAVING COUNT(*) > 1` must return 0 rows |
| **34** | `20261203_003_winners_hierarchy_snapshot.up.sql` | `winners` & `winners_reverted` (`location_id`, `bsm_id`, `asm_id`, `rsm_id`, `zsm_id`, `reference_coupon_ids`) | `winners`, `winners_reverted` | Freezes hierarchy mapping & all reference coupon IDs at draw time; backfills existing rows |
| **35** | `20261204_001_zsm_separate_sub_draw.up.sql` | `draw_batches.sub_draw` (+ `idx_draw_batches_sub_draw`), `zsm_draw_rules.gift_breakdown` (`separate_draw: "THAR"` on the Thar) | `draw_batches`, `zsm_draw_rules`, `prizes` | Diamond two draws per Diamond: 116 prizes (MAIN) then the Thar alone (THAR, unlocked after MAIN). Existing batches become MAIN |
| **36** | `20261207_001_winner_sms_log.up.sql` | `winner_sms_log` | None | Winner SMS log (Admin Winners > Prize-wise): every attempt, provider response, admin; UNIQUE generated `sending_winner_id` = per-winner send lock |
| **37** | `20261208_001_winner_sms_provider_fields.up.sql` | `winner_sms_log.provider_message_id`, `winner_sms_log.provider_raw` (+ `idx_wsl_provider_msg`) | `winner_sms_log` | MsgClub message id + raw gateway response of every winner SMS (delivery check in MsgClub) |
| **38** | `20261209_001_preassigned_vehicle_slots.up.sql` | `preassigned_prize_slots`, `preassigned_prize_slot_audits`, `winners.preassigned_slot_id`, `winners.is_preassigned`, `winners_reverted.preassigned_slot_id`, `winners_reverted.is_preassigned` | `winners`, `winners_reverted`, `prizes` | 5 preassigned vehicle slots (Alto Slots 1-3 at RSM/MAIN, Thar Slots 1-2 at ZSM/THAR) with unique active loan/customer/scope constraints and audit trail |
| **39** | `20261214_001_add_alto_slot_4.up.sql` | Inserts `ALTO` Slot 4 (`RSM`/`MAIN`/`UNASSIGNED`) into `preassigned_prize_slots` | `preassigned_prize_slots` | Additive, idempotent `INSERT IGNORE` expanding preassigned Alto slots from 3 to 4 (4 preassigned + 7 random = 11 Alto total) without altering existing slots, prizes, or inventory |
| **40** | `20261217_001_draws_locked.up.sql` | `system_settings` row `draws_locked` (`'1'` = locked) | `system_settings` | DRAW LOCK, DB-only: while `'1'`, every new draw batch and every revert / Revert ALL / level reset is refused with HTTP 423. Added LOCKED (`INSERT IGNORE`, an existing value is kept). Unlock: `UPDATE system_settings SET setting_value = '0' WHERE setting_key = 'draws_locked';` |

> **Steps 38–39 are retired.** The pre-assigned winner feature was removed from the application: no code reads or writes `preassigned_prize_slots`, `preassigned_prize_slot_audits`, `winners.preassigned_slot_id` or `winners.is_preassigned`, and every draw at every level is random (`HMAC-SHA256-REJECT-V2-LOAN`). Do not apply them to a new database. Where already applied, the schema is left in place (old rows stay intact) until a separate DB clean-up decision; revert still archives every column `winners` and `winners_reverted` share.

## MariaDB 11.8.9 Compatibility Notes
1. **Collation Compatibility**: All migrations use standard `utf8mb4` with `utf8mb4_unicode_ci` collation. The MySQL 8 specific `utf8mb4_0900_ai_ci` collation has been eliminated to ensure native execution on MariaDB 11.8.x without Error 1273.
2. **Safe Additive Alterations**: All `ALTER TABLE` statements use idempotent existence checks or safe additive modifications that do not destroy existing production data.
3. **Foreign Keys**: Foreign keys specify `ON DELETE SET NULL` or `ON DELETE CASCADE` appropriate for non-destructive lifecycle management.
4. **MySQL 8 vs MariaDB**: `20261016_002_add_updated_by_to_system_settings.up.sql` (`ADD COLUMN IF NOT EXISTS`) and the down files of `20260908_001`, `20260914_002` and `20261016_002` (`DROP COLUMN/INDEX IF EXISTS`) use MariaDB-only syntax: they run on production (MariaDB 11.8) but not on a local MySQL 8.
5. **Stored procedures**: `20261203_003_winners_hierarchy_snapshot` (up/down) creates a temporary procedure and needs the CREATE ROUTINE privilege. `release/deploy_migrations.sql` does the same with plain guarded `ALTER`s.

## Production release bundle
For the current production database (dump of 2026-12-02, MariaDB 11.8.9), migrations #01–#24 and #28 are already applied. `release/deploy_migrations.sql` combines everything still missing (#25, #26, #27, #29 table only, #30–#34, plus `draw_revert_audit_logs` and `admins.pin` VARCHAR(255)) into one idempotent, additive file; `release/rollback_migrations.sql` reverses it. See `release/DEPLOY_STEPS.md`.
