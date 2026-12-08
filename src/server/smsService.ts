import axios from "axios";
import dotenv from "dotenv";
import { isNotificationsDisabled } from "./outboundGuard";

dotenv.config();

export interface SendCouponSmsParams {
  mobile: string;
  customerName: string;
  couponCode: string;
  shopName: string;
  downloadUrl: string;
}

export interface SmsSendResult {
  success: boolean;
  requestId?: string;
  responseCode?: string;
  error?: string;
  /** The gateway's raw response body (JSON text), for checking delivery in MsgClub. */
  raw?: string;
}

/**
 * MSGClub SMS Service
 * DLT-approved MSGClub Gateway for Dhanlakshmi Mahaevents.
 *
 * Primary Approved DLT Template: Dhan-BJ-English-Service (5 Variables)
 * - Sender ID: DLMEVB
 * - Template ID: 1177179195827408749 (or configured via MSGCLUB_TMID)
 * - Category: Service Implicit / Self
 * - Approved DLT Template Text:
 *   Dear {#var#} , Registration Successful! Coupon: {#var#} Mobile: {#var#} Shop: {#var#} Event Date: 16-12-2026 Coupon: {#var#} - Dhanlakshmi Mahaevents
 *
 * Variable mapping (exact 5-variable positional order):
 * 1. {#var#} -> Customer Name
 * 2. {#var#} -> Coupon Code
 * 3. {#var#} -> Customer Mobile
 * 4. {#var#} -> Shop Name
 * 5. {#var#} -> Coupon Download URL (e.g. https://bjdhanlakshmimahaevents.in/dl?{couponCode})
 *
 * Backward-compatible templates supported via ENV (MSGCLUB_TMID):
 * - 1177179128649926611 (Dhan-BJ-New, Marathi)
 * - 1177178668797932687 (Dhan-BJ, Marathi)
 */
