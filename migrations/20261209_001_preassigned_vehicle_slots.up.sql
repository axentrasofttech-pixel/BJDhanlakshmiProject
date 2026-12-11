-- ============================================================================
-- Migration: 20261209_001_preassigned_vehicle_slots.up.sql
-- Project: Dhanlakshmi Mahaevents
-- Description:
--   Adds preassigned vehicle winner slots (Alto Slots 1-3 at RSM level,
--   Thar Slots 1-2 at ZSM/THAR level), audit history, and tracking columns
--   on winners / winners_reverted.
--   DB uniqueness constraints prevent duplicate active loan, customer, or
--   target scope across preassigned slots.
-- Safety: Idempotent, additive only. Works on MariaDB 10.2+ and MySQL 5.7+/8+.
-- ============================================================================

CREATE TABLE IF NOT EXISTS `preassigned_prize_slots` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `prize_key` ENUM('ALTO', 'THAR') NOT NULL,
  `prize_id` INT NOT NULL,
  `slot_number` TINYINT NOT NULL,
  `draw_level` ENUM('RSM', 'ZSM') NOT NULL,
  `sub_draw` VARCHAR(20) NOT NULL DEFAULT 'MAIN',
  `status` ENUM('UNASSIGNED', 'RESERVED', 'AWARDED', 'CANCELLED') NOT NULL DEFAULT 'UNASSIGNED',
  `loan_number` VARCHAR(100) NULL DEFAULT NULL,
  `customer_id` INT NULL DEFAULT NULL,
  `retailer_id` INT NULL DEFAULT NULL,
  `reference_coupon_id` VARCHAR(50) NULL DEFAULT NULL,
  `coupon_count` INT NOT NULL DEFAULT 0,
  `location_id` INT NULL DEFAULT NULL,
  `bsm_id` INT NULL DEFAULT NULL,
  `asm_id` INT NULL DEFAULT NULL,
  `rsm_id` INT NULL DEFAULT NULL,
  `zsm_id` INT NULL DEFAULT NULL,
  `target_scope_id` INT NULL DEFAULT NULL,
  `assigned_by_admin_id` INT NULL DEFAULT NULL,
  `assigned_at` TIMESTAMP NULL DEFAULT NULL,
  `awarded_batch_id` VARCHAR(100) NULL DEFAULT NULL,
  `awarded_winner_id` BIGINT NULL DEFAULT NULL,
  `awarded_at` TIMESTAMP NULL DEFAULT NULL,
  `notes` VARCHAR(500) NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `active_loan_key` VARCHAR(100) GENERATED ALWAYS AS (
    CASE WHEN `status` IN ('RESERVED', 'AWARDED') THEN UPPER(TRIM(`loan_number`)) ELSE NULL END
  ) STORED,
  `active_customer_id` INT GENERATED ALWAYS AS (
    CASE WHEN `status` IN ('RESERVED', 'AWARDED') THEN `customer_id` ELSE NULL END
  ) STORED,
  `active_scope_key` VARCHAR(120) GENERATED ALWAYS AS (
    CASE WHEN `status` IN ('RESERVED', 'AWARDED') AND `target_scope_id` IS NOT NULL
      THEN CONCAT(`prize_id`, ':', `draw_level`, ':', `sub_draw`, ':', `target_scope_id`)
      ELSE NULL
    END
  ) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_preassigned_prize_slot` (`prize_key`, `slot_number`),
  UNIQUE KEY `uq_preassigned_active_loan` (`active_loan_key`),
  UNIQUE KEY `uq_preassigned_active_customer` (`active_customer_id`),
  UNIQUE KEY `uq_preassigned_active_scope` (`active_scope_key`),
  KEY `idx_pps_status` (`status`),
  KEY `idx_pps_scope_lookup` (`draw_level`, `target_scope_id`, `sub_draw`, `status`),
  KEY `idx_pps_batch` (`awarded_batch_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `preassigned_prize_slot_audits` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `slot_id` INT NOT NULL,
  `prize_key` ENUM('ALTO', 'THAR') NOT NULL,
  `slot_number` TINYINT NOT NULL,
  `action` ENUM('ASSIGN', 'CHANGE', 'CLEAR', 'CANCEL', 'AWARD', 'REVERT_TO_RESERVED') NOT NULL,
  `old_status` VARCHAR(20) NULL DEFAULT NULL,
  `new_status` VARCHAR(20) NULL DEFAULT NULL,
  `old_loan_number` VARCHAR(100) NULL DEFAULT NULL,
  `new_loan_number` VARCHAR(100) NULL DEFAULT NULL,
  `old_customer_id` INT NULL DEFAULT NULL,
  `new_customer_id` INT NULL DEFAULT NULL,
  `old_target_scope_id` INT NULL DEFAULT NULL,
  `new_target_scope_id` INT NULL DEFAULT NULL,
  `batch_id` VARCHAR(100) NULL DEFAULT NULL,
  `reason` VARCHAR(500) NULL DEFAULT NULL,
  `admin_id` INT NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_psa_slot` (`slot_id`, `created_at`),
  KEY `idx_psa_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `preassigned_prize_slots` (`prize_key`, `prize_id`, `slot_number`, `draw_level`, `sub_draw`, `status`)
VALUES
  ('ALTO', 44, 1, 'RSM', 'MAIN', 'UNASSIGNED'),
  ('ALTO', 44, 2, 'RSM', 'MAIN', 'UNASSIGNED'),
  ('ALTO', 44, 3, 'RSM', 'MAIN', 'UNASSIGNED'),
  ('THAR', 42, 1, 'ZSM', 'THAR', 'UNASSIGNED'),
  ('THAR', 42, 2, 'ZSM', 'THAR', 'UNASSIGNED');

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners' AND COLUMN_NAME = 'preassigned_slot_id'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `winners` ADD COLUMN `preassigned_slot_id` INT NULL DEFAULT NULL AFTER `reference_coupon_ids`',
  'SELECT ''winners.preassigned_slot_id already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners' AND COLUMN_NAME = 'is_preassigned'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `winners` ADD COLUMN `is_preassigned` TINYINT(1) NOT NULL DEFAULT 0 AFTER `preassigned_slot_id`',
  'SELECT ''winners.is_preassigned already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners' AND INDEX_NAME = 'idx_winners_preassigned_slot'
);
SET @dl_sql := IF(@dl_has_idx = 0,
  'ALTER TABLE `winners` ADD INDEX `idx_winners_preassigned_slot` (`preassigned_slot_id`)',
  'SELECT ''idx_winners_preassigned_slot already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners_reverted' AND COLUMN_NAME = 'preassigned_slot_id'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `winners_reverted` ADD COLUMN `preassigned_slot_id` INT NULL DEFAULT NULL AFTER `reference_coupon_ids`',
  'SELECT ''winners_reverted.preassigned_slot_id already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners_reverted' AND COLUMN_NAME = 'is_preassigned'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `winners_reverted` ADD COLUMN `is_preassigned` TINYINT(1) NOT NULL DEFAULT 0 AFTER `preassigned_slot_id`',
  'SELECT ''winners_reverted.is_preassigned already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;
