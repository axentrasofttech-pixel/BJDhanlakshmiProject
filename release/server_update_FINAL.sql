-- ============================================================================
-- release/server_update_20261204.sql
--
-- EVERY database change the live server needs to go from release-20261204
-- (commit 1fced43) to release-20261204b. Run it ONCE, BEFORE replacing the
-- application files (the app is stopped and the DB is backed up first).
--
--   Part 1  schema  migration 20261204_001_zsm_separate_sub_draw
--           draw_batches.sub_draw ('MAIN' default) + index; the Thar is marked
--           "separate_draw":"THAR" in every Diamond (ZSM-tier) rule, so each
--           Diamond draws 116 prizes first and then the Thar alone.
--   Part 2  data    Diamond #589 prize allocation (zsm_prize_inventory) and
--           prizes.total_quantity raised to the SUM of both Diamonds'
--           allocations (= release/allocation_zsm589.sql).
--   Part 3  schema  migration 20261207_001: winner_sms_log (winner SMS log).
--   Part 4  schema  migration 20261208_001: winner_sms_log.provider_message_id
--           + provider_raw (MsgClub message id and raw response).
--
-- Nothing else is needed: every other table/column the new code uses already
-- exists after release-20261204's deploy_migrations.sql.
--
-- Safety
--   * Idempotent: running it twice changes nothing the second time.
--   * No DROP TABLE, no TRUNCATE, no DELETE. Only TEMPORARY helper tables
--     (dl_seq, dl_alloc; session-only) are created and dropped.
--   * Stock values are only ever RAISED; drawn_quantity is never written.
--   * Part 2 runs its checks before any write; a failed check stops the
--     script with an "ABORT_..." table-not-found error and Part 2 writes
--     nothing (Part 1 is safe on its own and is simply re-applied next run).
--
-- Run:  mysql -h <host> -u <user> -p <database> < server_update_20261204.sql
-- ============================================================================

SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ############################################################################
-- PART 1  schema: Diamond two draws (migrations/20261204_001_zsm_separate_sub_draw.up.sql)
-- ############################################################################

-- ============================================================================
-- Migration: 20261204_001_zsm_separate_sub_draw.up.sql
-- Project: Dhanlakshmi Mahaevents
-- Description:
--   Diamond (ZSM level) two draws per Diamond:
--     MAIN : every Diamond gift except the Thar (116 prizes), one spin
--     THAR : the Thar alone, its own draw, unlocked only after MAIN is completed
--   1. draw_batches.sub_draw VARCHAR(20) NOT NULL DEFAULT 'MAIN' (+ lookup index).
--      Existing batches become 'MAIN' (their default) and keep working.
--   2. Marks the Thar in every ZSM-tier rule's gift_breakdown with
--      "separate_draw": "THAR" (configuration, not a hard-coded prize id in code).
--      total_gifts (117) and all allocations stay unchanged.
-- Safety: Idempotent (column/index added only if missing, the marker only where
--         absent). Additive only: no DROP, no TRUNCATE, no DELETE.
-- MariaDB 11.8 / MySQL 8 compatible. No stored procedures.
-- ============================================================================

-- 1. draw_batches.sub_draw
SET @dl_has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draw_batches' AND COLUMN_NAME = 'sub_draw'
);
SET @dl_sql := IF(@dl_has_col = 0,
  'ALTER TABLE `draw_batches` ADD COLUMN `sub_draw` VARCHAR(20) NOT NULL DEFAULT ''MAIN'' AFTER `scope_name`',
  'SELECT ''draw_batches.sub_draw already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

SET @dl_has_idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draw_batches' AND INDEX_NAME = 'idx_draw_batches_sub_draw'
);
SET @dl_sql := IF(@dl_has_idx = 0,
  'ALTER TABLE `draw_batches` ADD INDEX `idx_draw_batches_sub_draw` (`zsm_id`, `draw_level`, `scope_id`, `sub_draw`, `status`)',
  'SELECT ''idx_draw_batches_sub_draw already present'' AS migration_note');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

-- 2. Thar = separate Diamond draw "THAR" (every ZSM-tier rule that contains the Thar prize)
SET @dl_thar_id := (SELECT MIN(id) FROM `prizes` WHERE LOWER(TRIM(name)) = 'thar');

