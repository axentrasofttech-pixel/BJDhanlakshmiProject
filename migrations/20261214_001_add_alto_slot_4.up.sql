-- ============================================================================
-- Migration: 20261214_001_add_alto_slot_4.up.sql
-- Project: Dhanlakshmi Mahaevents
-- Description:
--   Adds the 4th Preassigned Alto vehicle slot (prize_key = 'ALTO',
--   prize_id = 44, slot_number = 4, draw_level = 'RSM', sub_draw = 'MAIN',
--   initial status = 'UNASSIGNED').
--   Preserves Alto Slots 1-3, Thar Slots 1-2, prizes.total_quantity (11 Alto),
--   zsm_prize_inventory (6 + 5 Alto), and all existing winner/audit history.
-- Safety: Idempotent, additive only. Safe on MariaDB 10.2+/11.8 and MySQL 5.7+/8+.
-- ============================================================================

INSERT IGNORE INTO `preassigned_prize_slots`
  (`prize_key`, `prize_id`, `slot_number`, `draw_level`, `sub_draw`, `status`)
VALUES
  ('ALTO', 44, 4, 'RSM', 'MAIN', 'UNASSIGNED');
