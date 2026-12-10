/**
 * Short-lived cache of per-scope draw previews (GET /api/draw/prizes, GET /api/draw/preview-scope).
 *
 * A Diamond scope's prize preview counts ~140k coupon rows (4-6 s on the live data); the result only
 * changes when something is written. So:
 *  - results are cached per key (level / zsm / scope / sub-draw) for at most TTL_MS;
 *  - EVERY write clears the cache (server.ts calls invalidateDrawScopeCache() after each non-GET
 *    request, including the draw-flow writes that change prize stock or completion);
 *  - concurrent requests for one key share one computation (single flight);
 *  - a computation that was running while the cache was cleared is returned to its callers but never
 *    stored (it may predate the write).
 * Output is identical to the uncached call: the same function is called with the same arguments.
 */

const TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 500;

let generation = 0;
const entries = new Map<string, { at: number; gen: number; value: unknown }>();
const inflight = new Map<string, { gen: number; promise: Promise<unknown> }>();

export function invalidateDrawScopeCache(): void {
  generation++;
  entries.clear();
  inflight.clear();
}

export function drawScopeCacheKey(kind: string, parts: Array<string | number | null | undefined>): string {
  return `${kind}|${parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('|')}`;
}

export function isDrawScopeCached(key: string): boolean {
  const e = entries.get(key);
  return Boolean(e && e.gen === generation && Date.now() - e.at < TTL_MS);
}

export async function cachedDrawScope<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const hit = entries.get(key);
  if (hit && hit.gen === generation && Date.now() - hit.at < TTL_MS) return hit.value as T;
  const running = inflight.get(key);
  if (running && running.gen === generation) return running.promise as Promise<T>;

  const gen = generation;
  const slot: { gen: number; promise: Promise<unknown> } = { gen, promise: Promise.resolve() };
  const promise = (async () => {
    try {
      const value = await compute();
      if (gen === generation) {
        if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
        entries.set(key, { at: Date.now(), gen, value });
      }
      return value;
    } finally {
      if (inflight.get(key) === slot) inflight.delete(key);
    }
  })();
  slot.promise = promise;
  inflight.set(key, slot);
  return promise;
}

/**
 * Warms the given keys one after another in the background (never in parallel: the DB keeps serving
 * the screens). Each job's compute must itself go through cachedDrawScope() with its key. Stops early
 * when the cache is cleared meanwhile; errors are ignored (a real request computes again and reports
 * its own error).
 */
let warming = false;
export function warmDrawScopeCache(jobs: Array<{ key: string; compute: () => Promise<unknown> }>): void {
  if (warming || jobs.length === 0) return;
  warming = true;
  const gen = generation;
  void (async () => {
    try {
      for (const job of jobs) {
        if (gen !== generation) break;
        if (isDrawScopeCached(job.key)) continue;
        try {
          await job.compute();
        } catch {
          /* ignored: see above */
        }
      }
    } finally {
      warming = false;
    }
  })();
}