-- session-only index helper 0..255 (TEMPORARY: not production data)
DROP TEMPORARY TABLE IF EXISTS `dl_seq`;
CREATE TEMPORARY TABLE `dl_seq` (`i` INT NOT NULL PRIMARY KEY) ENGINE=InnoDB;
INSERT INTO `dl_seq` (`i`)
SELECT a.n + b.n * 16
FROM (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5
      UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9 UNION ALL SELECT 10
      UNION ALL SELECT 11 UNION ALL SELECT 12 UNION ALL SELECT 13 UNION ALL SELECT 14 UNION ALL SELECT 15) a
CROSS JOIN
     (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5
      UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9 UNION ALL SELECT 10
      UNION ALL SELECT 11 UNION ALL SELECT 12 UNION ALL SELECT 13 UNION ALL SELECT 14 UNION ALL SELECT 15) b;

UPDATE `zsm_draw_rules` r
JOIN `dl_seq` s ON s.i < JSON_LENGTH(r.gift_breakdown)
SET r.gift_breakdown = JSON_SET(r.gift_breakdown, CONCAT('$[', s.i, '].separate_draw'), 'THAR')
WHERE r.tier_level = 'ZSM'
  AND @dl_thar_id IS NOT NULL
  AND CAST(JSON_UNQUOTE(JSON_EXTRACT(r.gift_breakdown, CONCAT('$[', s.i, '].prize_id'))) AS UNSIGNED) = @dl_thar_id
  AND JSON_EXTRACT(r.gift_breakdown, CONCAT('$[', s.i, '].separate_draw')) IS NULL;

DROP TEMPORARY TABLE IF EXISTS `dl_seq`;

-- verify: one THAR-marked Thar per Diamond rule; total_gifts unchanged (117)
SELECT r.zsm_id, r.total_gifts,
       JSON_LENGTH(r.gift_breakdown) AS gift_rows,
       JSON_SEARCH(r.gift_breakdown, 'one', 'THAR', NULL, '$[*].separate_draw') AS thar_marker_path
FROM `zsm_draw_rules` r
WHERE r.tier_level = 'ZSM'
ORDER BY r.zsm_id;

-- ############################################################################
-- PART 2  data: Diamond #589 allocation + prize totals (release/allocation_zsm589.sql)
-- ############################################################################

-- ============================================================================
-- release/allocation_zsm589.sql
--
-- ZSM 589 (Diamond1) prize allocation, confirmed by the business 2026-12-04:
-- same BSM tier gifts as ZSM 472 + Honda Activa x1 per Gold (ASM) member
-- + Alto x1 per Platinum (RSM) member + the 117-gift Diamond list.
-- Source: docs/allocation_zsm589.csv (25 prizes, 3,008 units).
--
-- Stock rule (final): each Diamond has its OWN independent stock in
-- zsm_prize_inventory. prizes.total_quantity is only the SUM of all Diamonds'
-- allocations and never blocks one Diamond because of another.
--
--   A. zsm_prize_inventory.allocated_quantity for ZSM 589 is raised to the CSV
--      quantity (missing rows are inserted). Never lowered.
--   B. prizes.total_quantity is raised to SUM(allocated_quantity) over all
--      Diamonds, for every prize. Never lowered.
--
--   * drawn_quantity (prizes and zsm_prize_inventory) is never written.
--   * Checks (per Diamond only) run BEFORE any write; a failed check aborts the
--     script with an "ABORT_..." table-not-found error and nothing is changed.
--   * Safe to run twice: the second run changes nothing.
--   * Requires release/deploy_migrations.sql first. Run allocation_zsm472.sql
--     before this file if ZSM 472 is not loaded yet.
--
-- Run:  mysql -h <host> -u <user> -p <database> < allocation_zsm589.sql
-- ============================================================================


-- session-only staging table (TEMPORARY: not production data, gone at disconnect)
DROP TEMPORARY TABLE IF EXISTS `dl_alloc`;
CREATE TEMPORARY TABLE `dl_alloc` (
  `zsm_id` INT NOT NULL,
  `prize_id` INT NOT NULL,
  `allocated_quantity` INT NOT NULL,
  PRIMARY KEY (`zsm_id`, `prize_id`)
) ENGINE=InnoDB;

