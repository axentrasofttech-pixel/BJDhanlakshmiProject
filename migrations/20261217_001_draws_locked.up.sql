-- ============================================================================
-- Migration: 20261217_001_draws_locked.up.sql
-- Description: DRAW LOCK. One row in system_settings switches every draw and
--              every revert off: setting_key 'draws_locked',
--              setting_value '1' = LOCKED (HTTP 423 "Draws are locked. Contact
--              the administrator."), '0' = unlocked.
--              Added LOCKED ('1'). INSERT IGNORE: an existing value is kept, so
--              re-running this file never changes a lock that was set on purpose.
--              It can only be changed in the database (no admin button, no API).
--              The server reads it fresh from the DB on every draw / revert, so a
--              change applies without a restart. A missing row also counts as
--              LOCKED.
--
-- Lock:    UPDATE system_settings SET setting_value = '1' WHERE setting_key = 'draws_locked';
-- Unlock:  UPDATE system_settings SET setting_value = '0' WHERE setting_key = 'draws_locked';
-- Check:   SELECT setting_value, updated_at FROM system_settings WHERE setting_key = 'draws_locked';
--
-- Additive and idempotent. MariaDB 11.8 and MySQL 8.
-- ============================================================================

CREATE TABLE IF NOT EXISTS `system_settings` (
  `setting_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `setting_value` VARCHAR(255) NOT NULL,
  `description` VARCHAR(255) NULL,
  `updated_by` INT NULL,
  `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `system_settings` (`setting_key`, `setting_value`, `description`)
VALUES ('draws_locked', '1', 'DRAW LOCK: 1 = draws and reverts refused (HTTP 423), 0 = allowed. Change in the DB only.');
