-- ============================================================================
-- Migration: 20261209_001_preassigned_vehicle_slots.down.sql
-- Project: Dhanlakshmi Mahaevents
-- Description: Reverses 20261209_001_preassigned_vehicle_slots.up.sql.
-- Safety: Guarded against MariaDB/MySQL missing-column/index errors.
-- ============================================================================

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners_reverted' AND COLUMN_NAME = 'is_preassigned'
);
SET @dl_sql := IF(@dl_has_col > 0,
  'ALTER TABLE `winners_reverted` DROP COLUMN `is_preassigned`',
  'SELECT ''winners_reverted.is_preassigned already absent'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners_reverted' AND COLUMN_NAME = 'preassigned_slot_id'
);
SET @dl_sql := IF(@dl_has_col > 0,
  'ALTER TABLE `winners_reverted` DROP COLUMN `preassigned_slot_id`',
  'SELECT ''winners_reverted.preassigned_slot_id already absent'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners' AND INDEX_NAME = 'idx_winners_preassigned_slot'
);
SET @dl_sql := IF(@dl_has_idx > 0,
  'ALTER TABLE `winners` DROP INDEX `idx_winners_preassigned_slot`',
  'SELECT ''idx_winners_preassigned_slot already absent'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners' AND COLUMN_NAME = 'is_preassigned'
);
SET @dl_sql := IF(@dl_has_col > 0,
  'ALTER TABLE `winners` DROP COLUMN `is_preassigned`',
  'SELECT ''winners.is_preassigned already absent'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winners' AND COLUMN_NAME = 'preassigned_slot_id'
);
SET @dl_sql := IF(@dl_has_col > 0,
  'ALTER TABLE `winners` DROP COLUMN `preassigned_slot_id`',
  'SELECT ''winners.preassigned_slot_id already absent'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

DROP TABLE IF EXISTS `preassigned_prize_slot_audits`;
DROP TABLE IF EXISTS `preassigned_prize_slots`;
