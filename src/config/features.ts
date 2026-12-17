/**
 * Centralized Application Feature Flags
 *
 * To toggle features, update the corresponding environment variable in `.env`
 * or modify the fallback value here.
 *
 * - `RESELLER_FEATURE_ENABLED`: Controls visibility and availability of Reseller portal,
 *   navigation, login tabs, downline MLM, and reseller administrative endpoints.
 */

export const RESELLER_FEATURE_ENABLED: boolean =
  (typeof import.meta !== 'undefined' && import.meta?.env &&
   (import.meta.env.VITE_RESELLER_FEATURE_ENABLED === 'true' ||
    import.meta.env.VITE_RESELLER_FEATURE_ENABLED === true)) ? true : false;
