/**
 * Winner SMS text (admin Winners page, "Prize-wise"). Shared by the server (what is sent) and the
 * admin UI (the preview), so the preview is exactly the message that goes out.
 *
 * The wording is the DLT-approved template in src/config/winnerSmsTemplate.ts; this file only fills
 * its 8 placeholders, in order, with cleaned values.
 */
import {
  WINNER_SMS_TEMPLATE_TEXT,
  WINNER_SMS_VARIABLES,
  WINNER_SMS_VAR_MAX,
  WinnerSmsValues,
} from '../config/winnerSmsTemplate';

export type { WinnerSmsValues } from '../config/winnerSmsTemplate';

/** Characters DLT / the gateway may reject inside a variable, plus control characters and line breaks. */
const REJECTED = /[<>{}|^~\\[\]`\u0000-\u001f\u007f\u2028\u2029]/g;

function graphemes(s: string): string[] {
  const Seg = (Intl as any).Segmenter;
  if (typeof Seg === 'function') return Array.from(new Seg('mr', { granularity: 'grapheme' }).segment(s), (x: any) => x.segment);
  return Array.from(s);
}

/**
 * One {#alp#} value: rejected characters removed, spaces collapsed, at most 30 characters. A longer
 * value is cut at the last space when that keeps most of it, else at 30; never inside a letter
 * (a Devanagari consonant + its vowel sign stay together).
 */
export function cleanSmsText(v: unknown, max = WINNER_SMS_VAR_MAX): string {
  const s = String(v ?? '').replace(REJECTED, ' ').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  let out = '';
  for (const g of graphemes(s)) {
    if (out.length + g.length > max) break;
    out += g;
  }
  const sp = out.lastIndexOf(' ');
  if (sp >= Math.floor(max * 0.6)) out = out.slice(0, sp);
  return out.replace(/[\s,.\-/:;]+$/, '').trim();
}

/** One {#num#} value: digits only, at most 30. */
export function cleanSmsDigits(v: unknown, max = WINNER_SMS_VAR_MAX): string {
  return String(v ?? '').replace(/\D/g, '').slice(0, max);
}

/** Indian mobile as 10 digits (drops +91 / 91 / 0 prefixes); '' when it is not a valid 10-digit number. */
export function normalizeIndianMobile(raw: unknown): string {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}

/** Server settings (from .env): variable 6, and the fallback for variable 8. */
export interface WinnerSmsSettings {
  collection_date: string;
  /** WINNER_SMS_CONTACT_NUMBER: used only when the dealer (shop) has no valid number */
  contact_number: string;
}

/**
 * Variable 8 ("संपर्क"): the winner's dealer (retailers.contact_no of the winning coupon's shop) as
 * 10 digits; when the shop has no valid number, WINNER_SMS_CONTACT_NUMBER; '' when neither is valid.
 */
export function winnerSmsContact(w: { shop_contact?: string | null }, fallback: string): { number: string; source: 'shop' | 'fallback' | '' } {
  const shop = normalizeIndianMobile(w?.shop_contact);
  if (shop) return { number: shop, source: 'shop' };
  const fb = normalizeIndianMobile(fallback);
  return fb ? { number: fb, source: 'fallback' } : { number: '', source: '' };
}

/** The 8 template values of one winner row (as the winners API returns it), cleaned, in template order. */
export function winnerSmsValues(
  w: { customer_name?: string; coupon_code?: string; prize_name?: string; loan_number?: string; customer_mobile?: string; shop_name?: string; shop_contact?: string | null },
  s: WinnerSmsSettings
): WinnerSmsValues {
  const mobile = normalizeIndianMobile(w.customer_mobile) || cleanSmsDigits(w.customer_mobile).slice(-10);
  return {
    customer_name: cleanSmsText(w.customer_name),
    coupon_code: cleanSmsText(w.coupon_code),
    prize_name: cleanSmsText(w.prize_name),
    loan_number: cleanSmsText(w.loan_number),
    customer_mobile: mobile,
    collection_date: cleanSmsText(s.collection_date),
    dealer_name: cleanSmsText(w.shop_name),
    contact_number: winnerSmsContact(w, s.contact_number).number,
  };
}

/** The template with its placeholders filled left to right (values are cleaned again, defensively). */
export function fillWinnerSms(values: WinnerSmsValues, template = WINNER_SMS_TEMPLATE_TEXT): string {
  let i = 0;
  return template.replace(/\{#(alp|num)#\}/g, (m) => {
    const v = WINNER_SMS_VARIABLES[i++];
    if (!v) return m;
    const raw = values[v.key];
    return v.type === 'num' ? cleanSmsDigits(raw) : cleanSmsText(raw);
  });
}

/** The final message for one winner. */
export function renderWinnerSms(w: Parameters<typeof winnerSmsValues>[0], s: WinnerSmsSettings): string {
  return fillWinnerSms(winnerSmsValues(w, s));
}

/** true when the text needs Unicode (anything outside 7-bit ASCII, e.g. Marathi or ₹). */
export function isUnicodeSms(text: string): boolean {
  return !/^[\x00-\x7F]*$/.test(text);
}

/**
 * SMS parts the operator bills for one message. Unicode: 70 characters in one part, 67 per part
 * when split; plain text: 160 / 153. Characters are counted as UTF-16 units (UCS-2).
 */
export function smsPartCount(text: string): number {
  const n = String(text || '').length;
  if (!n) return 0;
  const [single, multi] = isUnicodeSms(text) ? [70, 67] : [160, 153];
  return n <= single ? 1 : Math.ceil(n / multi);
}
