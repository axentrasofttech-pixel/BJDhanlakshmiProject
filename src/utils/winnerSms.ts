/**
 * Winner SMS text (admin Winners page, "Prize-wise"). Shared by the server (what is sent) and the
 * admin UI (the preview), so the preview is exactly the message that goes out.
 *
 * The wording is never hard-coded: it is the DLT-approved template from the server's
 * WINNER_SMS_TEMPLATE, with the variables {name}, {prize}, {location}, {loan_no}.
 */
export const WINNER_SMS_VARIABLES = ['name', 'prize', 'location', 'loan_no'] as const;
export type WinnerSmsVars = Record<(typeof WINNER_SMS_VARIABLES)[number], string>;

const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** Fills {name} {prize} {location} {loan_no} (case-insensitive); unknown {placeholders} stay as they are. */
export function renderWinnerSms(template: string, vars: Partial<WinnerSmsVars>): string {
  return String(template || '').replace(/\{(name|prize|location|loan_no)\}/gi, (_m, k: string) =>
    clean((vars as any)[k.toLowerCase()])
  );
}

/** The template variables of one winner row (as the winners API returns it). */
export function winnerSmsVars(w: { customer_name?: string; prize_name?: string; location_name?: string; loan_number?: string }): WinnerSmsVars {
  return {
    name: clean(w.customer_name),
    prize: clean(w.prize_name),
    // "(current)" marks a fallback location in the admin table; it is not part of the customer's message
    location: clean(w.location_name).replace(/\s*\(current\)$/i, ''),
    loan_no: clean(w.loan_number),
  };
}

/** Indian mobile as 10 digits (drops +91 / 91 / 0 prefixes); '' when it is not a valid 10-digit number. */
export function normalizeIndianMobile(raw: unknown): string {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}
