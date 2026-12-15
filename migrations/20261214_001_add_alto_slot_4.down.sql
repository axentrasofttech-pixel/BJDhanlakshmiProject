-- ============================================================================
-- Migration: 20261214_001_add_alto_slot_4.down.sql
-- Project: Dhanlakshmi Mahaevents
-- Description:
--   Reverses 20261214_001_add_alto_slot_4.up.sql by removing Alto Slot 4 ONLY
--   if it has not been AWARDED. Preserves all other slots, audits, and winners.
-- Safety: Idempotent. Never deletes an AWARDED Alto Slot 4 row.
-- ============================================================================

DELETE FROM `preassigned_prize_slots`
 WHERE `prize_key` = 'ALTO'
   AND `slot_number` = 4
   AND `status` <> 'AWARDED';
