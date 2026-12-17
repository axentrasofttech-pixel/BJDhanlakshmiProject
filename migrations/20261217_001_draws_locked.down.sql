-- ============================================================================
-- Migration: 20261217_001_draws_locked.down.sql
-- Description: Removes the DRAW LOCK row.
-- NOTE: the application treats a MISSING row as LOCKED (fail closed), and the
--       server re-creates the row as '1' at start-up. To allow draws, do NOT run
--       this file: set the value to '0' instead:
--         UPDATE system_settings SET setting_value = '0' WHERE setting_key = 'draws_locked';
-- ============================================================================

DELETE FROM `system_settings` WHERE `setting_key` = 'draws_locked';
