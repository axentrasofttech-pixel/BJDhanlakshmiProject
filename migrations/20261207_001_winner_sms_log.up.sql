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