export async function sendCouponSms(params: SendCouponSmsParams): Promise<SmsSendResult> {
  if (isNotificationsDisabled()) {
    console.warn("[OUTBOUND-GUARD] sendCouponSms skipped: NOTIFICATIONS_DISABLED=true");
    return { success: false, error: "NOTIFICATIONS_DISABLED" };
  }
  try {
    const MSGCLUB_AUTH_KEY = process.env.MSGCLUB_AUTH_KEY || "";
    const MSGCLUB_SENDER_ID = process.env.MSGCLUB_SENDER_ID || "DLMEVB";
    const MSGCLUB_ROUTE_ID = process.env.MSGCLUB_ROUTE_ID || "1";
    const rawTmid = process.env.MSGCLUB_TMID;
    const MSGCLUB_TMID = (rawTmid && rawTmid.trim()) ? rawTmid.trim() : "1177179195827408749";
    const tmidSource = rawTmid && rawTmid.trim() ? "ENV (MSGCLUB_TMID)" : "DEFAULT_FALLBACK";
    const MSGCLUB_ENTITY_ID = process.env.MSGCLUB_ENTITY_ID || "";
    const MSGCLUB_TEMPLATE_ID = process.env.MSGCLUB_TEMPLATE_ID || "";
    const endpoint = process.env.MSGCLUB_ENDPOINT || "http://msg.msgclub.net/rest/services/sendSMS/sendGroupSms";

    // Safe diagnostic logging: log template resolution only (never log auth keys or secrets)
    console.log(`[SMS][MSGCLUB][DIAGNOSTIC] selected templateId: ${MSGCLUB_TMID} (source: ${tmidSource})`);

    if (!MSGCLUB_AUTH_KEY) {
      console.warn("[MSGClub SMS] MSGCLUB_AUTH_KEY not configured. Skipping SMS dispatch.");
      return { success: false, error: "MSGClub credentials missing" };
    }

    // 1. Sanitize variables
    const cleanName = (params.customerName || "").trim();
    const cleanCode = (params.couponCode || "").trim();
    // Normalize mobile: strip spaces, non-digits, leading +91 or 91 if 12 digits
    let cleanMobile = (params.mobile || "").replace(/\D/g, "");
    if (cleanMobile.length === 12 && cleanMobile.startsWith("91")) {
      cleanMobile = cleanMobile.slice(2);
    }
    const cleanShop = (params.shopName || "").trim();
    const cleanUrl = (params.downloadUrl || "").trim();

    if (!cleanMobile || cleanMobile.length !== 10) {
      console.warn("[MSGClub SMS] Invalid 10-digit recipient mobile number:", cleanMobile ? `***${cleanMobile.slice(-4)}` : "empty");
      return { success: false, error: "Invalid mobile number" };
    }

    // 2. Resolve template display name, message text, and content type
    let templateDisplayName: string;
    let formattedMessage: string;
    let smsContentType = process.env.MSGCLUB_SMS_CONTENT_TYPE || "english";

    if (MSGCLUB_TMID === "1177179128649926611") {
      templateDisplayName = "Dhan-BJ-New";
      formattedMessage = `प्रिय ${cleanName}, नोंदणी यशस्वी! कूपन: ${cleanCode} मोबाईल: ${cleanMobile} दुकान: ${cleanShop} कार्यक्रम: 16-12-2026 कूपन डाउनलोड: ${cleanUrl} - Dhanlakshmi Mahaevents`;
      smsContentType = process.env.MSGCLUB_SMS_CONTENT_TYPE || "unicode";
    } else if (MSGCLUB_TMID === "1177178668797932687") {
      templateDisplayName = "Dhan-BJ";
      formattedMessage = `प्रिय ${cleanName}, नोंदणी यशस्वी! कूपन: ${cleanCode} मोबाईल: ${cleanMobile} दुकान: ${cleanShop} कार्यक्रम: 16-12-2026 कूपन डाउनलोड: ${cleanUrl} - Dhanlakshmi Mahaevents`;
      smsContentType = process.env.MSGCLUB_SMS_CONTENT_TYPE || "unicode";
    } else if (process.env.MSGCLUB_MESSAGE_TEMPLATE) {
      templateDisplayName = "Custom-Template";
      formattedMessage = process.env.MSGCLUB_MESSAGE_TEMPLATE
        .replace(/\{#var1#\}|\{#name#\}/gi, cleanName)
        .replace(/\{#var2#\}|\{#coupon#\}/gi, cleanCode)
        .replace(/\{#var3#\}|\{#mobile#\}/gi, cleanMobile)
        .replace(/\{#var4#\}|\{#shop#\}/gi, cleanShop)
        .replace(/\{#var5#\}|\{#url#\}|\{#download#\}/gi, cleanUrl);
      smsContentType = process.env.MSGCLUB_SMS_CONTENT_TYPE || "english";
    } else {
      // Primary Approved English Template (5 variables):
      // Exact telecom approved DLT string:
      // "Dear {#var#} , Registration Successful! Coupon: {#var#} Mobile: {#var#} Shop: {#var#} Event Date: 16-12-2026 Coupon: {#var#} - Dhanlakshmi Mahaevents"
      // Variable 5 is the coupon download URL for the customer
      templateDisplayName = "Dhan-BJ-English-Service";
      formattedMessage = `Dear ${cleanName} , Registration Successful! Coupon: ${cleanCode} Mobile: ${cleanMobile} Shop: ${cleanShop} Event Date: 16-12-2026 Coupon: ${cleanUrl} - Dhanlakshmi Mahaevents`;
      smsContentType = process.env.MSGCLUB_SMS_CONTENT_TYPE || "english";
    }

    const maskedMobile = cleanMobile.length >= 4 ? `******${cleanMobile.slice(-4)}` : "******";

    console.log("[SMS][MSGCLUB] START");
    console.log(`[SMS][MSGCLUB] recipient: ${maskedMobile}`);
    console.log(`[SMS][MSGCLUB] coupon: ${cleanCode}`);
    console.log(`[SMS][MSGCLUB] template: ${templateDisplayName} (${MSGCLUB_TMID})`);
    console.log(`[SMS][MSGCLUB] sender: ${MSGCLUB_SENDER_ID}`);
    console.log("[SMS][MSGCLUB] variables (5 total):");
    console.log(`  1. customerName: ${cleanName}`);
    console.log(`  2. couponCode: ${cleanCode}`);
    console.log(`  3. mobile: ${maskedMobile}`);
    console.log(`  4. shopName: ${cleanShop}`);
    console.log(`  5. downloadUrl: ${cleanUrl}`);
    console.log("[SMS][MSGCLUB] request started");

    // 3. Build query parameters safely (Axios automatically handles proper URL encoding)
    const queryParams: Record<string, string> = {
      AUTH_KEY: MSGCLUB_AUTH_KEY,
      message: formattedMessage,
      senderId: MSGCLUB_SENDER_ID,
      routeId: MSGCLUB_ROUTE_ID,
      mobileNos: cleanMobile,
      smsContentType: smsContentType
    };

    if (MSGCLUB_TMID) {
      queryParams.tmid = MSGCLUB_TMID;
    }
    if (MSGCLUB_ENTITY_ID) {
      queryParams.entityid = MSGCLUB_ENTITY_ID;
    }
    if (MSGCLUB_TEMPLATE_ID) {
      queryParams.templateid = MSGCLUB_TEMPLATE_ID;
    }

    // 4. Dispatch HTTP GET request with 10s timeout
    const response = await axios.get(endpoint, {
      params: queryParams,
      timeout: 10000,
      validateStatus: () => true // Allow non-2xx status to be handled cleanly
    });

    const data = response.data;
    const responseCode = data?.responseCode ? String(data.responseCode) : "";
    const responseText = data?.response ? String(data.response) : "";
    const isSuccess = response.status === 200 && responseCode === "3001";

    console.log(`[SMS][MSGCLUB] HTTP status: ${response.status}`);
    console.log(`[SMS][MSGCLUB] responseCode: ${responseCode}`);
    console.log(`[SMS][MSGCLUB] requestId: ${responseText}`);
    console.log(`[SMS][MSGCLUB] result: ${isSuccess ? "SUCCESS" : "FAILED"}`);
    console.log("[SMS][MSGCLUB] END");

    // Code 3001 indicates success (response contains RequestId)
    try {
      const fs = await import("fs");
      const path = await import("path");
      const safeParams = { ...queryParams };
      delete safeParams.AUTH_KEY;
      const scratchDir = path.resolve(process.cwd(), "scratch");
      if (!fs.existsSync(scratchDir)) fs.mkdirSync(scratchDir, { recursive: true });
      fs.writeFileSync(
        path.join(scratchDir, "last_sms_dispatch.json"),
        JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            recipient: maskedMobile,
            couponCode: cleanCode,
            selectedTemplateId: MSGCLUB_TMID,
            templateSource: tmidSource,
            templateDisplayName,
            queryParams: safeParams,
            responseStatus: response.status,
            responseCode,
            requestId: responseText,
            success: isSuccess
          },
          null,
          2
        )
      );
    } catch {
      // Diagnostic writing is non-blocking
    }

    if (isSuccess) {
      return {
        success: true,
        requestId: responseText,
        responseCode
      };
    } else {
      return {
        success: false,
        responseCode,
        error: responseText || `HTTP Status ${response.status}`
      };
    }
  } catch (error: any) {
    console.error("[SMS][MSGCLUB] HTTP error / exception:", error.message);
    console.log("[SMS][MSGCLUB] result: FAILED");
    console.log("[SMS][MSGCLUB] END");
    try {
      const fs = await import("fs");
      const path = await import("path");
      const scratchDir = path.resolve(process.cwd(), "scratch");
      if (!fs.existsSync(scratchDir)) fs.mkdirSync(scratchDir, { recursive: true });
      fs.writeFileSync(
        path.join(scratchDir, "last_sms_dispatch.json"),
        JSON.stringify(
          {
            timestamp: new Date().toISOString(),
            success: false,
            error: error.message
          },
          null,
          2
        )
      );
    } catch {
      // Diagnostic writing is non-blocking
    }
    return {
      success: false,
      error: error.message
    };
  }
}

export interface SendTemplateSmsParams {
  /** 10-digit Indian mobile. */
  mobile: string;
  /** The final message text (a DLT-approved template, already filled). */
  message: string;
  /** DLT template id (MsgClub `tmid`), sent as text (19 digits do not fit a JS number). */
  templateId: string;
  /** MsgClub routeId; default MSGCLUB_ROUTE_ID (the coupon route). */
  routeId?: string;
  /** MsgClub senderId; default MSGCLUB_SENDER_ID / DLMEVB. */
  senderId?: string;
  /** MsgClub smsContentType ('unicode' | 'english'); default: unicode when the text is not plain ASCII. */
  contentType?: 'unicode' | 'english';
}

/**
 * One SMS with an explicit message and DLT template id (MsgClub, same gateway, account and request
 * shape as the coupon SMS: GET sendGroupSms with AUTH_KEY, message, senderId, routeId, mobileNos,
 * smsContentType, tmid, entityid). Used for the winner SMS of the admin Winners page. Never logs the
 * auth key or the full mobile number. The coupon SMS (sendMsgClubSms above) does not use this.
 */
export async function sendTemplateSms(params: SendTemplateSmsParams): Promise<SmsSendResult> {
  if (isNotificationsDisabled()) return { success: false, error: "NOTIFICATIONS_DISABLED" };
  const authKey = process.env.MSGCLUB_AUTH_KEY || "";
  if (!authKey) return { success: false, error: "MSGClub credentials missing" };
  const mobile = String(params.mobile || "").replace(/\D/g, "");
  if (mobile.length !== 10) return { success: false, error: "Invalid mobile number" };
  const message = String(params.message || "").trim();
  const templateId = String(params.templateId || "").trim();
  if (!message || !templateId) return { success: false, error: "SMS template not configured" };

  const queryParams: Record<string, string> = {
    AUTH_KEY: authKey,
    message,
    senderId: String(params.senderId || process.env.MSGCLUB_SENDER_ID || "DLMEVB"),
    routeId: String(params.routeId || process.env.MSGCLUB_ROUTE_ID || "1"),
    mobileNos: mobile,
    smsContentType: params.contentType || (/^[\x00-\x7F]*$/.test(message) ? "english" : "unicode"),
    tmid: templateId,
  };
  if (process.env.MSGCLUB_ENTITY_ID) queryParams.entityid = process.env.MSGCLUB_ENTITY_ID;
  try {
    const response = await axios.get(process.env.MSGCLUB_ENDPOINT || "http://msg.msgclub.net/rest/services/sendSMS/sendGroupSms", {
      params: queryParams,
      timeout: 10000,
      validateStatus: () => true,
    });
    const data = response.data;
    const responseCode = data?.responseCode ? String(data.responseCode) : "";
    const responseText = data?.response ? String(data.response) : "";
    let raw = "";
    try { raw = typeof data === "string" ? data : JSON.stringify(data); } catch { raw = String(data); }
    const ok = response.status === 200 && responseCode === "3001";
    console.log(`[SMS][MSGCLUB][winner] ******${mobile.slice(-4)} tmid=${templateId} route=${queryParams.routeId} type=${queryParams.smsContentType} http=${response.status} code=${responseCode} ${ok ? "SENT" : "FAILED"}`);
    return ok
      ? { success: true, requestId: responseText, responseCode, raw }
      : { success: false, responseCode, error: responseText || `HTTP Status ${response.status}`, raw };
  } catch (error: any) {
    console.error("[SMS][MSGCLUB][winner] request failed:", error?.message);
    return { success: false, error: String(error?.message || "Request failed") };
  }
}
