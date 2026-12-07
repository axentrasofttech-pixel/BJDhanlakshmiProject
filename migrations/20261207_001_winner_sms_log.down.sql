-- ============================================================================
-- Migration: 20261207_001_winner_sms_log.down.sql
-- Reverses 20261207_001_winner_sms_log.up.sql: drops the winner SMS log.
-- WARNING: this deletes the SMS history (who was sent what, when). Export it
-- first if it is still needed.
-- ============================================================================

DROP TABLE IF EXISTS `winner_sms_log`;
