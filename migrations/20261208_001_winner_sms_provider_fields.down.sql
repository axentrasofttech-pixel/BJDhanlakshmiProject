-- ============================================================================
-- Migration: 20261208_001_winner_sms_provider_fields.down.sql
-- Reverses 20261208_001: drops winner_sms_log.provider_message_id / provider_raw
-- and their index (the MsgClub message ids are lost; export them first if needed).
-- ============================================================================

SET @dl_has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND INDEX_NAME = 'idx_wsl_provider_msg'
);
SET @dl_sql := IF(@dl_has_idx = 1, 'ALTER TABLE `winner_sms_log` DROP INDEX `idx_wsl_provider_msg`', 'SELECT 1');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND COLUMN_NAME = 'provider_raw'
);
SET @dl_sql := IF(@dl_has_col = 1, 'ALTER TABLE `winner_sms_log` DROP COLUMN `provider_raw`', 'SELECT 1');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND COLUMN_NAME = 'provider_message_id'
);
SET @dl_sql := IF(@dl_has_col = 1, 'ALTER TABLE `winner_sms_log` DROP COLUMN `provider_message_id`', 'SELECT 1');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;
