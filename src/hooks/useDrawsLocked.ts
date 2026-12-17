import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * DRAW LOCK status for the UI (server: src/server/drawLock.ts, GET /api/draw/lock-status).
 *
 * The lock lives in the database (system_settings.draws_locked) and can only be changed there. The
 * server refuses every new draw and every revert with HTTP 423 while it is on; this hook only lets the
 * pages show a banner and disable START / Revert buttons. It re-reads the status every POLL_MS, when
 * the tab becomes visible again, and whenever refresh() is called (e.g. after a 423 answer).
 *
 * drawsLocked is null until the first answer (nothing is shown or disabled on a guess).
 */
export const DRAWS_LOCKED_UI_MESSAGE = 'Draws are locked. Contact the administrator.';
const POLL_MS = 10_000;

export function useDrawsLocked(): { drawsLocked: boolean | null; refreshDrawsLocked: () => void } {
  const [drawsLocked, setDrawsLocked] = useState<boolean | null>(null);
  const alive = useRef(true);

  const refreshDrawsLocked = useCallback(() => {
    fetch('/api/draw/lock-status', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (alive.current && data && typeof data.draws_locked === 'boolean') setDrawsLocked(data.draws_locked);
      })
      .catch(() => {
        /* keep the last known value; the server check still applies */
      });
  }, []);

  useEffect(() => {
    alive.current = true;
    refreshDrawsLocked();
    const timer = window.setInterval(refreshDrawsLocked, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshDrawsLocked();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refreshDrawsLocked);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refreshDrawsLocked);
    };
  }, [refreshDrawsLocked]);

  return { drawsLocked, refreshDrawsLocked };
}

/** True for a draw/revert API answer refused by the draw lock. */
export const isDrawsLockedResponse = (status: number, data?: any): boolean =>
  status === 423 || data?.code === 'DRAWS_LOCKED';
