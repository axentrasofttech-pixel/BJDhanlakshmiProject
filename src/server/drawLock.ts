/**
 * DRAW LOCK: one value in the database switches every draw and every revert off.
 *
 *   system_settings.setting_key = 'draws_locked'
 *   setting_value '0' = unlocked, '1' = locked (migration 20261217_001 adds it as '1').
 *
 * It can only be changed in the database (see DEPLOYMENT_README_LATEST.md for the SQL): there is
 * no admin button and no API that writes it, and it is NOT in the system-settings cache. Every
 * check reads the row from the database, so a change applies to the next request without a
 * restart.
 *
 * Fail closed: a missing row, a missing table or any value other than '0' counts as locked.
 *
 * Where it is checked (the server is the real protection; the UI only mirrors it):
 *  - executePoolSelectionAndInsert, the only code that creates a draw batch, its winners and takes
 *    prize stock: inside the draw transaction, after GET_LOCK('dhanlakshmi_draw_global'), with
 *    SELECT ... FOR UPDATE.
 *  - revertDrawBatchOnConnection, the only code that moves winners to winners_reverted and returns
 *    prize stock (single revert, revert by location/level, Level Reset ALL): inside the revert
 *    transaction, with SELECT ... FOR UPDATE.
 *  - Earlier fresh reads (no cache) in front of those, so a locked call answers 423 before other
 *    validation and writes nothing (no FAILED audit row either).
 *
 * Not blocked: viewing anything, and finishing a batch that is already IN_PROGRESS (resume, reveal,
 * complete-all): those only mark winners of an existing batch as announced.
 */

export const DRAWS_LOCKED_SETTING_KEY = 'draws_locked';
export const DRAWS_LOCKED_MESSAGE = 'Draws are locked. Contact the administrator.';
export const DRAWS_LOCKED_HTTP_STATUS = 423;
export const DRAWS_LOCKED_CODE = 'DRAWS_LOCKED';

export class DrawsLockedError extends Error {
  readonly statusCode = DRAWS_LOCKED_HTTP_STATUS;
  readonly code = DRAWS_LOCKED_CODE;
  constructor() {
    super(DRAWS_LOCKED_MESSAGE);
    this.name = 'DrawsLockedError';
  }
}

export function isDrawsLockedError(err: any): boolean {
  return err instanceof DrawsLockedError || err?.code === DRAWS_LOCKED_CODE;
}

/** Anything with mysql2's promise `query` (Pool or PoolConnection). */
interface Queryable {
  query: (sql: string, params?: any[]) => Promise<any>;
}

/**
 * Reads the lock from the database (never from a cache).
 * forUpdate: inside a transaction, lock the row (SELECT ... FOR UPDATE) so the value cannot change
 * until the transaction ends, and the read always sees the latest committed value.
 */
export async function readDrawsLocked(db: Queryable, opts: { forUpdate?: boolean } = {}): Promise<boolean> {
  try {
    const [rows]: any = await db.query(
      `SELECT setting_value FROM system_settings WHERE setting_key = ?${opts.forUpdate ? ' FOR UPDATE' : ''}`,
      [DRAWS_LOCKED_SETTING_KEY]
    );
    if (!rows || rows.length === 0) return true;
    return String(rows[0].setting_value ?? '').trim() !== '0';
  } catch (err: any) {
    if (err?.code === 'ER_NO_SUCH_TABLE') return true;
    throw err;
  }
}

/** Throws DrawsLockedError (HTTP 423) when draws are locked. */
export async function assertDrawsUnlocked(db: Queryable, opts: { forUpdate?: boolean } = {}): Promise<void> {
  if (await readDrawsLocked(db, opts)) throw new DrawsLockedError();
}
