/**
 * "Draw in progress" lock of the live stage (the in-memory live broadcast state in server.ts).
 *
 * While a draw is on the live stage every other screen follows it and cannot start another draw.
 * That lock belongs to the device that controls the draw, so it must not outlive that device: a
 * crashed / closed browser used to leave "DRAW IN PROGRESS — <scope>" on every screen for ever.
 *
 * The controlling screen sends a heartbeat every HEARTBEAT_INTERVAL_MS. The lock expires when
 *   - no heartbeat (or create / spin call) arrived for CONTROLLER_STALE_MS, or
 *   - the wheel should have stopped SPIN_GRACE_MS ago (spin start + spin duration + grace),
 * whichever comes first. A finished draw (winners on screen) is not a lock and never expires here:
 * NEXT clears it.
 *
 * Expiry only drops the in-memory lock. The batch stays IN_PROGRESS in the database with its saved
 * winners, and any operator can resume it (createDrawBatch returns it; nothing is drawn again).
 */
export const HEARTBEAT_INTERVAL_MS = 5_000;
export const CONTROLLER_STALE_MS = 20_000;
export const SPIN_GRACE_MS = 30_000;
/** How often the server looks for an expired lock. */
export const LIVE_LOCK_CHECK_MS = 2_000;

export type LiveLockExpiryReason = 'CONTROLLER_SILENT' | 'SPIN_OVERDUE';

export interface LiveLockState {
  batchId?: unknown;
  isBatchCompleted?: unknown;
  isSpinning?: unknown;
  spinStartedAt?: unknown;
  spinDurationMs?: unknown;
  /** Last sign of life of the controlling device (create, spin, heartbeat). */
  controllerSeenAt?: unknown;
  updatedAt?: unknown;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Whether the lock of this live state has expired at `now` (ms), and why. */
export function liveLockExpiry(
  state: LiveLockState | null | undefined,
  now: number
): { expired: boolean; reason: LiveLockExpiryReason | null } {
  if (!state || state.isBatchCompleted) return { expired: false, reason: null };
  const seenAt = num(state.controllerSeenAt) || num(state.updatedAt);
  const silentAt = seenAt ? seenAt + CONTROLLER_STALE_MS : 0;
  const spinStart = state.isSpinning ? num(state.spinStartedAt) : 0;
  const overdueAt = spinStart ? spinStart + num(state.spinDurationMs) + SPIN_GRACE_MS : 0;
  // whichever comes first
  const candidates: { at: number; reason: LiveLockExpiryReason }[] = [];
  if (silentAt) candidates.push({ at: silentAt, reason: 'CONTROLLER_SILENT' });
  if (overdueAt) candidates.push({ at: overdueAt, reason: 'SPIN_OVERDUE' });
  // a state without any timestamp cannot be shown to be alive
  if (!candidates.length) return { expired: true, reason: 'CONTROLLER_SILENT' };
  candidates.sort((a, b) => a.at - b.at);
  const first = candidates[0];
  return now > first.at ? { expired: true, reason: first.reason } : { expired: false, reason: null };
}
