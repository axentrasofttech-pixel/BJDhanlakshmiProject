-- ============================================================================
-- Migration: 20261208_001_winner_sms_provider_fields.up.sql
-- Project: Dhanlakshmi Mahaevents
-- Description:
--   winner_sms_log keeps the MsgClub message id (request id) and the raw
--   gateway response of every winner SMS, so delivery can be checked in MsgClub.
--     provider_message_id  VARCHAR(100)  MsgClub "response" (request id) on success
--     provider_raw         VARCHAR(1000) the gateway's JSON response body
--   + index idx_wsl_provider_msg.
-- Needs: 20261207_001_winner_sms_log.
-- Safety: Idempotent, additive only. MariaDB 10.2+ / MySQL 5.7+. No procedures.
-- ============================================================================

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND COLUMN_NAME = 'provider_message_id'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `winner_sms_log` ADD COLUMN `provider_message_id` VARCHAR(100) NULL DEFAULT NULL AFTER `provider_response`',
  'SELECT ''winner_sms_log.provider_message_id already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND COLUMN_NAME = 'provider_raw'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `winner_sms_log` ADD COLUMN `provider_raw` VARCHAR(1000) NULL DEFAULT NULL AFTER `provider_message_id`',
  'SELECT ''winner_sms_log.provider_raw already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND INDEX_NAME = 'idx_wsl_provider_msg'
);
SET @dl_sql := IF(@dl_has_idx = 0,
  'ALTER TABLE `winner_sms_log` ADD INDEX `idx_wsl_provider_msg` (`provider_message_id`)',
  'SELECT ''idx_wsl_provider_msg already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;
