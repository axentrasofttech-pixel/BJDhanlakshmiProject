/**
 * Winner SMS (Admin > Winners > Prize-wise): the ONE DLT-approved MsgClub template.
 *
 * The text below is registered with DLT and must match it character for character: never edit it
 * here without registering the new text first. Shared by the server (what is sent) and the admin UI
 * (the preview), so the preview is exactly the message that goes out.
 *
 *   Template name  Dhan-BJ-Winners        Type      Service Implicit, Unicode (Marathi)
 *   Sender         DLMEVB                 DLT id    1177179750642076885 (MsgClub `tmid`, sent as text)
 *
 * The DLT id actually sent comes from env WINNER_SMS_TEMPLATE_ID; sending is refused when that is
 * empty or is not WINNER_SMS_DLT_TEMPLATE_ID (the id this text was approved under).
 *
 * Variables, in order (each {#alp#} / {#num#} placeholder is filled left to right):
 *   1 customer name  2 coupon code of the winning coupon  3 prize name  4 loan number
 *   5 customer mobile (10 digits)  6 prize collection date (env WINNER_PRIZE_COLLECTION_DATE)
 *   7 dealer (shop) name of the winning coupon
 *   8 dealer contact: retailers.contact_no of the winning shop, 10 digits; fallback env
 *     WINNER_SMS_CONTACT_NUMBER when the shop has no valid number
 */
export const WINNER_SMS_TEMPLATE_NAME = 'Dhan-BJ-Winners';
export const WINNER_SMS_SENDER_ID = 'DLMEVB';
export const WINNER_SMS_DLT_TEMPLATE_ID = '1177179750642076885';

export const WINNER_SMS_TEMPLATE_TEXT =
  'अभिनंदन {#alp#}! आपण लकी ड्रॉमध्ये कूपन क्रमांक {#alp#} द्वारे {#alp#} हे बक्षीस जिंकले आहे. आपला तपशील खालीलप्रमाणे: * कर्ज क्रमांक: {#alp#} * ग्राहक मोबाईल क्रमांक: {#num#} * बक्षीस संकलनाची तारीख: {#alp#} * डीलरचे नाव: {#alp#} महत्त्वाची सूचना: ₹10,000 पेक्षा जास्त किमतीच्या बक्षिसांवर नियमानुसार 30% TDS लागू आहे. कृपया विशेष नोंद घ्यावी: लागू असलेली 30% TDS रक्कम केवळ संबंधित अधिकृत डीलरच्या काउंटरवरच जमा करावी. कोणत्याही व्यक्तीने फोन कॉल, WhatsApp किंवा इतर कोणत्याही माध्यमातून TDS रक्कम भरण्याची मागणी केल्यास पैसे भरू नयेत. अशा कोणत्याही अनधिकृत मागणीला प्रतिसाद देऊ नये. ग्राहकांनी आर्थिक फसवणूक टाळण्यासाठी ही सूचना गांभीर्याने घ्यावी. अधिक माहितीसाठी डीलर संपर्क: {#num#} धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents';

/** The variables in template order; `num` ones are digits only. */
export const WINNER_SMS_VARIABLES = [
  { key: 'customer_name', type: 'alp', label: 'Customer name' },
  { key: 'coupon_code', type: 'alp', label: 'Coupon code' },
  { key: 'prize_name', type: 'alp', label: 'Prize name' },
  { key: 'loan_number', type: 'alp', label: 'Loan number' },
  { key: 'customer_mobile', type: 'num', label: 'Customer mobile' },
  { key: 'collection_date', type: 'alp', label: 'Prize collection date' },
  { key: 'dealer_name', type: 'alp', label: 'Dealer name' },
  { key: 'contact_number', type: 'num', label: 'Dealer contact' },
] as const;

export type WinnerSmsVarKey = (typeof WINNER_SMS_VARIABLES)[number]['key'];
export type WinnerSmsValues = Record<WinnerSmsVarKey, string>;

/** DLT limit for one variable. */
export const WINNER_SMS_VAR_MAX = 30;
