/**
 * Winner SMS (Admin > Winners > Prize-wise): the ONE DLT-approved MsgClub template.
 *
 * The text below is registered with DLT and must match it character for character: never edit it
 * here without registering the new text first. Shared by the server (what is sent) and the admin UI
 * (the preview), so the preview is exactly the message that goes out.
 *
 *   Template name  Dhan-BJ-Win            Category  Promotional (no sending 9 PM - 9 AM IST)
 *   Sender         DLMEVB                 DLT id    1177179663944744225 (MsgClub `tmid`, sent as text)
 *
 * Variables, in order (each {#alp#} / {#num#} placeholder is filled left to right):
 *   1 customer name  2 coupon code  3 prize name  4 loan number  5 customer mobile (10 digits)
 *   6 prize collection date (env WINNER_SMS_COLLECTION_DATE)  7 shop / dealer name
 *   8 contact number: the dealer (retailers.contact_no of the winning shop), 10 digits;
 *     fallback env WINNER_SMS_CONTACT_NUMBER when the shop has no valid number
 */
export const WINNER_SMS_TEMPLATE_NAME = 'Dhan-BJ-Win';
export const WINNER_SMS_SENDER_ID = 'DLMEVB';
export const WINNER_SMS_DLT_TEMPLATE_ID = '1177179663944744225';

export const WINNER_SMS_TEMPLATE_TEXT =
  'अभिनंदन {#alp#}! आपण लकी ड्रॉमध्ये कूपन क्रमांक {#alp#} द्वारे {#alp#} हे बक्षीस जिंकले आहे. कर्ज क्रमांक {#alp#}. ग्राहक मोबाईल क्रमांक {#num#}. बक्षीस संकलनाची तारीख {#alp#}. डीलरचे नाव {#alp#}. ₹10,000 पेक्षा जास्त रकमेच्या बक्षिसावर 30% TDS लागू आहे. संपर्क: {#num#}. - Dhanlakshmi Mahaevents';

/** The variables in template order; `num` ones are digits only. */
export const WINNER_SMS_VARIABLES = [
  { key: 'customer_name', type: 'alp' },
  { key: 'coupon_code', type: 'alp' },
  { key: 'prize_name', type: 'alp' },
  { key: 'loan_number', type: 'alp' },
  { key: 'customer_mobile', type: 'num' },
  { key: 'collection_date', type: 'alp' },
  { key: 'dealer_name', type: 'alp' },
  { key: 'contact_number', type: 'num' },
] as const;

export type WinnerSmsVarKey = (typeof WINNER_SMS_VARIABLES)[number]['key'];
export type WinnerSmsValues = Record<WinnerSmsVarKey, string>;

/** DLT limit for one variable. */
export const WINNER_SMS_VAR_MAX = 30;
