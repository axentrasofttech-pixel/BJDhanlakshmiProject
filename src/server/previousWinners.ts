/**
 * ONE-WIN-PER-CUSTOMER rule, applied in code.
 *
 * Same rule as notPreviousWinnerSql() in luckyDrawService.ts: a customer-assigned coupon row is a
 * "previous winner" row when
 *   - its customer has any row in `winners`, or
 *   - its coupon has a row in `winners`, or
 *   - the customer's loan_number or the row's customer_coupons.loan_number is one of the excluded
 *     loans (EXCLUDED_WINNER_LOANS_SQL: every loan linked to a winning customer / coupon).
 *
 * The SQL form (`... NOT IN (<union of winners' loans>)`) runs as a DEPENDENT SUBQUERY: MySQL scans
 * the whole excluded-loan list again for every candidate row (rows x winners). Loading the three
 * winner sets ONCE (three small queries) and checking each row in code gives the same rows in a
 * fraction of the time. When called with a transaction connection the sets come from the same
 * consistent snapshot as the rows.
 *
 * String handling mirrors MySQL exactly as drawListSnapshot.ts does: TRIM removes spaces only,
 * comparisons are case-insensitive and ignore trailing spaces.
 */
import type { Pool, PoolConnection } from 'mysql2/promise';

export interface PreviousWinnerSets {
  customerIds: Set<number>;
  couponIds: Set<string>;
  loans: Set<string>;
}

/** Every loan linked to a winner (aliases are local to this query). */
const EXCLUDED_LOANS_QUERY = `
  SELECT NULLIF(TRIM(w1.loan_number), '') AS loan FROM winners w1
  UNION SELECT NULLIF(TRIM(c2.loan_number), '') FROM winners w2 JOIN customers c2 ON c2.id = w2.customer_id
  UNION SELECT NULLIF(TRIM(cc3.loan_number), '') FROM winners w3 JOIN customer_coupons cc3 ON cc3.customer_id = w3.customer_id
  UNION SELECT NULLIF(TRIM(cc4.loan_number), '') FROM winners w4 JOIN customer_coupons cc4 ON cc4.coupon_id = w4.coupon_id`;

const mysqlTrim = (s: string) => s.replace(/^ +/, '').replace(/ +$/, '');
/** Case-insensitive, trailing-space-insensitive comparison key (MySQL _ci collation). */
const ciKey = (s: string) => s.replace(/ +$/, '').toUpperCase();

/** MySQL NULLIF(TRIM(v), '') -> null or the trimmed string. */
export function sqlNullIfBlank(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const t = mysqlTrim(String(v));
  return t === '' ? null : t;
}

/** Comparison key of UPPER(COALESCE(NULLIF(TRIM(a),''), NULLIF(TRIM(b),''))) (loanKeySql), '' when NULL. */
export function sqlLoanKey(ccLoan: unknown, customerLoan: unknown): string {
  const v = sqlNullIfBlank(ccLoan) ?? sqlNullIfBlank(customerLoan);
  return v === null ? '' : ciKey(v.toUpperCase());
}

/** Loads the winner sets once (three small queries on `db`; use the transaction connection inside a draw). */
export async function loadPreviousWinnerSets(db: Pool | PoolConnection): Promise<PreviousWinnerSets> {
  const [[customers], [coupons], [loans]]: any = await Promise.all([
    db.query('SELECT DISTINCT customer_id FROM winners WHERE customer_id IS NOT NULL'),
    db.query('SELECT DISTINCT coupon_id FROM winners WHERE coupon_id IS NOT NULL'),
    db.query(`SELECT ex.loan FROM (${EXCLUDED_LOANS_QUERY}) ex WHERE ex.loan IS NOT NULL`),
  ]);
  return {
    customerIds: new Set<number>((customers || []).map((r: any) => Number(r.customer_id))),
    couponIds: new Set<string>((coupons || []).map((r: any) => ciKey(String(r.coupon_id)))),
    loans: new Set<string>((loans || []).map((r: any) => ciKey(String(r.loan).toUpperCase())).filter((k: string) => k !== '')),
  };
}

/**
 * True when the row is excluded by the one-win-per-customer rule.
 * Row fields: customer_id, coupon_id, cc_loan_number (customer_coupons.loan_number),
 * customer_loan_number (customers.loan_number).
 */
export function isPreviousWinnerRow(
  row: { customer_id: unknown; coupon_id: unknown; cc_loan_number?: unknown; customer_loan_number?: unknown },
  sets: PreviousWinnerSets
): boolean {
  if (row.customer_id !== null && row.customer_id !== undefined && sets.customerIds.has(Number(row.customer_id))) return true;
  if (row.coupon_id !== null && row.coupon_id !== undefined && sets.couponIds.has(ciKey(String(row.coupon_id)))) return true;
  const cLoan = sqlNullIfBlank(row.customer_loan_number);
  if (cLoan !== null && sets.loans.has(ciKey(cLoan.toUpperCase()))) return true;
  const ccLoan = sqlNullIfBlank(row.cc_loan_number);
  if (ccLoan !== null && sets.loans.has(ciKey(ccLoan.toUpperCase()))) return true;
  return false;
}

export interface PreassignedReservedSets {
  customerIds: Set<number>;
  couponIds: Set<string>;
  loanNumbers: Set<string>;
}

/**
 * True when the row belongs to a loan or customer currently RESERVED in a
 * preassigned vehicle slot (excluded from all normal spun draw pools).
 */
export function isPreassignedReservedRow(
  row: { customer_id: unknown; coupon_id: unknown; cc_loan_number?: unknown; customer_loan_number?: unknown },
  reserved: PreassignedReservedSets
): boolean {
  if (
    reserved.customerIds.size === 0 &&
    reserved.couponIds.size === 0 &&
    reserved.loanNumbers.size === 0
  ) {
    return false;
  }
  if (row.customer_id !== null && row.customer_id !== undefined && reserved.customerIds.has(Number(row.customer_id))) {
    return true;
  }
  if (row.coupon_id !== null && row.coupon_id !== undefined) {
    const cid = ciKey(String(row.coupon_id));
    if (reserved.couponIds.has(cid)) return true;
  }
  const cLoan = sqlNullIfBlank(row.customer_loan_number);
  if (cLoan !== null && reserved.loanNumbers.has(ciKey(cLoan.toUpperCase()))) return true;
  const ccLoan = sqlNullIfBlank(row.cc_loan_number);
  if (ccLoan !== null && reserved.loanNumbers.has(ciKey(ccLoan.toUpperCase()))) return true;
  return false;
}