INSERT INTO `dl_alloc` (`zsm_id`, `prize_id`, `allocated_quantity`) VALUES
  (589, 42,    1),   -- Thar
  (589, 44,    5),   -- Alto
  (589, 46,   77),   -- Cooler
  (589, 47,    7),   -- Electric Bike
  (589, 48,    5),   -- Fridge
  (589, 49, 1281),   -- Wall Clock
  (589, 50,  672),   -- Iron
  (589, 51,  108),   -- Dinner Set
  (589, 52,  108),   -- Silver Coin
  (589, 53,   77),   -- Gas Shegadi
  (589, 54,   77),   -- Induction
  (589, 56,   77),   -- Mixer
  (589, 57,   77),   -- Home Theatre
  (589, 58,   77),   -- Table Fan
  (589, 59,    5),   -- RO (water Purifier)
  (589, 60,    5),   -- Shilai Machine
  (589, 61,   10),   -- Infrared Chulha
  (589, 62,   15),   -- Sheti Fawarni Pump
  (589, 63,   56),   -- OTG Oven
  (589, 64,  233),   -- Cycle
  (589, 65,    5),   -- Mobile
  (589, 66,    5),   -- Washing Machine
  (589, 67,    5),   -- 43 Inch TV
  (589, 68,    5),   -- 1 Gram Gold
  (589, 70,   15);   -- Honda Activa

-- ---------------------------------------------------------------- validation (no writes yet)
-- 1. ZSM 589 exists and has role ZSM
SET @dl_bad := (SELECT COUNT(*) FROM (SELECT DISTINCT zsm_id FROM `dl_alloc`) a
  LEFT JOIN `hierarchy_users` h ON h.id = a.zsm_id AND h.role = 'ZSM' WHERE h.id IS NULL);
SET @dl_sql := IF(@dl_bad = 0, 'SELECT ''check 1 OK: ZSM exists'' AS alloc_status',
  'SELECT * FROM `ABORT_alloc_unknown_zsm_id`');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

-- 2. every prize exists
SET @dl_bad := (SELECT COUNT(*) FROM `dl_alloc` a LEFT JOIN `prizes` p ON p.id = a.prize_id WHERE p.id IS NULL);
SET @dl_sql := IF(@dl_bad = 0, 'SELECT ''check 2 OK: all prizes exist'' AS alloc_status',
  'SELECT * FROM `ABORT_alloc_unknown_prize_id`');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

-- 3. per Diamond: new allocation >= what THIS Diamond already drew (other Diamonds play no part)
SET @dl_bad := (SELECT COUNT(*) FROM `dl_alloc` a
  JOIN `zsm_prize_inventory` i ON i.zsm_id = a.zsm_id AND i.prize_id = a.prize_id
  WHERE GREATEST(i.allocated_quantity, a.allocated_quantity) < i.drawn_quantity);
SET @dl_sql := IF(@dl_bad = 0, 'SELECT ''check 3 OK: allocated >= drawn (per Diamond)'' AS alloc_status',
  'SELECT * FROM `ABORT_alloc_below_drawn_quantity`');
PREPARE dl_stmt FROM @dl_sql; EXECUTE dl_stmt; DEALLOCATE PREPARE dl_stmt;

-- ---------------------------------------------------------------- apply (raise only)
-- A1. existing ZSM 589 rows: allocated_quantity only, only upwards (drawn_quantity untouched)
UPDATE `zsm_prize_inventory` i
JOIN `dl_alloc` a ON a.zsm_id = i.zsm_id AND a.prize_id = i.prize_id
SET i.allocated_quantity = a.allocated_quantity
WHERE i.allocated_quantity < a.allocated_quantity;

-- A2. missing ZSM 589 rows: insert (drawn_quantity takes its default 0)
INSERT INTO `zsm_prize_inventory` (`zsm_id`, `prize_id`, `allocated_quantity`)
SELECT a.zsm_id, a.prize_id, a.allocated_quantity
FROM `dl_alloc` a
WHERE NOT EXISTS (SELECT 1 FROM `zsm_prize_inventory` i WHERE i.zsm_id = a.zsm_id AND i.prize_id = a.prize_id)
ORDER BY a.prize_id;

-- B. prizes.total_quantity := SUM of all Diamonds' allocations, every prize, raise only
--    (derived table is materialized first, so updating prizes while reading inventory is fine)
UPDATE `prizes` p
JOIN (SELECT prize_id, SUM(allocated_quantity) AS alloc_sum
        FROM `zsm_prize_inventory` GROUP BY prize_id) s ON s.prize_id = p.id
