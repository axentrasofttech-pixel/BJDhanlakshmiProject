/**
 * DISPLAY ORDER of prizes: THE ONE PLACE TO CHANGE IT.
 *
 * Used only to order what is shown (Winners Declared grid, the gift chips of the selected scope, batch /
 * location winner lists and their PDF / Excel exports). It never changes winner selection, prize
 * assignment, proofs or stored data.
 *
 * A prize matches an entry by name (English or Marathi, case / punctuation ignored), else by id.
 * Prizes not listed (Diamond prizes: Mobile, RO, OTG Oven, …) come after these, in their current order.
 * Inside one prize the current order (reveal order) is kept.
 */
export const PRIZE_DISPLAY_ORDER: { ids: number[]; names: string[] }[] = [
  { ids: [47], names: ['Electric Bike', 'E-Scooty', 'E Scooty', 'Electric Scooty', 'इ. स्कुटी'] },
  { ids: [64], names: ['Cycle', 'सायकल'] },
  { ids: [46], names: ['Cooler', 'कुलर'] },
  { ids: [57], names: ['Home Theatre', 'Home Theater', 'होम थिएटर'] },
  { ids: [56], names: ['Mixer', 'मिक्सर'] },
  { ids: [52], names: ['Silver Coin', 'चांदीचे नाणे'] },
  { ids: [51], names: ['Dinner Set', 'डिनर सेट'] },
  { ids: [54], names: ['Induction', 'इंडक्शन'] },
  { ids: [58], names: ['Table Fan', 'Tower Fan', 'टॉवर फॅन'] },
  { ids: [53], names: ['Gas Shegadi', 'गॅस शेगडी'] },
  { ids: [50], names: ['Iron', 'इस्त्री'] },
  { ids: [49], names: ['Wall Clock', 'घड्याळ'] },
];

/** Lower case, letters / digits only (any script): "E-Scooty" = "e scooty" = "escooty". */
const norm = (s: unknown) => String(s ?? '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}\p{M}]+/gu, '');

const BY_NAME = new Map<string, number>();
const BY_ID = new Map<number, number>();
PRIZE_DISPLAY_ORDER.forEach((e, i) => {
  e.names.forEach((n) => BY_NAME.set(norm(n), i));
  e.ids.forEach((id) => BY_ID.set(id, i));
});

/** Position in PRIZE_DISPLAY_ORDER (0 = first); unlisted prizes -> PRIZE_DISPLAY_ORDER.length. */
export function prizeDisplayRank(name?: unknown, id?: unknown): number {
  const n = norm(name);
  if (n) {
    const r = BY_NAME.get(n);
    if (r !== undefined) return r;
    // a known name with extra words, e.g. "Electric Bike (E-Scooty)"
    for (const [k, v] of BY_NAME) if (k.length >= 4 && n.includes(k)) return v;
    return PRIZE_DISPLAY_ORDER.length;
  }
  const r = BY_ID.get(Number(id));
  return r === undefined ? PRIZE_DISPLAY_ORDER.length : r;
}

/** Stable sort by the prize display order; items of the same prize (and unlisted prizes) keep their order. */
export function sortByPrizeDisplay<T>(items: readonly T[] | null | undefined, prizeOf: (x: T) => { name?: unknown; id?: unknown }): T[] {
  const list = Array.isArray(items) ? items : [];
  return list
    .map((x, i) => {
      const p = prizeOf(x) || {};
      return { x, i, r: prizeDisplayRank(p.name, p.id) };
    })
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((e) => e.x);
}

/** Winners (rows with prize_name / prize_id) in display order. */
export function sortWinnersForDisplay<T extends { prize_name?: unknown; prize_id?: unknown }>(winners: readonly T[] | null | undefined): T[] {
  return sortByPrizeDisplay(winners, (w) => ({ name: w.prize_name, id: w.prize_id }));
}

/**
 * The same order as an SQL expression for ORDER BY (server lists that are paged in SQL).
 * `nameCol` / `idCol` are trusted column references (e.g. "p.name", "p.id").
 */
export function prizeDisplayRankSql(nameCol: string, idCol: string): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "''");
  const whens = PRIZE_DISPLAY_ORDER.map((e, i) => {
    const names = e.names.map((n) => `'${esc(n.toLowerCase())}'`).join(', ');
    return `WHEN LOWER(TRIM(${nameCol})) IN (${names}) THEN ${i}`;
  });
  const ids = PRIZE_DISPLAY_ORDER.map((e, i) => `WHEN (${nameCol} IS NULL OR TRIM(${nameCol}) = '') AND ${idCol} IN (${e.ids.join(', ')}) THEN ${i}`);
  return `(CASE ${[...whens, ...ids].join(' ')} ELSE ${PRIZE_DISPLAY_ORDER.length} END)`;
}