SET p.total_quantity = s.alloc_sum
WHERE p.total_quantity < s.alloc_sum;

DROP TEMPORARY TABLE IF EXISTS `dl_alloc`;  -- session-only staging table

-- ---------------------------------------------------------------- verify
SELECT p.id, p.name, p.total_quantity, s.alloc_sum, p.drawn_quantity
FROM `prizes` p
JOIN (SELECT prize_id, SUM(allocated_quantity) AS alloc_sum FROM `zsm_prize_inventory` GROUP BY prize_id) s ON s.prize_id = p.id
ORDER BY p.id;
-- expected: total_quantity >= alloc_sum on every row

SELECT zsm_id, COUNT(*) AS prizes, SUM(allocated_quantity) AS allocated, SUM(drawn_quantity) AS drawn
FROM `zsm_prize_inventory` GROUP BY zsm_id;
-- expected for 589: prizes = 25, allocated = 3008; 472 unchanged (prizes = 25, allocated = 4631)

-- ############################################################################
-- PART 3  schema: winner SMS log (migrations/20261207_001_winner_sms_log.up.sql)
-- Admin Winners > Prize-wise: one row per winner SMS attempt + per-winner send lock.
-- ############################################################################

-- ============================================================================
-- Migration: 20261207_001_winner_sms_log.up.sql
-- Project: Dhanlakshmi Mahaevents
-- Description:
--   Log of every winner SMS attempt from the admin Winners page ("Prize-wise"):
--   single sends, bulk jobs and test messages. One row per attempt: winner,
--   mobile, DLT template id, the exact message, provider response, status,
--   sent_at and the admin who sent it.
--   Per-winner lock: `sending_winner_id` is the winner id only while the row is
--   SENDING (NULL otherwise) and is UNIQUE, so two sends to the same winner can
--   never run at the same time (a second attempt fails with a duplicate key).
--   winner_id has no FK on purpose (winners can be reverted; the log stays).
-- Safety: Idempotent, additive only. Works on MariaDB 10.2+ and MySQL 5.7+.
-- ============================================================================

CREATE TABLE IF NOT EXISTS `winner_sms_log` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `kind` ENUM('WINNER','TEST') NOT NULL DEFAULT 'WINNER',
  `winner_id` BIGINT NULL DEFAULT NULL,
  `customer_id` INT NULL DEFAULT NULL,
  `prize_id` INT NULL DEFAULT NULL,
  `mobile` VARCHAR(20) NOT NULL,
  `template_id` VARCHAR(40) NOT NULL,
  `message` TEXT NOT NULL,
  `status` ENUM('SENDING','SENT','FAILED') NOT NULL DEFAULT 'SENDING',
  `provider_code` VARCHAR(20) NULL DEFAULT NULL,
  `provider_response` VARCHAR(500) NULL DEFAULT NULL,
  `job_id` VARCHAR(40) NULL DEFAULT NULL,
  `admin_id` INT NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at` TIMESTAMP NULL DEFAULT NULL,
  `sending_winner_id` BIGINT GENERATED ALWAYS AS (CASE WHEN `status` = 'SENDING' THEN `winner_id` ELSE NULL END) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wsl_sending_winner` (`sending_winner_id`),
  KEY `idx_wsl_winner_status` (`winner_id`, `status`),
  KEY `idx_wsl_prize` (`prize_id`),
  KEY `idx_wsl_job` (`job_id`),
  KEY `idx_wsl_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ############################################################################
-- PART 4  schema: winner SMS provider fields (migrations/20261208_001_winner_sms_provider_fields.up.sql)
-- winner_sms_log.provider_message_id + provider_raw: MsgClub message id and raw response.
-- ############################################################################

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

-- ############################################################################
-- FINAL CHECK
-- ############################################################################
SELECT 'draw_batches.sub_draw' AS item,
       (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draw_batches' AND COLUMN_NAME = 'sub_draw') AS present
UNION ALL
SELECT 'winner_sms_log',
       (SELECT COUNT(*) FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log')
UNION ALL
SELECT 'winner_sms_log.provider_message_id',
       (SELECT COUNT(*) FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log' AND COLUMN_NAME = 'provider_message_id');
-- expected: present = 1 on every row; Part 1 verify shows a thar_marker_path for every Diamond rule;
-- Part 2 verify shows 589 with prizes = 25 and total_quantity >= alloc_sum on every row.
