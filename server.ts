import "dotenv/config";
import express from "express";
import path from "path";
import mysql from "mysql2/promise";
import dotenv from "dotenv";
import axios from "axios";
import { installOutboundGuard } from "./src/server/outboundGuard";
import { sendWinnerNotification } from "./src/server/winnerNotificationService";
import PDFDocument from "pdfkit";
import fs from "fs";
import sharp from "sharp";
import multer from "multer";
import FormData from "form-data";
import http from "http";
import crypto from "crypto";
import { Server as SocketIOServer } from "socket.io";
import { generateServerCouponPdf } from "./src/server/couponPdfService";
import { generatePaymentReceiptPdf } from "./src/server/paymentReceiptPdfService";
import { getOrGenerateCouponImage } from "./src/server/couponImageService";
import { sendCouponSms } from "./src/server/smsService";
import { sendAiSensyCouponWhatsApp } from "./src/server/whatsappService";
import { sanitizeMobileInput, isValidIndianMobile } from "./src/utils/mobileValidation";
import {
  checkCustomerUniqueness,
  acquireCustomerLocks,
  releaseCustomerLocks,
  normalizeCustomerMobile,
  normalizeLoanNumber
} from "./src/server/customerValidationService";
import { generateBulkCoupons } from "./src/server/bulkCouponService";
import { levelLabel } from "./src/utils/levelLabels";
import { getSpinDurationMs } from "./src/utils/spinDuration";
import {
  formatISTDate,
  formatISTDateTime,
  formatISTDateOnly,
  buildISTDateFilter,
  getNextDayYMD,
  getExpiryDateIST
} from "./src/utils/timezone";
import {
  DrawLevel,
  getZsmDrawRules,
  resolveApplicableRule,
  getDrawScopes,
  previewDrawScope,
  createDrawBatch,
  revealNextWinner,
  getActiveBatch,
  getActiveZsms,
  getDrawBatchesHistory,
  getScopePrizes,
  revertDrawBatch,
  getScopeRetailers,
  issueTestCustomerCoupons,
  verifyTestEnvironmentSafety,
  getBatchWinners,
  getBatchProofSummary,
  verifyDrawBatchProof,
  getUnmappedRetailers,
  completeBatchAllWinners,
  executeCompleteDrawBatch,
  getScopeParticipants,
  generateWheelSegments,
  generateInProgressWheel,
  fisherYatesShuffle,
  notPreviousWinnerSql,
  getDrawDataIssues,
  getBsmLocationEligibility,
  resolveScopeZsmId,
  assertNoReservedWinnersOnConnection,
} from "./src/server/luckyDrawService";
import { maskMobile, maskPhonesDeep } from "./src/utils/maskMobile";
import { attachRevealInfo } from "./src/server/revealWinnerInfo";
import { revealTharLoans } from "./src/server/tharLoanReveal";
import { maskWheelSegments } from "./src/utils/maskLoanNumber";
import {
  authenticateWorkflowOperator,
  getWorkflowStatus,
  executeWorkflowDraw
} from "./src/server/drawWorkflowService";
import {
  listDrawsForRevert,
  previewRevertOperation,
  executeRevertOperation,
  listRevertAuditLogs,
  isBulkResetEnabled,
  getLevelResetAvailability,
  previewLevelResetAll,
  executeLevelResetAll
} from "./src/server/drawRevertService";
import { invalidateDrawListSnapshot, startDrawListSnapshotKeepWarm } from "./src/server/drawListSnapshot";
import {
  listPreassignedSlots,
  validateLoanForPreassignedSlot,
  assignPreassignedSlot,
  clearPreassignedSlot,
  getSlotAudits,
  loadActiveReservedSets,
  searchLoansForPreassignedSlot,
} from "./src/server/preassignedPrizesService";
import { isServerBundlePath } from "./src/server/staticGuard";
import {
  getTestCouponAssignmentOverview,
  prepareTestCouponStock,
  assignTestCouponsToCustomers,
  cleanupTestCouponAllocations
} from "./src/server/testCouponAssignmentService";

dotenv.config();
installOutboundGuard();

// Import persistent uploads configuration
import {
  getPersistentUploadsDir,
  getBundledUploadsDir,
  getQrCodesDir,
  getPaymentProofsDir,
  getCouponsDir,
  seedPersistentStorage
} from "./src/server/storageConfig";
import { cachedDrawScope, drawScopeCacheKey, invalidateDrawScopeCache, warmDrawScopeCache } from "./src/server/drawScopeCache";
import { normalizeSubDraw } from "./src/server/zsmSubDraw";

// Persistent and bundled uploads storage configuration
const persistentUploadsDir = getPersistentUploadsDir();
const bundledUploadsDir = getBundledUploadsDir();
const uploadsDir = persistentUploadsDir; // For backward-compatibility with existing references
const couponsDir = getCouponsDir();
const paymentProofsDir = getPaymentProofsDir();
const qrCodesDir = getQrCodesDir();

// Seed existing historical uploads from bundled folder into persistent storage if not already present
seedPersistentStorage();

// Memory storage multer for payment proof validation (magic bytes, 5MB limit)
const paymentProofUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB maximum
  }
});

// Memory storage multer for QR code upload (max 5MB)
const qrCodeUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB maximum
  }
});

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, persistentUploadsDir)
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9)
    cb(null, uniqueSuffix + '-' + file.originalname)
  }
});

const upload = multer({ storage: storage });


const dbHost = (process.env.DB_HOST || '127.0.0.1').replace('localhost', '127.0.0.1');
const dbPort = process.env.DB_PORT || '3306';
const dbUser = process.env.DB_USER || 'root';
const dbPassword = process.env.DB_PASSWORD || '';
const dbName = process.env.DB_NAME || 'latest_dhanalkshmi_db';
const fallbackDbUrl = `mysql://${encodeURIComponent(dbUser)}:${encodeURIComponent(dbPassword)}@${dbHost}:${dbPort}/${dbName}`;
const dbUrl = (process.env.DATABASE_URL || fallbackDbUrl).replace('@localhost:', '@127.0.0.1:');

import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import {
  JWT_SECRET,
  authenticateToken,
  authenticateDrawWorkflowToken,
  authenticateAdminOrHierarchy,
  requireStrictSuperAdmin,
  createStrictRetailerAuthMiddleware
} from "./src/server/authMiddleware";
import {
  getRetailerDeclaredWinners,
  exportRetailerWinnersWorkbook
} from "./src/server/retailerWinnersService";
import { listRetailerIssuedCoupons } from "./src/server/retailerIssuedCouponsService";
import { registerWinnersRoutes, handleAdminWinnersPaged } from "./src/server/winnersRoutes";
import { liveLockExpiry, LIVE_LOCK_CHECK_MS } from "./src/server/drawLiveLock";
import { authorizeShopCustomersAccess } from "./src/server/shopCustomersAccess";
export { authenticateToken };
import { setupHierarchyRoutes } from "./src/server/hierarchy/hierarchyRoutes";
import { setupBsmRetailerReportRoutes } from "./src/server/reports/bsmRetailerReportRoutes";
import { verifyBsmRegistrationToken, authenticateHierarchyOrAdmin } from "./src/server/hierarchy/hierarchyAuth";
import {
  createRegistrationPaymentOrder,
  verifyRazorpaySignature,
  verifyWebhookSignature,
  finalizeSuccessfulRegistrationPayment
} from "./src/server/registrationPaymentService";
import {
  getActiveCouponPricing,
  createCouponPaymentOrder,
  finalizeSuccessfulCouponPayment,
  getRetailerCouponPurchases,
  submitManualCouponPayment,
  approveManualCouponPayment,
  rejectManualCouponPayment,
  getAdminManualCouponPayments,
  getAdminManualCouponPaymentById,
  getAdminManualCouponSummary
} from "./src/server/couponPurchaseService";
import {
  getActivePaymentSettings,
  getAdminPaymentSettings,
  updatePaymentMethodSetting,
  updateManualPaymentDetails,
  updatePaymentVisibilitySettings,
  validatePaymentProofFile,
  createManualRetailerRegistration,
  approveManualRetailerPayment,
  rejectManualRetailerPayment,
  resubmitManualRetailerPayment,
  findAuthoritativeRegistrationInvoice
} from "./src/server/manualPaymentService";
import { resolveHierarchyLineage } from "./src/server/hierarchy/hierarchyService";
import {
  getAllZsmPaymentSettings,
  getZsmPaymentSettingsById,
  updateZsmPaymentSettings,
  getAuthoritativeActivePaymentSettings,
  getZsmRazorpayCredentials,
  resolveAuthoritativeZsmId
} from "./src/server/zsmPaymentService";
import {
  initSystemSettings,
  getSystemSettings,
  updateSystemSettings,
  isOperationsPaused,
  isRevenueAdjustmentEnabled,
  checkOperationsNotPaused,
  adjustRevenueNumber,
  adjustRevenueAmount,
  OPERATIONS_PAUSED_ERROR_MESSAGE
} from "./src/server/systemSettingsService";

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || 'rzp_test_mock_key';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || 'rzp_test_mock_secret';
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET || 'rzp_webhook_mock_secret';

/**
 * Middleware for broadcast operations (e.g. /api/draw/clear, /api/draw/reveal-done).
 * Accepts either a valid Admin JWT Bearer token OR the authorized broadcast passcode START123.
 */
export function authenticateAdminOrBroadcast(req: any, res: any, next: any) {
  const passcode = req.headers['x-broadcast-passcode'] || req.body?.passcode;
  if (passcode === 'START123') {
    req.user = { role: 'broadcast', username: 'Broadcast Operator' };
    return next();
  }

  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.split(' ')[1]) || (typeof req.query?.token === 'string' ? req.query.token : undefined);
  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      error: 'Unauthorized: Admin authentication token or broadcast passcode required',
      message: 'Unauthorized: Admin authentication token or broadcast passcode required'
    });
  }

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) {
      if (err?.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          code: 'TOKEN_EXPIRED',
          error: 'Unauthorized: Token has expired',
          message: 'Your session has expired. Please log in again.'
        });
      }
      return res.status(401).json({
        success: false,
        code: 'INVALID_TOKEN',
        error: 'Unauthorized: Invalid or expired token',
        message: 'Invalid or expired token'
      });
    }
    const role = (user?.role || '').toLowerCase();
    if (role !== 'admin') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Forbidden: Admin role required',
        message: 'Forbidden: Admin role required'
      });
    }
    req.user = user;
    next();
  });
}

// Setup MySQL connection pool with explicit Asia/Kolkata (IST, UTC+05:30) timezone configuration
const pool = mysql.createPool({
  uri: dbUrl,
  timezone: '+05:30'
});

// Enforce Asia/Kolkata (+05:30) session timezone on every pooled connection
pool.on('connection', (connection: any) => {
  connection.query("SET time_zone = '+05:30'");
});

// In-memory caches for coupon inventory and distribution (scoped by Diamond ID with 60s TTL)
const couponStatsCache = new Map<string, { timestamp: number; data: any }>();
const couponTerritoryCache = new Map<string, { timestamp: number; data: any }>();
const couponDistLocationsCache = new Map<string, { timestamp: number; summary: any; locations: any[] }>();
let publicStatsCache: { timestamp: number; data: any } | null = null;

export function invalidateCouponCaches() {
  invalidateDrawListSnapshot();
  invalidateDrawScopeCache();
  couponStatsCache.clear();
  couponTerritoryCache.clear();
  couponDistLocationsCache.clear();
  publicStatsCache = null;
}

export async function authenticateRetailer(req: any, res: any, next: any) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  // 1. If Bearer token is provided, verify via JWT AND check live database status
  if (token) {
    return jwt.verify(token, JWT_SECRET, async (err: any, user: any) => {
      if (err) {
        if (err?.name === 'TokenExpiredError') {
          return res.status(401).json({
            success: false,
            code: 'TOKEN_EXPIRED',
            error: 'Unauthorized: Token has expired',
            message: 'Your session has expired. Please log in again.'
          });
        }
        return res.status(401).json({
          success: false,
          code: 'INVALID_TOKEN',
          error: 'Unauthorized: Invalid or expired token',
          message: 'Invalid or expired token'
        });
      }
      const role = (user?.role || '').toLowerCase();
      if (role !== 'retailer') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          message: 'Forbidden: Retailer role required'
        });
      }

      try {
        const [rows]: any = await pool.query(
          'SELECT id, shop_name, owner_name, contact_no, pin, status, role FROM retailers WHERE id = ?',
          [user.id]
        );

        if (!rows || rows.length === 0) {
          return res.status(401).json({
            success: false,
            code: 'USER_NOT_FOUND',
            message: 'Unauthorized: Retailer account not found'
          });
        }

        const retailer = rows[0];
        if (retailer.status !== 'Active') {
          return res.status(403).json({
            success: false,
            code: 'ACCOUNT_DEACTIVATED',
            error: 'Your retailer account has been deactivated. Please contact the administrator.',
            message: 'Your retailer account has been deactivated. Please contact the administrator.'
          });
        }

        req.retailer = retailer;
        req.retailerId = Number(retailer.id);
        next();
      } catch (dbErr) {
        console.error('authenticateRetailer token db verification error:', dbErr);
        return res.status(500).json({
          success: false,
          message: 'Internal server error during retailer authentication'
        });
      }
    });
  }

  // 2. Fallback: Authenticate via existing Retailer Session (localStorage 'retailer' object)
  const retailerId = req.headers['x-retailer-id'] || req.query.retailer_id || (req.body && (req.body.retailer_id || req.body.retailerId));
  const contactNo = req.headers['x-retailer-contact'];
  const pin = req.headers['x-retailer-pin'];

  if (!retailerId) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      message: 'Unauthorized: Retailer authentication required'
    });
  }

  // Require session credential validation (contact number or PIN) to prevent unauthenticated arbitrary spoofing
  if (!pin && !contactNo) {
    return res.status(401).json({
      success: false,
      code: 'CREDENTIALS_REQUIRED',
      message: 'Unauthorized: Retailer session credentials required'
    });
  }

  try {
    const [rows]: any = await pool.query(
      'SELECT id, shop_name, owner_name, contact_no, pin, status, role FROM retailers WHERE id = ?',
      [retailerId]
    );

    if (!rows || rows.length === 0) {
      return res.status(401).json({
        success: false,
        code: 'USER_NOT_FOUND',
        message: 'Unauthorized: Retailer account not found'
      });
    }

    const retailer = rows[0];

    // Verify session credentials against database record
    if (pin && String(retailer.pin).trim() !== String(pin).trim()) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Unauthorized: Invalid retailer session credentials'
      });
    }

    if (contactNo && String(retailer.contact_no).trim() !== String(contactNo).trim()) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Unauthorized: Invalid retailer session credentials'
      });
    }

    const role = (retailer.role || 'Retailer').toLowerCase();
    if (role !== 'retailer') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Forbidden: Retailer role required'
      });
    }

    if (retailer.status !== 'Active') {
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_DEACTIVATED',
        error: 'Your retailer account has been deactivated. Please contact the administrator.',
        message: 'Your retailer account has been deactivated. Please contact the administrator.'
      });
    }

    req.retailer = retailer;
    req.retailerId = Number(retailer.id);

    // Issue fresh JWT token in response headers so the client can cache it
    const freshToken = jwt.sign(
      { id: retailer.id, role: 'retailer', contact_no: retailer.contact_no, shop_name: retailer.shop_name },
      JWT_SECRET,
      { expiresIn: '30d' }
    );
    res.setHeader('x-retailer-token', freshToken);
    res.setHeader('Access-Control-Expose-Headers', 'x-retailer-token');

    next();
  } catch (err: any) {
    console.error('authenticateRetailer session verification error:', err);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during retailer authentication'
    });
  }
}

// Centralized Feature Flag: Reseller Functionality
const RESELLER_FEATURE_ENABLED = process.env.RESELLER_FEATURE_ENABLED === 'true';

const checkResellerFeature = (req: any, res: any, next: any) => {
  if (!RESELLER_FEATURE_ENABLED) {
    return res.status(403).json({
      success: false,
      message: "Reseller functionality is currently disabled."
    });
  }
  next();
};

async function generateUniqueCouponCode(connectionOrPool: any, existingInBatch: Set<string> = new Set()) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let isUnique = false;
  let code = '';
  while (!isUnique) {
    let result = 'DM';
    for (let j = 0; j < 7; j++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    code = result;
    if (existingInBatch.has(code)) continue;

    const [existing]: any = await connectionOrPool.query('SELECT id FROM coupons WHERE id = ?', [code]);
    if (existing.length === 0) isUnique = true;
  }
  existingInBatch.add(code);
  return code;
}

/**
 * @deprecated Legacy wrapper for DLT SMS. Delegates to central MSGClub sendCouponSms service.
 */
async function sendDLTSMS(mobile: string, customerName: string, couponCode: string, shopName: string, downloadUrl?: string) {
  const rawAppUrl = (process.env.APP_URL || "https://bjdhanlakshmimahaevents.in").trim().replace(/\/+$/, "");
  const baseAppUrl = /^https?:\/\//i.test(rawAppUrl) ? rawAppUrl : `https://${rawAppUrl}`;
  const finalDownloadUrl = downloadUrl
    ? downloadUrl.trim()
    : `${baseAppUrl}/dl?${encodeURIComponent(couponCode)}`;

  return sendCouponSms({
    mobile,
    customerName,
    couponCode,
    shopName,
    downloadUrl: finalDownloadUrl
  });
}

/**
 * Single source of truth for Draw Date across the coupon system.
 * Queries draw_settings table for the configured draw_date.
 * Returns formatted 'YYYY-MM-DD' or empty string if no valid date exists.
 */
async function getActiveDrawDate(): Promise<string> {
  try {
    const [rows]: any = await pool.query(
      "SELECT DATE_FORMAT(draw_date, '%Y-%m-%d') as draw_date FROM draw_settings WHERE id = 1 LIMIT 1"
    );
    if (rows && rows.length > 0 && rows[0].draw_date) {
      return String(rows[0].draw_date).trim();
    }
    return "";
  } catch (err: any) {
    console.error("Failed to query active draw date from draw_settings:", err.message);
    return "";
  }
}

// Seed DB with some dummy data if empty
async function seedDB() {
  try {
    await pool.query(`
 CREATE TABLE IF NOT EXISTS admins (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(255) NOT NULL UNIQUE,
  password VARCHAR(255) NOT NULL,
  mobile VARCHAR(20) UNIQUE,
  pin VARCHAR(255),
  name VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)
    `);
    await pool.query(`
 CREATE TABLE IF NOT EXISTS prizes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  image_url VARCHAR(255),
  tier INT NOT NULL,
  total_quantity INT NOT NULL DEFAULT 0,
  drawn_quantity INT NOT NULL DEFAULT 0,
  is_locked BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)
    `);
    const [adminRows]: any = await pool.query('SELECT COUNT(*) as count FROM admins');
    if (adminRows[0].count === 0) {
      console.warn('[SECURITY] admins table is empty. Provision a bcrypt-hashed admin account manually or via scripts/hash-admin-passwords.ts.');
    }

    // Ensure admins.pin column is wide enough to store bcrypt hashes (60+ chars)
    try {
      await pool.query(`ALTER TABLE admins MODIFY COLUMN pin VARCHAR(255) NULL`);
    } catch (e: any) { }

    // const [rows]: any = await pool.query('SELECT COUNT(*) as count FROM retailers');
    // if (rows[0].count === 0) {
    //   await pool.query(`INSERT INTO retailers (shop_name, address, owner_name, contact_no, status) VALUES 
    //     ('RK Electronics', 'Pune', 'Ramesh', '9876543210', 'Active'),
    //     ('Sharma Supermart', 'Mumbai', 'Suresh', '9876543211', 'Active'),
    //     ('Priya Textiles', 'Nagpur', 'Priya', '9876543212', 'Active'),
    //     ('Tech World Electronics', 'Delhi', 'John', '9876543213', 'Active')
    //   `);
    // }
  } catch (e) {
    console.error("Seed error", e);
  }
}

async function migrateDB() {
  const columns = [
    'aadhar_front_url VARCHAR(255) NULL',
    'aadhar_back_url VARCHAR(255) NULL',
    'qr_code VARCHAR(255) NULL',
    'payment_proof VARCHAR(255) NULL',
    'pan_number VARCHAR(255) NULL',
    'aadhar_number VARCHAR(255) NULL',
    'bank_name VARCHAR(255) NULL',
    'account_no VARCHAR(255) NULL',
    'ifsc_code VARCHAR(255) NULL',
    'upi_id VARCHAR(255) NULL',
    'retailer_ref_id VARCHAR(255) NULL',
    'referred_by VARCHAR(255) NULL',
    'email VARCHAR(255) NULL',
    'category VARCHAR(255) NULL',
    'gst_number VARCHAR(255) NULL',
    'district VARCHAR(255) NULL',
    'taluka VARCHAR(255) NULL',
    'city VARCHAR(255) NULL',
    'state VARCHAR(255) NULL',
    'country VARCHAR(255) NULL',
    'event_fees VARCHAR(255) NULL',
    'role VARCHAR(255) NULL DEFAULT "Retailer"'
  ];

  for (let col of columns) {
    try {
      await pool.query(`ALTER TABLE retailers ADD COLUMN ${col};`);
      console.log(`Added column: ${col} to retailers`);
    } catch (e: any) {
      // Column might already exist, safe to ignore
    }
  }

  try {
    await pool.query(`ALTER TABLE customer_coupons ADD COLUMN amount DECIMAL(10,2) DEFAULT 0.00;`);
    console.log(`Added column: amount to customer_coupons`);
  } catch (e: any) {
    // Column might already exist, safe to ignore
  }

  const prizeColumns = [
    'name VARCHAR(255) NULL',
    'image_url VARCHAR(255) NULL',
    'tier INT NULL DEFAULT 1',
    'total_quantity INT NULL DEFAULT 0',
    'drawn_quantity INT NULL DEFAULT 0',
    'is_locked BOOLEAN DEFAULT FALSE'
  ];
  for (let col of prizeColumns) {
    try {
      await pool.query(`ALTER TABLE prizes ADD COLUMN ${col};`);
      console.log(`Added column: ${col} to prizes`);
    } catch (e: any) {
      // Column might already exist, safe to ignore
    }
  }

  // Data migration for existing prizes if name is missing but prize_name exists
  try {
    await pool.query(`UPDATE prizes SET name = prize_name WHERE name IS NULL AND prize_name IS NOT NULL;`);
    await pool.query(`UPDATE prizes SET drawn_quantity = winner_count WHERE drawn_quantity = 0 AND winner_count IS NOT NULL;`);
    await pool.query(`UPDATE prizes SET tier = 1 WHERE is_high_value = 1;`);
  } catch (e: any) {
    // If prize_name or winner_count doesn't exist, ignore
  }

  // Drop legacy columns to clean up the table
  try {
    await pool.query(`ALTER TABLE prizes DROP COLUMN prize_name`);
  } catch (e: any) { }
  try {
    await pool.query(`ALTER TABLE prizes DROP COLUMN total_qty`);
  } catch (e: any) { }
  try {
    await pool.query(`ALTER TABLE prizes DROP COLUMN remaining_qty`);
  } catch (e: any) { }
  try {
    await pool.query(`ALTER TABLE prizes DROP COLUMN priority_order`);
  } catch (e: any) { }
  try {
    await pool.query(`ALTER TABLE prizes DROP COLUMN is_high_value`);
  } catch (e: any) { }

  // Add UNIQUE constraint to winners for coupon_id to prevent double-wins
  try {
    await pool.query(`ALTER TABLE winners ADD CONSTRAINT unique_coupon UNIQUE (coupon_id)`);
    console.log(`Added UNIQUE constraint on coupon_id in winners`);
  } catch (e: any) { }

  // Ensure high-performance composite index on coupons for inventory sorting and pagination
  try {
    const [existing]: any = await pool.query("SHOW INDEX FROM coupons WHERE Key_name = 'idx_coupons_created_at'");
    if (existing.length === 0) {
      await pool.query("CREATE INDEX idx_coupons_created_at ON coupons (created_at DESC, id DESC)");
      console.log(`[DB] Created index idx_coupons_created_at ON coupons (created_at DESC, id DESC)`);
    }
  } catch (e: any) {
    console.warn(`[DB] Could not ensure idx_coupons_created_at:`, e.message);
  }

  // Ensure zsm_id column exists on locations table for Diamond territory filtering
  try {
    const [existingCols]: any = await pool.query("SHOW COLUMNS FROM locations LIKE 'zsm_id'");
    if (existingCols.length === 0) {
      await pool.query("ALTER TABLE locations ADD COLUMN zsm_id INT NULL DEFAULT NULL AFTER display_order, ADD KEY idx_locations_zsm (zsm_id)");
      console.log(`[DB] Created column zsm_id and index idx_locations_zsm on locations`);
    }
  } catch (e: any) {
    console.warn(`[DB] Could not ensure zsm_id in locations:`, e.message);
  }
}

async function startServer() {
  const app = express();
  const PORT = process.env.PORT || 5012;

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: { origin: "*" }
  });

  // Track live broadcast state in-memory so audience screens restore state on refresh / reconnect
  let activeLiveBroadcastState: any = null;

  // Socket.IO Handshake Authentication Middleware
  // Enforces that only verified Admin users can connect to live draw broadcast streams
  io.use((socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        (socket.handshake.headers?.authorization?.startsWith('Bearer ')
          ? socket.handshake.headers.authorization.split(' ')[1]
          : undefined) ||
        (typeof socket.handshake.query?.token === 'string' ? socket.handshake.query.token : undefined);

      if (!token) {
        return next(new Error('Unauthorized: Authentication token required'));
      }

      jwt.verify(token as string, JWT_SECRET, (err: any, decoded: any) => {
        if (err) {
          return next(
            new Error(
              err.name === 'TokenExpiredError'
                ? 'Unauthorized: Token expired'
                : 'Unauthorized: Invalid token'
            )
          );
        }
        const role = (decoded?.role || '').toLowerCase();
        if (role !== 'draw_operator') {
          return next(new Error('Forbidden: Draw operator access required'));
        }
        (socket as any).user = decoded;
        next();
      });
    } catch (err: any) {
      return next(new Error('Authentication failed'));
    }
  });

  // "Draw in progress" lock of the live stage (src/server/drawLiveLock.ts): it expires when the device
  // that controls the draw stops sending heartbeats (crash, closed browser) or the spin is long overdue.
  // Only the in-memory lock is dropped: the batch stays IN_PROGRESS with its saved winners and any
  // operator can resume it from the list ("Interrupted — resume").
  const touchLiveController = () => {
    if (activeLiveBroadcastState) activeLiveBroadcastState.controllerSeenAt = Date.now();
  };
  const expireLiveLockIfStale = (): boolean => {
    const state = activeLiveBroadcastState;
    const expiry = liveLockExpiry(state, Date.now());
    if (!state || !expiry.expired) return false;
    activeLiveBroadcastState = null;
    console.warn(`[draw live lock] released ${state.batchId || '(no batch)'} (${expiry.reason}): its controlling device is gone; the draw can be resumed`);
    io.emit('DRAW_INTERRUPTED', {
      batchId: state.batchId || null,
      drawLevel: state.drawLevel || null,
      scopeId: state.scopeId || null,
      scopeName: state.scopeName || '',
      reason: expiry.reason,
      serverTime: Date.now()
    });
    return true;
  };
  const liveLockTimer = setInterval(expireLiveLockIfStale, LIVE_LOCK_CHECK_MS);
  if (typeof (liveLockTimer as any).unref === 'function') (liveLockTimer as any).unref();

  io.on("connection", (socket) => {
    socket.emit("SERVER_TIME", { serverTime: Date.now() });
    expireLiveLockIfStale();
    if (activeLiveBroadcastState) {
      socket.emit("SYNC_LIVE_STATE", {
        ...maskPhonesDeep(activeLiveBroadcastState),
        serverTime: Date.now()
      });
    }
    socket.on("REQUEST_LIVE_STATE", () => {
      expireLiveLockIfStale();
      if (activeLiveBroadcastState) {
        socket.emit("SYNC_LIVE_STATE", {
          ...maskPhonesDeep(activeLiveBroadcastState),
          serverTime: Date.now()
        });
      } else {
        socket.emit("SERVER_TIME", { serverTime: Date.now() });
        // nothing on the live stage: a screen still following an old draw goes back to its list
        socket.emit("NO_LIVE_DRAW", { serverTime: Date.now() });
      }
    });
  });

  app.use(express.json({
    limit: '50mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    }
  }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Draw location-list snapshot (src/server/drawListSnapshot.ts) caches customer_coupons / customers /
  // coupons.retailer_id. Any API write may touch those, so every mutating request invalidates it once
  // it has finished (after its commit). The draw-flow routes below never write those tables and are
  // exempt, so the list stays warm across START DRAW -> winners -> NEXT.
  const DRAW_FLOW_WRITE_PATHS = new Set([
    '/api/draw/batch/create',
    '/api/draw/batch/spin',
    '/api/draw/batch/completed',
    '/api/draw/batch/complete-all',
    '/api/draw/batch/reveal-next',
    '/api/draw/batch/execute-complete',
    '/api/draw/batch/reveal-finished',
    '/api/draw/batch/heartbeat',
    '/api/draw/workflow/authenticate',
    '/api/draw/workflow/execute-draw',
    '/api/draw/reveal-done',
    '/api/draw/clear',
    '/api/draw/force-unlock',
  ]);
  app.use((req, res, next) => {
    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !DRAW_FLOW_WRITE_PATHS.has(req.path)) {
      let done = false;
      const invalidate = () => {
        if (done) return;
        done = true;
        invalidateDrawListSnapshot();
      };
      res.on('finish', invalidate);
      res.on('close', invalidate);
    }
    next();
  });

  // Per-scope draw previews (src/server/drawScopeCache.ts) depend on prize stock and draw batches too, so
  // EVERY write clears them, the draw-flow writes included. Only the heartbeat and the draw-key login
  // (no data written) are exempt.
  const DRAW_SCOPE_CACHE_KEEP_PATHS = new Set(['/api/draw/batch/heartbeat', '/api/draw/workflow/authenticate']);
  app.use((req, res, next) => {
    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !DRAW_SCOPE_CACHE_KEEP_PATHS.has(req.path)) {
      invalidateDrawScopeCache(); // before: no stale preview while the write runs
      let done = false;
      const invalidate = () => {
        if (done) return;
        done = true;
        invalidateDrawScopeCache(); // after: drops any preview computed during the write
      };
      res.on('finish', invalidate);
      res.on('close', invalidate);
    }
    next();
  });

  // 1. Primary: Serve persistent runtime uploads (QR codes, payment proofs, user uploads)
  app.use('/uploads', express.static(persistentUploadsDir, {
    index: false,
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
  }));

  // 2. Fallback: Serve bundled application uploads (baseline prize images, compliance doc templates)
  app.use('/uploads', express.static(bundledUploadsDir, {
    index: false,
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
  }));

  app.use('/uploads', (req, res) => {
    res.status(404).json({ success: false, message: 'Upload asset not found' });
  });

  // Dedicated endpoint for authorized organizer signature image asset
  // Ensures any server-side replacement of public/assets/organizer-signature.jpeg is immediately served
  app.get(['/assets/organizer-signature.jpeg', '/public/assets/organizer-signature.jpeg'], (_req, res) => {
    const liveAssetPath = path.join(process.cwd(), 'public', 'assets', 'organizer-signature.jpeg');
    const fallbackDistPath = path.join(process.cwd(), 'dist', 'assets', 'organizer-signature.jpeg');
    const targetPath = fs.existsSync(liveAssetPath) ? liveAssetPath : fallbackDistPath;
    if (fs.existsSync(targetPath)) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate, max-age=0');
      res.setHeader('Content-Type', 'image/jpeg');
      return res.sendFile(targetPath);
    }
    return res.status(404).send('Organizer signature asset not found');
  });

  app.post('/api/upload', upload.single('file'), (req, res) => {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }
    const url = `/uploads/${req.file.filename}`;
    res.json({ success: true, url });
  });

  // Active platform payment configuration endpoint (Bank & UPI QR details)
  app.get('/api/payment-settings/active', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    try {
      let { zsm_id, bsm_id, location_id, retailer_id, ref } = req.query as any;

      // Extract hierarchy session context from Authorization bearer token if available
      const authHeader = req.headers['authorization'];
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const decoded: any = jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
          if (decoded && decoded.id) {
            if (decoded.role === 'BSM' && !bsm_id) {
              bsm_id = decoded.id;
            } else if (decoded.role === 'Retailer' && !retailer_id) {
              retailer_id = decoded.id;
            } else if (decoded.role === 'ZSM' && !zsm_id) {
              zsm_id = decoded.id;
            }
          }
        } catch { }
      }

      const settings = await getAuthoritativeActivePaymentSettings(pool, {
        zsm_id,
        bsm_id,
        location_id,
        retailer_id,
        ref
      });
      if (!settings) {
        return res.status(404).json({
          success: false,
          error: "No active platform payment configuration found."
        });
      }
      const { id, created_at, ...publicSettings } = settings as any;
      const isSuccess = (settings as any).success !== false;
      res.json({ success: isSuccess, settings: publicSettings, ...publicSettings });
    } catch (err: any) {
      console.error("Failed to fetch active payment settings:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  // Public System Status endpoint (Operations lockdown status & revenue display settings)
  app.get("/api/system-status", async (req, res) => {
    try {
      const settings = await getSystemSettings(pool);
      res.json({
        success: true,
        pause_operations: settings.pause_operations,
        apply_revenue_adjustment: settings.apply_revenue_adjustment,
        revenue_adjustment_percentage: settings.revenue_adjustment_percentage,
        revenue_adjustment_factor: settings.revenue_adjustment_factor,
        legacy_draw_enabled: process.env.LEGACY_DRAW_ENABLED === 'true',
        updated_at: settings.updated_at
      });
    } catch (err: any) {
      console.error("Failed to fetch system status:", err);
      res.status(500).json({ success: false, error: "Failed to fetch system status" });
    }
  });

  // Require admin authentication when a shared handler is accessed under /api/admin/*
  const requireAdminForAdminPath = (req: any, res: any, next: any) => {
    const reqPath = req.originalUrl || req.path || '';
    if (reqPath.startsWith('/api/admin')) {
      return authenticateToken(req, res, next);
    }
    return next();
  };

  // Safety net: protect all /api/admin routes except POST /api/admin/login
  // Allows Admin and Hierarchy tokens to reach route handlers, where each
  // admin-only route enforces its own stricter middleware.
  app.use('/api/admin', (req: any, res: any, next: any) => {
    if (req.path === '/login' && req.method === 'POST') {
      return next();
    }
    return authenticateAdminOrHierarchy(req, res, next);
  });

  // Admin: Get system settings
  app.get("/api/admin/system-settings", authenticateToken, async (req: any, res: any) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    try {
      const settings = await getSystemSettings(pool);
      res.json({ success: true, settings, ...settings });
    } catch (err: any) {
      console.error("Failed to fetch admin system settings:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  // Admin: Update system settings (Apply 10% Revenue Adjustment, Pause Operations Lockdown)
  const handleUpdateSystemSettings = async (req: any, res: any) => {
    try {
      const adminUserId = req.user?.id ? Number(req.user.id) : null;
      const result = await updateSystemSettings(pool, req.body || {}, adminUserId);
      res.json(result);
    } catch (err: any) {
      console.error("Failed to update system settings:", err);
      res.status(500).json({ success: false, error: err.message || "Failed to update system settings" });
    }
  };
  app.put("/api/admin/system-settings", authenticateToken, handleUpdateSystemSettings);
  app.patch("/api/admin/system-settings", authenticateToken, handleUpdateSystemSettings);

  // Admin: Get authoritative payment configuration
  app.get('/api/admin/payment-settings', authenticateToken, async (req: any, res: any) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    try {
      const settings = await getAdminPaymentSettings(pool);
      res.json({ success: true, settings, ...settings });
    } catch (err: any) {
      console.error("Failed to fetch admin payment settings:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  // Admin: Update registration payment method (RAZORPAY, MANUAL, BOTH) and/or payment visibility
  const handleUpdatePaymentMethod = async (req: any, res: any) => {
    try {
      const { registration_payment_method, show_qr_code, show_upi_id } = req.body || {};
      let result: any = { success: true };
      if (registration_payment_method !== undefined) {
        result = await updatePaymentMethodSetting(pool, registration_payment_method);
        if (!result.success) {
          return res.status(400).json(result);
        }
      }
      if (show_qr_code !== undefined || show_upi_id !== undefined) {
        result = await updatePaymentVisibilitySettings(pool, { show_qr_code, show_upi_id });
        if (!result.success) {
          return res.status(400).json(result);
        }
      }
      if (registration_payment_method === undefined && show_qr_code === undefined && show_upi_id === undefined) {
        return res.status(400).json({ success: false, error: "No valid payment settings fields provided." });
      }
      res.json(result);
    } catch (err: any) {
      console.error("Failed to update payment method setting:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  };
  app.put('/api/admin/payment-settings', authenticateToken, handleUpdatePaymentMethod);
  app.patch('/api/admin/payment-settings', authenticateToken, handleUpdatePaymentMethod);

  // Admin: Update payment details visibility (QR Code & UPI ID independent toggles)
  const handleUpdatePaymentVisibility = async (req: any, res: any) => {
    try {
      const result = await updatePaymentVisibilitySettings(pool, req.body || {});
      if (!result.success) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Failed to update payment visibility settings:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  };
  app.put('/api/admin/payment-settings/visibility', authenticateToken, handleUpdatePaymentVisibility);
  app.patch('/api/admin/payment-settings/visibility', authenticateToken, handleUpdatePaymentVisibility);

  // Admin: Update manual payment instructions (Bank, UPI, QR, Status, Visibility)
  const handleUpdateManualPaymentDetails = async (req: any, res: any) => {
    try {
      const result = await updateManualPaymentDetails(pool, req.body || {});
      if (!result.success) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Failed to update manual payment details:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  };
  app.put('/api/admin/payment-settings/manual', authenticateToken, handleUpdateManualPaymentDetails);
  app.patch('/api/admin/payment-settings/manual', authenticateToken, handleUpdateManualPaymentDetails);

  // Admin: Upload / replace official payment QR code image
  app.post('/api/admin/payment-settings/upload-qr', authenticateToken, qrCodeUpload.single('file'), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ success: false, error: "No QR code file uploaded." });
    }

    // 1. Enforce strict 5MB maximum
    if (req.file.size > 5 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: "File size exceeds 5MB limit." });
    }

    const mime = (req.file.mimetype || '').toLowerCase();
    const ext = path.extname(req.file.originalname || '').toLowerCase();

    // 2. Reject SVG explicitly for security (cannot contain scripts/XML)
    if (mime === 'image/svg+xml' || ext === '.svg') {
      return res.status(400).json({
        success: false,
        error: "SVG format is not permitted for QR code security. Please upload PNG, JPG, or WEBP."
      });
    }

    // 3. Validate MIME and extension
    const allowedMimes = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowedMimes.includes(mime)) {
      return res.status(400).json({ success: false, error: "Invalid image format. Allowed: PNG, JPG, WEBP." });
    }

    const allowedExts = ['.png', '.jpg', '.jpeg', '.webp'];
    if (!allowedExts.includes(ext)) {
      return res.status(400).json({ success: false, error: "Invalid file extension. Allowed: .png, .jpg, .jpeg, .webp" });
    }

    // 4. Content inspection (magic bytes) - do not trust extension or MIME alone
    const buf = req.file.buffer;
    if (!buf || buf.length < 12) {
      return res.status(400).json({ success: false, error: "Invalid or corrupted image file buffer." });
    }

    const isJpeg = buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
    const isWebp = buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && // RIFF
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50; // WEBP

    if (!isJpeg && !isPng && !isWebp) {
      return res.status(400).json({
        success: false,
        error: "File content signature does not match allowed PNG, JPG, or WEBP image formats."
      });
    }

    // 5. Generate randomized safe filename with verified normalized extension
    const normalizedExt = isJpeg ? '.jpg' : (isPng ? '.png' : '.webp');
    const filename = `qr_${Date.now()}_${crypto.randomBytes(16).toString('hex')}${normalizedExt}`;
    const filePath = path.join(qrCodesDir, filename);

    fs.writeFile(filePath, buf, (err) => {
      if (err) {
        console.error("Failed to save QR code file:", err);
        return res.status(500).json({ success: false, error: "Failed to store QR code file." });
      }
      const safeUrl = `/uploads/qr_codes/${filename}`;
      return res.json({ success: true, url: safeUrl });
    });
  });

  // ===========================================================================
  // ADMIN: ZSM-WISE INDEPENDENT PAYMENT SETTINGS
  // ===========================================================================

  // 1. Get all ZSM payment settings overview (view status table)
  app.get('/api/admin/zsm-payment-settings', authenticateToken, async (req: any, res: any) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    try {
      const zsmSettings = await getAllZsmPaymentSettings(pool);
      res.json({ success: true, settings: zsmSettings, zsms: zsmSettings, items: zsmSettings });
    } catch (err: any) {
      console.error("Failed to fetch all ZSM payment settings:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  // 2. Get specific ZSM payment settings
  app.get('/api/admin/zsm-payment-settings/:zsmId', authenticateToken, async (req: any, res: any) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    try {
      const zsmId = Number(req.params.zsmId);
      if (!zsmId || isNaN(zsmId)) {
        return res.status(400).json({ success: false, error: `Invalid ${levelLabel('ZSM')} ID.` });
      }
      const settings = await getZsmPaymentSettingsById(pool, zsmId);
      if (!settings) {
        return res.status(404).json({ success: false, error: `${levelLabel('ZSM')} not found.` });
      }
      res.json({ success: true, settings, zsm: settings });
    } catch (err: any) {
      console.error("Failed to fetch ZSM payment settings:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  // 3. Update specific ZSM payment settings
  app.put('/api/admin/zsm-payment-settings/:zsmId', authenticateToken, async (req: any, res: any) => {
    try {
      const zsmId = Number(req.params.zsmId);
      if (!zsmId || isNaN(zsmId)) {
        return res.status(400).json({ success: false, error: `Invalid ${levelLabel('ZSM')} ID.` });
      }
      const adminId = req.user?.id || req.admin?.id;
      const result = await updateZsmPaymentSettings(pool, zsmId, req.body || {}, adminId);
      if (!result.success) {
        return res.status(400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Failed to update ZSM payment settings:", err);
      res.status(500).json({ success: false, error: err.message || "Internal server error" });
    }
  });

  // 4. Upload separate QR code for specific ZSM
  app.post('/api/admin/zsm-payment-settings/:zsmId/upload-qr', authenticateToken, qrCodeUpload.single('file'), async (req: any, res: any) => {
    const zsmId = Number(req.params.zsmId);
    if (!zsmId || isNaN(zsmId)) {
      return res.status(400).json({ success: false, error: `Invalid ${levelLabel('ZSM')} ID.` });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, error: "No QR code file uploaded." });
    }

    if (req.file.size > 5 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: "File size exceeds 5MB limit." });
    }

    const mime = (req.file.mimetype || '').toLowerCase();
    const ext = path.extname(req.file.originalname || '').toLowerCase();

    if (mime === 'image/svg+xml' || ext === '.svg') {
      return res.status(400).json({
        success: false,
        error: "SVG format is not permitted for QR code security. Please upload PNG, JPG, or WEBP."
      });
    }

    const allowedMimes = ['image/png', 'image/jpeg', 'image/webp'];
    const allowedExts = ['.png', '.jpg', '.jpeg', '.webp'];
    if (!allowedMimes.includes(mime) || !allowedExts.includes(ext)) {
      return res.status(400).json({ success: false, error: "Invalid image format. Allowed: PNG, JPG, WEBP." });
    }

    const buf = req.file.buffer;
    if (!buf || buf.length < 12) {
      return res.status(400).json({ success: false, error: "Invalid or corrupted image file buffer." });
    }

    const isJpeg = buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
    const isWebp = buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;

    if (!isJpeg && !isPng && !isWebp) {
      return res.status(400).json({
        success: false,
        error: "File content signature does not match allowed PNG, JPG, or WEBP image formats."
      });
    }

    const normalizedExt = isJpeg ? '.jpg' : (isPng ? '.png' : '.webp');
    const filename = `qr_zsm_${zsmId}_${Date.now()}_${crypto.randomBytes(16).toString('hex')}${normalizedExt}`;
    const filePath = path.join(qrCodesDir, filename);

    try {
      await fs.promises.writeFile(filePath, buf);
      const safeUrl = `/uploads/qr_codes/${filename}`;

      // Automatically update qr_code_path for this ZSM
      await pool.query(
        'UPDATE zsm_payment_settings SET qr_code_path = ? WHERE zsm_id = ?',
        [safeUrl, zsmId]
      );

      return res.json({ success: true, url: safeUrl });
    } catch (err: any) {
      console.error("Failed to save ZSM QR code file:", err);
      return res.status(500).json({ success: false, error: "Failed to store QR code file." });
    }
  });

  // 5. Remove QR code for specific ZSM
  app.delete('/api/admin/zsm-payment-settings/:zsmId/qr', authenticateToken, async (req: any, res: any) => {
    try {
      const zsmId = Number(req.params.zsmId);
      if (!zsmId || isNaN(zsmId)) {
        return res.status(400).json({ success: false, error: `Invalid ${levelLabel('ZSM')} ID.` });
      }
      await pool.query(
        'UPDATE zsm_payment_settings SET qr_code_path = NULL WHERE zsm_id = ?',
        [zsmId]
      );
      res.json({ success: true, message: "QR code removed successfully." });
    } catch (err: any) {
      console.error("Failed to remove ZSM QR code:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  // Dedicated secure payment proof upload handler (max 5MB, JPG/PNG/PDF, magic bytes validated)
  app.post('/api/retailer/upload-payment-proof', paymentProofUpload.single('file'), (req: any, res: any) => {
    if (!req.file) {
      return res.status(400).json({ success: false, error: "No payment proof file uploaded." });
    }

    const validation = validatePaymentProofFile({
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      originalname: req.file.originalname,
      size: req.file.size
    });

    if (!validation.valid || !validation.extension) {
      return res.status(400).json({
        success: false,
        error: validation.error || "Invalid payment proof file."
      });
    }

    const filename = `${Date.now()}_${crypto.randomBytes(16).toString('hex')}${validation.extension}`;
    const filePath = path.join(paymentProofsDir, filename);

    fs.writeFile(filePath, req.file.buffer, (err) => {
      if (err) {
        console.error("Failed to save payment proof:", err);
        return res.status(500).json({ success: false, error: "Failed to store payment proof file." });
      }
      const safeUrl = `/uploads/payment_proofs/${filename}`;
      return res.json({ success: true, url: safeUrl });
    });
  });

  app.get('/api/admin/whatsapp-logs', authenticateToken, async (req, res) => {
    try {
      const [logs] = await pool.query(
        "SELECT * FROM whatsapp_logs ORDER BY created_at DESC LIMIT 100"
      );
      res.json(logs);
    } catch (err) {
      console.error("Failed to fetch whatsapp logs:", err);
      res.status(500).json({ error: "Failed to fetch logs" });
    }
  });

  await seedDB();
  await migrateDB();
  await initSystemSettings(pool);

  // Prize Management Routes
  app.get("/api/admin/schema", authenticateToken, async (req, res) => {
    try {
      const [rows] = await pool.query("SHOW COLUMNS FROM prizes");
      res.json(rows);
    } catch (e: any) { res.status(500).json({ error: e.message }); }
  });



  app.post("/api/admin/prizes", requireStrictSuperAdmin, async (req, res) => {
    try {
      const { name, image_url, tier, total_quantity, batch_size, draw_order, display_order, is_locked } = req.body;

      // 1.2 Validation: Prevent negative quantity
      if (total_quantity < 0) {
        return res.status(400).json({ error: "Total quantity cannot be negative" });
      }

      const order = display_order !== undefined ? Number(display_order) : (draw_order !== undefined ? Number(draw_order) : 0);

      const [result]: any = await pool.query(
        "INSERT INTO prizes (name, image_url, tier, total_quantity, batch_size, draw_order, is_locked) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [name, image_url || null, tier, total_quantity, batch_size || 0, isNaN(order) ? 0 : order, is_locked ? 1 : 0]
      );
      res.json({ success: true, id: result.insertId });
    } catch (err) {
      console.error("Failed to add prize", err);
      res.status(500).json({ error: "Failed to add prize" });
    }
  });

  app.put("/api/admin/prizes/:id", requireStrictSuperAdmin, async (req, res) => {
    try {
      const id = req.params.id;
      const { name, image_url, tier, total_quantity, batch_size, is_locked, draw_order, display_order } = req.body;
      // 1.2 Validation: Prevent negative quantity
      if (total_quantity < 0) {
        return res.status(400).json({ error: "Total quantity cannot be negative" });
      }

      // 1.1 Validation: Ensure total_quantity is not less than drawn_quantity
      const [rows]: any = await pool.query("SELECT drawn_quantity, image_url, draw_order FROM prizes WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "Prize not found" });

      if (total_quantity < rows[0].drawn_quantity) {
        return res.status(400).json({ error: `Total quantity cannot be less than drawn quantity (${rows[0].drawn_quantity})` });
      }

      // 1.3 Delete old image if it has changed
      const oldImageUrl = rows[0].image_url;
      if (oldImageUrl && oldImageUrl !== image_url && oldImageUrl.startsWith('/uploads/')) {
        const filePath = path.join(process.cwd(), oldImageUrl);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      }

      const rawOrder = display_order !== undefined ? display_order : draw_order;
      const order = rawOrder !== undefined ? Number(rawOrder) : rows[0].draw_order;

      await pool.query(
        "UPDATE prizes SET name = ?, image_url = ?, tier = ?, total_quantity = ?, batch_size = ?, is_locked = ?, draw_order = ? WHERE id = ?",
        [name, image_url || null, tier, total_quantity, batch_size || 0, is_locked ? 1 : 0, isNaN(order) ? 0 : order, id]
      );
      res.json({ success: true });
    } catch (err) {
      console.error("Failed to update prize", err);
      res.status(500).json({ error: "Failed to update prize" });
    }
  });

  app.delete("/api/admin/prizes/:id", requireStrictSuperAdmin, async (req, res) => {
    try {
      const id = req.params.id;
      const [rows]: any = await pool.query("SELECT drawn_quantity, image_url FROM prizes WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "Prize not found" });

      if (rows[0].drawn_quantity > 0) {
        await pool.query("UPDATE prizes SET is_locked = TRUE WHERE id = ?", [id]);
        return res.json({ success: true, message: "Prize locked instead of deleted since it has been drawn." });
      }

      // 1.3 Delete image file if present
      const oldImageUrl = rows[0].image_url;
      if (oldImageUrl && oldImageUrl.startsWith('/uploads/')) {
        const filePath = path.join(process.cwd(), oldImageUrl);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      }

      await pool.query("DELETE FROM prizes WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err) {
      console.error("Failed to delete prize", err);
      res.status(500).json({ error: "Failed to delete prize" });
    }
  });

  let isDrawInProgress = false;
  let isLiveScreenCleared = true;
  let pendingDrawMessages: any = null;

  // Get Draw Status
  app.get("/api/draw/status", (req, res) => {
    res.json({
      success: true,
      isDrawInProgress,
      isLiveScreenCleared
    });
  });

  // Get Current Live Draw State for live-screen & operator draw sync on refresh / reconnect (phones masked)
  app.get("/api/draw/live-state", authenticateDrawWorkflowToken, (_req, res) => {
    expireLiveLockIfStale();
    const serverTime = Date.now();
    res.json({
      success: true,
      serverTime,
      liveState: activeLiveBroadcastState ? { ...maskPhonesDeep(activeLiveBroadcastState), serverTime } : null
    });
  });

  const requireLegacyDrawEnabled = (_req: any, res: any, next: any) => {
    if (process.env.LEGACY_DRAW_ENABLED !== 'true') {
      return res.status(410).json({ success: false, message: 'Legacy draw disabled' });
    }
    return next();
  };

  // Preview Draw Participants / Segments before Draw execution
  app.get("/api/draw/preview/:prizeId", authenticateToken, requireLegacyDrawEnabled, async (req, res) => {
    try {
      const { prizeId } = req.params;

      const [prizes]: any = await pool.query(
        "SELECT p.*, (COALESCE(p.total_quantity, 0) - COALESCE(p.drawn_quantity, 0)) AS remaining_quantity FROM prizes p WHERE p.id = ?",
        [prizeId]
      );
      if (prizes.length === 0) return res.status(404).json({ success: false, message: "Prize not found" });

      // Find blacklisted retailers (those who already won Tier 1 or Tier 2)
      const [blacklisted]: any = await pool.query(`
        SELECT DISTINCT w.retailer_id 
        FROM winners w
        JOIN prizes p ON w.prize_id = p.id
        WHERE p.tier IN (1, 2)
      `);
      const blacklistedRetailerIds = blacklisted.map((b: any) => b.retailer_id);
      const reservedSets = await loadActiveReservedSets(pool);
      const reservedCustIds = Array.from(reservedSets.customerIds);

      let query = `
        SELECT 
          cc.coupon_id, 
          c.name as customer_name, 
          r.shop_name, 
          r.id as retailer_id
        FROM customer_coupons cc
        JOIN customers c ON cc.customer_id = c.id
        JOIN coupons cou ON cc.coupon_id = cou.id
        JOIN retailers r ON cou.retailer_id = r.id
        WHERE c.is_disqualified = FALSE
          AND r.is_disqualified = FALSE
          AND r.payment_status = 'Paid'
          AND cc.coupon_id NOT IN (SELECT coupon_id FROM winners)
          AND ${notPreviousWinnerSql('c', 'cc')}
      `;
      let params: any[] = [];
      if (reservedCustIds.length > 0) {
        query += ` AND c.id NOT IN (?)`;
        params.push(reservedCustIds);
      }
      if (blacklistedRetailerIds.length > 0) {
        query += ` AND r.id NOT IN (?)`;
        params.push(blacklistedRetailerIds);
      }
      query += ` ORDER BY RAND() LIMIT 12`;
      const [eligible]: any = await pool.query(query, params);

      const WHEEL_COLORS = [
        '#b91c1c', '#1d4ed8', '#b45309', '#047857', '#6d28d9',
        '#c2410c', '#0f766e', '#be185d', '#4338ca', '#854d0e'
      ];
      const segments = eligible.map((c: any, idx: number) => ({
        id: c.coupon_id,
        couponId: c.coupon_id,
        customerName: c.customer_name,
        shopName: c.shop_name,
        color: WHEEL_COLORS[idx % WHEEL_COLORS.length]
      }));

      res.json({ success: true, segments, eligibleCount: eligible.length });
    } catch (err: any) {
      console.error("Preview draw error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load preview" });
    }
  });

  // Lucky Draw Execution APIs
  app.post("/api/draw/execute", authenticateToken, requireLegacyDrawEnabled, async (req, res) => {
    if (isDrawInProgress) {
      return res.status(409).json({ success: false, message: "Another draw is currently in progress. Please wait a moment and try again." });
    }
    if (!isLiveScreenCleared) {
      return res.status(409).json({ success: false, message: "Please click 'Clear Winners' on the Live Screen before triggering a new draw." });
    }
    isDrawInProgress = true;
    isLiveScreenCleared = false;
    const connection = await pool.getConnection();
    try {
      const { prizeId } = req.body;

      await connection.beginTransaction();

      // Get prize
      const [prizes]: any = await connection.query("SELECT p.*, (COALESCE(p.total_quantity, 0) - COALESCE(p.drawn_quantity, 0)) AS remaining_quantity FROM prizes p WHERE p.id = ? FOR UPDATE", [prizeId]);
      if (prizes.length === 0) throw new Error("Prize not found");
      const prize = prizes[0];

      if (prize.remaining_quantity <= 0) throw new Error("No remaining quantity for this prize");
      if (prize.tier !== 1) throw new Error("Execute endpoint is only for Tier 1 prizes");

      // Find blacklisted retailers (those who already won Tier 1 or Tier 2)
      const [blacklisted]: any = await connection.query(`
        SELECT DISTINCT w.retailer_id 
        FROM winners w
        JOIN prizes p ON w.prize_id = p.id
        WHERE p.tier IN (1, 2)
      `);

      const blacklistedRetailerIds = blacklisted.map((b: any) => b.retailer_id);
      const reservedSets = await loadActiveReservedSets(connection);
      const reservedCustIds = Array.from(reservedSets.customerIds);

      // Select eligible coupons
      let query = `
        SELECT 
          cc.coupon_id, 
          c.name as customer_name, 
          c.mobile as customer_mobile, 
          r.shop_name, 
          r.id as retailer_id,
          cc.customer_id
        FROM customer_coupons cc
        JOIN customers c ON cc.customer_id = c.id
        JOIN coupons cou ON cc.coupon_id = cou.id
        JOIN retailers r ON cou.retailer_id = r.id
        WHERE c.is_disqualified = FALSE
          AND r.is_disqualified = FALSE
          AND r.payment_status = 'Paid'
          AND cc.coupon_id NOT IN (SELECT coupon_id FROM winners)
          AND ${notPreviousWinnerSql('c', 'cc')}
      `;
      let params: any[] = [];
      if (reservedCustIds.length > 0) {
        query += ` AND c.id NOT IN (?)`;
        params.push(reservedCustIds);
      }

      if (blacklistedRetailerIds.length > 0) {
        query += ` AND r.id NOT IN (?)`;
        params.push(blacklistedRetailerIds);
      }

      const [eligibleCoupons]: any = await connection.query(query, params);

      if (eligibleCoupons.length === 0) {
        throw new Error("No eligible coupons available (all remaining coupons belong to blacklisted retailers or none left)");
      }

      // Select 1 random coupon
      const randomIndex = crypto.randomInt(eligibleCoupons.length);
      const winner = eligibleCoupons[randomIndex];

      // Final pre-insert barrier: never award a reserved preassigned customer
      await assertNoReservedWinnersOnConnection(connection, [
        { customer_id: Number(winner.customer_id), coupon_id: String(winner.coupon_id) },
      ]);

      // Insert winner
      await connection.query(
        "INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id) VALUES (?, ?, ?, ?)",
        [winner.customer_id, winner.retailer_id, winner.coupon_id, prizeId]
      );

      await connection.query("UPDATE prizes SET drawn_quantity = drawn_quantity + 1 WHERE id = ?", [prizeId]);

      await connection.commit();

      // Generate curated wheel segments for the Live Screen Spin Wheel
      const WHEEL_COLORS = [
        '#b91c1c', // Ruby Red
        '#1d4ed8', // Royal Blue
        '#b45309', // Amber Gold
        '#047857', // Emerald Green
        '#6d28d9', // Deep Purple
        '#c2410c', // Tangerine Orange
        '#0f766e', // Deep Teal
        '#be185d', // Rose Crimson
        '#4338ca', // Rich Indigo
        '#854d0e', // Bronze Gold
      ];

      const targetSegmentCount = Math.min(12, Math.max(8, eligibleCoupons.length));
      const otherEligibles = eligibleCoupons.filter((c: any) => c.coupon_id !== winner.coupon_id);
      const shuffledOthers = fisherYatesShuffle(otherEligibles);

      const candidatePool: any[] = [];
      for (let i = 0; i < Math.min(targetSegmentCount - 1, shuffledOthers.length); i++) {
        candidatePool.push(shuffledOthers[i]);
      }
      while (candidatePool.length + 1 < targetSegmentCount && otherEligibles.length > 0) {
        candidatePool.push(otherEligibles[candidatePool.length % otherEligibles.length]);
      }

      // Combine winner with other candidates and shuffle
      const combined = fisherYatesShuffle([winner, ...candidatePool]);
      const winningIndex = combined.findIndex((c: any) => c.coupon_id === winner.coupon_id);

      const wheelSegments = combined.map((c: any, idx: number) => ({
        id: c.coupon_id,
        couponId: c.coupon_id,
        customerName: c.customer_name,
        shopName: c.shop_name,
        color: WHEEL_COLORS[idx % WHEEL_COLORS.length]
      }));

      // 1. Respond to Admin immediately
      res.json({ success: true, winners: [winner], wheelSegments, winningIndex });

      // 2. Start Live Screen Spinning Wheel (phones masked on Socket.IO / live state)
      const drawId = `${winner.coupon_id}_${Date.now()}`;
      pendingDrawMessages = { prize, winners: [winner] };
      activeLiveBroadcastState = maskPhonesDeep({
        type: 'SINGLE_SPIN',
        drawId,
        prize,
        winners: [winner],
        featuredWinner: winner,
        revealedWinners: [winner],
        wheelSegments,
        winningIndex,
        isSpinning: true,
        isBatchCompleted: false,
        totalWinnersCount: 1,
        revealedCount: 1,
        remainingCount: 0,
        updatedAt: Date.now()
      });
      io.emit('DRAW_TRIGGERED', maskPhonesDeep({
        type: 'SPIN',
        prize,
        winners: [winner],
        wheelSegments,
        winningIndex,
        drawId
      }));

    } catch (err: any) {
      isDrawInProgress = false;
      isLiveScreenCleared = true;
      await connection.rollback();
      console.error(err);
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ success: false, message: "A concurrent draw conflict occurred. One of the selected coupons was just awarded in another draw. Please try again." });
      }
      res.status(500).json({ success: false, message: err.message || "Failed to execute draw" });
    } finally {
      connection.release();
    }
  });

  // Batch Draw Execution for Tier 2 and Tier 3
  app.post("/api/draw/batch", authenticateToken, requireLegacyDrawEnabled, async (req, res) => {
    if (isDrawInProgress) {
      return res.status(409).json({ success: false, message: "Another draw is currently in progress. Please wait a moment and try again." });
    }
    if (!isLiveScreenCleared) {
      return res.status(409).json({ success: false, message: "Please click 'Clear Winners' on the Live Screen before triggering a new draw." });
    }
    isDrawInProgress = true;
    isLiveScreenCleared = false;
    const connection = await pool.getConnection();
    try {
      const { prizeId } = req.body;

      await connection.beginTransaction();

      // Get prize
      const [prizes]: any = await connection.query("SELECT p.*, (p.total_quantity - p.drawn_quantity) AS remaining_quantity FROM prizes p WHERE p.id = ? FOR UPDATE", [prizeId]);
      if (prizes.length === 0) throw new Error("Prize not found");
      const prize = prizes[0];

      if (prize.tier === 1) throw new Error("Batch endpoint is not for Tier 1 prizes");

      if (!prize.batch_size || prize.batch_size <= 0) {
        throw new Error("Batch size is not set for this prize. Please edit the prize and set a batch size.");
      }

      const numToDraw = Math.min(Number(prize.batch_size), Number(prize.remaining_quantity));

      if (numToDraw <= 0) throw new Error("No remaining quantity for this prize");
      const reservedSets = await loadActiveReservedSets(connection);
      const reservedCustIds = Array.from(reservedSets.customerIds);

      let query = `
        SELECT 
          cc.coupon_id, 
          c.name as customer_name, 
          c.mobile as customer_mobile, 
          r.shop_name, 
          r.id as retailer_id,
          cc.customer_id
        FROM customer_coupons cc
        JOIN customers c ON cc.customer_id = c.id
        JOIN coupons cou ON cc.coupon_id = cou.id
        JOIN retailers r ON cou.retailer_id = r.id
        WHERE c.is_disqualified = FALSE
          AND r.is_disqualified = FALSE
          AND r.payment_status = 'Paid'
          AND cc.coupon_id NOT IN (SELECT coupon_id FROM winners)
          AND ${notPreviousWinnerSql('c', 'cc')}
      `;
      let params: any[] = [];
      if (reservedCustIds.length > 0) {
        query += ` AND c.id NOT IN (?)`;
        params.push(reservedCustIds);
      }

      // If Tier 2, apply blacklist
      if (prize.tier === 2) {
        const [blacklisted]: any = await connection.query(`
          SELECT DISTINCT w.retailer_id 
          FROM winners w
          JOIN prizes p ON w.prize_id = p.id
          WHERE p.tier IN (1, 2)
        `);
        const blacklistedRetailerIds = blacklisted.map((b: any) => b.retailer_id);
        if (blacklistedRetailerIds.length > 0) {
          query += ` AND r.id NOT IN (?)`;
          params.push(blacklistedRetailerIds);
        }
      }

      const [eligibleCoupons]: any = await connection.query(query, params);

      let winners = [];
      let availableCoupons = [...eligibleCoupons];

      if (prize.tier === 2) {
        const usedRetailers = new Set();
        let availableLength = availableCoupons.length;

        while (winners.length < numToDraw && availableLength > 0) {
          const rIndex = crypto.randomInt(availableLength);
          const candidate = availableCoupons[rIndex];

          if (!usedRetailers.has(candidate.retailer_id)) {
            winners.push(candidate);
            usedRetailers.add(candidate.retailer_id);
          }

          // Fast Swap (Fisher-Yates style) instead of splice O(N)
          availableLength--;
          availableCoupons[rIndex] = availableCoupons[availableLength];
        }
        if (winners.length < numToDraw) {
          throw new Error(`Only ${winners.length} eligible unique retailers found for this Tier 2 draw. Cannot draw ${numToDraw}.`);
        }
      } else {
        // Tier 3
        let availableLength = availableCoupons.length;
        if (availableLength < numToDraw) {
          throw new Error(`Only ${availableLength} eligible coupons found. Cannot draw ${numToDraw}.`);
        }
        for (let i = 0; i < numToDraw; i++) {
          const rIndex = crypto.randomInt(availableLength);
          winners.push(availableCoupons[rIndex]);

          // Fast Swap (Fisher-Yates style) instead of splice O(N)
          availableLength--;
          availableCoupons[rIndex] = availableCoupons[availableLength];
        }
      }

      // Final pre-insert barrier: never award a reserved preassigned customer
      await assertNoReservedWinnersOnConnection(
        connection,
        winners.map((w: any) => ({ customer_id: Number(w.customer_id), coupon_id: String(w.coupon_id) }))
      );

      // Insert winners
      for (const winner of winners) {
        await connection.query(
          "INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id) VALUES (?, ?, ?, ?)",
          [winner.customer_id, winner.retailer_id, winner.coupon_id, prizeId]
        );
      }

      await connection.query("UPDATE prizes SET drawn_quantity = drawn_quantity + ? WHERE id = ?", [numToDraw, prizeId]);

      await connection.commit();

      // 1. Respond to Admin immediately
      res.json({ success: true, winners });

      // 2. Start Live Screen Spinning Wheel
      pendingDrawMessages = { prize, winners };
      io.emit('DRAW_TRIGGERED', maskPhonesDeep({ type: 'BATCH', prize, winners }));

    } catch (err: any) {
      isDrawInProgress = false;
      isLiveScreenCleared = true;
      await connection.rollback();
      console.error(err);
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ success: false, message: "A concurrent draw conflict occurred. One of the selected coupons was just awarded in another draw. Please try again." });
      }
      res.status(500).json({ success: false, message: err.message || "Failed to execute batch draw" });
    } finally {
      connection.release();
    }
  });

  app.post("/api/draw/reveal-done", authenticateAdminOrBroadcast, async (req, res) => {
    if (pendingDrawMessages) {
      const { prize, winners } = pendingDrawMessages;
      winners.forEach((w: any) => {
        if (w.customer_mobile) {
          const msg = `नमस्कार ${w.customer_name}....🎆🎉🎇✨🎊\n\nखूप खूप अभिनंदन!! 🏆\nतुम्ही आमच्या 'धनलक्ष्मी लकी ड्रॉ' मध्ये विजेते ठरला आहात आणि तुम्ही जिंकले आहे शानदार **${prize.name}** बक्षीस! 🎁✨\n\nतुमच्या या यशाबद्दल आमची संपूर्ण टीम तुमचे मनःपूर्वक अभिनंदन करते. तुमचे बक्षीस मिळवण्यासाठी कृपया लवकरच आमच्याशी संपर्क साधा.\n\nधन्यवाद,\nBJ Dhanlakshmi Events 🌟`;
          // Winner message: always routed through the central gate (WINNER_NOTIFICATIONS_ENABLED).
          // No approved winner-message sender exists yet, so no `send` is supplied: BLOCKED when the
          // flag is off, FAILED ("no approved sender") when on. Nothing reaches the customer.
          void sendWinnerNotification(pool, {
            winnerId: w.id ?? null,
            customerId: w.customer_id ?? null,
            channel: 'WHATSAPP',
            template: 'LEGACY_REVEAL_DONE_CUSTOMER',
            payload: { mobile: w.customer_mobile, customer_name: w.customer_name, prize_id: prize.id, prize_name: prize.name, coupon_id: w.coupon_id ?? null, message: msg }
          });
        }
      });
      pendingDrawMessages = null;
    }
    isDrawInProgress = false;
    res.json({ success: true });
  });

  app.post("/api/draw/force-unlock", authenticateToken, (req, res) => {
    isDrawInProgress = false;
    isLiveScreenCleared = true;
    pendingDrawMessages = null;
    activeLiveBroadcastState = null;
    io.emit('CLEAR_LIVE_SCREEN');
    res.json({ success: true, message: "Draw state forcefully unlocked." });
  });

  app.post("/api/draw/clear", authenticateAdminOrBroadcast, (req, res) => {
    isDrawInProgress = false;
    isLiveScreenCleared = true;
    activeLiveBroadcastState = null;
    io.emit('CLEAR_LIVE_SCREEN');
    res.json({ success: true });
  });

  // NEXT on the Winners Declared screen: the reveal of this batch is finished. Clears the live snapshot so
  // no device (operator, synced windows, /live-screen) re-enters the winners screen on reconnect / reload,
  // and tells every screen to go back to the list. Draw-operator tokens may call it (they cannot call
  // /api/draw/clear). Only the given batch is cleared: a newer draw already on the live stage is kept.
  app.post("/api/draw/batch/reveal-finished", authenticateDrawWorkflowToken, (req, res) => {
    const batchId = typeof req.body?.batchId === 'string' ? req.body.batchId.trim() : '';
    if (!batchId) {
      return res.status(400).json({ success: false, message: 'batchId is required' });
    }
    const liveBatchId = activeLiveBroadcastState?.batchId ? String(activeLiveBroadcastState.batchId) : null;
    if (liveBatchId && liveBatchId !== batchId) {
      // Another draw is on the live stage now: leave it alone
      return res.json({ success: true, cleared: false });
    }
    isDrawInProgress = false;
    isLiveScreenCleared = true;
    activeLiveBroadcastState = null;
    io.emit('CLEAR_LIVE_SCREEN', { batchId, reason: 'REVEAL_FINISHED' });
    res.json({ success: true, cleared: true });
  });

  // ==========================================
  // FOUR-LEVEL LUCKY DRAW & RECOVERABLE BATCH APIS
  // ==========================================

  // 1. Get ZSM Draw Rules
  app.get("/api/draw/rules", authenticateToken, async (req, res) => {
    try {
      const zsmId = Number(req.query.zsmId || 472);
      const tierLevel = ((req.query.tierLevel as string) || 'BSM') as DrawLevel;
      const rules = await getZsmDrawRules(pool, zsmId, tierLevel);
      res.json({ success: true, rules });
    } catch (err: any) {
      console.error("GET /api/draw/rules error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch draw rules" });
    }
  });

  // 2. Get Scopes for Level & ZSM
  app.get("/api/draw/scopes", authenticateToken, async (req, res) => {
    try {
      const drawLevel = ((req.query.drawLevel as string) || 'BSM') as DrawLevel;
      const zsmId = Number(req.query.zsmId || 472);
      const [scopes, unmapped] = await Promise.all([
        getDrawScopes(pool, drawLevel, zsmId),
        getUnmappedRetailers(pool, zsmId)
      ]);
      res.json({
        success: true,
        drawLevel,
        zsmId,
        scopes,
        unmapped_retailers_count: unmapped.unmapped_retailers_count,
        unmapped_coupons_count: unmapped.unmapped_coupons_count
      });
    } catch (err: any) {
      console.error("GET /api/draw/scopes error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch draw scopes" });
    }
  });

  // 2b. List Unmapped Paid Retailers with Assigned Coupons failing unified base scope rule
  app.get("/api/draw/unmapped-retailers", authenticateToken, async (req, res) => {
    try {
      const zsmId = req.query.zsmId ? Number(req.query.zsmId) : null;
      const data = await getUnmappedRetailers(pool, zsmId);
      res.json({ success: true, ...data });
    } catch (err: any) {
      console.error("GET /api/draw/unmapped-retailers error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch unmapped retailers" });
    }
  });

  // 2c. Separate BSM location eligibility endpoint (eligible locations only, each once)
  app.get("/api/draw/bsm-eligibility", authenticateToken, async (req, res) => {
    try {
      const zsmId = Number(req.query.zsmId || 472);
      const locations = await getBsmLocationEligibility(pool, zsmId);
      res.json({ success: true, zsmId, locations });
    } catch (err: any) {
      console.error("GET /api/draw/bsm-eligibility error:", err);
      res.status(500).json({ success: false, message: err.message || `Failed to fetch ${levelLabel('BSM')} eligibility` });
    }
  });

  // 2d. Data issues (excluded missing/junk/conflicting loans — never drawn, never silently fixed)
  const handleGetDataIssues = async (req: any, res: any) => {
    try {
      const drawLevel = (req.query.drawLevel ? String(req.query.drawLevel) : 'ZSM') as DrawLevel;
      const zsmId = req.query.zsmId ? Number(req.query.zsmId) : null;
      const scopeId = req.query.scopeId ? Number(req.query.scopeId) : null;
      const type = req.query.type ? String(req.query.type) : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const offset = req.query.offset ? Number(req.query.offset) : undefined;
      const data = await getDrawDataIssues(pool, { drawLevel, zsmId, scopeId, type, search, limit, offset });
      res.json(data);
    } catch (err: any) {
      console.error("GET /api/draw/data-issues error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch draw data issues" });
    }
  };
  app.get("/api/draw/data-issues", authenticateToken, handleGetDataIssues);
  app.get("/api/draw/conflicts", authenticateToken, handleGetDataIssues);

  // 3. Preview Scope (Eligibility, Proposed Breakdown, Inventory Status)
  app.get("/api/draw/preview-scope", authenticateToken, async (req, res) => {
    try {
      const drawLevel = ((req.query.drawLevel as string) || 'BSM') as DrawLevel;
      const scopeId = Number(req.query.scopeId);

      if (!scopeId) {
        return res.status(400).json({ success: false, message: "Missing scopeId parameter" });
      }

      let zsmId = req.query.zsmId ? Number(req.query.zsmId) : 0;
      if (!zsmId && drawLevel === 'BSM') {
        const [[loc]]: any = await pool.query('SELECT zsm_id FROM locations WHERE id = ?', [scopeId]);
        if (loc?.zsm_id) {
          zsmId = Number(loc.zsm_id);
        }
      }
      if (!zsmId) zsmId = 472;

      const sub = normalizeSubDraw(drawLevel, (req.query.subDraw as string) || null);
      const preview = await cachedDrawScope(drawScopeCacheKey('preview', [drawLevel, zsmId, scopeId, sub]), () =>
        previewDrawScope(pool, drawLevel, zsmId, scopeId, undefined, sub)
      );
      res.json({ success: true, preview });
    } catch (err: any) {
      console.error("GET /api/draw/preview-scope error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to preview draw scope" });
    }
  });

  // 3b. Get Eligible Scope Participants (Customer & Assigned Coupon list with rules)
  app.get("/api/draw/scope/participants", authenticateToken, async (req, res) => {
    try {
      const drawLevel = ((req.query.drawLevel as string) || 'BSM') as DrawLevel;
      const scopeId = Number(req.query.scopeId);

      if (!scopeId) {
        return res.status(400).json({ success: false, message: "Missing scopeId parameter" });
      }

      let zsmId = req.query.zsmId ? Number(req.query.zsmId) : 0;
      if (!zsmId && drawLevel === 'BSM') {
        const [[loc]]: any = await pool.query('SELECT zsm_id FROM locations WHERE id = ?', [scopeId]);
        if (loc?.zsm_id) {
          zsmId = Number(loc.zsm_id);
        }
      }
      if (!zsmId) zsmId = 472;

      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const offset = req.query.offset ? Number(req.query.offset) : undefined;

      const result = await getScopeParticipants(pool, drawLevel, zsmId, scopeId, { search, limit, offset });
      res.json(result);
    } catch (err: any) {
      console.error("GET /api/draw/scope/participants error:", err);
      const isNotFound = err.message && (err.message.includes('not found') || err.message.includes('authorized') || err.message.includes('does not belong'));
      res.status(isNotFound ? 404 : 500).json({ success: false, message: err.message || "Failed to fetch scope participants" });
    }
  });

  // 4. Create or Recover Draw Batch
  app.post("/api/draw/batch/create", authenticateDrawWorkflowToken, async (req, res) => {
    try {
      let { drawLevel, zsmId, scopeId } = req.body;
      if (!drawLevel || !scopeId) {
        return res.status(400).json({ success: false, message: "Missing drawLevel or scopeId" });
      }
      // Campaign-wide workflow: no default ZSM, use the scope's own ZSM
      if (!zsmId) zsmId = await resolveScopeZsmId(pool, drawLevel as DrawLevel, Number(scopeId));
      if (!zsmId) {
        return res.status(400).json({ success: false, message: `Cannot resolve the ${levelLabel('ZSM')} of ${levelLabel(drawLevel)} scope #${scopeId}.` });
      }
      const adminUserId = (req as any).user?.id || 1;

      // If caller requested immediate full batch completion in one transaction:
      if (req.body.completeImmediately === true || req.body.completeAll === true) {
        const completeResult = await executeCompleteDrawBatch(pool, {
          drawLevel: drawLevel as DrawLevel,
          zsmId: Number(zsmId),
          scopeId: Number(scopeId),
          adminUserId,
          subDraw: req.body.subDraw ? String(req.body.subDraw) : null
        });
        await attachRevealInfo(pool, completeResult.winners, (completeResult as any).featured_winner, (completeResult as any).current_winner);
        await revealTharLoans(pool, completeResult.batch_id, completeResult); // Thar only: full loan numbers in the slider
        // Emit complete draw event with all winners and grouped prizes (phones masked)
        io.emit('BATCH_DRAW_COMPLETED', maskPhonesDeep({
          batchId: completeResult.batch_id,
          drawLevel: completeResult.draw_level,
          scopeId: completeResult.scope_id,
          scopeName: completeResult.scope_name,
          totalWinnersCount: completeResult.total_winners_count,
          winners: completeResult.winners,
          groupedByPrize: completeResult.grouped_by_prize,
          wheelSegments: completeResult.wheel_segments,
          winningIndex: completeResult.winning_index,
          featuredWinner: (completeResult as any).featured_winner || completeResult.winners[0] || null
        }));
        io.emit('BATCH_WINNER_REVEALED', maskPhonesDeep({
          batchId: completeResult.batch_id,
          drawLevel: completeResult.draw_level,
          scopeId: completeResult.scope_id,
          scopeName: completeResult.scope_name,
          revealedCount: completeResult.total_winners_count,
          remainingCount: 0,
          totalWinnersCount: completeResult.total_winners_count,
          currentWinner: (completeResult as any).featured_winner || completeResult.winners[0] || null,
          revealedWinners: completeResult.winners,
          wheelSegments: completeResult.wheel_segments,
          winningIndex: completeResult.winning_index,
          isCompleted: true
        }));
        return res.json(completeResult);
      }

      const result = await createDrawBatch(pool, {
        drawLevel: drawLevel as DrawLevel,
        zsmId: Number(zsmId),
        scopeId: Number(scopeId),
        adminUserId,
        subDraw: req.body.subDraw ? String(req.body.subDraw) : null
      });
      await revealTharLoans(pool, result.batch_id, result); // Thar only: full loan numbers in the slider

      // Emit socket event for live screen synchronization (phones masked)
      if (result.current_winner) {
        const now = Date.now();
        const resolvedScopeName = (result as any).scope_name || req.body.scopeName || '';
        const resolvedBsmName = req.body.bsmName || null;
        const resolvedPrizeName = result.current_winner?.prize_name || '';
        const spinDurationMs = getSpinDurationMs(drawLevel);
        activeLiveBroadcastState = maskPhonesDeep({
          type: 'BATCH_STARTED',
          batchId: result.batch_id,
          drawLevel,
          scopeId,
          scopeName: resolvedScopeName,
          bsmName: resolvedBsmName,
          prizeName: resolvedPrizeName,
          totalWinnersCount: result.total_winners_count,
          revealedCount: result.revealed_winners_count || 0,
          remainingCount: Math.max(0, result.total_winners_count - (result.revealed_winners_count || 0)),
          currentWinner: result.current_winner,
          featuredWinner: result.current_winner,
          revealedWinners: result.revealed_winners || [],
          wheelSegments: result.wheel_segments,
          winningIndex: result.winning_index,
          isSpinning: false,
          isBatchCompleted: false,
          spinStartedAt: null,
          spinDurationMs,
          updatedAt: now
        });
        touchLiveController(); // the device that started (or resumed) this draw controls it
        io.emit('BATCH_DRAW_STARTED', maskPhonesDeep({
          batchId: result.batch_id,
          drawLevel,
          scopeId,
          scopeName: resolvedScopeName,
          bsmName: resolvedBsmName,
          prizeName: resolvedPrizeName,
          totalWinnersCount: result.total_winners_count,
          revealedCount: result.revealed_winners_count || 0,
          remainingCount: Math.max(0, result.total_winners_count - (result.revealed_winners_count || 0)),
          currentWinner: result.current_winner,
          revealedWinners: result.revealed_winners || [],
          wheelSegments: result.wheel_segments,
          winningIndex: result.winning_index,
          spinStartedAt: null,
          spinDurationMs,
          serverTime: now
        }));
      }

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/batch/create error:", err);
      const statusCode = String(err?.message || '').startsWith('Progression Blocked:') ? 403 : 400;
      res.status(statusCode).json({ success: false, message: err.message || "Failed to create draw batch" });
    }
  });

  // 4a. Execute Complete Draw Batch in One Transaction (Single Spin = Complete Draw)
  app.post("/api/draw/batch/execute-complete", authenticateToken, async (req, res) => {
    try {
      let { drawLevel, zsmId, scopeId } = req.body;
      if (!drawLevel || !scopeId) {
        return res.status(400).json({ success: false, message: "Missing drawLevel or scopeId" });
      }
      // Campaign-wide workflow: no default ZSM, use the scope's own ZSM
      if (!zsmId) zsmId = await resolveScopeZsmId(pool, drawLevel as DrawLevel, Number(scopeId));
      if (!zsmId) {
        return res.status(400).json({ success: false, message: `Cannot resolve the ${levelLabel('ZSM')} of ${levelLabel(drawLevel)} scope #${scopeId}.` });
      }

      const adminUserId = (req as any).user?.id || 1;
      const result = await executeCompleteDrawBatch(pool, {
        drawLevel: drawLevel as DrawLevel,
        zsmId: Number(zsmId),
        scopeId: Number(scopeId),
        adminUserId,
        subDraw: req.body.subDraw ? String(req.body.subDraw) : null
      });
      await attachRevealInfo(pool, result.winners, (result as any).featured_winner, (result as any).current_winner);
      await revealTharLoans(pool, result.batch_id, result); // Thar only

      // Emit complete draw event with all winners and grouped prizes (phones masked)
      io.emit('BATCH_DRAW_COMPLETED', maskPhonesDeep({
        batchId: result.batch_id,
        drawLevel: result.draw_level,
        scopeId: result.scope_id,
        scopeName: result.scope_name,
        totalWinnersCount: result.total_winners_count,
        winners: result.winners,
        groupedByPrize: result.grouped_by_prize,
        wheelSegments: result.wheel_segments,
        winningIndex: result.winning_index,
        featuredWinner: (result as any).featured_winner || result.winners[0] || null
      }));

      // Also emit BATCH_WINNER_REVEALED for backward compatibility with existing live screen listeners
      io.emit('BATCH_WINNER_REVEALED', maskPhonesDeep({
        batchId: result.batch_id,
        drawLevel: result.draw_level,
        scopeId: result.scope_id,
        scopeName: result.scope_name,
        revealedCount: result.total_winners_count,
        remainingCount: 0,
        totalWinnersCount: result.total_winners_count,
        currentWinner: (result as any).featured_winner || result.winners[0] || null,
        revealedWinners: result.winners,
        wheelSegments: result.wheel_segments,
        winningIndex: result.winning_index,
        isCompleted: true
      }));

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/batch/execute-complete error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to execute complete draw batch" });
    }
  });

  // 5. Reveal Next Winner
  app.post("/api/draw/batch/reveal-next", authenticateToken, async (req, res) => {
    try {
      const { batchId, winnerId } = req.body;
      if (!batchId || !winnerId) {
        return res.status(400).json({ success: false, message: "Missing batchId or winnerId" });
      }

      const result = await revealNextWinner(pool, {
        batchId,
        winnerId: Number(winnerId)
      });
      await attachRevealInfo(pool, result.current_winner, result.revealed_winners);
      await revealTharLoans(pool, batchId, result); // Thar only

      // Emit socket event for live screen synchronization (phones masked)
      io.emit('BATCH_WINNER_REVEALED', maskPhonesDeep({
        batchId,
        revealedCount: result.revealed_count,
        remainingCount: result.remaining_count,
        totalWinnersCount: result.revealed_count + result.remaining_count,
        currentWinner: result.current_winner,
        revealedWinners: result.revealed_winners,
        wheelSegments: result.wheel_segments,
        winningIndex: result.winning_index,
        isCompleted: result.is_completed
      }));

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/batch/reveal-next error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to reveal next winner" });
    }
  });

  // 5a. Complete All Remaining Winners in Batch
  app.post("/api/draw/batch/complete-all", authenticateDrawWorkflowToken, async (req, res) => {
    try {
      const { batchId } = req.body;
      if (!batchId) {
        return res.status(400).json({ success: false, message: "Missing batchId" });
      }

      const result = await completeBatchAllWinners(pool, batchId);
      await attachRevealInfo(pool, (result as any).current_winner, (result as any).revealed_winners, (result as any).winners);

      // Emit socket event for live screen synchronization (phones masked)
      io.emit('BATCH_WINNER_REVEALED', maskPhonesDeep({
        batchId,
        revealedCount: result.total_winners_count,
        remainingCount: 0,
        totalWinnersCount: result.total_winners_count,
        currentWinner: null,
        revealedWinners: result.revealed_winners,
        wheelSegments: null,
        winningIndex: null,
        isCompleted: true
      }));

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/batch/complete-all error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to complete all winners" });
    }
  });

  // 5a-2. Heartbeat of the device that controls the draw on the live stage (every ~5 s while its wheel
  // screen is open). Without it the "draw in progress" lock expires (drawLiveLock.ts). live:false tells
  // the caller that its draw is not on the live stage (lock expired, or another draw is there now).
  app.post("/api/draw/batch/heartbeat", authenticateDrawWorkflowToken, (req, res) => {
    const batchId = typeof req.body?.batchId === 'string' ? req.body.batchId.trim() : '';
    if (!batchId) {
      return res.status(400).json({ success: false, message: 'batchId is required' });
    }
    expireLiveLockIfStale();
    const live = Boolean(activeLiveBroadcastState && String(activeLiveBroadcastState.batchId || '') === batchId);
    if (live) touchLiveController();
    res.json({ success: true, live, serverTime: Date.now() });
  });

  // 5b. Synchronize Batch Wheel Spin to Live Broadcast Screen
  app.post("/api/draw/batch/spin", authenticateDrawWorkflowToken, async (req, res) => {
    const { batchId, scopeName, scopeId, totalWinnersCount, winningIndex, featuredWinner } = req.body;
    // Segments are relayed from the operator screen: re-mask loan numbers before any broadcast.
    const wheelSegments = maskWheelSegments(req.body.wheelSegments);
    await revealTharLoans(pool, batchId, wheelSegments); // Thar only: full loan numbers, from the DB
    await attachRevealInfo(pool, featuredWinner);
    const maskedFeatured = featuredWinner ? maskPhonesDeep(featuredWinner) : featuredWinner;
    // Draw level drives the per-level spin duration on the LiveScreen (SPIN_DURATION_MS_BY_LEVEL).
    const LEVELS = ['BSM', 'ASM', 'RSM', 'ZSM'];
    let drawLevel: string | null = LEVELS.includes(String(req.body.drawLevel || '').toUpperCase())
      ? String(req.body.drawLevel).toUpperCase()
      : null;
    if (!drawLevel && batchId) {
      try {
        const [rows]: any = await pool.query('SELECT draw_level FROM draw_batches WHERE batch_id = ? LIMIT 1', [String(batchId)]);
        const lvl = String(rows?.[0]?.draw_level || '').toUpperCase();
        if (LEVELS.includes(lvl)) drawLevel = lvl;
      } catch (err: any) {
        console.error("POST /api/draw/batch/spin draw_level lookup failed:", err?.message || err);
      }
    }
    const spinStartedAt = Date.now();
    const spinDurationMs = getSpinDurationMs(drawLevel);
    const serverTime = spinStartedAt;
    if (activeLiveBroadcastState) {
      activeLiveBroadcastState.isSpinning = true;
      if (drawLevel) activeLiveBroadcastState.drawLevel = drawLevel;
      activeLiveBroadcastState.isBatchCompleted = false;
      activeLiveBroadcastState.spinStartedAt = spinStartedAt;
      activeLiveBroadcastState.spinDurationMs = spinDurationMs;
      if (wheelSegments) activeLiveBroadcastState.wheelSegments = maskPhonesDeep(wheelSegments);
      if (typeof winningIndex === 'number') activeLiveBroadcastState.winningIndex = winningIndex;
      if (maskedFeatured) activeLiveBroadcastState.featuredWinner = maskedFeatured;
      if (scopeName) activeLiveBroadcastState.scopeName = scopeName;
      if (totalWinnersCount) activeLiveBroadcastState.totalWinnersCount = totalWinnersCount;
      activeLiveBroadcastState.updatedAt = spinStartedAt;
    } else {
      activeLiveBroadcastState = maskPhonesDeep({
        type: 'BATCH_SPIN',
        batchId,
        drawLevel,
        scopeName,
        scopeId,
        totalWinnersCount,
        wheelSegments,
        winningIndex,
        featuredWinner: maskedFeatured,
        revealedWinners: [],
        revealedCount: 0,
        remainingCount: totalWinnersCount,
        isSpinning: true,
        isBatchCompleted: false,
        spinStartedAt,
        spinDurationMs,
        updatedAt: spinStartedAt
      });
    }
    touchLiveController();
    io.emit('BATCH_SPIN_TRIGGERED', maskPhonesDeep({
      batchId,
      drawLevel,
      scopeName,
      scopeId,
      totalWinnersCount,
      wheelSegments,
      winningIndex,
      featuredWinner: maskedFeatured,
      spinStartedAt,
      spinDurationMs,
      serverTime
    }));
    res.json({
      success: true,
      spinStartedAt,
      spinDurationMs,
      serverTime,
      message: "Batch spin synchronized to live broadcast screen."
    });
  });

  // 5b-2. Synchronize Batch Completion / Winner Reveal to Live Stage
  app.post("/api/draw/batch/completed", authenticateDrawWorkflowToken, async (req, res) => {
    const { batchId, scopeName, scopeId, totalWinnersCount, winners, featuredWinner, winningIndex } = req.body;
    // Wheel segments are relayed from the operator screen: re-mask loan numbers (winner cards keep the full number).
    const wheelSegments = maskWheelSegments(req.body.wheelSegments);
    await revealTharLoans(pool, batchId, wheelSegments); // Thar only: full loan numbers, from the DB
    // Winner cards show the drawn loan number: fill any missing loan_number from winners.loan_number
    const needsLoan = (w: any) => w && !(w.loan_number && String(w.loan_number).trim());
    if (batchId && ((Array.isArray(winners) && winners.some(needsLoan)) || needsLoan(featuredWinner))) {
      try {
        const [rows]: any = await pool.query(
          'SELECT id, coupon_id, customer_id, loan_number FROM winners WHERE batch_id = ?',
          [String(batchId)]
        );
        const fill = (w: any) => {
          if (!needsLoan(w)) return w;
          const m = (rows || []).find((r: any) =>
            (w.id && Number(r.id) === Number(w.id)) ||
            (w.coupon_id && r.coupon_id === w.coupon_id) ||
            (w.customer_id && Number(r.customer_id) === Number(w.customer_id))
          );
          return m?.loan_number ? { ...w, loan_number: m.loan_number } : w;
        };
        if (Array.isArray(winners)) winners.splice(0, winners.length, ...winners.map(fill));
        if (featuredWinner) Object.assign(featuredWinner, fill(featuredWinner));
      } catch (err: any) {
        console.error("POST /api/draw/batch/completed loan_number lookup failed:", err?.message || err);
      }
    }
    await attachRevealInfo(pool, winners, featuredWinner);
    const resolvedWinners = maskPhonesDeep(winners || (featuredWinner ? [featuredWinner] : []));
    const maskedFeatured = featuredWinner ? maskPhonesDeep(featuredWinner) : (resolvedWinners[0] || null);
    const now = Date.now();
    // A snapshot left from another batch is replaced, never relabelled as this batch's completion
    const sameBatchSnapshot = Boolean(
      activeLiveBroadcastState && (!batchId || String(activeLiveBroadcastState.batchId || '') === String(batchId))
    );
    const resolvedDrawLevel = (sameBatchSnapshot ? activeLiveBroadcastState?.drawLevel : null) || req.body.drawLevel || null;
    if (sameBatchSnapshot && activeLiveBroadcastState) {
      activeLiveBroadcastState.isSpinning = false;
      activeLiveBroadcastState.isBatchCompleted = true;
      activeLiveBroadcastState.spinStartedAt = null;
      if (winners) activeLiveBroadcastState.revealedWinners = resolvedWinners;
      if (maskedFeatured) activeLiveBroadcastState.featuredWinner = maskedFeatured;
      activeLiveBroadcastState.updatedAt = now;
    } else {
      activeLiveBroadcastState = maskPhonesDeep({
        type: 'BATCH_COMPLETED',
        batchId,
        drawLevel: resolvedDrawLevel,
        scopeName,
        scopeId,
        totalWinnersCount: totalWinnersCount || resolvedWinners.length,
        revealedCount: totalWinnersCount || resolvedWinners.length,
        remainingCount: 0,
        revealedWinners: resolvedWinners,
        featuredWinner: maskedFeatured,
        wheelSegments,
        winningIndex,
        isSpinning: false,
        isBatchCompleted: true,
        spinStartedAt: null,
        updatedAt: now
      });
    }
    io.emit('BATCH_DRAW_COMPLETED', maskPhonesDeep({
      batchId,
      drawLevel: resolvedDrawLevel,
      scopeName,
      scopeId,
      totalWinnersCount: totalWinnersCount || resolvedWinners.length,
      winners: resolvedWinners,
      featuredWinner: maskedFeatured,
      wheelSegments,
      winningIndex,
      serverTime: now
    }));
    io.emit('BATCH_WINNER_REVEALED', maskPhonesDeep({
      batchId,
      drawLevel: resolvedDrawLevel,
      scopeName,
      scopeId,
      revealedCount: totalWinnersCount || resolvedWinners.length,
      remainingCount: 0,
      totalWinnersCount: totalWinnersCount || resolvedWinners.length,
      currentWinner: maskedFeatured,
      revealedWinners: resolvedWinners,
      wheelSegments,
      winningIndex,
      isCompleted: true,
      serverTime: now
    }));
    res.json({ success: true, message: "Batch completion synchronized to live broadcast screen." });
  });

  // 5c. Get All Winners for a Batch (with Loan Numbers)
  app.get("/api/draw/batch/winners", authenticateToken, async (req, res) => {
    try {
      const batchId = req.query.batchId as string;
      if (!batchId) {
        return res.status(400).json({ success: false, message: "batchId is required" });
      }
      const [winners, proofSummary] = await Promise.all([
        getBatchWinners(pool, batchId),
        getBatchProofSummary(pool, batchId)
      ]);
      await attachRevealInfo(pool, winners);
      const [[batchDetails]]: any = await pool.query(
        'SELECT batch_id, draw_level, zsm_id, scope_id, scope_name, total_coupons, eligible_customers_count, total_winners_count, revealed_winners_count, status, completed_at, reverted_at, reverted_by_admin_id, revert_reason, created_at FROM draw_batches WHERE batch_id = ?',
        [batchId]
      );
      const topWinner = winners[0] || null;
      // An IN_PROGRESS batch opened on the wheel (?view=wheel): winners plus the scope pool, not a one-slice wheel
      const wheelData = !topWinner
        ? { segments: [], winningIndex: 0 }
        : batchDetails?.status === 'IN_PROGRESS'
          ? await generateInProgressWheel(pool, batchDetails, topWinner, winners)
          : generateWheelSegments(topWinner, winners);
      await revealTharLoans(pool, batchId, wheelData); // Thar only
      res.json({
        success: true,
        batchId,
        batch: batchDetails
          ? {
            ...batchDetails,
            candidates_hash: proofSummary?.candidates_hash || null,
            winners_hash: proofSummary?.winners_hash || null,
            algorithm_version: proofSummary?.algorithm_version || null
          }
          : null,
        proof: proofSummary,
        candidates_hash: proofSummary?.candidates_hash || null,
        winners_hash: proofSummary?.winners_hash || null,
        algorithm_version: proofSummary?.algorithm_version || null,
        winners,
        wheel_segments: wheelData.segments,
        winning_index: wheelData.winningIndex,
        featured_winner: topWinner
      });
    } catch (err: any) {
      console.error("GET /api/draw/batch/winners error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch batch winners" });
    }
  });

  // 5d. Verify Draw Batch Proof (Strict Super Admin Only)
  app.get("/api/draw/batch/:batchId/verify", requireStrictSuperAdmin, async (req, res) => {
    try {
      const batchId = String(req.params.batchId || '').trim();
      if (!batchId) {
        return res.status(400).json({ success: false, message: "batchId is required" });
      }
      const verification = await verifyDrawBatchProof(pool, batchId);
      res.json({ success: true, ...verification });
    } catch (err: any) {
      console.error("GET /api/draw/batch/:batchId/verify error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to verify draw batch proof" });
    }
  });

  // 6. Get Active Batch for Scope
  app.get("/api/draw/batch/active", authenticateToken, async (req, res) => {
    try {
      const drawLevel = ((req.query.drawLevel as string) || 'BSM') as DrawLevel;
      const scopeId = Number(req.query.scopeId);

      if (!scopeId) {
        return res.status(400).json({ success: false, message: "Missing scopeId parameter" });
      }

      let zsmId = req.query.zsmId ? Number(req.query.zsmId) : 0;
      if (!zsmId && drawLevel === 'BSM') {
        const [[loc]]: any = await pool.query('SELECT zsm_id FROM locations WHERE id = ?', [scopeId]);
        if (loc?.zsm_id) {
          zsmId = Number(loc.zsm_id);
        }
      }
      if (!zsmId) zsmId = 472;

      const activeBatch = await getActiveBatch(pool, {
        drawLevel,
        zsmId,
        scopeId,
        subDraw: (req.query.subDraw as string) || null
      });
      const ab: any = activeBatch;
      if (ab) await attachRevealInfo(pool, ab.winners, ab.revealed_winners, ab.revealedWinners, ab.current_winner, ab.featured_winner);
      if (ab) await revealTharLoans(pool, ab.batch_id, ab); // Thar only

      res.json({ success: true, activeBatch });
    } catch (err: any) {
      console.error("GET /api/draw/batch/active error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch active batch" });
    }
  });

  // 7. Get Active ZSMs (Dynamic from database hierarchy)
  app.get("/api/draw/zsms", authenticateToken, async (req, res) => {
    try {
      const zsms = await getActiveZsms(pool);
      res.json({ success: true, zsms });
    } catch (err: any) {
      console.error("GET /api/draw/zsms error:", err);
      res.status(500).json({ success: false, message: err.message || `Failed to fetch active ${levelLabel('ZSM')}s` });
    }
  });

  // 8. Get Draw History & Audit Trail (Batches with rule snapshots)
  app.get("/api/draw/history", authenticateToken, async (req, res) => {
    try {
      const zsmId = req.query.zsmId ? Number(req.query.zsmId) : undefined;
      const drawLevel = req.query.drawLevel ? (req.query.drawLevel as DrawLevel) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      const status = req.query.status as string | undefined;
      const search = req.query.search as string | undefined;

      const history = await getDrawBatchesHistory(pool, { zsmId, drawLevel, limit, status, search });
      res.json({ success: true, history });
    } catch (err: any) {
      console.error("GET /api/draw/history error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch draw history" });
    }
  });

  // 9. Get Prizes for Draw Level and Scope
  // Gifts panel of the draw screen: cached per scope until the next write (Diamond: 4-6 s uncached)
  const loadScopePrizesCached = (drawLevel: DrawLevel, zsmId: number, scopeId: number | null, subDraw: string | null): Promise<any> => {
    const sub = normalizeSubDraw(drawLevel, subDraw);
    return cachedDrawScope(drawScopeCacheKey('prizes', [drawLevel, zsmId, scopeId, sub]), () =>
      getScopePrizes(pool, drawLevel, zsmId, scopeId, sub)
    );
  };

  app.get("/api/draw/prizes", authenticateDrawWorkflowToken, async (req, res) => {
    try {
      const drawLevel = ((req.query.drawLevel as string) || 'BSM') as DrawLevel;
      const scopeId = req.query.scopeId ? Number(req.query.scopeId) : null;
      let zsmId = req.query.zsmId ? Number(req.query.zsmId) : 0;
      // Campaign-wide workflow: no default ZSM, use the scope's own ZSM
      if (!zsmId && scopeId) zsmId = (await resolveScopeZsmId(pool, drawLevel, scopeId)) || 0;
      if (!zsmId) {
        return res.status(400).json({ success: false, message: `Cannot resolve the ${levelLabel('ZSM')} of ${levelLabel(drawLevel)} scope #${scopeId ?? '?'}.` });
      }
      const data = await loadScopePrizesCached(drawLevel, zsmId, scopeId, (req.query.subDraw as string) || null);
      res.json({ success: true, ...data });
    } catch (err: any) {
      console.error("GET /api/draw/prizes error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch prizes" });
    }
  });

  // 10. Revert Draw Batch
  app.post("/api/draw/batch/revert", authenticateToken, async (req, res) => {
    try {
      const { batchId, reason } = req.body;
      if (!batchId) {
        return res.status(400).json({ success: false, message: "batchId is required" });
      }
      const adminUserId = (req as any).user?.id || 1;
      const adminIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await revertDrawBatch(pool, batchId, adminUserId, adminIp, reason);

      // Synchronize Live Screen and broadcast draw reverted
      activeLiveBroadcastState = null;
      io.emit('BATCH_DRAW_REVERTED', {
        batchId: result.batch_id,
        drawLevel: result.draw_level,
        scopeId: result.scope_id,
        scopeName: result.scope_name
      });
      io.emit('CLEAR_LIVE_SCREEN');

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/batch/revert error:", err);
      const status = (err.message && (err.message.includes('not found') || err.message.includes('already reverted') || err.message.includes('does not exist'))) ? 404 : 400;
      res.status(status).json({ success: false, message: err.message || "Failed to revert draw batch" });
    }
  });

  // 10b. Admin Draw Revert / Reset Management Endpoints (Strictly Admin Only - No BSM/ASM/RSM/ZSM or draw_operator access)
  app.get("/api/admin/draw-revert/batches", requireStrictSuperAdmin, async (req, res) => {
    try {
      const zsmId = req.query.zsmId ? Number(req.query.zsmId) : null;
      const drawLevel = req.query.drawLevel ? String(req.query.drawLevel) : undefined;
      const location = req.query.location ? String(req.query.location) : undefined;
      const batchId = req.query.batchId ? String(req.query.batchId) : undefined;
      const status = req.query.status ? String(req.query.status) : undefined;
      const dateFrom = req.query.dateFrom ? String(req.query.dateFrom) : undefined;
      const dateTo = req.query.dateTo ? String(req.query.dateTo) : undefined;
      const search = req.query.search ? String(req.query.search) : undefined;

      const data = await listDrawsForRevert(pool, {
        zsmId,
        drawLevel,
        location,
        batchId,
        status,
        dateFrom,
        dateTo,
        search
      });
      res.json(data);
    } catch (err: any) {
      console.error("GET /api/admin/draw-revert/batches error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load draw batches" });
    }
  });

  app.get("/api/admin/draw-revert/audit-logs", requireStrictSuperAdmin, async (req, res) => {
    try {
      const zsmId = req.query.zsmId ? Number(req.query.zsmId) : null;
      const drawLevel = req.query.drawLevel ? String(req.query.drawLevel) : undefined;
      const logs = await listRevertAuditLogs(pool, { zsmId, drawLevel });
      res.json({ success: true, logs });
    } catch (err: any) {
      console.error("GET /api/admin/draw-revert/audit-logs error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load revert audit logs" });
    }
  });

  // Campaign-wide "Revert ALL <LEVEL> draws" (testing only): hidden and refused unless DRAW_BULK_RESET_ENABLED=true
  const BULK_RESET_DISABLED_MSG = 'Campaign-wide level reset is disabled (DRAW_BULK_RESET_ENABLED=false).';
  const isLevelResetAll = (body: any) => body?.operationType === 'LEVEL_RESET_ALL' || body?.mode === 'LEVEL_RESET_ALL';

  app.get("/api/admin/draw-revert/level-reset-all/status", requireStrictSuperAdmin, async (_req, res) => {
    try {
      // Counts are returned in both cases (read-only), so the page can show the buttons disabled with a reason;
      // preview / execute below still refuse LEVEL_RESET_ALL while DRAW_BULK_RESET_ENABLED is not true.
      res.json(await getLevelResetAvailability(pool));
    } catch (err: any) {
      console.error("GET /api/admin/draw-revert/level-reset-all/status error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load level reset status" });
    }
  });

  app.post("/api/admin/draw-revert/preview", requireStrictSuperAdmin, async (req, res) => {
    if (isLevelResetAll(req.body)) {
      if (!isBulkResetEnabled()) return res.status(403).json({ success: false, code: 'BULK_RESET_DISABLED', message: BULK_RESET_DISABLED_MSG });
      try {
        return res.json(await previewLevelResetAll(pool, String(req.body.drawLevel || '')));
      } catch (err: any) {
        console.error("POST /api/admin/draw-revert/preview (LEVEL_RESET_ALL) error:", err);
        return res.status(400).json({ success: false, message: err.message || "Failed to build level reset preview" });
      }
    }
    try {
      const { mode, batchId, zsmId, drawLevel, scopeId, scopeName } = req.body;
      if (!mode || !['BATCH', 'LOCATION', 'LEVEL'].includes(mode)) {
        return res.status(400).json({ success: false, message: "Invalid revert preview mode." });
      }
      const preview = await previewRevertOperation(pool, {
        mode,
        batchId,
        zsmId: zsmId ? Number(zsmId) : undefined,
        drawLevel,
        scopeId: scopeId ? Number(scopeId) : undefined,
        scopeName
      });
      res.json(preview);
    } catch (err: any) {
      console.error("POST /api/admin/draw-revert/preview error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to build revert preview" });
    }
  });

  app.post("/api/admin/draw-revert/execute", requireStrictSuperAdmin, async (req, res) => {
    if (isLevelResetAll(req.body)) {
      if (!isBulkResetEnabled()) return res.status(403).json({ success: false, code: 'BULK_RESET_DISABLED', message: BULK_RESET_DISABLED_MSG });
      try {
        const result = await executeLevelResetAll(pool, {
          drawLevel: String(req.body.drawLevel || ''),
          reason: String(req.body.reason || ''),
          confirmPhrase: String(req.body.confirmPhrase || ''),
          adminId: Number((req as any).user?.id || 1),
          adminIp: req.ip || req.socket.remoteAddress || '127.0.0.1',
        });
        invalidateDrawListSnapshot();
        for (const b of result.revertedBatches || []) {
          io.emit('BATCH_DRAW_REVERTED', { batchId: b.batch_id, drawLevel: b.draw_level, scopeId: b.scope_id, scopeName: b.scope_name });
        }
        activeLiveBroadcastState = null;
        io.emit('CLEAR_LIVE_SCREEN');
        return res.json(result);
      } catch (err: any) {
        console.error("POST /api/admin/draw-revert/execute (LEVEL_RESET_ALL) error:", err);
        const msg = String(err?.message || 'Failed to execute level reset');
        return res.status(msg.startsWith('Nothing to revert') ? 409 : 400).json({ success: false, partial: false, message: `${msg} Nothing was reverted.` });
      }
    }
    try {
      const { mode, batchId, zsmId, drawLevel, scopeId, scopeName, reason } = req.body;
      if (!mode || !['BATCH', 'LOCATION', 'LEVEL'].includes(mode)) {
        return res.status(400).json({ success: false, message: "Invalid revert execution mode." });
      }
      const adminId = Number((req as any).user?.id || 1);
      const adminIp = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await executeRevertOperation(pool, {
        mode,
        batchId,
        zsmId: zsmId ? Number(zsmId) : undefined,
        drawLevel,
        scopeId: scopeId ? Number(scopeId) : undefined,
        scopeName,
        adminId,
        adminIp,
        reason
      });

      for (const b of result.revertedBatches || []) {
        io.emit('BATCH_DRAW_REVERTED', {
          batchId: b.batch_id,
          drawLevel: b.draw_level,
          scopeId: b.scope_id,
          scopeName: b.scope_name
        });
      }
      activeLiveBroadcastState = null;
      io.emit('CLEAR_LIVE_SCREEN');

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/admin/draw-revert/execute error:", err);
      const msg = String(err?.message || 'Failed to execute revert');
      const code = msg.includes('Protected') ? 403 : msg.includes('not found') ? 404 : 400;
      res.status(code).json({
        success: false,
        partial: Boolean(err?.revertedBatches?.length),
        revertedBatches: err?.revertedBatches || [],
        message: msg
      });
    }
  });

  // 10b. Admin Preassigned Vehicle Winners Management APIs (Strict SuperAdmin Only)
  app.get("/api/admin/preassigned-prizes", requireStrictSuperAdmin, async (_req, res) => {
    try {
      const slots = await listPreassignedSlots(pool);
      res.json({ success: true, slots });
    } catch (err: any) {
      console.error("GET /api/admin/preassigned-prizes error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load preassigned vehicle slots" });
    }
  });

  app.get("/api/admin/preassigned-prizes/search-loans", requireStrictSuperAdmin, async (req, res) => {
    try {
      const slotId = Number(req.query.slotId || 0);
      const q = String(req.query.q || "");
      const limit = Number(req.query.limit || 20);
      if (!slotId) {
        return res.status(400).json({ success: false, message: "slotId is required" });
      }
      const result = await searchLoansForPreassignedSlot(pool, slotId, q, limit);
      res.json({ success: true, ...result });
    } catch (err: any) {
      console.error("GET /api/admin/preassigned-prizes/search-loans error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to search eligible loans" });
    }
  });

  app.post("/api/admin/preassigned-prizes/validate", requireStrictSuperAdmin, async (req, res) => {
    try {
      const slotId = Number(req.body?.slotId || 0);
      const loanNumber = String(req.body?.loanNumber || "");
      const confirmReplaceCompletedDraw = Boolean(req.body?.confirmReplaceCompletedDraw);
      const expectedCompletedBatchId = req.body?.expectedCompletedBatchId
        ? String(req.body.expectedCompletedBatchId)
        : null;
      if (!slotId) {
        return res.status(400).json({ success: false, message: "slotId is required" });
      }
      const validation = await validateLoanForPreassignedSlot(pool, slotId, loanNumber, {
        allowCompletedRsmReplacement: confirmReplaceCompletedDraw,
        expectedCompletedBatchId,
      });
      res.json({ success: validation.eligible, validation });
    } catch (err: any) {
      console.error("POST /api/admin/preassigned-prizes/validate error:", err);
      res.status(400).json({ success: false, message: err.message || "Validation failed" });
    }
  });

  app.put("/api/admin/preassigned-prizes/slot", requireStrictSuperAdmin, async (req, res) => {
    try {
      const slotId = Number(req.body?.slotId || 0);
      const loanNumber = String(req.body?.loanNumber || "");
      const notes = req.body?.notes ? String(req.body.notes) : null;
      const confirmReplaceCompletedDraw = Boolean(req.body?.confirmReplaceCompletedDraw);
      const expectedCompletedBatchId = req.body?.expectedCompletedBatchId
        ? String(req.body.expectedCompletedBatchId)
        : null;
      const adminUser = (req as any).user || {};
      const adminId = Number(adminUser.id || 1);
      const adminName = String(adminUser.name || adminUser.email || adminUser.username || "Admin");
      const adminIp = req.ip || req.socket.remoteAddress || "127.0.0.1";
      if (!slotId) {
        return res.status(400).json({ success: false, message: "slotId is required" });
      }
      const { validation, slot, revertedBatch } = await assignPreassignedSlot(pool, {
        slotId,
        loanNumber,
        adminId,
        adminName,
        adminIp,
        notes,
        confirmReplaceCompletedDraw,
        expectedCompletedBatchId,
      });
      if (!validation.eligible) {
        const status =
          validation.code === "SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT" ? 409 : 400;
        return res.status(status).json({
          success: false,
          code: validation.code,
          message: validation.reason || "Loan is not eligible for this slot",
          validation,
          slot,
        });
      }
      if (revertedBatch) {
        io.emit("BATCH_DRAW_REVERTED", {
          batchId: revertedBatch.batch_id,
          drawLevel: revertedBatch.draw_level,
          scopeId: revertedBatch.scope_id,
          scopeName: revertedBatch.scope_name,
        });
      }
      res.json({
        success: true,
        message: revertedBatch
          ? `${validation.slot.prize_name} Slot ${validation.slot.slot_number} reserved for loan ${validation.resolved?.loan_number} (reverted completed random batch ${revertedBatch.batch_id}).`
          : `${validation.slot.prize_name} Slot ${validation.slot.slot_number} reserved for loan ${validation.resolved?.loan_number}.`,
        validation,
        slot,
        revertedBatch,
      });
    } catch (err: any) {
      console.error("PUT /api/admin/preassigned-prizes/slot error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to assign preassigned slot" });
    }
  });

  app.post("/api/admin/preassigned-prizes/slot/clear", requireStrictSuperAdmin, async (req, res) => {
    try {
      const slotId = Number(req.body?.slotId || 0);
      const reason = req.body?.reason ? String(req.body.reason) : null;
      const adminId = Number((req as any).user?.id || 1);
      if (!slotId) {
        return res.status(400).json({ success: false, message: "slotId is required" });
      }
      const slot = await clearPreassignedSlot(pool, { slotId, adminId, reason });
      res.json({
        success: true,
        message: `${slot.prize_name} Slot ${slot.slot_number} cleared.`,
        slot,
      });
    } catch (err: any) {
      console.error("POST /api/admin/preassigned-prizes/slot/clear error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to clear preassigned slot" });
    }
  });

  app.get("/api/admin/preassigned-prizes/audits", requireStrictSuperAdmin, async (req, res) => {
    try {
      const slotId = req.query.slotId ? Number(req.query.slotId) : null;
      const limit = req.query.limit ? Number(req.query.limit) : 50;
      const audits = await getSlotAudits(pool, slotId, limit);
      res.json({ success: true, audits });
    } catch (err: any) {
      console.error("GET /api/admin/preassigned-prizes/audits error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load slot audits" });
    }
  });

  // 10c. Admin Draw Revert — Test Coupon Assignment Endpoints (CPN-TEST-* isolated sandbox only)
  app.get("/api/admin/draw-revert/test-coupons/overview", requireStrictSuperAdmin, async (req, res) => {
    try {
      const zsmId = req.query.zsmId ? Number(req.query.zsmId) : null;
      const drawLevel = (req.query.drawLevel ? String(req.query.drawLevel) : 'BSM') as DrawLevel;
      const scopeId = req.query.scopeId ? Number(req.query.scopeId) : null;
      const statusFilter = (req.query.statusFilter ? String(req.query.statusFilter) : 'ALL') as any;
      const search = req.query.search ? String(req.query.search) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;

      const data = await getTestCouponAssignmentOverview(pool, {
        zsmId,
        drawLevel,
        scopeId,
        statusFilter,
        search,
        limit
      });
      res.json(data);
    } catch (err: any) {
      console.error("GET /api/admin/draw-revert/test-coupons/overview error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to load test coupon assignment overview" });
    }
  });

  app.post("/api/admin/draw-revert/test-coupons/prepare-stock", requireStrictSuperAdmin, async (req, res) => {
    try {
      const { zsmId, drawLevel, scopeId, count } = req.body;
      if (!zsmId || !drawLevel || !scopeId || !count) {
        return res.status(400).json({ success: false, message: "zsmId, drawLevel, scopeId, and count are required." });
      }
      const data = await prepareTestCouponStock(pool, {
        zsmId: Number(zsmId),
        drawLevel: String(drawLevel) as DrawLevel,
        scopeId: Number(scopeId),
        count: Number(count)
      });
      res.json(data);
    } catch (err: any) {
      console.error("POST /api/admin/draw-revert/test-coupons/prepare-stock error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to prepare CPN-TEST-* stock" });
    }
  });

  app.post("/api/admin/draw-revert/test-coupons/assign", requireStrictSuperAdmin, async (req, res) => {
    try {
      const { zsmId, drawLevel, scopeId, count, couponsPerCustomer } = req.body;
      if (!zsmId || !drawLevel || !scopeId || !count) {
        return res.status(400).json({ success: false, message: "zsmId, drawLevel, scopeId, and count are required." });
      }
      const data = await assignTestCouponsToCustomers(pool, {
        zsmId: Number(zsmId),
        drawLevel: String(drawLevel) as DrawLevel,
        scopeId: Number(scopeId),
        count: Number(count),
        couponsPerCustomer: couponsPerCustomer ? Number(couponsPerCustomer) : 1
      });
      res.json(data);
    } catch (err: any) {
      console.error("POST /api/admin/draw-revert/test-coupons/assign error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to assign CPN-TEST-* coupons" });
    }
  });

  app.post("/api/admin/draw-revert/test-coupons/cleanup", requireStrictSuperAdmin, async (req, res) => {
    try {
      const { zsmId, drawLevel, scopeId, mode } = req.body;
      const cleanupMode = mode === 'PURGE_UNASSIGNED' ? 'PURGE_UNASSIGNED' : 'RELEASE_TO_STOCK';
      const data = await cleanupTestCouponAllocations(pool, {
        zsmId: zsmId ? Number(zsmId) : null,
        drawLevel: drawLevel ? (String(drawLevel) as DrawLevel) : undefined,
        scopeId: scopeId ? Number(scopeId) : null,
        mode: cleanupMode
      });
      res.json(data);
    } catch (err: any) {
      console.error("POST /api/admin/draw-revert/test-coupons/cleanup error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to reset test coupon allocations" });
    }
  });

  // 11. Get Eligible Retailers for Scope (for sandbox test coupon selection)
  app.get("/api/draw/test-coupons/retailers", authenticateToken, async (req, res) => {
    try {
      const drawLevel = ((req.query.drawLevel || req.query.draw_level || 'BSM') as string) as DrawLevel;
      const scopeId = Number(req.query.scopeId || req.query.scope_id);
      if (!scopeId) {
        return res.status(400).json({ success: false, message: "scopeId is required" });
      }
      const retailers = await getScopeRetailers(pool, drawLevel, scopeId);
      res.json({ success: true, retailers });
    } catch (err: any) {
      console.error("GET /api/draw/test-coupons/retailers error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch scope retailers" });
    }
  });

  // 11b. Diagnostic Endpoint: Get Test Coupon Environment & Database Isolation Status
  app.get("/api/draw/test-coupons/status", authenticateToken, async (req, res) => {
    try {
      const isolation = await verifyTestEnvironmentSafety(pool);
      res.json({
        success: true,
        canIssueTestCoupons: isolation.allowed,
        environment: {
          appEnv: isolation.appEnv,
          nodeEnv: isolation.nodeEnv,
          allowTestCouponsFlag: isolation.allowTestCouponsFlag,
          isProductionEnv: isolation.isProductionEnv
        },
        database: {
          databaseName: isolation.dbName,
          databaseHost: isolation.dbHost,
          isProductionDb: isolation.isProductionDb,
          isIsolated: !isolation.isProductionDb
        },
        rejectionReason: isolation.rejectionReason || null
      });
    } catch (err: any) {
      console.error("GET /api/draw/test-coupons/status error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to check test environment status" });
    }
  });

  // 12. Issue Sandbox Test Coupons (Local/Staging testing only)
  app.post("/api/draw/test-coupons/issue", authenticateToken, async (req, res) => {
    try {
      const drawLevel = req.body.drawLevel || req.body.draw_level;
      const zsmId = req.body.zsmId || req.body.zsm_id;
      const scopeId = req.body.scopeId || req.body.scope_id;
      const retailerId = req.body.retailerId || req.body.retailer_id;
      const couponsCount = req.body.couponsCount || req.body.coupons_count;

      if (!drawLevel || !scopeId) {
        return res.status(400).json({ success: false, message: "drawLevel and scopeId are required" });
      }

      const adminUserId = (req as any).user?.id || 1;
      const adminIp = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await issueTestCustomerCoupons(pool, {
        drawLevel: drawLevel as DrawLevel,
        zsmId: Number(zsmId || 472),
        scopeId: Number(scopeId),
        retailerId: retailerId ? Number(retailerId) : undefined,
        couponsCount: couponsCount ? Number(couponsCount) : undefined,
        adminUserId,
        adminIp
      });

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/test-coupons/issue error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to issue test customer coupons" });
    }
  });

  // --- Hierarchical Location-Wise Lucky Draw Workflow Endpoints ---
  app.post("/api/draw/workflow/authenticate", async (req, res) => {
    try {
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await authenticateWorkflowOperator(pool, { ...req.body, clientIp });
      if (!result.success) {
        if (result.statusCode === 429 && result.retryAfterSeconds) {
          res.setHeader('Retry-After', String(result.retryAfterSeconds));
        }
        return res.status(result.statusCode || 401).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/workflow/authenticate error:", err);
      res.status(500).json({ success: false, message: err.message || "Authentication failed" });
    }
  });

  // Thank You screen (live screen / synced devices): true when every draw of the campaign is completed
  // (the same allLevelsCompleted as the operator's level progress). A yes/no only: no counts.
  app.get("/api/draw/campaign-complete", authenticateDrawWorkflowToken, async (_req, res) => {
    try {
      const result = await getWorkflowStatus(pool, {}, { source: 'snapshot' });
      res.json({ success: true, allCompleted: Boolean(result.allLevelsCompleted) });
    } catch (err: any) {
      console.error("GET /api/draw/campaign-complete error:", err);
      res.status(500).json({ success: false, allCompleted: false });
    }
  });

  app.get("/api/draw/workflow/status", authenticateDrawWorkflowToken, async (req, res) => {
    try {
      const operatorId = req.query.operatorId ? Number(req.query.operatorId) : undefined;
      const role = typeof req.query.role === 'string' ? req.query.role : undefined;

      // Campaign-wide (all active ZSMs; a zsmId query parameter is ignored).
      // List view: cached snapshot (identical output, see drawListSnapshot.ts). Draw execution keeps the SQL path.
      const result = await getWorkflowStatus(pool, { operatorId, role }, { source: 'snapshot' });
      res.json(result);
      // Warm the gifts panel of every drawable Gold / Platinum / Diamond scope (current level first),
      // one after another in the background, so selecting a scope shows its gifts at once.
      try {
        const levels: Array<[DrawLevel, any[]]> = [
          ['ZSM', (result as any)?.zsm?.scopes || []],
          ['RSM', (result as any)?.rsm?.scopes || []],
          ['ASM', (result as any)?.asm?.scopes || []],
        ];
        const current = String((result as any)?.currentActiveLevel || '');
        levels.sort((a, b) => Number(b[0] === current) - Number(a[0] === current));
        const jobs: Array<{ key: string; compute: () => Promise<unknown> }> = [];
        for (const [lv, scopes] of levels) {
          for (const sc of scopes) {
            const scopeId = Number(sc?.scope_id);
            const zsmId = Number(sc?.zsm_id);
            if (!scopeId || !zsmId || sc?.is_completed || !sc?.is_eligible) continue;
            const sub = normalizeSubDraw(lv, sc?.sub_draw || null);
            jobs.push({
              key: drawScopeCacheKey('prizes', [lv, zsmId, scopeId, sub]),
              compute: () => loadScopePrizesCached(lv, zsmId, scopeId, sub),
            });
          }
        }
        warmDrawScopeCache(jobs);
      } catch {
        /* warming is best effort */
      }
    } catch (err: any) {
      console.error("GET /api/draw/workflow/status error:", err);
      res.status(500).json({ success: false, message: err.message || "Failed to fetch workflow status" });
    }
  });

  app.post("/api/draw/workflow/execute-draw", requireStrictSuperAdmin, async (req, res) => {
    try {
      const { operator, drawLevel, scopeId, zsmId, subDraw } = req.body;
      if (!operator || !drawLevel || !scopeId) {
        return res.status(400).json({ success: false, message: "Missing required parameters (operator, drawLevel, scopeId)" });
      }

      const result = await executeWorkflowDraw(pool, {
        operator,
        drawLevel: drawLevel as DrawLevel,
        scopeId: Number(scopeId),
        zsmId: zsmId ? Number(zsmId) : undefined,
        subDraw: subDraw ? String(subDraw) : null
      });

      // Synchronize with broadcast screen via Socket.IO (phones masked)
      io.emit('BATCH_DRAW_COMPLETED', maskPhonesDeep({
        batchId: result.batch_id,
        drawLevel: result.draw_level,
        scopeId: result.scope_id,
        scopeName: result.scope_name,
        totalWinnersCount: result.total_winners_count,
        winners: result.winners,
        groupedByPrize: result.grouped_by_prize,
        wheelSegments: result.wheel_segments,
        winningIndex: result.winning_index,
        featuredWinner: (result as any).featured_winner || result.winners[0] || null
      }));

      res.json(result);
    } catch (err: any) {
      console.error("POST /api/draw/workflow/execute-draw error:", err);
      res.status(400).json({ success: false, message: err.message || "Failed to execute workflow draw" });
    }
  });

  // Admin routes
  app.post("/api/admin/login", async (req, res) => {
    try {
      const { mobile, pin, password } = req.body;
      const inputIdentifier = String(mobile || req.body.username || '').trim();
      const inputSecret = String(password || pin || '').trim();

      if (!inputIdentifier || !inputSecret) {
        return res.status(400).json({
          success: false,
          message: "Admin registered phone number and password are required"
        });
      }

      const [rows]: any = await pool.query(
        `SELECT id, name, username, mobile, pin, password FROM admins WHERE mobile = ? OR username = ?`,
        [inputIdentifier, inputIdentifier]
      );

      if (rows.length === 0) {
        return res.status(401).json({
          success: false,
          message: "Invalid phone number or password"
        });
      }

      const admin = rows[0];
      let isValid = false;

      // Bcrypt verification only (plaintext admin credentials are no longer accepted)
      if (admin.password && String(admin.password).startsWith('$2')) {
        try {
          isValid = bcrypt.compareSync(inputSecret, admin.password);
        } catch (e) {
          isValid = false;
        }
      }
      if (!isValid && admin.pin && String(admin.pin).startsWith('$2')) {
        try {
          isValid = bcrypt.compareSync(inputSecret, admin.pin);
        } catch (e) {
          isValid = false;
        }
      }

      if (!isValid) {
        return res.status(401).json({
          success: false,
          message: "Invalid phone number or password"
        });
      }

      const token = jwt.sign({ id: admin.id, role: 'admin' }, JWT_SECRET, { expiresIn: '12h' });

      res.json({
        success: true,
        admin: {
          id: admin.id,
          name: admin.name,
          mobile: admin.mobile,
          username: admin.username
        },
        token: token
      });
    } catch (err) {
      console.error("Admin login error:", err);
      res.status(500).json({
        success: false,
        message: "Login failed"
      });
    }
  });

  app.put("/api/admin/profile", authenticateToken, async (req: any, res: any) => {
    try {
      const { id, name, mobile, pin, password } = req.body;

      if (!id) return res.status(400).json({ success: false, message: "Admin ID required" });

      // Fetch existing admin
      const [existing]: any = await pool.query("SELECT id, mobile FROM admins WHERE id = ?", [id]);
      if (existing.length === 0) {
        return res.status(404).json({ success: false, message: "Admin not found" });
      }

      // Phone number editing is strictly disabled - phone numbers are permanent login identifiers
      if (mobile !== undefined && mobile !== null && String(mobile).trim() !== '') {
        const cleanMobile = sanitizeMobileInput(String(mobile));
        const currentMobile = String(existing[0].mobile || '').trim();
        if (cleanMobile && cleanMobile !== currentMobile) {
          return res.status(403).json({
            success: false,
            code: 'PHONE_UPDATE_FORBIDDEN',
            message: "Phone number editing has been disabled. Phone numbers are permanent login identifiers and cannot be changed."
          });
        }
      }

      const updateFields: string[] = ["name = ?"];
      const params: any[] = [name];

      // Login accepts bcrypt hashes only, so new credentials are stored hashed
      // (same trimming + cost as scripts/hash-admin-passwords.ts).
      if (pin) {
        updateFields.push("pin = ?");
        params.push(bcrypt.hashSync(String(pin).trim(), 10));
      }
      if (password) {
        updateFields.push("password = ?");
        params.push(bcrypt.hashSync(String(password).trim(), 10));
      }

      params.push(id);
      await pool.query(`UPDATE admins SET ${updateFields.join(', ')} WHERE id = ?`, params);

      res.json({ success: true, message: "Profile updated successfully" });
    } catch (err: any) {
      console.error(err);
      res.status(500).json({ success: false, message: err.message || "Failed to update profile" });
    }
  });

  app.get("/api/admin/commission-settings", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const [rows]: any = await pool.query("SELECT * FROM commission_settings ORDER BY level ASC");
      res.json(rows);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch commission settings" });
    }
  });

  app.put("/api/admin/commission-settings", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const { settings } = req.body;
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        for (const setting of settings) {
          await connection.query(
            "UPDATE commission_settings SET percentage = ? WHERE level = ?",
            [setting.percentage, setting.level]
          );
        }
        await connection.commit();
        res.json({ success: true });
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to update commission settings" });
    }
  });

  app.get("/api/admin/commissions", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const [rows]: any = await pool.query(`
      SELECT 
        c.*, 
        r.shop_name as earner_name, 
        r.contact_no as earner_mobile,
        ret.shop_name as retailer_name
      FROM commissions c
      JOIN retailers r ON c.earned_by_id = r.id
      JOIN retailers ret ON c.retailer_id = ret.id
      WHERE ret.payment_status = 'Paid'
      ORDER BY c.created_at DESC
    `);
      res.json(rows);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch commissions" });
    }
  });

  app.post("/api/admin/commissions/:id/pay", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const { id } = req.params;
      await pool.query("UPDATE commissions SET status = 'Paid' WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to update commission status" });
    }
  });

  app.get("/api/admin/reseller-payments", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const [rows]: any = await pool.query(`
      SELECT 
        r.id as reseller_id,
        r.shop_name,
        r.owner_name,
        r.contact_no,
        r.bank_name,
        r.account_no,
        r.ifsc_code,
        r.upi_id,
        r.payment_status,
        (SELECT COALESCE(SUM(c.amount), 0) FROM commissions c JOIN retailers ret ON c.retailer_id = ret.id WHERE c.earned_by_id = r.id AND ret.payment_status = 'Paid') as total_earned,
        (SELECT COALESCE(SUM(amount), 0) FROM withdrawals WHERE retailer_id = r.id AND status = 'Paid') as total_paid,
        (SELECT COALESCE(SUM(amount), 0) FROM withdrawals WHERE retailer_id = r.id AND status = 'Requested') as total_requested
      FROM retailers r
      WHERE r.role = 'Reseller'
    `);
      res.json(rows);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch reseller payments" });
    }
  });

  app.post("/api/admin/reseller-payments/:id/pay", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;
      await pool.query("UPDATE retailers SET payment_status = ? WHERE id = ?", [status, id]);

      if (status === 'Paid') {
        await pool.query("UPDATE withdrawals SET status = 'Paid' WHERE retailer_id = ? AND status = 'Requested'", [id]);
      }

      res.json({ success: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to update commission status" });
    }
  });

  app.get("/api/admin/resellers", authenticateToken, checkResellerFeature, async (req, res) => {
    try {
      const [rows]: any = await pool.query("SELECT * FROM retailers WHERE role = 'Reseller'");
      res.json(rows);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch resellers" });
    }
  });

  async function resolveDashboardDiamondScope(req: any, pool: any): Promise<{ isScoped: boolean; zsmUser?: any; error?: string; statusCode?: number }> {
    const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
    const authHeader = req.headers['authorization'];
    const token = (authHeader && authHeader.split(' ')[1]) || (typeof req.query?.token === 'string' ? req.query.token : undefined);

    let decodedUser = req.user;
    if (!decodedUser && token) {
      try {
        decodedUser = jwt.verify(token, JWT_SECRET);
      } catch (err: any) {
        // Let subsequent token check handle missing/invalid credentials
      }
    }

    const userRole = (decodedUser?.role || '').toLowerCase();

    // 1. If caller is a logged-in hierarchy ZSM user: scope strictly to their own territory
    if (userRole === 'zsm') {
      const callerZsmId = Number(decodedUser.id);
      if (rawZsm && String(rawZsm).trim().toUpperCase() === 'ALL') {
        return { isScoped: true, error: `Access denied. ${levelLabel('ZSM')} users cannot access global data.`, statusCode: 403 };
      }
      if (rawZsm) {
        const requestedZsmId = parseInt(String(rawZsm).trim(), 10);
        if (requestedZsmId !== callerZsmId) {
          return { isScoped: true, error: `Access denied. ${levelLabel('ZSM')} users can only view their own territory scope.`, statusCode: 403 };
        }
      }

      const [uRows]: any = await pool.query(
        "SELECT id, role, name, full_name, path, status FROM hierarchy_users WHERE id = ? AND role = 'ZSM' AND status = 'Active'",
        [callerZsmId]
      );
      if (uRows.length === 0) {
        return { isScoped: true, error: "Diamond manager not found or inactive", statusCode: 404 };
      }
      return { isScoped: true, zsmUser: uRows[0] };
    }

    // 2. Global view requested: only Admin permitted
    if (!rawZsm || String(rawZsm).trim().toUpperCase() === 'ALL') {
      return { isScoped: false };
    }

    // 3. A specific Diamond scope is requested by Admin: enforce authorization
    if (!token) {
      return { isScoped: true, error: "Authentication token required for Diamond-scoped data", statusCode: 401 };
    }

    if (!decodedUser || userRole !== 'admin') {
      return { isScoped: true, error: "Access denied. Admin authorization required.", statusCode: 403 };
    }

    const zsmId = parseInt(String(rawZsm).trim(), 10);
    if (isNaN(zsmId) || zsmId <= 0) {
      return { isScoped: true, error: "Invalid Diamond ID specified", statusCode: 400 };
    }

    const [uRows]: any = await pool.query(
      "SELECT id, role, name, full_name, path, status FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
      [zsmId]
    );

    if (uRows.length === 0) {
      return { isScoped: true, error: "Diamond manager not found or inactive", statusCode: 404 };
    }

    return { isScoped: true, zsmUser: uRows[0] };
  }


  app.get("/api/admin/dashboard-stats", authenticateToken, async (req, res) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ error: scope.error });
      }

      let totalRetailers = 0;
      let totalResellers = 0;
      let totalSales = 0;
      let registrationRevenue = 0;
      let totalCoupons = 0;
      let assignedCoupons = 0;
      let availableCoupons = 0;
      let recentRetailers: any[] = [];

      if (scope.isScoped && scope.zsmUser) {
        const zsmPath = scope.zsmUser.path;
        const [[retailerRow]]: any = await pool.query(
          `SELECT COUNT(*) as count 
           FROM retailers r 
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id 
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%')`,
          [zsmPath]
        );
        totalRetailers = Number(retailerRow?.count || 0);
        totalResellers = 0;

        const [salesSum]: any = await pool.query(
          `SELECT SUM(i.amount) as total 
           FROM invoices i 
           JOIN retailers r ON i.retailer_id = r.id 
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id 
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') AND i.invoice_no LIKE 'INV-CUST-%'`,
          [zsmPath]
        );
        totalSales = salesSum[0]?.total || 0;

        const [regSum]: any = await pool.query(
          `SELECT SUM(i.grand_total) as total 
           FROM invoices i 
           JOIN retailers r ON i.retailer_id = r.id 
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id 
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') AND i.invoice_no NOT LIKE 'INV-CUST-%'`,
          [zsmPath]
        );
        registrationRevenue = regSum[0]?.total || 0;

        const [cCounts]: any = await pool.query(
          `SELECT 
             COUNT(*) as totalCoupons,
             SUM(CASE WHEN c.status = 'Assigned' THEN 1 ELSE 0 END) as assignedCoupons,
             SUM(CASE WHEN c.status = 'Generated' THEN 1 ELSE 0 END) as availableCoupons
           FROM coupons c
           JOIN retailers r ON c.retailer_id = r.id
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%')`,
          [zsmPath]
        );
        totalCoupons = Number(cCounts[0]?.totalCoupons || 0);
        assignedCoupons = Number(cCounts[0]?.assignedCoupons || 0);
        availableCoupons = Number(cCounts[0]?.availableCoupons || 0);

        const [recent]: any = await pool.query(
          `SELECT r.shop_name, r.city, r.status, r.created_at
           FROM retailers r
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%')
           ORDER BY r.created_at DESC
           LIMIT 5`,
          [zsmPath]
        );
        recentRetailers = recent;
      } else {
        const [[rCount]]: any = await pool.query("SELECT COUNT(*) as count FROM retailers WHERE role = 'Retailer'");
        const [[resCount]]: any = await pool.query("SELECT COUNT(*) as count FROM retailers WHERE role = 'Reseller'");
        totalRetailers = rCount?.count || 0;
        totalResellers = resCount?.count || 0;

        const [salesSum]: any = await pool.query("SELECT SUM(amount) as total FROM invoices WHERE invoice_no LIKE 'INV-CUST-%'");
        totalSales = salesSum[0]?.total || 0;

        const [regSum]: any = await pool.query("SELECT SUM(grand_total) as total FROM invoices WHERE invoice_no NOT LIKE 'INV-CUST-%'");
        registrationRevenue = regSum[0]?.total || 0;

        const [cCounts]: any = await pool.query(`
          SELECT 
            COUNT(*) as totalCoupons,
            SUM(CASE WHEN c.status = 'Assigned' THEN 1 ELSE 0 END) as assignedCoupons,
            SUM(CASE WHEN c.status = 'Generated' THEN 1 ELSE 0 END) as availableCoupons
          FROM coupons c
          JOIN retailers r ON c.retailer_id = r.id
          WHERE r.role = 'Retailer'
        `);
        totalCoupons = Number(cCounts[0]?.totalCoupons || 0);
        assignedCoupons = Number(cCounts[0]?.assignedCoupons || 0);
        availableCoupons = Number(cCounts[0]?.availableCoupons || 0);

        const [recent]: any = await pool.query(`
          SELECT shop_name, city, status, created_at
          FROM retailers
          ORDER BY created_at DESC
          LIMIT 5
        `);
        recentRetailers = recent;
      }

      const isRevAdj = isRevenueAdjustmentEnabled();
      const displayedSales = isRevAdj ? adjustRevenueNumber(totalSales) : totalSales;
      const displayedRegRevenue = isRevAdj ? adjustRevenueNumber(registrationRevenue) : registrationRevenue;

      res.json({
        totalRetailers,
        totalResellers,
        totalSales: displayedSales,
        registrationRevenue: displayedRegRevenue,
        totalCoupons,
        assignedCoupons,
        availableCoupons,
        activeDraws: 0,
        recentRetailers,
        is_revenue_adjusted: isRevAdj,
        adjustment_factor: isRevAdj ? 0.9 : 1.0,
        raw_totalSales: totalSales,
        raw_registrationRevenue: registrationRevenue
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch admin stats" });
    }
  });

  // --- Reseller Dashboard APIs ---
  // app.get("/api/reseller/network/:refId", async (req, res) => {
  //   try {
  //     const { refId } = req.params;

  //     const [allRetailers]: any = await pool.query('SELECT id, shop_name, owner_name, role, status, payment_status, referred_by, retailer_ref_id FROM retailers');

  //     const getAbsLevel = (id: number) => {
  //       let r = allRetailers.find((x: any) => x.id === id);
  //       let depth = 1;
  //       while (r && r.referred_by) {
  //         depth++;
  //         r = allRetailers.find((x: any) => x.retailer_ref_id === r.referred_by);
  //       }
  //       if (depth === 1) return 1;
  //       return ((depth - 2) % 3) + 2;
  //     };

  //     const buildTree = (parentId: string, currentRelativeLevel: number = 1): any[] => {
  //       if (!parentId) return [];
  //       const children = allRetailers.filter((r: any) => r.referred_by === parentId);
  //       return children.map((child: any) => ({
  //         ...child,
  //         absolute_level: getAbsLevel(child.id),
  //         relative_level: currentRelativeLevel,
  //         children: buildTree(child.retailer_ref_id, currentRelativeLevel + 1)
  //       }));
  //     };

  //     const network = buildTree(refId, 1);

  //     const getCycleRoot = (id: number) => {
  //       let r = allRetailers.find((x: any) => x.id === id);
  //       while (r) {
  //         const absLevel = getAbsLevel(r.id);
  //         if (absLevel === 1 || absLevel === 4) return r;
  //         r = allRetailers.find((x: any) => x.retailer_ref_id === r.referred_by);
  //       }
  //       return null;
  //     };

  //     const buildCycleTree = (parentId: string, currentRelativeLevel: number = 0): any[] => {
  //       if (!parentId || currentRelativeLevel >= 3) return [];
  //       const children = allRetailers.filter((r: any) => r.referred_by === parentId);
  //       return children.map((child: any) => ({
  //         ...child,
  //         absolute_level: getAbsLevel(child.id),
  //         relative_level: currentRelativeLevel + 1,
  //         children: buildCycleTree(child.retailer_ref_id, currentRelativeLevel + 1)
  //       }));
  //     };

  //     const currentReseller = allRetailers.find((r: any) => r.retailer_ref_id === refId);
  //     const flatNetwork: any[] = [];

  //     if (currentReseller) {
  //       const cycleRoot = getCycleRoot(currentReseller.id);
  //       if (cycleRoot) {
  //         // Add uplines outside the cycle (without relative_level) for Admin popup
  //         let currentRef = cycleRoot.referred_by;
  //         while (currentRef) {
  //           const parent = allRetailers.find((r: any) => r.retailer_ref_id === currentRef);
  //           if (parent) {
  //             flatNetwork.push({ ...parent, absolute_level: getAbsLevel(parent.id) });
  //             currentRef = parent.referred_by;
  //           } else { break; }
  //         }

  //         const cycleNetwork = [{
  //           ...cycleRoot,
  //           absolute_level: getAbsLevel(cycleRoot.id),
  //           relative_level: 0,
  //           children: buildCycleTree(cycleRoot.retailer_ref_id, 0)
  //         }];

  //         let parentNameForRoot = 'Admin';
  //         if (cycleRoot.referred_by) {
  //            const p = allRetailers.find((r: any) => r.retailer_ref_id === cycleRoot.referred_by);
  //            if (p) parentNameForRoot = p.shop_name;
  //         }

  //         const flattenCycle = (nodes: any[], parentName: string) => {
  //           nodes.forEach(n => {
  //             flatNetwork.push({
  //               ...n,
  //               parent_name: parentName,
  //               is_current_user: n.retailer_ref_id === refId
  //             });
  //             flattenCycle(n.children || [], n.shop_name);
  //           });
  //         };
  //         flattenCycle(cycleNetwork, parentNameForRoot);
  //       }
  //     }

  //     const downlineNetwork: any[] = [];
  //     const flattenDownline = (nodes: any[]) => {
  //       nodes.forEach(n => {
  //         downlineNetwork.push(n);
  //         flattenDownline(n.children || []);
  //       });
  //     };
  //     flattenDownline(network);

  //     res.json({
  //       success: true,
  //       network: network,
  //       flatNetwork: flatNetwork,
  //       counts: {
  //         level1: downlineNetwork.filter(n => n.absolute_level === 1 && n.role === 'Reseller').length,
  //         level2: downlineNetwork.filter(n => n.absolute_level === 2 && n.role === 'Reseller').length,
  //         level3: downlineNetwork.filter(n => n.absolute_level === 3 && n.role === 'Reseller').length,
  //         level4: downlineNetwork.filter(n => n.absolute_level === 4 && n.role === 'Reseller').length
  //       }
  //     });

  //   } catch (err) {
  //     console.error(err);
  //     res.status(500).json({ success: false, error: "Failed to fetch network" });
  //   }
  // });
  // --- Reseller Dashboard APIs ---
  app.get("/api/reseller/network/:refId", checkResellerFeature, async (req, res) => {
    try {
      const { refId } = req.params;

      const [allRetailers]: any = await pool.query('SELECT id, shop_name, owner_name, role, status, payment_status, referred_by, retailer_ref_id FROM retailers');

      const getAbsLevel = (id: number) => {
        let r = allRetailers.find((x: any) => x.id === id);
        let depth = 1;
        while (r && r.referred_by) {
          depth++;
          r = allRetailers.find((x: any) => x.retailer_ref_id === r.referred_by);
        }
        if (depth === 1) return 1;
        return ((depth - 2) % 3) + 2;
      };

      const buildTree = (parentId: string, currentRelativeLevel: number = 1): any[] => {
        if (!parentId) return [];
        const children = allRetailers.filter((r: any) => r.referred_by === parentId);
        return children.map((child: any) => ({
          ...child,
          absolute_level: getAbsLevel(child.id),
          relative_level: currentRelativeLevel,
          children: buildTree(child.retailer_ref_id, currentRelativeLevel + 1)
        }));
      };

      const network = buildTree(refId, 1);
      const currentReseller = allRetailers.find((r: any) => r.retailer_ref_id === refId);
      const flatNetwork: any[] = [];

      if (currentReseller) {
        // Add uplines outside the downline (without relative_level) for Admin popup
        let currentRef = currentReseller.referred_by;
        while (currentRef) {
          const parent = allRetailers.find((r: any) => r.retailer_ref_id === currentRef);
          if (parent) {
            flatNetwork.push({ ...parent, absolute_level: getAbsLevel(parent.id) });
            currentRef = parent.referred_by;
          } else { break; }
        }

        // FIX: Create a downline tree starting EXACTLY from the current user, instead of the Cycle Root
        const userNetwork = [{
          ...currentReseller,
          absolute_level: getAbsLevel(currentReseller.id),
          relative_level: 0,
          children: buildTree(currentReseller.retailer_ref_id, 1)
        }];

        let parentNameForUser = 'Admin';
        if (currentReseller.referred_by) {
          const p = allRetailers.find((r: any) => r.retailer_ref_id === currentReseller.referred_by);
          if (p) parentNameForUser = p.shop_name;
        }

        const flattenUserNetwork = (nodes: any[], parentName: string) => {
          nodes.forEach(n => {
            flatNetwork.push({
              ...n,
              parent_name: parentName,
              is_current_user: n.retailer_ref_id === refId
            });
            flattenUserNetwork(n.children || [], n.shop_name);
          });
        };

        flattenUserNetwork(userNetwork, parentNameForUser);
      }

      const downlineNetwork: any[] = [];
      const flattenDownline = (nodes: any[]) => {
        nodes.forEach(n => {
          downlineNetwork.push(n);
          flattenDownline(n.children || []);
        });
      };
      flattenDownline(network);

      res.json({
        success: true,
        network: network,
        flatNetwork: flatNetwork,
        counts: {
          level1: downlineNetwork.filter(n => n.absolute_level === 1 && n.role === 'Reseller').length,
          level2: downlineNetwork.filter(n => n.absolute_level === 2 && n.role === 'Reseller').length,
          level3: downlineNetwork.filter(n => n.absolute_level === 3 && n.role === 'Reseller').length,
          level4: downlineNetwork.filter(n => n.absolute_level === 4 && n.role === 'Reseller').length
        }
      });

    } catch (err) {
      console.error(err);
      res.status(500).json({ success: false, error: "Failed to fetch network" });
    }
  });



  app.get("/api/reseller/:id/earnings", checkResellerFeature, async (req, res) => {
    try {
      const { id } = req.params;
      const [earnings]: any = await pool.query(`
      SELECT 
        c.*, 
        r.shop_name as retailer_name,
        ref.shop_name as direct_ref_reseller_name
      FROM commissions c 
      JOIN invoices i ON c.invoice_no = i.invoice_no
      JOIN retailers r ON i.retailer_id = r.id
      LEFT JOIN retailers ref ON r.referred_by = ref.retailer_ref_id
      WHERE c.earned_by_id = ? AND r.payment_status = 'Paid'
      ORDER BY c.created_at DESC
    `, [id]);

      const [withdrawals]: any = await pool.query(`
      SELECT * FROM withdrawals WHERE retailer_id = ? ORDER BY created_at DESC
    `, [id]);

      res.json({ success: true, earnings, withdrawals });
    } catch (err) {
      console.error(err);
      res.status(500).json({ success: false, error: "Failed to fetch earnings" });
    }
  });

  app.post("/api/reseller/:id/withdrawal-request", checkResellerFeature, async (req, res) => {
    try {
      const { id } = req.params;
      const { amount } = req.body;

      if (!amount || isNaN(amount) || amount <= 0) {
        return res.status(400).json({ success: false, error: "Invalid amount" });
      }

      await pool.query("INSERT INTO withdrawals (retailer_id, amount, status) VALUES (?, ?, 'Requested')", [id, amount]);
      await pool.query("UPDATE retailers SET payment_status = 'Requested' WHERE id = ?", [id]);

      res.json({ success: true, message: "Withdrawal request submitted successfully" });
    } catch (err) {
      console.error(err);
      res.status(500).json({ success: false, error: "Failed to submit withdrawal request" });
    }
  });
  // -------------------------------

  app.put("/api/reseller/subreseller/status", checkResellerFeature, async (req, res) => {
    try {
      const { subreseller_id, status } = req.body;
      await pool.query(
        `UPDATE retailers SET status = ? WHERE id = ?`,
        [status, subreseller_id]
      );
      res.json({ success: true });
    } catch (err) {
      console.error(err);
      res.status(500).json({ success: false, error: "Failed to update status" });
    }
  });

  // =========================================================================
  // UNIFIED RAZORPAY RETAILER REGISTRATION PAYMENT PIPELINE
  // =========================================================================

  // Public: Fetch active BSMs for normal / public shop registration
  app.get("/api/bsms/active", async (_req, res) => {
    try {
      const [rows]: any = await pool.query(
        `SELECT id, name, role, phone, address, pin_code, status 
           FROM hierarchy_users 
           WHERE role = 'BSM' AND status = 'Active' 
           ORDER BY name ASC`
      );
      res.json({ success: true, bsms: rows });
    } catch (err: any) {
      console.error("Failed to fetch active Silver managers:", err);
      res.status(500).json({ success: false, message: "Failed to fetch active Silver managers" });
    }
  });

  // Step 1: Create Razorpay Order for Registration (Unified: Normal, BSM Link, BSM Portal & Admin)
  app.post("/api/retailer/create-payment-order", checkOperationsNotPaused, async (req, res) => {
    try {
      let isAdmin = false;
      let adminUserId: number | undefined = undefined;
      let isBsm = false;
      let bsmUserId: number | undefined = undefined;

      const authHeader = req.headers['authorization'];
      const authToken = authHeader && authHeader.split(' ')[1];
      if (authToken) {
        try {
          const decoded: any = jwt.verify(authToken, JWT_SECRET);
          if (decoded && (decoded.role === 'admin' || decoded.role === 'ADMIN')) {
            isAdmin = true;
            adminUserId = decoded.id;
          } else if (decoded && decoded.role === 'BSM') {
            isBsm = true;
            bsmUserId = decoded.id;
          }
        } catch { }
      }

      // Mandatory Agreement Acceptance Check (Public submissions)
      if (!isAdmin && !isBsm && !req.body.terms_accepted && !req.body.termsAccepted) {
        return res.status(400).json({
          success: false,
          error: "You must review and accept the official Retailer Registration Agreement before proceeding.",
          message: "You must review and accept the official Retailer Registration Agreement before proceeding."
        });
      }

      // Resolve applicable ZSM from registration context
      const targetZsmId = await resolveAuthoritativeZsmId(pool, {
        bsm_id: req.body.bsm_id || bsmUserId,
        location_id: req.body.location_id,
        ref: req.body.registrationRef
      });
      const razorpayCreds = await getZsmRazorpayCredentials(pool, targetZsmId);
      if (!razorpayCreds.configured) {
        return res.status(503).json({
          success: false,
          error: "Razorpay payment gateway is not configured or unavailable. Please contact administrator or choose manual payment.",
          message: "Razorpay payment gateway is not configured or unavailable. Please contact administrator or choose manual payment."
        });
      }

      const result = await createRegistrationPaymentOrder(pool, req.body, {
        razorpayKeyId: razorpayCreds.razorpayKeyId,
        razorpayKeySecret: razorpayCreds.razorpayKeySecret,
        isAdmin,
        adminUserId,
        isBsm,
        bsmUserId
      });

      if (!result.success) {
        const errMsg = result.error || (result as any).message || "Payment order creation failed";
        return res.status(result.statusCode || 400).json({
          ...result,
          error: errMsg,
          message: errMsg
        });
      }

      res.json(result);
    } catch (err: any) {
      console.error("Error in create-payment-order:", err);
      res.status(500).json({ success: false, error: err.message || "Failed to create payment order" });
    }
  });

  // Step 2: Verify Razorpay Payment & Finalize Registration (Unified)
  app.post("/api/retailer/verify-payment", checkOperationsNotPaused, async (req, res) => {
    try {
      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;

      if (!razorpay_order_id || !razorpay_payment_id) {
        return res.status(400).json({
          success: false,
          error: "Missing Razorpay order ID or payment ID.",
          message: "Missing Razorpay order ID or payment ID."
        });
      }

      // Resolve the ZSM associated with this registration payment
      const [orderRows]: any = await pool.query(
        'SELECT bsm_id FROM registration_payments WHERE razorpay_order_id = ? LIMIT 1',
        [razorpay_order_id]
      );
      let orderZsmId: number | null = null;
      if (orderRows && orderRows.length > 0 && orderRows[0].bsm_id) {
        orderZsmId = await resolveAuthoritativeZsmId(pool, { bsm_id: orderRows[0].bsm_id });
      }
      const razorpayCreds = await getZsmRazorpayCredentials(pool, orderZsmId);

      // Validate cryptographic signature using ZSM key secret
      const isSignatureValid = verifyRazorpaySignature(
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        razorpayCreds.razorpayKeySecret
      );

      if (!isSignatureValid) {
        return res.status(400).json({
          success: false,
          error: "Invalid Razorpay payment signature. Verification failed.",
          message: "Invalid Razorpay payment signature. Verification failed."
        });
      }

      // Call common finalization service
      const finalResult = await finalizeSuccessfulRegistrationPayment(pool, {
        orderId: razorpay_order_id,
        paymentId: razorpay_payment_id,
        signature: razorpay_signature,
        source: 'CLIENT_VERIFY'
      }, {
        razorpayKeyId: razorpayCreds.razorpayKeyId,
        razorpayKeySecret: razorpayCreds.razorpayKeySecret
      });

      if (!finalResult.success) {
        const errMsg = finalResult.error || (finalResult as any).message || "Payment finalization failed";
        return res.status(finalResult.statusCode || 400).json({
          ...finalResult,
          error: errMsg,
          message: errMsg
        });
      }

      res.json(finalResult);
    } catch (err: any) {
      console.error("Error in verify-payment:", err);
      res.status(500).json({ success: false, error: err.message || "Payment verification failed" });
    }
  });

  // Webhook: Asynchronous Razorpay Webhook Reconciliation (Unified)
  app.post("/api/webhooks/razorpay", async (req, res) => {
    try {
      const signature = req.headers['x-razorpay-signature'] as string;
      const rawBody = (req as any).rawBody || JSON.stringify(req.body);

      if (RAZORPAY_WEBHOOK_SECRET && !RAZORPAY_WEBHOOK_SECRET.includes('YOUR_WEBHOOK_SECRET')) {
        if (!signature) {
          return res.status(400).json({ error: "Missing x-razorpay-signature header" });
        }
        const isWebhookValid = verifyWebhookSignature(rawBody, signature, RAZORPAY_WEBHOOK_SECRET);
        if (!isWebhookValid) {
          return res.status(400).json({ error: "Invalid webhook signature" });
        }
      }

      const event = req.body.event;
      const payload = req.body.payload;

      if (event === 'order.paid' || event === 'payment.captured') {
        const orderEntity = payload?.order?.entity;
        const paymentEntity = payload?.payment?.entity;
        const orderId = orderEntity?.id || paymentEntity?.order_id;
        const paymentId = paymentEntity?.id || `pay_wbk_${Date.now()}`;

        if (!orderId) {
          return res.status(400).json({ error: "Missing order_id in webhook payload" });
        }

        // 1. Check if this order is in registration_payments
        const [regRows]: any = await pool.query(
          'SELECT id, bsm_id FROM registration_payments WHERE razorpay_order_id = ? LIMIT 1',
          [orderId]
        );

        if (regRows.length > 0) {
          let orderZsmId: number | null = null;
          if (regRows[0].bsm_id) {
            orderZsmId = await resolveAuthoritativeZsmId(pool, { bsm_id: regRows[0].bsm_id });
          }
          const razorpayCreds = await getZsmRazorpayCredentials(pool, orderZsmId);

          const finalResult = await finalizeSuccessfulRegistrationPayment(pool, {
            orderId,
            paymentId,
            source: 'WEBHOOK',
            paymentEntity
          }, {
            razorpayKeyId: razorpayCreds.razorpayKeyId,
            razorpayKeySecret: razorpayCreds.razorpayKeySecret
          });

          return res.json(finalResult);
        }

        // 2. Check if this order is in coupon_purchases
        const [cpnRows]: any = await pool.query(
          'SELECT id, retailer_id FROM coupon_purchases WHERE razorpay_order_id = ? LIMIT 1',
          [orderId]
        );

        if (cpnRows.length > 0) {
          let cpnZsmId: number | null = null;
          if (cpnRows[0].retailer_id) {
            cpnZsmId = await resolveAuthoritativeZsmId(pool, { retailer_id: cpnRows[0].retailer_id });
          }
          const razorpayCreds = await getZsmRazorpayCredentials(pool, cpnZsmId);

          const finalResult = await finalizeSuccessfulCouponPayment(pool, {
            orderId,
            paymentId,
            source: 'WEBHOOK',
            paymentEntity
          }, {
            razorpayKeyId: razorpayCreds.razorpayKeyId,
            razorpayKeySecret: razorpayCreds.razorpayKeySecret
          });

          return res.json(finalResult);
        }

        return res.json({ success: true, message: "Order not found in payment records, ignored" });

      } else if (event === 'payment.failed') {
        const paymentEntity = payload?.payment?.entity;
        const orderId = paymentEntity?.order_id;
        if (orderId) {
          await pool.query(
            "UPDATE registration_payments SET status = 'FAILED' WHERE razorpay_order_id = ? AND status = 'CREATED'",
            [orderId]
          );
          await pool.query(
            "UPDATE coupon_purchases SET payment_status = 'FAILED' WHERE razorpay_order_id = ? AND payment_status = 'PENDING'",
            [orderId]
          );
        }
        return res.json({ success: true, message: "Payment failure recorded" });
      }

      res.json({ success: true, message: "Webhook event ignored" });
    } catch (err: any) {
      console.error("Error processing Razorpay webhook:", err);
      res.status(500).json({ error: "Webhook processing error" });
    }
  });

  // Direct Retailer Registration route (DEPRECATED & BLOCKED FOR PAYMENT ENFORCEMENT)
  // All registrations across Public, BSM, and Admin MUST proceed via Razorpay order creation & verification
  app.post("/api/retailer/register", async (req, res) => {
    if (isOperationsPaused()) {
      return res.status(403).json({
        status: "error",
        success: false,
        error: OPERATIONS_PAUSED_ERROR_MESSAGE,
        message: OPERATIONS_PAUSED_ERROR_MESSAGE,
        code: "OPERATIONS_PAUSED"
      });
    }
    return res.status(400).json({
      status: "error",
      success: false,
      error: `Direct shop registration without online payment is disabled. All registrations (Public, ${levelLabel('BSM')}, and Admin) must complete payment through the Razorpay payment gateway.`,
      message: `Direct shop registration without online payment is disabled. All registrations (Public, ${levelLabel('BSM')}, and Admin) must complete payment through the Razorpay payment gateway.`
    });
  });

  // app.post("/api/retailer/register", async (req, res) => {
  //   try {

  //     const {
  //       shop_name,
  //       address,
  //       owner_name,
  //       contact_no,
  //       pin,
  //       category,
  //       gst_number,
  //       email,
  //       city,
  //       state,
  //       district,
  //       taluka,
  //       country,
  //       event_fees
  //     } = req.body;

  //     const gst_amount =
  //       Number(event_fees) * 0.18;

  //     const total_payable =
  //       Number(event_fees) + gst_amount;

  //     const [result] = await pool.query(
  //       `
  //       INSERT INTO retailers
  //       (
  //         shop_name,
  //         address,
  //         owner_name,
  //         contact_no,
  //         pin,
  //         status,
  //         category,
  //         gst_number,
  //         email,
  //         city,
  //         state,
  //         district,
  //         taluka,
  //         country,
  //         event_fees,
  //         gst_amount,
  //         total_payable
  //       )
  //       VALUES
  //       (
  //         ?, ?, ?, ?, ?,
  //         'Pending',
  //         ?, ?, ?, ?, ?, ?, ?, ?,
  //         ?, ?, ?
  //       )
  //       `,
  //       [
  //         shop_name,
  //         address,
  //         owner_name,
  //         contact_no,
  //         pin,
  //         category,
  //         gst_number,
  //         email,
  //         city,
  //         state,
  //         district,
  //         taluka,
  //         country,
  //         event_fees,
  //         gst_amount,
  //         total_payable
  //       ]
  //     );

  //     res.json({
  //       status: "success",
  //       id: (result as any).insertId
  //     });

  //   } catch (err: any) {

  //     console.error(err);

  //     res.status(500).json({
  //       status: "error",
  //       message: err.message
  //     });

  //   }
  // });

  // Dedicated Manual Retailer Registration Endpoint (Public, BSM link, BSM portal, Admin)
  app.post("/api/retailer/manual-register", checkOperationsNotPaused, async (req: any, res: any) => {
    try {
      const options: any = {};
      const authHeader = req.headers['authorization'];
      const token = authHeader && authHeader.split(' ')[1];

      if (token) {
        try {
          const decoded: any = jwt.verify(token, JWT_SECRET);
          if (decoded && decoded.id) {
            if (decoded.role === 'admin') {
              options.isAdmin = true;
              options.adminUserId = Number(decoded.id);
            } else if (decoded.role === 'BSM') {
              options.isBsm = true;
              options.bsmUserId = Number(decoded.id);
            }
          }
        } catch (e) {
          // Fall back to unauthenticated public submission
        }
      }

      // Mandatory Agreement Acceptance Check (Public submissions)
      if (!options.isAdmin && !options.isBsm && !req.body.terms_accepted && !req.body.termsAccepted) {
        return res.status(400).json({
          success: false,
          error: "You must review and accept the official Retailer Registration Agreement before proceeding.",
          message: "You must review and accept the official Retailer Registration Agreement before proceeding."
        });
      }

      const result = await createManualRetailerRegistration(pool, req.body, options);
      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      return res.status(201).json(result);
    } catch (err: any) {
      console.error("Manual registration endpoint error:", err);
      return res.status(500).json({ success: false, error: "Internal server error during manual registration." });
    }
  });

  // Dedicated Endpoint: Official Approved Retailer Agreement PDF Download
  app.get(["/api/retailer/agreement-document", "/api/retailer-agreement.pdf"], (req, res) => {
    const agreementPath = path.join(__dirname, "public", "Dhanlakshmi_Mahaevents_Retailer_Agreement.pdf");
    if (fs.existsSync(agreementPath)) {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="Dhanlakshmi_Mahaevents_Retailer_Agreement.pdf"');
      return res.sendFile(agreementPath);
    }
    const distAgreementPath = path.join(process.cwd(), "dist", "Dhanlakshmi_Mahaevents_Retailer_Agreement.pdf");
    if (fs.existsSync(distAgreementPath)) {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="Dhanlakshmi_Mahaevents_Retailer_Agreement.pdf"');
      return res.sendFile(distAgreementPath);
    }
    return res.status(404).json({ success: false, error: "Retailer agreement document not found." });
  });

  // Dedicated Resubmission Endpoint for Rejected Manual Retailer Payments
  app.post("/api/retailer/resubmit-payment", checkOperationsNotPaused, async (req: any, res: any) => {
    try {
      const retailerId = parseInt(req.body.retailer_id || req.body.retailerId, 10);
      const transactionId = req.body.transaction_id || req.body.transactionId;
      const paymentProof = req.body.payment_proof || req.body.paymentProof;

      const result = await resubmitManualRetailerPayment(pool, {
        retailerId,
        transactionId,
        paymentProof
      });

      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Payment resubmission endpoint error:", err);
      return res.status(500).json({ success: false, error: "Internal server error during resubmission." });
    }
  });

  app.post("/api/retailer/login", async (req, res) => {
    try {

      const { mobile, pin } = req.body;

      const [rows]: any = await pool.query(
        `SELECT r.*, loc.location_name,
                COALESCE(NULLIF(bsm.full_name, ''), bsm.name) AS silver_name,
                COALESCE(NULLIF(bsm.full_name, ''), bsm.name) AS bsm_name
         FROM retailers r
         LEFT JOIN locations loc ON r.location_id = loc.id
         LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
         WHERE r.contact_no = ?
         AND r.pin = ?`,
        [mobile, pin]
      );

      if (rows.length === 0) {
        return res.status(401).json({
          success: false,
          message: "Invalid Mobile Number or PIN"
        });
      }

      const retailer = rows[0];

      if (!RESELLER_FEATURE_ENABLED && retailer.role === 'Reseller') {
        return res.status(403).json({
          success: false,
          message: "Reseller functionality is currently disabled."
        });
      }

      if (retailer.status !== "Active") {
        if (retailer.status === 'Revoked' || retailer.status === 'Inactive' || retailer.status === 'Deactivated') {
          return res.status(403).json({
            success: false,
            message: "Your retailer account has been deactivated. Please contact the administrator.",
            error: "Your retailer account has been deactivated. Please contact the administrator.",
            status: retailer.status
          });
        }

        let rejectionReason: string | null = null;
        if (retailer.payment_status === 'Rejected') {
          try {
            const [pmt]: any = await pool.query(
              "SELECT rejection_reason FROM manual_retailer_payments WHERE retailer_id = ? ORDER BY id DESC LIMIT 1",
              [retailer.id]
            );
            if (pmt && pmt.length > 0) {
              rejectionReason = pmt[0].rejection_reason;
            }
          } catch (pmtErr) {
            console.error("Error fetching rejection reason on login:", pmtErr);
          }
        }

        let message = "Your account is pending admin approval";
        if (retailer.payment_status === 'Rejected') {
          message = rejectionReason ? `Payment Rejected: ${rejectionReason}` : "Your registration payment was rejected.";
        } else if (retailer.payment_status === 'Pending' && retailer.payment_method === 'MANUAL') {
          message = "Payment Verification Pending. Your account is pending verification.";
        }

        return res.status(403).json({
          success: false,
          message,
          status: retailer.status,
          payment_status: retailer.payment_status,
          payment_method: retailer.payment_method,
          retailer_id: retailer.id,
          rejection_reason: rejectionReason
        });
      }

      const token = jwt.sign(
        { id: retailer.id, role: 'retailer', contact_no: retailer.contact_no, shop_name: retailer.shop_name },
        JWT_SECRET,
        { expiresIn: '30d' }
      );

      res.json({
        success: true,
        token,
        retailer: {
          ...retailer,
          token
        }
      });

    } catch (error) {
      console.error(error);
      res.status(500).json({
        success: false,
        message: "Login failed"
      });
    }
  });

  app.post(["/api/retailer/customer-sale", "/api/retailer/assign-coupon"], checkOperationsNotPaused, async (req, res) => {
    let cleanCustomerMobile: string | null = null;
    let trimmedLoanNumber: string | null = null;
    const connection = await pool.getConnection();

    try {
      await connection.beginTransaction();

      const {
        retailer_id,
        name,
        mobile,
        amount,
        coupon_id,
        loan_number
      } = req.body;

      // =====================================
      // CHECK PAYMENT STATUS
      // =====================================

      const [retailerRows]: any =
        await connection.query(
          `
SELECT
  status,
  payment_status,
  shop_name,
  owner_name,
  bsm_id
FROM retailers
WHERE id = ?
`,
          [retailer_id]
        );

      if (retailerRows.length === 0) {

        await connection.rollback();
        connection.release();

        return res.status(404).json({
          error: "Retailer not found"
        });
      }

      if (retailerRows[0].status !== "Active") {

        await connection.rollback();
        connection.release();

        return res.status(403).json({
          error: "Your retailer account has been deactivated. Please contact the administrator."
        });
      }
      if (retailerRows[0].payment_status !== "Paid") {

        await connection.rollback();
        connection.release();

        return res.status(403).json({
          error:
            "Payment pending. Coupon assignment disabled."
        });
      }

      // =====================================
      // VALIDATE CUSTOMER DETAILS (MANDATORY PHONE & NAME)
      // =====================================

      if (!mobile || typeof mobile !== 'string' || !isValidIndianMobile(sanitizeMobileInput(mobile))) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: "Valid 10-digit mobile number starting with 6, 7, 8, or 9 is required."
        });
      }

      if (!name || typeof name !== 'string' || !name.trim()) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: "Customer name is required."
        });
      }

      cleanCustomerMobile = sanitizeMobileInput(mobile);

      // =====================================
      // VALIDATE LOAN NUMBER
      // =====================================

      if (!loan_number || typeof loan_number !== 'string' || loan_number.trim().length === 0) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: "Loan Number is required."
        });
      }

      trimmedLoanNumber = loan_number.trim();
      if (trimmedLoanNumber.length > 100) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: "Loan Number exceeds maximum allowed length of 100 characters."
        });
      }

      // =====================================
      // VALIDATE COUPON OWNERSHIP & AVAILABILITY
      // =====================================

      const [couponCheckRows]: any = await connection.query(
        `SELECT id, status, retailer_id, location_id, bsm_id, zsm_id, rsm_id, asm_id FROM coupons WHERE id = ? FOR UPDATE`,
        [coupon_id]
      );

      if (
        couponCheckRows.length === 0 ||
        Number(couponCheckRows[0].retailer_id) !== Number(retailer_id) ||
        (couponCheckRows[0].status !== 'Generated' && couponCheckRows[0].status !== 'Available')
      ) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: "Coupon not available or does not belong to this retailer."
        });
      }


      // =====================================
      // VALIDATE CUSTOMER DETAILS & GLOBAL UNIQUENESS
      // =====================================

      await acquireCustomerLocks(connection, { cleanMobile: cleanCustomerMobile, cleanLoan: trimmedLoanNumber });

      const uniqueness = await checkCustomerUniqueness(connection, {
        mobile: cleanCustomerMobile,
        loan_number: trimmedLoanNumber,
        allowExistingMobile: true
      });

      if (!uniqueness.valid) {
        await releaseCustomerLocks(connection, { cleanMobile: cleanCustomerMobile, cleanLoan: trimmedLoanNumber });
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: uniqueness.errorMessage || "Validation failed",
          phoneError: uniqueness.phoneError,
          loanError: uniqueness.loanError
        });
      }

      let customer_id = uniqueness.existingCustomerId;

      if (!customer_id) {
        // Double check within transaction in case of concurrent creation
        const [existingCustomerRows]: any = await connection.query(
          `SELECT id, name, loan_number FROM customers WHERE mobile = ? LIMIT 1 FOR UPDATE`,
          [cleanCustomerMobile]
        );
        if (existingCustomerRows.length > 0) {
          customer_id = existingCustomerRows[0].id;
          if (name && typeof name === 'string' && name.trim()) {
            await connection.query(
              `UPDATE customers SET name = ?, loan_number = COALESCE(loan_number, ?) WHERE id = ?`,
              [name.trim(), trimmedLoanNumber, customer_id]
            );
          }
        } else {
          const [customerResult]: any = await connection.query(
            `
            INSERT INTO customers
            (
              name,
              mobile,
              loan_number
            )
            VALUES
            (
              ?,
              ?,
              ?
            )
            `,
            [name.trim(), cleanCustomerMobile, trimmedLoanNumber]
          );
          customer_id = customerResult.insertId;
        }
      } else {
        // Customer already exists -> reuse existing customer record and update name/loan_number if appropriate
        if (name && typeof name === 'string' && name.trim()) {
          await connection.query(
            `UPDATE customers SET name = ?, loan_number = COALESCE(loan_number, ?) WHERE id = ?`,
            [name.trim(), trimmedLoanNumber, customer_id]
          );
        }
      }

      const billAmount = Number(amount);
      const gst = 0;
      const grandTotal = billAmount;

      // =====================================
      // AUTHORITATIVE HIERARCHY SNAPSHOT INHERITANCE
      // =====================================
      const couponRecord = couponCheckRows[0];
      const snapshotRetailerId = couponRecord.retailer_id !== null ? Number(couponRecord.retailer_id) : Number(retailer_id);
      let snapshotLocationId = couponRecord.location_id !== null ? Number(couponRecord.location_id) : (retailerRows[0].location_id ? Number(retailerRows[0].location_id) : null);
      let snapshotBsmId = couponRecord.bsm_id !== null ? Number(couponRecord.bsm_id) : null;
      let snapshotZsmId = couponRecord.zsm_id !== null ? Number(couponRecord.zsm_id) : null;
      let snapshotRsmId = couponRecord.rsm_id !== null ? Number(couponRecord.rsm_id) : null;
      let snapshotAsmId = couponRecord.asm_id !== null ? Number(couponRecord.asm_id) : null;

      // Fallback: if coupon snapshot was incomplete (legacy record), resolve from authoritative retailer
      if (snapshotZsmId === null || snapshotBsmId === null) {
        const fallbackLineage = await resolveHierarchyLineage(connection, retailerRows[0].bsm_id);
        snapshotBsmId = snapshotBsmId ?? fallbackLineage.bsm_id;
        snapshotZsmId = snapshotZsmId ?? fallbackLineage.zsm_id;
        snapshotRsmId = snapshotRsmId ?? fallbackLineage.rsm_id;
        snapshotAsmId = snapshotAsmId ?? fallbackLineage.asm_id;
        snapshotLocationId = snapshotLocationId ?? (retailerRows[0].location_id ? Number(retailerRows[0].location_id) : null);
      }

      // =====================================
      // ASSIGN COUPON (PRESERVE AUTHORITATIVE SNAPSHOT)
      // =====================================

      await connection.query(
        `
      UPDATE coupons
      SET
        status = 'Assigned',
        retailer_id = ?,
        location_id = ?,
        bsm_id = ?,
        zsm_id = ?,
        rsm_id = ?,
        asm_id = ?
      WHERE id = ?
      `,
        [
          snapshotRetailerId,
          snapshotLocationId,
          snapshotBsmId,
          snapshotZsmId,
          snapshotRsmId,
          snapshotAsmId,
          coupon_id
        ]
      );

      // =====================================
      // CUSTOMER COUPON ENTRY (INHERIT AUTHORITATIVE SNAPSHOT)
      // =====================================

      await connection.query(
        `
      INSERT INTO customer_coupons
      (
        customer_id,
        coupon_id,
        retailer_id,
        location_id,
        zsm_id,
        rsm_id,
        asm_id,
        bsm_id,
        amount,
        loan_number
      )
      VALUES
      (
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?,
        ?
      )
      `,
        [
          customer_id,
          coupon_id,
          snapshotRetailerId,
          snapshotLocationId,
          snapshotZsmId,
          snapshotRsmId,
          snapshotAsmId,
          snapshotBsmId,
          amount || 0,
          trimmedLoanNumber
        ]
      );

      // =====================================
      // LOW COUPON NOTIFICATION
      // =====================================

      const [couponCount]: any = await connection.query(
        `
SELECT COUNT(*) AS remaining
FROM coupons
WHERE status = 'Generated'
`
      );

      const remainingCoupons =
        couponCount[0].remaining;

      if (remainingCoupons <= 100) {

        const [existingNotification]: any =
          await connection.query(
            `
          SELECT id
          FROM notifications
          WHERE type = 'LOW_COUPON'
          AND created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY
          LIMIT 1
          `
          );

        if (existingNotification.length === 0) {

          await connection.query(
            `
          INSERT INTO notifications
          (
            user_id,
            type,
            message
          )
          VALUES
          (
            ?,
            ?,
            ?
          )
          `,
            [
              1,
              "LOW_COUPON",
              `⚠ Only ${remainingCoupons} coupons remaining. Please generate new coupons.`
            ]
          );
        }
      }

      // =====================================
      // COMMIT
      // =====================================

      const [couponRows]: any = await connection.query(`
        SELECT c.serial_no, c.invoice_id, c.location_id, c.bsm_id, l.location_name
        FROM coupons c
        LEFT JOIN locations l ON c.location_id = l.id
        WHERE c.id = ?
      `, [coupon_id]);
      const couponCode = couponRows[0]?.serial_no || "";
      const currentInvoiceId = couponRows[0]?.invoice_id ?? null;
      const couponLocationId = couponRows[0]?.location_id ?? null;
      const couponLocationName = couponRows[0]?.location_name ?? null;
      const couponBsmId = couponRows[0]?.bsm_id ?? null;

      await connection.commit();
      await releaseCustomerLocks(connection, { cleanMobile: cleanCustomerMobile, cleanLoan: trimmedLoanNumber });
      connection.release();

      // Trigger MSGClub DLT SMS silently (non-blocking)
      const shopName = retailerRows[0].shop_name;
      const rawAppUrl = (process.env.APP_URL || "https://bjdhanlakshmimahaevents.in").trim().replace(/\/+$/, "");
      const baseAppUrl = /^https?:\/\//i.test(rawAppUrl) ? rawAppUrl : `https://${rawAppUrl}`;
      const downloadUrl = `${baseAppUrl}/dl?${encodeURIComponent(couponCode)}`;
      sendCouponSms({
        mobile,
        customerName: name,
        couponCode,
        shopName,
        downloadUrl
      }).catch(console.error);

      // Single source of truth: fetch Draw Date from draw_settings for the response
      const activeDrawDate = await getActiveDrawDate();

      // Invalidate coupon inventory and distribution caches
      invalidateCouponCaches();

      res.json({
        success: true,
        coupon_id,
        customer_id,
        loan_number: trimmedLoanNumber,
        invoice_id: currentInvoiceId,
        location_id: couponLocationId,
        location_name: couponLocationName,
        bsm_id: couponBsmId,
        location: couponLocationId ? {
          id: couponLocationId,
          name: couponLocationName
        } : null,
        draw_date: activeDrawDate,
        shop_owner: retailerRows[0]?.owner_name || null,

        billAmount,
        gst,
        grandTotal,

        remainingCoupons
      });

    } catch (err: any) {
      if (connection) {
        try {
          await releaseCustomerLocks(connection, { cleanMobile: cleanCustomerMobile || undefined, cleanLoan: trimmedLoanNumber || undefined });
        } catch (_) { }
        await connection.rollback();
        connection.release();
      }
      console.error("Sale Error:", err);
      if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('Duplicate entry')) {
        const isLoan = String(err.message).toLowerCase().includes('loan');
        const isPhone = String(err.message).toLowerCase().includes('mobile') || String(err.message).toLowerCase().includes('phone');
        let msg = "Duplicate entry detected.";
        if (isLoan && isPhone) msg = "Loan number already exists. Customer phone number already exists.";
        else if (isLoan) msg = "Loan number already exists.";
        else if (isPhone) msg = "Customer phone number already exists.";
        return res.status(400).json({ error: msg });
      }
      res.status(500).json({ error: "Failed to process sale" });
    }
  });

  // =====================================
  // DIRECT CUSTOMER CREATION / UPDATE APIS
  // =====================================
  app.post("/api/customers", async (req, res) => {
    const connection = await pool.getConnection();
    let cleanMobile: string | null = null;
    let cleanLoan: string | null = null;

    try {
      await connection.beginTransaction();
      const { name, mobile, loan_number } = req.body;

      if (!name || typeof name !== 'string' || !name.trim()) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({ error: 'Customer name is required.' });
      }

      cleanMobile = normalizeCustomerMobile(mobile);
      cleanLoan = normalizeLoanNumber(loan_number);

      if (!cleanMobile || !isValidIndianMobile(cleanMobile)) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: 'Valid 10-digit mobile number starting with 6, 7, 8, or 9 is required.',
          phoneError: 'Customer phone number must be a valid 10-digit mobile number.'
        });
      }

      if (!cleanLoan) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: 'Loan Number is required.',
          loanError: 'Loan number is required.'
        });
      }

      await acquireCustomerLocks(connection, { cleanMobile, cleanLoan });

      const uniqueness = await checkCustomerUniqueness(connection, {
        mobile: cleanMobile,
        loan_number: cleanLoan
      });

      if (!uniqueness.valid) {
        await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: uniqueness.errorMessage || 'Validation failed',
          phoneError: uniqueness.phoneError,
          loanError: uniqueness.loanError
        });
      }

      const [insertResult]: any = await connection.query(
        `INSERT INTO customers (name, mobile, loan_number) VALUES (?, ?, ?)`,
        [name.trim(), cleanMobile, cleanLoan]
      );

      await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
      await connection.commit();
      connection.release();

      return res.status(201).json({
        success: true,
        customer_id: insertResult.insertId,
        name: name.trim(),
        mobile: cleanMobile,
        loan_number: cleanLoan
      });
    } catch (err: any) {
      if (connection) {
        try {
          await releaseCustomerLocks(connection, { cleanMobile: cleanMobile || undefined, cleanLoan: cleanLoan || undefined });
        } catch (_) { }
        await connection.rollback();
        connection.release();
      }
      console.error('Customer Creation Error:', err);
      if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('Duplicate entry')) {
        const isLoan = String(err.message).toLowerCase().includes('loan');
        const isPhone = String(err.message).toLowerCase().includes('mobile') || String(err.message).toLowerCase().includes('phone');
        let msg = 'Duplicate entry detected.';
        if (isLoan && isPhone) msg = 'Loan number already exists. Customer phone number already exists.';
        else if (isLoan) msg = 'Loan number already exists.';
        else if (isPhone) msg = 'Customer phone number already exists.';
        return res.status(400).json({ error: msg });
      }
      return res.status(500).json({ error: 'Failed to create customer' });
    }
  });

  app.put(["/api/customers/:id", "/api/admin/customers/:id"], requireAdminForAdminPath, async (req, res) => {
    const customerId = parseInt(req.params.id, 10);
    if (!customerId || isNaN(customerId)) {
      return res.status(400).json({ error: 'Valid customer ID is required.' });
    }

    const connection = await pool.getConnection();
    let cleanMobile: string | undefined = undefined;
    let cleanLoan: string | undefined = undefined;

    try {
      await connection.beginTransaction();

      const [existingCust]: any = await connection.query(
        `SELECT id, name, mobile, loan_number FROM customers WHERE id = ? FOR UPDATE`,
        [customerId]
      );

      if (existingCust.length === 0) {
        await connection.rollback();
        connection.release();
        return res.status(404).json({ error: 'Customer not found.' });
      }

      const { name, mobile, loan_number } = req.body;
      const targetName = (name !== undefined && typeof name === 'string') ? name.trim() : existingCust[0].name;
      cleanMobile = mobile !== undefined ? (normalizeCustomerMobile(mobile) || undefined) : (existingCust[0].mobile || undefined);
      cleanLoan = loan_number !== undefined ? (normalizeLoanNumber(loan_number) || undefined) : (existingCust[0].loan_number || undefined);

      if (!targetName) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({ error: 'Customer name cannot be empty.' });
      }

      if (cleanMobile && !isValidIndianMobile(cleanMobile)) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: 'Valid 10-digit mobile number starting with 6, 7, 8, or 9 is required.',
          phoneError: 'Customer phone number must be a valid 10-digit mobile number.'
        });
      }

      await acquireCustomerLocks(connection, { cleanMobile, cleanLoan });

      const uniqueness = await checkCustomerUniqueness(connection, {
        mobile: cleanMobile,
        loan_number: cleanLoan,
        excludeCustomerId: customerId
      });

      if (!uniqueness.valid) {
        await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: uniqueness.errorMessage || 'Validation failed',
          phoneError: uniqueness.phoneError,
          loanError: uniqueness.loanError
        });
      }

      await connection.query(
        `UPDATE customers SET name = ?, mobile = ?, loan_number = ? WHERE id = ?`,
        [targetName, cleanMobile || null, cleanLoan || null, customerId]
      );

      if (cleanLoan) {
        await connection.query(
          `UPDATE customer_coupons SET loan_number = ? WHERE customer_id = ?`,
          [cleanLoan, customerId]
        );
      }

      await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
      await connection.commit();
      connection.release();

      return res.json({
        success: true,
        customer_id: customerId,
        name: targetName,
        mobile: cleanMobile || null,
        loan_number: cleanLoan || null
      });
    } catch (err: any) {
      if (connection) {
        try {
          await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
        } catch (_) { }
        await connection.rollback();
        connection.release();
      }
      console.error('Customer Update Error:', err);
      if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('Duplicate entry')) {
        const isLoan = String(err.message).toLowerCase().includes('loan');
        const isPhone = String(err.message).toLowerCase().includes('mobile') || String(err.message).toLowerCase().includes('phone');
        let msg = 'Duplicate entry detected.';
        if (isLoan && isPhone) msg = 'Loan number already exists. Customer phone number already exists.';
        else if (isLoan) msg = 'Loan number already exists.';
        else if (isPhone) msg = 'Customer phone number already exists.';
        return res.status(400).json({ error: msg });
      }
      return res.status(500).json({ error: 'Failed to update customer' });
    }
  });

  app.get("/api/customers/:id", async (req, res) => {
    try {
      const customerId = parseInt(req.params.id, 10);
      if (!customerId || isNaN(customerId)) {
        return res.status(400).json({ error: 'Valid customer ID is required.' });
      }

      const [rows]: any = await pool.query(
        `SELECT id, name, mobile, loan_number, is_disqualified, created_at FROM customers WHERE id = ?`,
        [customerId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Customer not found.' });
      }

      // No login: masked like 98XXXXXX21 (a logged-in panel token gets the full number)
      let loggedIn = false;
      try {
        const tok = String(req.headers['authorization'] || '').split(' ')[1] || '';
        const u: any = tok ? jwt.verify(tok, JWT_SECRET) : null;
        loggedIn = Boolean(u && ['admin', 'retailer', 'zsm', 'rsm', 'asm', 'bsm'].includes(String(u.role || '').toLowerCase()));
      } catch { loggedIn = false; }
      res.json(loggedIn ? rows[0] : { ...rows[0], mobile: maskMobile(rows[0].mobile) });
    } catch (error) {
      console.error("Error fetching customer:", error);
      res.status(500).json({ error: "Failed to fetch customer" });
    }
  });

  // Endpoint to send WhatsApp message with coupon image link
  app.post("/api/retailer/send-coupon-whatsapp", async (req, res) => {
    try {
      const { retailer_id, mobile, coupon_id, name, shop_name, draw_date, imageBase64 } = req.body;

      // Fetch retailer extra details
      const [retailerRows]: any = await pool.query(
        `SELECT owner_name, address, gst_number, status FROM retailers WHERE id = ?`,
        [retailer_id]
      );

      if (!retailerRows || retailerRows.length === 0 || retailerRows[0].status !== 'Active') {
        return res.status(403).json({
          error: "Your retailer account has been deactivated. Please contact the administrator."
        });
      }

      // Duplicate prevention: avoid re-sending WhatsApp for the same coupon within 10 minutes
      if (coupon_id) {
        const [existingLogs]: any = await pool.query(
          `SELECT id FROM whatsapp_logs WHERE message LIKE ? AND status = 'SUCCESS' AND created_at > DATE_SUB(NOW(), INTERVAL 10 MINUTE) LIMIT 1`,
          [`%"${coupon_id}"%`]
        );
        if (existingLogs && existingLogs.length > 0) {
          console.log(`[WhatsApp] Duplicate send prevented for coupon ${coupon_id}`);
          return res.json({
            success: true,
            message: "WhatsApp message already sent for this coupon",
            duplicate: true
          });
        }
      }

      const owner_name = retailerRows?.[0]?.owner_name || "";
      const address = retailerRows?.[0]?.address || "";
      const gstin = retailerRows?.[0]?.gst_number || "N/A";
      const shopAndVillage = address ? `${shop_name}, ${address}` : shop_name;

      let imageUrl = req.body.imageUrl || "";
      if (imageBase64) {
        // Save base64 image to uploads (preserved for backward compatibility)
        const base64Data = imageBase64.replace(/^data:image\/png;base64,/, "");
        const fileName = `coupon_${coupon_id}_${Date.now()}.png`;
        const uploadDir = path.resolve('uploads');
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }
        const filePath = path.join(uploadDir, fileName);
        fs.writeFileSync(filePath, base64Data, 'base64');
        // Generate URL if on production host
        const host = req.get('host') || '';
        const protocol = req.protocol || 'https';
        if (host && !host.includes('localhost') && !host.includes('127.0.0.1')) {
          imageUrl = `${protocol}://${host}/uploads/${fileName}`;
        }
      }

      // Dispatch coupon notification via central AiSensy WhatsApp Service (Approved Template: bjhandr)
      const waResult = await sendAiSensyCouponWhatsApp(
        {
          mobile,
          customerName: name,
          shopName: shop_name,
          couponCode: coupon_id,
          drawDate: draw_date || undefined,
          imageUrl: imageUrl || undefined,
          pdfUrl: req.body.pdfUrl || undefined
        },
        pool
      );

      res.json({
        success: true,
        message: "WhatsApp message processing complete",
        result: waResult
      });
    } catch (error) {
      console.error("Error sending WhatsApp coupon link:", error);
      res.status(500).json({ error: "Failed to send WhatsApp message" });
    }
  });



  app.post(
    "/api/admin/coupon-allocation",
    authenticateToken,
    async (req, res) => {
      try {

        const {
          retailer_id,
          coupon_type,
          coupon_limit
        } = req.body;

        const [retailerRows]: any =
          await pool.query(
            `
      SELECT coupon_limit
      FROM retailers
      WHERE id = ?
      `,
            [retailer_id]
          );

        if (retailerRows.length === 0) {
          return res.status(404).json({
            success: false,
            message: "Retailer not found"
          });
        }

        const currentLimit =
          Number(retailerRows[0].coupon_limit || 0);

        const newLimit =
          coupon_type === "limited"
            ? currentLimit + Number(coupon_limit)
            : null;

        await pool.query(
          `
        UPDATE retailers
        SET
          coupon_type = ?,
          coupon_limit = ?,
          unlimited_coupons = ?
        WHERE id = ?
        `,
          [
            coupon_type,
            newLimit,
            coupon_type === "unlimited",
            retailer_id
          ]
        );

        res.json({
          success: true,
          message: "Coupon allocation saved",
          total_limit: newLimit
        });

      } catch (err) {

        console.error(err);

        res.status(500).json({
          success: false,
          message: "Failed to save allocation"
        });

      }
    }
  );


  // Login required: admin = any shop, hierarchy user = shops in their subtree, retailer = own shop only
  app.get("/api/retailers/:id/customers", authorizeShopCustomersAccess(pool, (req) => parseInt(req.params.id, 10)), async (req, res) => {
    try {
      const retailerId = parseInt(req.params.id, 10);
      if (isNaN(retailerId) || retailerId <= 0) {
        return res.status(400).json({ error: "Invalid retailer ID" });
      }
      const [rows]: any = await pool.query(
        `
        SELECT 
          c.id,
          c.name,
          c.mobile,
          cc.loan_number,
          cp.id as coupon_id,
          cp.serial_no,
          cp.location_id,
          l.location_name,
          cc.assigned_at,
          r.shop_name
        FROM customer_coupons cc
        JOIN customers c ON c.id = cc.customer_id
        JOIN coupons cp ON cp.id = cc.coupon_id
        JOIN retailers r ON r.id = cp.retailer_id
        LEFT JOIN locations l ON l.id = cp.location_id
        WHERE cp.retailer_id = ?
        ORDER BY cc.assigned_at DESC
        `,
        [retailerId]
      );
      res.json(rows);
    } catch (err) {
      console.error("Failed to fetch retailer customers:", err);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });

  // Defense-in-depth alias: GET /api/customers?retailer_id=<id>
  app.get("/api/customers", authorizeShopCustomersAccess(pool, (req) => parseInt(String(req.query.retailer_id ?? ''), 10)), async (req, res) => {
    try {
      const retailerId = parseInt(req.query.retailer_id as string, 10);
      if (isNaN(retailerId) || retailerId <= 0) {
        return res.status(400).json({ error: "retailer_id query parameter is required and must be a positive integer" });
      }
      const [rows]: any = await pool.query(
        `
        SELECT 
          c.id,
          c.name,
          c.mobile,
          cc.loan_number,
          cp.id as coupon_id,
          cp.serial_no,
          cp.location_id,
          l.location_name,
          cc.assigned_at,
          r.shop_name
        FROM customer_coupons cc
        JOIN customers c ON c.id = cc.customer_id
        JOIN coupons cp ON cp.id = cc.coupon_id
        JOIN retailers r ON r.id = cp.retailer_id
        LEFT JOIN locations l ON l.id = cp.location_id
        WHERE cp.retailer_id = ?
        ORDER BY cc.assigned_at DESC
        `,
        [retailerId]
      );
      res.json(rows);
    } catch (err) {
      console.error("Failed to fetch customers via alias:", err);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });

  // Direct Customer Registration / Creation API
  app.post("/api/customers", async (req, res) => {
    const connection = await pool.getConnection();
    let cleanMobile: string | undefined;
    let cleanLoan: string | undefined;

    try {
      await connection.beginTransaction();

      const { name, mobile, loan_number } = req.body;

      if (!name || typeof name !== 'string' || !name.trim()) {
        await connection.rollback();
        connection.release();
        return res.status(400).json({ error: "Customer name is required." });
      }

      cleanMobile = normalizeCustomerMobile(mobile);
      cleanLoan = normalizeLoanNumber(loan_number);

      await acquireCustomerLocks(connection, { cleanMobile, cleanLoan });

      const uniqueness = await checkCustomerUniqueness(connection, {
        mobile: cleanMobile,
        loan_number: cleanLoan
      });

      if (!uniqueness.valid) {
        await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: uniqueness.errorMessage || "Validation failed",
          phoneError: uniqueness.phoneError,
          loanError: uniqueness.loanError
        });
      }

      const [insertResult]: any = await connection.query(
        `INSERT INTO customers (name, mobile, loan_number) VALUES (?, ?, ?)`,
        [name.trim(), cleanMobile, cleanLoan]
      );

      await connection.commit();
      await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
      connection.release();

      return res.status(201).json({
        success: true,
        message: "Customer created successfully",
        customer: {
          id: insertResult.insertId,
          name: name.trim(),
          mobile: cleanMobile,
          loan_number: cleanLoan
        }
      });
    } catch (err: any) {
      if (connection) {
        try {
          if (cleanMobile || cleanLoan) {
            await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
          }
        } catch (_) { }
        await connection.rollback();
        connection.release();
      }
      console.error("Create Customer Error:", err);
      if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('Duplicate entry')) {
        const isLoan = String(err.message).toLowerCase().includes('loan');
        const isPhone = String(err.message).toLowerCase().includes('mobile') || String(err.message).toLowerCase().includes('phone');
        let msg = "Duplicate entry detected.";
        if (isLoan && isPhone) msg = "Loan number already exists. Customer phone number already exists.";
        else if (isLoan) msg = "Loan number already exists.";
        else if (isPhone) msg = "Customer phone number already exists.";
        return res.status(400).json({ error: msg });
      }
      return res.status(500).json({ error: "Failed to create customer" });
    }
  });

  // Direct Customer Edit / Update API
  app.put(["/api/customers/:id", "/api/admin/customers/:id"], requireAdminForAdminPath, async (req, res) => {
    const connection = await pool.getConnection();
    let cleanMobile: string | undefined;
    let cleanLoan: string | undefined;

    try {
      const customerId = parseInt(req.params.id, 10);
      if (isNaN(customerId) || customerId <= 0) {
        connection.release();
        return res.status(400).json({ error: "Invalid customer ID" });
      }

      const [existingCust]: any = await connection.query(
        `SELECT id, name, mobile, loan_number FROM customers WHERE id = ?`,
        [customerId]
      );

      if (existingCust.length === 0) {
        connection.release();
        return res.status(404).json({ error: "Customer not found" });
      }

      await connection.beginTransaction();

      const { name, mobile, loan_number } = req.body;

      const updatedName = (name !== undefined && typeof name === 'string' && name.trim())
        ? name.trim()
        : existingCust[0].name;

      cleanMobile = mobile !== undefined ? normalizeCustomerMobile(mobile) : existingCust[0].mobile;
      cleanLoan = loan_number !== undefined ? normalizeLoanNumber(loan_number) : (existingCust[0].loan_number || "");

      await acquireCustomerLocks(connection, { cleanMobile, cleanLoan });

      // Run uniqueness check with excludeCustomerId so customer can keep their own phone/loan!
      const uniqueness = await checkCustomerUniqueness(connection, {
        mobile: cleanMobile,
        loan_number: cleanLoan,
        excludeCustomerId: customerId
      });

      if (!uniqueness.valid) {
        await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
        await connection.rollback();
        connection.release();
        return res.status(400).json({
          error: uniqueness.errorMessage || "Validation failed",
          phoneError: uniqueness.phoneError,
          loanError: uniqueness.loanError
        });
      }

      await connection.query(
        `UPDATE customers SET name = ?, mobile = ?, loan_number = ? WHERE id = ?`,
        [updatedName, cleanMobile, cleanLoan, customerId]
      );

      // If customer loan number was updated, also update customer_coupons records for this customer
      if (cleanLoan) {
        await connection.query(
          `UPDATE customer_coupons SET loan_number = ? WHERE customer_id = ?`,
          [cleanLoan, customerId]
        );
      }

      await connection.commit();
      await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
      connection.release();

      return res.json({
        success: true,
        message: "Customer updated successfully",
        customer: {
          id: customerId,
          name: updatedName,
          mobile: cleanMobile,
          loan_number: cleanLoan
        }
      });
    } catch (err: any) {
      if (connection) {
        try {
          if (cleanMobile || cleanLoan) {
            await releaseCustomerLocks(connection, { cleanMobile, cleanLoan });
          }
        } catch (_) { }
        await connection.rollback();
        connection.release();
      }
      console.error("Update Customer Error:", err);
      if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('Duplicate entry')) {
        const isLoan = String(err.message).toLowerCase().includes('loan');
        const isPhone = String(err.message).toLowerCase().includes('mobile') || String(err.message).toLowerCase().includes('phone');
        let msg = "Duplicate entry detected.";
        if (isLoan && isPhone) msg = "Loan number already exists. Customer phone number already exists.";
        else if (isLoan) msg = "Loan number already exists.";
        else if (isPhone) msg = "Customer phone number already exists.";
        return res.status(400).json({ error: msg });
      }
      return res.status(500).json({ error: "Failed to update customer" });
    }
  });

  // Get Customer by ID
  app.get("/api/customers/:id", async (req, res) => {
    try {
      const customerId = parseInt(req.params.id, 10);
      if (isNaN(customerId) || customerId <= 0) {
        return res.status(400).json({ error: "Invalid customer ID" });
      }

      const [rows]: any = await pool.query(
        `SELECT id, name, mobile, loan_number, is_disqualified, created_at FROM customers WHERE id = ?`,
        [customerId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ error: "Customer not found" });
      }

      return res.json({
        success: true,
        customer: rows[0]
      });
    } catch (err) {
      console.error("Get Customer Error:", err);
      return res.status(500).json({ error: "Failed to fetch customer" });
    }
  });

  // Public Direct Coupon Download Route for SMS Link (Direct PDF Download)
  // Supports both standard path format (/dl/:couponId) and optional query format (/dl?couponId, /dl?id=couponId)
  app.get(["/dl/:couponId", "/dl"], async (req, res) => {
    try {
      let couponId = (req.params.couponId || "").trim();
      if (!couponId) {
        if (req.query.id && typeof req.query.id === "string") {
          couponId = req.query.id.trim();
        } else if (req.query.code && typeof req.query.code === "string") {
          couponId = req.query.code.trim();
        } else {
          // Support bare query string format: /dl?DMXDTGJ19
          const rawQuery = (req.url.split("?")[1] || "").trim();
          if (rawQuery) {
            const firstToken = rawQuery.split("&")[0].split("=")[0].trim();
            if (/^[A-Za-z0-9_-]{3,50}$/.test(firstToken)) {
              couponId = firstToken;
            }
          }
        }
      }

      if (!couponId) {
        return res.status(404).send("Coupon ID or serial number is required");
      }

      // Existing coupon lookup logic with full dynamic details
      const [rows]: any = await pool.query(
        `SELECT 
          c.id, c.serial_no, c.status, c.is_winner, c.expiry, c.created_at,
          c.location_id,
          l.location_name,
          r.id as retailer_id,
          r.shop_name,
          r.owner_name,
          r.contact_no as shop_phone,
          r.city as shop_city,
          cust.name as customer_name,
          cust.mobile as customer_mobile,
          cc.loan_number,
          cc.amount as sale_amount,
          cc.assigned_at
        FROM coupons c
        LEFT JOIN locations l ON c.location_id = l.id
        LEFT JOIN retailers r ON c.retailer_id = r.id
        LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
        LEFT JOIN customers cust ON cc.customer_id = cust.id
        WHERE c.id = ? OR c.serial_no = ?
        LIMIT 1`,
        [couponId, couponId]
      );

      if (!rows || rows.length === 0) {
        return res.status(404).send("Coupon not found");
      }

      const coupon = rows[0];
      const targetSerial = coupon.serial_no || coupon.id || couponId;

      // Single source of truth: fetch Draw Date dynamically from draw_settings table
      const activeDrawDate = await getActiveDrawDate();
      const displayEventDate = activeDrawDate || "";

      const shopName = (coupon.shop_name || "B.J. Dhanlakshmi Events").trim();
      const territory = (coupon.shop_city || coupon.location_name || "Maharashtra").trim();
      const loanNumber = coupon.loan_number && String(coupon.loan_number).trim() ? String(coupon.loan_number).trim() : "-";
      const couponNumber = targetSerial;
      const mobile = coupon.customer_mobile || coupon.shop_phone || "-";
      const customerName = (coupon.customer_name || "Valued Customer").trim();
      const amount = coupon.sale_amount || "";

      let displayIssuedDate = "";
      const rawIssuedDate = coupon.assigned_at || coupon.created_at;
      if (rawIssuedDate) {
        try {
          const d = new Date(rawIssuedDate);
          if (!isNaN(d.getTime())) {
            displayIssuedDate = d.toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            });
          }
        } catch {
          // ignore
        }
      }

      const origin = req.get("host")
        ? `${req.protocol}://${req.get("host")}`
        : "https://bjdhanlakshmimahaevents.in";
      const qrDomain = (origin.includes("localhost") || origin.includes("127.0.0.1")) ? "https://bjdhanlakshmimahaevents.in" : origin;
      const verifyUrl = `${qrDomain}/verify?id=${encodeURIComponent(targetSerial)}`;

      // Generate the authoritative 2-page A4 Coupon PDF
      const pdfBuffer = await generateServerCouponPdf({
        couponNumber,
        customerName,
        shopName,
        shopOwner: coupon.owner_name,
        territory,
        loanNumber,
        eventDate: displayEventDate,
        mobile,
        amount,
        issuedDate: displayIssuedDate,
        qrValue: verifyUrl,
      });

      const safeFilename = `coupon-${targetSerial.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
      res.setHeader("Content-Length", pdfBuffer.length);
      return res.send(pdfBuffer);
    } catch (err) {
      console.error("Error in /dl/:couponId direct PDF download route:", err);
      return res.status(500).send("Internal server error generating coupon PDF");
    }
  });

  // Public Dynamic Coupon PNG Endpoint (for WhatsApp Media Header & Direct Image Access)
  app.get("/api/coupons/image/:couponCode", async (req, res) => {
    try {
      const rawCode = req.params.couponCode;
      // Validate couponCode before database lookup: Accept only ^[A-Za-z0-9_-]{3,50}$
      if (!rawCode || !/^[A-Za-z0-9_-]{3,50}$/.test(rawCode)) {
        return res.status(400).send("Invalid coupon code parameter");
      }

      const couponCode = rawCode.trim();

      const origin = req.get("host")
        ? `${req.protocol}://${req.get("host")}`
        : "https://bjdhanlakshmimahaevents.in";
      const qrDomain = (origin.includes("localhost") || origin.includes("127.0.0.1"))
        ? "https://bjdhanlakshmimahaevents.in"
        : origin;

      const imageBuffer = await getOrGenerateCouponImage(couponCode, pool, qrDomain);
      if (!imageBuffer) {
        return res.status(404).send("Coupon not found");
      }

      res.setHeader("Content-Type", "image/png");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=86400, immutable");
      res.setHeader("Cache", "public, max-age=86400, immutable");
      res.setHeader("Content-Disposition", `inline; filename="coupon-${couponCode}.png"`);
      res.setHeader("Content-Length", imageBuffer.length);
      return res.send(imageBuffer);
    } catch (err: any) {
      console.error("Error generating/serving coupon image:", err.message);
      return res.status(500).send("Internal server error");
    }
  });

  // Public Coupon Verification (QR Code destination)
  app.get(["/api/coupons/verify", "/api/coupons/verify/:id"], async (req, res) => {
    try {
      const idOrCode = req.params.id || req.query.id || req.query.code || req.query.serial_no;
      if (!idOrCode) {
        return res.status(400).json({ success: false, error: "Coupon ID or serial number is required" });
      }

      const [rows]: any = await pool.query(
        `SELECT 
          c.id, c.serial_no, c.status, c.is_winner, c.expiry, c.created_at,
          c.location_id,
          l.location_name,
          r.id as retailer_id,
          r.shop_name,
          r.owner_name,
          r.contact_no as shop_phone,
          r.city as shop_city,
          cust.name as customer_name,
          cust.mobile as customer_mobile,
          cc.loan_number,
          cc.amount as sale_amount,
          cc.assigned_at
        FROM coupons c
        LEFT JOIN locations l ON c.location_id = l.id
        LEFT JOIN retailers r ON c.retailer_id = r.id
        LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
        LEFT JOIN customers cust ON cc.customer_id = cust.id
        WHERE c.id = ? OR c.serial_no = ?
        LIMIT 1`,
        [idOrCode, idOrCode]
      );

      if (!rows || rows.length === 0) {
        return res.status(404).json({ success: false, error: "Coupon not found" });
      }

      const coupon = rows[0];
      const activeDrawDate = await getActiveDrawDate();
      res.json({
        success: true,
        draw_date: activeDrawDate,
        coupon: {
          id: coupon.id,
          serial_no: coupon.serial_no,
          status: coupon.status,
          is_winner: Boolean(coupon.is_winner),
          expiry: coupon.expiry,
          created_at: coupon.created_at,
          location_id: coupon.location_id,
          location_name: coupon.location_name || null,
          retailer_id: coupon.retailer_id,
          shop_name: coupon.shop_name,
          owner_name: coupon.owner_name,
          shop_city: coupon.shop_city,
          customer_name: coupon.customer_name || null,
          // public (no login): masked like 98XXXXXX21
          customer_mobile: coupon.customer_mobile ? maskMobile(coupon.customer_mobile) : null,
          loan_number: coupon.loan_number || null,
          sale_amount: coupon.sale_amount != null ? Number(coupon.sale_amount).toFixed(2) : null,
          assigned_at: coupon.assigned_at || null,
          draw_date: activeDrawDate
        }
      });
    } catch (err) {
      console.error("Failed to verify coupon:", err);
      res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  app.get("/api/retailer/dashboard-stats", async (req, res) => {
    try {
      const retailer_id = req.query.retailer_id;
      if (!retailer_id) return res.status(400).json({ error: "Missing retailer_id" });

      const [customerCount]: any = await pool.query(`
        SELECT COUNT(DISTINCT cc.customer_id) as totalCustomers 
        FROM customer_coupons cc
        JOIN coupons cp ON cc.coupon_id = cp.id
        WHERE cp.retailer_id = ?
      `, [retailer_id]);

      const [sales]: any = await pool.query(`
        SELECT SUM(cc.amount) as totalSales
        FROM customer_coupons cc
        JOIN coupons cp ON cc.coupon_id = cp.id
        WHERE cp.retailer_id = ?
      `, [retailer_id]);

      const [couponCount]: any = await pool.query(`
        SELECT 
          COUNT(id) as totalCoupons,
          SUM(CASE WHEN status IN ('Used', 'Assigned') THEN 1 ELSE 0 END) as usedCoupons
        FROM coupons
        WHERE retailer_id = ?
      `, [retailer_id]);

      // Daily Sales Data (Last 7 days)
      const [dailySales]: any = await pool.query(`
        SELECT 
          DATE_FORMAT(cc.assigned_at, '%b %d') as name,
          COALESCE(SUM(cc.amount), 0) as sales
        FROM customer_coupons cc
        JOIN coupons cp ON cc.coupon_id = cp.id
        WHERE cp.retailer_id = ?
          AND cc.assigned_at >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)
        GROUP BY name
        ORDER BY MIN(cc.assigned_at) ASC
      `, [retailer_id]);

      // Daily Customers (Last 7 days)
      const [dailyCustomers]: any = await pool.query(`
        SELECT 
          DATE_FORMAT(cc.assigned_at, '%b %d') as name,
          COUNT(DISTINCT cc.customer_id) as customers
        FROM customer_coupons cc
        JOIN coupons cp ON cc.coupon_id = cp.id
        WHERE cp.retailer_id = ?
          AND cc.assigned_at >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)
        GROUP BY name
        ORDER BY MIN(cc.assigned_at) ASC
      `, [retailer_id]);

      // Weekly Coupons (Last 4 weeks roughly)
      const [weeklyCoupons]: any = await pool.query(`
        SELECT 
          CONCAT('Week ', CEIL(DAY(cc.assigned_at)/7)) as name,
          COUNT(cc.id) as issued,
          0 as redeemed
        FROM customer_coupons cc
        JOIN coupons cp ON cc.coupon_id = cp.id
        WHERE cp.retailer_id = ?
          AND cc.assigned_at >= DATE_SUB(CURDATE(), INTERVAL 28 DAY)
        GROUP BY name
      `, [retailer_id]);

      const [recentCustomers]: any = await pool.query(
        `
SELECT
  c.id,
  c.name,
  c.mobile,
  cc.loan_number
FROM customer_coupons cc
JOIN customers c
  ON c.id = cc.customer_id
JOIN coupons cp
  ON cp.id = cc.coupon_id
WHERE cp.retailer_id = ?
  AND cc.assigned_at >= CURDATE() AND cc.assigned_at < CURDATE() + INTERVAL 1 DAY
ORDER BY cc.assigned_at DESC
LIMIT 5
`,
        [retailer_id]
      );

      const [couponActivity]: any = await pool.query(
        `
SELECT
  cp.id,
  cp.serial_no,
  cp.status,
  DATE_FORMAT(cc.assigned_at, '%h:%i %p') as time
FROM customer_coupons cc
JOIN coupons cp
  ON cp.id = cc.coupon_id
WHERE cp.retailer_id = ?
  AND cc.assigned_at >= CURDATE() AND cc.assigned_at < CURDATE() + INTERVAL 1 DAY
ORDER BY cc.assigned_at DESC
LIMIT 5
`,
        [retailer_id]
      );


      const stats = {
        totalCustomers: customerCount[0]?.totalCustomers || 0,
        totalSales: sales[0]?.totalSales || 0,
        totalCoupons: couponCount[0]?.totalCoupons || 0,
        usedCoupons: couponCount[0]?.usedCoupons || 0,

        salesData:
          dailySales.length > 0
            ? dailySales
            : [{ name: "Today", sales: 0 }],

        customerGrowth:
          dailyCustomers.length > 0
            ? dailyCustomers
            : [{ name: "Today", customers: 0 }],

        couponData:
          weeklyCoupons.length > 0
            ? weeklyCoupons
            : [{ name: "Week 1", issued: 0, redeemed: 0 }],

        recentCustomers,
        couponActivity,
      };

      res.json(stats);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch stats" });
    }
  });

  const requireStrictRetailerJwt = createStrictRetailerAuthMiddleware(pool);

  // Coupons issued by the logged-in retailer: Bearer JWT only (retailer id from the token; any
  // retailer_id in the request is ignored), server-side search + pagination.
  app.get("/api/retailer/sales", requireStrictRetailerJwt, async (req: any, res: any) => {
    try {
      const data = await listRetailerIssuedCoupons(pool, {
        retailerId: Number(req.retailerId),
        page: req.query.page,
        limit: req.query.limit,
        search: req.query.search,
      });
      res.json({ success: true, ...data });
    } catch (err) {
      console.error("GET /api/retailer/sales error:", err);
      res.status(500).json({ success: false, error: "Failed to fetch sales" });
    }
  });

  // Strict Bearer-JWT endpoint: retailer's own declared winners only (ID taken strictly from token)
  app.get("/api/retailer/winners", requireStrictRetailerJwt, async (req: any, res: any) => {
    try {
      const retailerId = Number(req.retailerId);
      const data = await getRetailerDeclaredWinners(pool, {
        retailerId,
        shopName: req.retailer?.shop_name || null,
        page: req.query.page as string | undefined,
        limit: req.query.limit as string | undefined,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
      });
      res.json({ success: true, ...data });
    } catch (err: any) {
      console.error("GET /api/retailer/winners error:", err);
      res.status(500).json({ success: false, error: "Failed to fetch retailer winners" });
    }
  });

  // Optional Excel export: same strict token auth and declared-winner filtering
  app.get("/api/retailer/winners/export", requireStrictRetailerJwt, async (req: any, res: any) => {
    try {
      const retailerId = Number(req.retailerId);
      const { buffer, filename } = await exportRetailerWinnersWorkbook(pool, {
        retailerId,
        shopName: req.retailer?.shop_name || null,
        search: typeof req.query.search === "string" ? req.query.search : undefined,
      });
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.send(buffer);
    } catch (err: any) {
      console.error("GET /api/retailer/winners/export error:", err);
      res.status(500).json({ success: false, error: "Failed to export retailer winners" });
    }
  });

  app.get("/api/retailer/profile", async (req, res) => {
    try {
      const id = req.query.id;
      if (!id) return res.status(400).json({ error: "Missing retailer id" });
      const [rows]: any = await pool.query(
        `
SELECT
  r.id,
  r.shop_name,
  r.owner_name,
  r.address,
  r.contact_no,
  r.pin,
  r.role,
  r.status,
  r.payment_status,
  r.payment_proof,
  r.category,
  r.gst_number,
  r.email,
  r.city,
  r.state,
  r.district,
  r.taluka,
  r.country,
  r.event_fees,
  r.gst_amount,
  r.total_payable,
  r.location_id,
  loc.location_name,
  r.bsm_id,
  COALESCE(NULLIF(bsm.full_name, ''), bsm.name) AS silver_name,
  COALESCE(NULLIF(bsm.full_name, ''), bsm.name) AS bsm_name
FROM retailers r
LEFT JOIN locations loc ON r.location_id = loc.id
LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
WHERE r.id = ?
`,
        [id]
      );
      if (rows.length > 0) {
        res.json(rows[0]);
      } else {
        res.status(404).json({ error: "Retailer not found" });
      }
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch profile" });
    }
  });

  app.put("/api/retailer/profile", authenticateRetailer, async (req: any, res: any) => {
    try {
      const callerRetailerId = req.retailerId || req.retailer?.id;
      const targetId = Number(req.body.id || callerRetailerId);

      // Server-side RBAC: Prevent IDOR (cannot edit another retailer)
      if (!callerRetailerId || targetId !== Number(callerRetailerId)) {
        return res.status(403).json({
          status: "error",
          error: "Unauthorized: You can only edit your own retailer profile."
        });
      }

      const {
        shop_name,
        owner_name,
        address,
        contact_no,
        pin,
        category,
        gst_number,
        email,
        city,
        state,
        district,
        taluka,
        country
      } = req.body;

      // Validation
      if (shop_name !== undefined) {
        if (!shop_name || typeof shop_name !== 'string' || shop_name.trim().length < 2) {
          return res.status(400).json({ error: "Shop name is required and must be at least 2 characters." });
        }
      }

      if (owner_name !== undefined) {
        if (!owner_name || typeof owner_name !== 'string' || owner_name.trim().length < 2) {
          return res.status(400).json({ error: "Owner name is required and must be at least 2 characters." });
        }
      }

      // Phone number editing is strictly disabled - phone numbers are permanent login identifiers
      const rawContact = contact_no !== undefined ? contact_no : req.body.mobile;
      if (rawContact !== undefined && rawContact !== null && String(rawContact).trim() !== '') {
        const cleanContact = sanitizeMobileInput(String(rawContact || ''));
        const currentContact = String(req.retailer?.contact_no || '').trim();
        if (cleanContact && cleanContact !== currentContact) {
          return res.status(403).json({
            success: false,
            code: 'PHONE_UPDATE_FORBIDDEN',
            error: "Phone number editing has been disabled. Phone numbers are permanent login identifiers and cannot be changed."
          });
        }
      }

      if (email !== undefined && email !== null && String(email).trim() !== '') {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(String(email).trim())) {
          return res.status(400).json({ error: "Invalid email address format." });
        }
      }

      // Build safe parameterized update strictly for permitted profile fields
      const updateFields: string[] = [];
      const updateParams: any[] = [];

      if (shop_name !== undefined) {
        updateFields.push("shop_name = ?");
        updateParams.push(shop_name.trim());
      }
      if (owner_name !== undefined) {
        updateFields.push("owner_name = ?");
        updateParams.push(owner_name.trim());
      }
      if (address !== undefined) {
        updateFields.push("address = ?");
        updateParams.push(address ? String(address).trim() : null);
      }
      if (category !== undefined) {
        updateFields.push("category = ?");
        updateParams.push(category ? String(category).trim() : null);
      }
      if (gst_number !== undefined) {
        updateFields.push("gst_number = ?");
        updateParams.push(gst_number ? String(gst_number).trim() : null);
      }
      if (email !== undefined) {
        updateFields.push("email = ?");
        updateParams.push(email && String(email).trim() !== '' ? String(email).trim() : null);
      }
      if (city !== undefined) {
        updateFields.push("city = ?");
        updateParams.push(city ? String(city).trim() : null);
      }
      if (state !== undefined) {
        updateFields.push("state = ?");
        updateParams.push(state ? String(state).trim() : null);
      }
      if (district !== undefined) {
        updateFields.push("district = ?");
        updateParams.push(district ? String(district).trim() : null);
      }
      if (taluka !== undefined) {
        updateFields.push("taluka = ?");
        updateParams.push(taluka ? String(taluka).trim() : null);
      }
      if (country !== undefined) {
        updateFields.push("country = ?");
        updateParams.push(country ? String(country).trim() : null);
      }

      if (updateFields.length === 0) {
        return res.status(400).json({ error: "No profile fields to update." });
      }

      updateParams.push(targetId);

      await pool.query(
        `UPDATE retailers SET ${updateFields.join(', ')} WHERE id = ?`,
        updateParams
      );

      const [updatedRows]: any = await pool.query(
        `SELECT r.id, r.shop_name, r.owner_name, r.address, r.contact_no, r.pin, r.role, r.status, r.payment_status,
                r.category, r.gst_number, r.email, r.city, r.state, r.district, r.taluka, r.country,
                r.event_fees, r.gst_amount, r.total_payable, r.location_id, loc.location_name, r.bsm_id,
                COALESCE(NULLIF(bsm.full_name, ''), bsm.name) AS silver_name,
                COALESCE(NULLIF(bsm.full_name, ''), bsm.name) AS bsm_name
         FROM retailers r
         LEFT JOIN locations loc ON r.location_id = loc.id
         LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
         WHERE r.id = ?`,
        [targetId]
      );

      const updatedRetailer = updatedRows[0];

      // Refresh token with updated profile data
      const refreshedToken = jwt.sign(
        { id: updatedRetailer.id, role: 'retailer', contact_no: updatedRetailer.contact_no, shop_name: updatedRetailer.shop_name },
        JWT_SECRET,
        { expiresIn: '30d' }
      );

      return res.json({
        status: "success",
        success: true,
        message: "Profile updated successfully",
        retailer: updatedRetailer,
        token: refreshedToken
      });

    } catch (err: any) {
      console.error("Retailer profile update error:", err);
      return res.status(500).json({
        error: "Failed to update profile"
      });
    }
  });

  app.post("/api/retailer/change-pin", async (req, res) => {
    try {
      const { id, old_pin, new_pin } = req.body;
      const [rows]: any = await pool.query(
        "SELECT * FROM retailers WHERE id = ? AND pin = ?",
        [id, old_pin]
      );
      if (rows.length === 0) {
        return res.status(401).json({ error: "Incorrect old PIN" });
      }
      if (rows[0].status !== "Active") {
        return res.status(403).json({ error: "Your retailer account has been deactivated. Please contact the administrator." });
      }
      await pool.query("UPDATE retailers SET pin = ? WHERE id = ?", [new_pin, id]);
      res.json({ status: "success" });
    } catch (err) {
      res.status(500).json({ error: "Failed to change PIN" });
    }
  });

  // =========================================================================
  // ADMIN SINGLE COUPON PRICING CONTROL
  // =========================================================================

  // GET /api/admin/single-coupon-price
  app.get("/api/admin/single-coupon-price", authenticateToken, async (req: any, res) => {
    try {
      const [rows]: any = await pool.query(
        `SELECT id, price, gst_applicable, gst_rate, status, updated_at 
         FROM single_coupon_settings 
         ORDER BY id ASC 
         LIMIT 1`
      );

      if (!rows || rows.length === 0) {
        await pool.query(
          `INSERT INTO single_coupon_settings (id, price, gst_applicable, gst_rate, status)
           VALUES (1, 150.00, 1, 18.00, 'Active')`
        );
        const [seeded]: any = await pool.query(
          `SELECT id, price, gst_applicable, gst_rate, status, updated_at 
           FROM single_coupon_settings 
           WHERE id = 1`
        );
        const row = seeded[0];
        return res.json({
          success: true,
          data: {
            id: row.id,
            price: Number(row.price),
            gst_applicable: Boolean(row.gst_applicable),
            gst_rate: Number(row.gst_rate),
            status: row.status,
            updated_at: row.updated_at
          }
        });
      }

      const row = rows[0];
      return res.json({
        success: true,
        data: {
          id: row.id,
          price: Number(row.price),
          gst_applicable: Boolean(row.gst_applicable),
          gst_rate: Number(row.gst_rate),
          status: row.status,
          updated_at: row.updated_at
        }
      });
    } catch (err: any) {
      console.error("Error fetching single coupon pricing:", err);
      return res.status(500).json({ success: false, error: err.message || "Failed to fetch pricing" });
    }
  });

  const handleUpdateSingleCouponPrice = async (req: any, res: any) => {
    try {
      const { price, gst_applicable, gst_rate, status } = req.body;

      // 1. Fetch current single coupon configuration
      const [existing]: any = await pool.query(
        "SELECT id, price, gst_applicable, gst_rate, status FROM single_coupon_settings ORDER BY id ASC LIMIT 1"
      );

      let targetId = 1;
      let currentPrice = 150.00;
      let currentGstApplicable = 1;
      let currentGstRate = 18.00;
      let currentStatus = 'Active';

      if (existing && existing.length > 0) {
        targetId = existing[0].id;
        currentPrice = Number(existing[0].price);
        currentGstApplicable = existing[0].gst_applicable;
        currentGstRate = Number(existing[0].gst_rate);
        currentStatus = existing[0].status;
      } else {
        await pool.query(
          "INSERT INTO single_coupon_settings (id, price, gst_applicable, gst_rate, status) VALUES (1, 150.00, 1, 18.00, 'Active')"
        );
      }

      let finalPrice = currentPrice;
      if (price !== undefined) {
        const numPrice = Number(price);
        if (isNaN(numPrice) || !isFinite(numPrice) || numPrice <= 0) {
          return res.status(400).json({
            success: false,
            error: "Price must be a positive finite number greater than 0."
          });
        }
        const priceParts = String(price).trim().split('.');
        if (priceParts.length > 1 && priceParts[1].length > 2) {
          return res.status(400).json({
            success: false,
            error: "Price must have a maximum of 2 decimal places."
          });
        }
        finalPrice = Math.round(numPrice * 100) / 100;
      }

      let finalGstRate = currentGstRate;
      if (gst_rate !== undefined) {
        const numGst = Number(gst_rate);
        if (isNaN(numGst) || !isFinite(numGst) || numGst < 0 || numGst > 100) {
          return res.status(400).json({
            success: false,
            error: "GST rate must be a valid number between 0 and 100."
          });
        }
        finalGstRate = Math.round(numGst * 100) / 100;
      }

      let finalStatus = currentStatus;
      if (status !== undefined) {
        if (status !== 'Active' && status !== 'Inactive') {
          return res.status(400).json({
            success: false,
            error: "Status must be either 'Active' or 'Inactive'."
          });
        }
        finalStatus = status;
      }

      let finalGstApplicable = Boolean(currentGstApplicable);
      if (gst_applicable !== undefined) {
        finalGstApplicable = gst_applicable === true || gst_applicable === 1 || gst_applicable === '1' || gst_applicable === 'true';
      }

      await pool.query(
        `UPDATE single_coupon_settings 
         SET price = ?, gst_applicable = ?, gst_rate = ?, status = ?, updated_at = NOW() 
         WHERE id = ?`,
        [finalPrice, finalGstApplicable ? 1 : 0, finalGstRate, finalStatus, targetId]
      );

      const [updatedRows]: any = await pool.query(
        "SELECT id, price, gst_applicable, gst_rate, status, updated_at FROM single_coupon_settings WHERE id = ?",
        [targetId]
      );
      const row = updatedRows[0];

      return res.json({
        success: true,
        message: "Single coupon pricing updated successfully.",
        data: {
          id: row.id,
          price: Number(row.price),
          gst_applicable: Boolean(row.gst_applicable),
          gst_rate: Number(row.gst_rate),
          status: row.status,
          updated_at: row.updated_at
        }
      });
    } catch (err: any) {
      console.error("Error updating single coupon pricing:", err);
      return res.status(500).json({ success: false, error: err.message || "Failed to update pricing" });
    }
  };

  // PUT /api/admin/single-coupon-price
  app.put("/api/admin/single-coupon-price", authenticateToken, handleUpdateSingleCouponPrice);

  // PATCH /api/admin/single-coupon-price
  app.patch("/api/admin/single-coupon-price", authenticateToken, handleUpdateSingleCouponPrice);

  // =========================================================================
  // RETAILER BUY SINGLE COUPONS SYSTEM
  // =========================================================================

  // 1. Fetch current active coupon pricing and retailer details
  app.get("/api/retailer/coupon-purchase-info", authenticateRetailer, async (req: any, res) => {
    try {
      const pricing = await getActiveCouponPricing(pool);
      const resolvedZsmId = await resolveAuthoritativeZsmId(pool, { retailer_id: req.retailerId });
      const paymentSettings = await getAuthoritativeActivePaymentSettings(pool, { zsm_id: resolvedZsmId });
      const razorpayCreds = await getZsmRazorpayCredentials(pool, resolvedZsmId);

      const registrationMethod = (paymentSettings?.registration_payment_method || 'BOTH').toUpperCase();
      const isManualActive = Boolean(paymentSettings?.manual_payment_available ?? (paymentSettings?.status === 'Active' || paymentSettings?.status === 'Configured'));
      const manualAvailable = isManualActive && (registrationMethod === 'MANUAL' || registrationMethod === 'BOTH');
      const razorpayAvailable = Boolean(paymentSettings?.razorpay_available ?? (registrationMethod === 'RAZORPAY' || registrationMethod === 'BOTH'));

      const [retRows]: any = await pool.query(
        'SELECT id, shop_name, owner_name, contact_no, unlimited_coupons, coupon_limit FROM retailers WHERE id = ?',
        [req.retailerId]
      );
      if (!retRows || retRows.length === 0) {
        return res.status(404).json({ error: "Retailer not found" });
      }

      // Count unassigned coupons currently available to retailer
      const [countRows]: any = await pool.query(
        "SELECT COUNT(*) as availableCoupons FROM coupons WHERE retailer_id = ? AND status = 'Generated'",
        [req.retailerId]
      );

      const availableCoupons = countRows[0]?.availableCoupons || 0;

      const responsePayload = {
        success: true,
        available: pricing.available && pricing.status !== 'Inactive',
        price: pricing.price,
        singleCouponPrice: pricing.price,
        gst_applicable: pricing.gstApplicable,
        gst_rate: pricing.gstRate,
        pricing,
        registration_payment_method: registrationMethod,
        manual_payment_available: manualAvailable,
        razorpay_available: razorpayAvailable,
        paymentSettings: paymentSettings ? {
          id: (paymentSettings as any).id,
          registration_payment_method: registrationMethod,
          beneficiary_name: (paymentSettings as any).beneficiary_name,
          bank_name: (paymentSettings as any).bank_name,
          branch_name: (paymentSettings as any).branch_name,
          branch: (paymentSettings as any).branch_name,
          account_number: (paymentSettings as any).account_number,
          ifsc_code: (paymentSettings as any).ifsc_code,
          upi_id: (paymentSettings as any).upi_id,
          upi_uri: (paymentSettings as any).upi_uri || (paymentSettings as any).qr_code_string,
          qr_code_string: (paymentSettings as any).qr_code_string || (paymentSettings as any).upi_uri,
          qr_code_path: (paymentSettings as any).qr_code_path,
          status: (paymentSettings as any).status
        } : null,
        retailer: {
          ...retRows[0],
          availableCoupons
        },
        keyId: razorpayCreds.razorpayKeyId
      };

      if (!pricing.available || pricing.status === 'Inactive') {
        return res.json({
          ...responsePayload,
          available: false,
          message: "Single coupon purchases are currently unavailable."
        });
      }

      res.json(responsePayload);
    } catch (err: any) {
      console.error("Failed to fetch coupon purchase info:", err);
      res.status(500).json({ error: err.message || "Failed to fetch coupon purchase info" });
    }
  });

  // 2. Create Razorpay payment order for purchasing single coupons
  app.post("/api/retailer/create-coupon-payment-order", authenticateRetailer, checkOperationsNotPaused, async (req: any, res) => {
    try {
      const { quantity } = req.body;
      const resolvedZsmId = await resolveAuthoritativeZsmId(pool, { retailer_id: req.retailerId });
      const paymentSettings = await getAuthoritativeActivePaymentSettings(pool, { zsm_id: resolvedZsmId });
      if (paymentSettings && !paymentSettings.razorpay_payment_available) {
        return res.status(400).json({
          success: false,
          error: "Online Razorpay payment is currently disabled for this territory. Please choose manual payment."
        });
      }

      const razorpayCreds = await getZsmRazorpayCredentials(pool, resolvedZsmId);
      if (!razorpayCreds.configured) {
        return res.status(503).json({
          success: false,
          error: "Razorpay payment gateway is not configured or unavailable. Please contact administrator or choose manual payment."
        });
      }

      const result = await createCouponPaymentOrder(
        pool,
        {
          retailerId: req.retailerId,
          quantity: Number(quantity)
        },
        {
          razorpayKeyId: razorpayCreds.razorpayKeyId,
          razorpayKeySecret: razorpayCreds.razorpayKeySecret
        }
      );

      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Error creating coupon payment order:", err);
      res.status(500).json({ error: err.message || "Internal server error" });
    }
  });

  // 3. Verify Razorpay payment and generate coupons atomically
  app.post("/api/retailer/verify-coupon-payment", authenticateRetailer, checkOperationsNotPaused, async (req: any, res) => {
    try {
      const orderId = req.body.orderId || req.body.order_id || req.body.razorpay_order_id;
      const paymentId = req.body.paymentId || req.body.payment_id || req.body.razorpay_payment_id;
      const signature = req.body.signature || req.body.razorpay_signature;

      const resolvedZsmId = await resolveAuthoritativeZsmId(pool, { retailer_id: req.retailerId });
      const razorpayCreds = await getZsmRazorpayCredentials(pool, resolvedZsmId);

      const result = await finalizeSuccessfulCouponPayment(
        pool,
        {
          orderId,
          paymentId,
          signature,
          source: 'CLIENT_VERIFY',
          retailerId: req.retailerId
        },
        {
          razorpayKeyId: razorpayCreds.razorpayKeyId,
          razorpayKeySecret: razorpayCreds.razorpayKeySecret
        }
      );

      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Error verifying coupon payment:", err);
      res.status(500).json({ error: err.message || "Internal server error" });
    }
  });

  // 4. Submit manual single coupon payment request with UTR and payment proof
  app.post("/api/retailer/submit-manual-coupon-payment", authenticateRetailer, checkOperationsNotPaused, async (req: any, res) => {
    try {
      const { quantity, transaction_id, transactionId, payment_proof, paymentProof } = req.body;
      const result = await submitManualCouponPayment(pool, {
        retailerId: req.retailerId,
        quantity: Number(quantity),
        transactionId: transaction_id || transactionId,
        paymentProof: payment_proof || paymentProof
      });

      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Error submitting manual coupon payment:", err);
      res.status(500).json({ error: err.message || "Internal server error" });
    }
  });

  // 5. Fetch coupon purchase history for authenticated retailer
  app.get("/api/retailer/coupon-purchases", authenticateRetailer, async (req: any, res) => {
    try {
      const purchases = await getRetailerCouponPurchases(pool, req.retailerId);
      res.json({ success: true, purchases });
    } catch (err: any) {
      console.error("Error fetching coupon purchases:", err);
      res.status(500).json({ error: "Failed to fetch purchases" });
    }
  });

  // =========================================================================
  // ADMIN MANUAL COUPON PAYMENT APPROVAL SYSTEM
  // =========================================================================

  // 1. Get manual coupon payment summary stats
  app.get("/api/admin/coupon-purchases/manual-summary", authenticateToken, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const zsmPath = scope.isScoped && scope.zsmUser ? scope.zsmUser.path : undefined;
      const summary = await getAdminManualCouponSummary(pool, zsmPath);
      res.json({ success: true, summary });
    } catch (err: any) {
      console.error("Error fetching manual coupon payment summary:", err);
      res.status(500).json({ success: false, error: "Failed to fetch summary" });
    }
  });

  // 2. Get manual coupon payment requests list (with pagination, status filter, search)
  app.get("/api/admin/coupon-purchases/manual", authenticateToken, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const { status, search, page, limit } = req.query;
      const zsmPath = scope.isScoped && scope.zsmUser ? scope.zsmUser.path : undefined;
      const data = await getAdminManualCouponPayments(pool, {
        status: status ? String(status) : undefined,
        search: search ? String(search) : undefined,
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
        zsmPath
      });
      res.json({ success: true, ...data });
    } catch (err: any) {
      console.error("Error fetching manual coupon payments for admin:", err);
      res.status(500).json({ success: false, error: "Failed to fetch manual coupon payments" });
    }
  });

  // 3. Get single manual coupon payment request details by ID
  app.get("/api/admin/coupon-purchases/:id", authenticateToken, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const purchaseId = Number(req.params.id);
      const purchase = await getAdminManualCouponPaymentById(pool, purchaseId);
      if (!purchase) {
        return res.status(404).json({ success: false, error: "Coupon purchase request not found" });
      }

      if (scope.isScoped && scope.zsmUser) {
        const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
        if (!purchase.bsm_path || !purchase.bsm_path.startsWith(zsmPath)) {
          return res.status(403).json({
            success: false,
            error: "Access denied. Coupon purchase request does not belong to selected Diamond scope."
          });
        }
      }

      res.json({ success: true, purchase });
    } catch (err: any) {
      console.error("Error fetching coupon purchase request details:", err);
      res.status(500).json({ success: false, error: "Failed to fetch request details" });
    }
  });

  // 4. Approve manual coupon payment request (Admin only)
  app.post("/api/admin/coupon-purchases/:id/approve", authenticateToken, checkOperationsNotPaused, async (req: any, res: any) => {
    try {
      const purchaseId = Number(req.params.id);
      const adminUserId = req.user?.id || 1;
      const result = await approveManualCouponPayment(pool, { purchaseId, adminUserId });
      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      invalidateCouponCaches();
      res.json(result);
    } catch (err: any) {
      console.error("Error approving manual coupon payment:", err);
      res.status(500).json({ success: false, error: err.message || "Failed to approve payment" });
    }
  });

  // 5. Reject manual coupon payment request (Admin only)
  app.post("/api/admin/coupon-purchases/:id/reject", authenticateToken, async (req: any, res: any) => {
    try {
      const purchaseId = Number(req.params.id);
      const adminUserId = req.user?.id || 1;
      const rejectionReason = req.body.reason || req.body.rejection_reason || req.body.rejectionReason;
      const result = await rejectManualCouponPayment(pool, {
        purchaseId,
        adminUserId,
        rejectionReason
      });
      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      res.json(result);
    } catch (err: any) {
      console.error("Error rejecting manual coupon payment:", err);
      res.status(500).json({ success: false, error: err.message || "Failed to reject payment" });
    }
  });

  // API routes FIRST
  app.get("/api/health", async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT 1 + 1 AS result');
      res.json({ status: "ok", db: "connected", result: rows });
    } catch (error) {
      console.error("DB Connection Error:", error);
      res.status(500).json({ status: "error", message: "Database connection failed" });
    }
  });

  // Admin Customers API with server-side search, date filter & pagination
  app.get("/api/admin/customers", authenticateToken, async (req, res) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
      }

      let whereClauses: string[] = [];
      const params: any[] = [];

      // Hierarchy Diamond Scope Filter
      if (scope.isScoped && scope.zsmUser) {
        const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
        whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
        params.push(zsmPath);
      }

      // Search filter
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(c.name LIKE ? OR c.mobile LIKE ? OR cc.loan_number LIKE ? OR r.owner_name LIKE ? OR r.shop_name LIKE ? OR r.contact_no LIKE ?)");
        params.push(term, term, term, term, term, term);
      }

      // Date filter (half-open IST boundaries: >= start 00:00:00 AND < next-day 00:00:00)
      const customerDateFilter = buildISTDateFilter(req.query, 'cc.assigned_at');
      if (customerDateFilter.sql) {
        whereClauses.push(customerDateFilter.sql.replace(/^\s*AND\s+/, ''));
        params.push(...customerDateFilter.params);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      // Check pagination
      const isPaginated = req.query.page !== undefined || req.query.limit !== undefined;
      const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const rawLimit = parseInt(req.query.limit as string, 10);
      const limit = isNaN(rawLimit) || rawLimit < 1 ? 25 : Math.min(100, rawLimit);
      const offset = (page - 1) * limit;

      let total = 0;
      if (isPaginated) {
        const [countResult]: any = await pool.query(`
          SELECT COUNT(*) as total
          FROM customer_coupons cc
          JOIN customers c ON cc.customer_id = c.id
          JOIN coupons cp ON cc.coupon_id = cp.id
          JOIN retailers r ON cp.retailer_id = r.id
          LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
          ${whereSQL}
        `, params);
        total = Number(countResult[0]?.total || 0);
      }

      let dataQuery = `
        SELECT 
          cc.id as cc_id,
          cp.id as coupon_id,
          c.name, 
          c.mobile, 
          cc.loan_number,
          cp.serial_no,
          r.owner_name as retailer_name,
          r.shop_name as shop_name,
          r.contact_no as retailer_mobile,
          cc.amount as purchase,
          cc.assigned_at as created_at
        FROM customer_coupons cc
        JOIN customers c ON cc.customer_id = c.id
        JOIN coupons cp ON cc.coupon_id = cp.id
        JOIN retailers r ON cp.retailer_id = r.id
        LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        ${whereSQL}
        ORDER BY cc.assigned_at DESC
      `;

      let queryParams = [...params];
      if (isPaginated) {
        dataQuery += ` LIMIT ? OFFSET ?`;
        queryParams.push(limit, offset);
      }

      const [rows]: any = await pool.query(dataQuery, queryParams);

      if (isPaginated) {
        return res.json({
          success: true,
          customers: rows,
          pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1
          }
        });
      }

      res.json(rows);
    } catch (error) {
      console.error("Failed to fetch admin customers:", error);
      res.status(500).json({ error: "Failed to fetch customers" });
    }
  });

  app.get("/api/proxy-image", async (req, res) => {
    const imageUrl = req.query.url as string;
    if (!imageUrl) {
      return res.status(400).json({ error: "Missing image url" });
    }
    try {
      const response = await fetch(imageUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch image: ${response.statusText}`);
      }
      const buffer = await response.arrayBuffer();
      const contentType = response.headers.get("content-type") || "image/png";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.send(Buffer.from(buffer));
    } catch (error: any) {
      console.error("Image proxy error:", error);
      res.status(500).json({ error: "Failed to proxy image" });
    }
  });

  app.get("/api/admin/recent-customer-sales", authenticateToken, async (req, res) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
      }

      let whereClauses: string[] = [];
      let params: any[] = [];

      if (scope.isScoped && scope.zsmUser) {
        const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
        whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
        params.push(zsmPath);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      const [rows] = await pool.query(`
        SELECT 
          cc.assigned_at as date,
          c.name as customer_name,
          c.mobile as customer_mobile,
          cc.loan_number,
          cp.serial_no as coupon_serial,
          r.shop_name as retailer_name,
          cp.bsm_id,
          h.name as bsm_name
        FROM customer_coupons cc
        JOIN customers c ON cc.customer_id = c.id
        JOIN coupons cp ON cc.coupon_id = cp.id
        JOIN retailers r ON cp.retailer_id = r.id
        LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        LEFT JOIN hierarchy_users h ON cp.bsm_id = h.id
        ${whereSQL}
        ORDER BY cc.assigned_at DESC
        LIMIT 50
      `, params);
      res.json(rows);
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to fetch general sales" });
    }
  });

  // Get retailers with BSM details and server-side pagination, search & filters
  app.get("/api/retailers", async (req, res) => {
    try {
      let baseWhereClauses: string[] = [];
      const baseParams: any[] = [];

      // Role filter (default to Retailer if role=Retailer is specified)
      if (req.query.role && typeof req.query.role === 'string' && req.query.role.trim() !== '' && req.query.role.toLowerCase() !== 'all') {
        baseWhereClauses.push("r.role = ?");
        baseParams.push(req.query.role.trim());
      }

      // Diamond (ZSM) Filter
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      if (rawZsm) {
        const zsmQuery = String(rawZsm).trim();
        if (zsmQuery.toLowerCase() === 'unassigned') {
          baseWhereClauses.push("(zsm.id IS NULL OR r.bsm_id IS NULL)");
        } else if (zsmQuery.toUpperCase() !== 'ALL') {
          const scope = await resolveDashboardDiamondScope(req, pool);
          if (scope.error) {
            return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
          }
          if (scope.isScoped && scope.zsmUser) {
            const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
            baseWhereClauses.push("bsm.path LIKE CONCAT(?, '%')");
            baseParams.push(zsmPath);
          }
        }
      }

      // BSM Filter
      if (req.query.bsm_id) {
        const bsmQuery = String(req.query.bsm_id).trim();
        if (bsmQuery === 'unassigned') {
          baseWhereClauses.push("r.bsm_id IS NULL");
        } else {
          const bsmId = parseInt(bsmQuery, 10);
          if (!isNaN(bsmId)) {
            baseWhereClauses.push("r.bsm_id = ?");
            baseParams.push(bsmId);
          }
        }
      }

      // Category filter
      if (req.query.category && typeof req.query.category === 'string' && req.query.category.trim() !== '' && req.query.category.toLowerCase() !== 'all') {
        baseWhereClauses.push("r.category = ?");
        baseParams.push(req.query.category.trim());
      }

      // Search filter
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        baseWhereClauses.push("(r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ? OR r.city LIKE ? OR bsm.name LIKE ? OR zsm.name LIKE ? OR zsm.full_name LIKE ?)");
        baseParams.push(term, term, term, term, term, term, term);
      }

      // Date filter (half-open IST boundaries: >= start 00:00:00 AND < next-day 00:00:00)
      const retailerDateFilter = buildISTDateFilter(req.query, 'r.created_at');
      if (retailerDateFilter.sql) {
        baseWhereClauses.push(retailerDateFilter.sql.replace(/^\s*AND\s+/, ''));
        baseParams.push(...retailerDateFilter.params);
      }

      // Location Filter
      if (req.query.location_id && typeof req.query.location_id === 'string' && req.query.location_id.trim() !== '' && req.query.location_id.toLowerCase() !== 'all') {
        baseWhereClauses.push("r.location_id = ?");
        baseParams.push(Number(req.query.location_id));
      }

      // Now build tab-specific whereClauses
      let whereClauses: string[] = [...baseWhereClauses];
      const params: any[] = [...baseParams];

      // Status (Account) Filter
      if (req.query.status && typeof req.query.status === 'string' && req.query.status.trim() !== '' && req.query.status.toLowerCase() !== 'all') {
        const statusVal = req.query.status.trim();
        if (statusVal.toLowerCase() === 'inactive') {
          whereClauses.push("(r.status = 'Inactive' OR r.status = 'Revoked' OR r.status = 'Deactivated')");
        } else {
          whereClauses.push("r.status = ?");
          params.push(statusVal);
        }
      }

      // Payment Status Filter
      if (req.query.payment_status && typeof req.query.payment_status === 'string' && req.query.payment_status.trim() !== '' && req.query.payment_status.toLowerCase() !== 'all') {
        whereClauses.push("r.payment_status = ?");
        params.push(req.query.payment_status.trim());
      }

      // Payment Method Filter
      if (req.query.payment_method && typeof req.query.payment_method === 'string' && req.query.payment_method.trim() !== '' && req.query.payment_method.toLowerCase() !== 'all') {
        whereClauses.push("r.payment_method = ?");
        params.push(req.query.payment_method.trim());
      }

      const baseWhereSQL = baseWhereClauses.length > 0 ? `WHERE ${baseWhereClauses.join(' AND ')}` : '';
      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      // Server-side sort allowlist
      const allowedSortFields: Record<string, string> = {
        id: 'r.id',
        shop_name: 'r.shop_name',
        owner_name: 'r.owner_name',
        created_at: 'r.created_at',
        status: 'r.status',
        city: 'r.city',
        payment_status: 'r.payment_status',
        contact_no: 'r.contact_no'
      };
      const rawSortBy = String(req.query.sortBy || 'id');
      const sortColumn = allowedSortFields[rawSortBy] || 'r.id';
      const sortOrder = String(req.query.sortOrder || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

      // Check if pagination is requested
      const isPaginated = req.query.page !== undefined || req.query.limit !== undefined;
      const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const rawLimit = parseInt(req.query.limit as string, 10);
      const limit = isNaN(rawLimit) || rawLimit < 1 ? 25 : Math.min(100, rawLimit);
      const offset = (page - 1) * limit;

      let total = 0;
      let summary: {
        total_event_fees: number;
        total_gst_amount: number;
        total_payable_amount: number;
        is_revenue_adjusted?: boolean;
        raw_total_event_fees?: number;
        raw_total_payable_amount?: number;
      } = {
        total_event_fees: 0,
        total_gst_amount: 0,
        total_payable_amount: 0,
        is_revenue_adjusted: false
      };
      let tabCounts = {
        all: 0,
        manual_pending: 0,
        manual_paid: 0,
        manual_rejected: 0,
        active: 0,
        inactive: 0
      };

      if (isPaginated) {
        // 1. Calculate matching summary amounts and total count for active tab & filters
        const [summaryResult]: any = await pool.query(`
          SELECT 
            COUNT(*) as total,
            COALESCE(SUM(COALESCE(r.event_fees, 0)), 0) as total_event_fees,
            COALESCE(SUM(COALESCE(r.gst_amount, 0)), 0) as total_gst_amount,
            COALESCE(SUM(COALESCE(r.total_payable, 0)), 0) as total_payable_amount
          FROM retailers r
          LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
          LEFT JOIN hierarchy_users asm ON bsm.parent_id = asm.id AND asm.role = 'ASM'
          LEFT JOIN hierarchy_users rsm ON asm.parent_id = rsm.id AND rsm.role = 'RSM'
          LEFT JOIN hierarchy_users zsm ON rsm.parent_id = zsm.id AND zsm.role = 'ZSM'
          LEFT JOIN locations loc ON r.location_id = loc.id
          ${whereSQL}
        `, params);
        const sRow = summaryResult[0] || {};
        total = Number(sRow.total || 0);
        const isRevAdj = isRevenueAdjustmentEnabled();
        const rawEventFees = Number(sRow.total_event_fees || 0);
        const rawGstAmount = Number(sRow.total_gst_amount || 0);
        const rawPayableAmount = Number(sRow.total_payable_amount || 0);
        summary = {
          total_event_fees: isRevAdj ? adjustRevenueNumber(rawEventFees) : rawEventFees,
          total_gst_amount: rawGstAmount,
          total_payable_amount: isRevAdj ? adjustRevenueNumber(rawPayableAmount) : rawPayableAmount,
          is_revenue_adjusted: isRevAdj,
          raw_total_event_fees: rawEventFees,
          raw_total_payable_amount: rawPayableAmount
        };

        // 2. Calculate tab counts across all 6 tabs based on base filters
        const [tabCountsResult]: any = await pool.query(`
          SELECT 
            COUNT(*) as count_all,
            COALESCE(SUM(CASE WHEN r.payment_method = 'MANUAL' AND r.payment_status = 'Pending' THEN 1 ELSE 0 END), 0) as count_manual_pending,
            COALESCE(SUM(CASE WHEN r.payment_method = 'MANUAL' AND r.payment_status = 'Paid' THEN 1 ELSE 0 END), 0) as count_manual_paid,
            COALESCE(SUM(CASE WHEN r.payment_method = 'MANUAL' AND r.payment_status = 'Rejected' THEN 1 ELSE 0 END), 0) as count_manual_rejected,
            COALESCE(SUM(CASE WHEN r.status = 'Active' THEN 1 ELSE 0 END), 0) as count_active,
            COALESCE(SUM(CASE WHEN r.status IN ('Inactive', 'Revoked', 'Deactivated') THEN 1 ELSE 0 END), 0) as count_inactive
          FROM retailers r
          LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
          LEFT JOIN hierarchy_users asm ON bsm.parent_id = asm.id AND asm.role = 'ASM'
          LEFT JOIN hierarchy_users rsm ON asm.parent_id = rsm.id AND rsm.role = 'RSM'
          LEFT JOIN hierarchy_users zsm ON rsm.parent_id = zsm.id AND zsm.role = 'ZSM'
          LEFT JOIN locations loc ON r.location_id = loc.id
          ${baseWhereSQL}
        `, baseParams);
        const tRow = tabCountsResult[0] || {};
        tabCounts = {
          all: Number(tRow.count_all || 0),
          manual_pending: Number(tRow.count_manual_pending || 0),
          manual_paid: Number(tRow.count_manual_paid || 0),
          manual_rejected: Number(tRow.count_manual_rejected || 0),
          active: Number(tRow.count_active || 0),
          inactive: Number(tRow.count_inactive || 0)
        };
      }

      let dataQuery = `
        SELECT r.*, 
               loc.location_name,
               bsm.name AS bsm_name,
               bsm.phone AS bsm_phone,
               zsm.id AS zsm_id,
               zsm.name AS zsm_name,
               zsm.full_name AS zsm_full_name,
               zsm.phone AS zsm_phone,
               (SELECT COUNT(*) FROM coupons c WHERE c.retailer_id = r.id AND c.status = 'Generated') AS remaining_coupons,
               (SELECT inv.grand_total FROM invoices inv WHERE inv.retailer_id = r.id AND (inv.invoice_no NOT LIKE 'INV-CPN-%' OR inv.invoice_no IS NULL) ORDER BY inv.id ASC LIMIT 1) AS grand_total,
               (SELECT inv.paid FROM invoices inv WHERE inv.retailer_id = r.id AND (inv.invoice_no NOT LIKE 'INV-CPN-%' OR inv.invoice_no IS NULL) ORDER BY inv.id ASC LIMIT 1) AS paid,
               COALESCE(
                 (SELECT inv.grand_total FROM invoices inv WHERE inv.retailer_id = r.id AND (inv.invoice_no NOT LIKE 'INV-CPN-%' OR inv.invoice_no IS NULL) ORDER BY inv.id ASC LIMIT 1),
                 NULLIF(r.total_payable, 0),
                 r.event_fees
               ) AS amount
        FROM retailers r
        LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        LEFT JOIN hierarchy_users asm ON bsm.parent_id = asm.id AND asm.role = 'ASM'
        LEFT JOIN hierarchy_users rsm ON asm.parent_id = rsm.id AND rsm.role = 'RSM'
        LEFT JOIN hierarchy_users zsm ON rsm.parent_id = zsm.id AND zsm.role = 'ZSM'
        LEFT JOIN locations loc ON r.location_id = loc.id
        ${whereSQL}
        ORDER BY ${sortColumn} ${sortOrder}
      `;

      let queryParams = [...params];
      if (isPaginated) {
        dataQuery += ` LIMIT ? OFFSET ?`;
        queryParams.push(limit, offset);
      }

      const [rows]: any = await pool.query(dataQuery, queryParams);

      // Ensure only authenticated Admin users can access actual retailer PINs
      let isAdmin = false;
      const authHeader = req.headers['authorization'];
      const token = authHeader && authHeader.split(' ')[1];
      if (token) {
        try {
          const decoded: any = jwt.verify(token, JWT_SECRET);
          if ((decoded?.role || '').toLowerCase() === 'admin') {
            isAdmin = true;
          }
        } catch {
          isAdmin = false;
        }
      }

      if (!isAdmin && Array.isArray(rows)) {
        rows.forEach((row: any) => {
          delete row.pin;
        });
      }

      if (isPaginated) {
        return res.json({
          success: true,
          retailers: rows,
          pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1
          },
          tabCounts,
          summary
        });
      }

      res.json(rows);
    } catch (err) {
      console.error("Failed to fetch retailers:", err);
      res.status(500).json({
        error: "Failed to fetch retailers"
      });
    }
  });
  // Update retailer status (ADMIN ONLY)
  app.put("/api/retailers/:id/status", authenticateHierarchyOrAdmin(pool), async (req: any, res: any) => {
    try {
      const reviewer = req.hierarchyUser;
      if (!reviewer || reviewer.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: "Forbidden: Only Admin is authorized to update retailer status.",
          message: "Forbidden: Only Admin is authorized to update retailer status."
        });
      }

      const { status } = req.body;
      const { id } = req.params;

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();

        // Safety Invariant: Retailer with Pending or Rejected payment CANNOT become Active
        if (status === 'Active') {
          const [retRows]: any = await connection.query(
            "SELECT payment_status, payment_method FROM retailers WHERE id = ?",
            [id]
          );
          if (retRows.length > 0 && retRows[0].payment_status !== 'Paid') {
            await connection.rollback();
            return res.status(400).json({
              success: false,
              error: "Cannot activate retailer with pending or rejected payment. Payment must be approved first."
            });
          }
        }

        await connection.query("UPDATE retailers SET status = ? WHERE id = ?", [status, id]);

        // Distribute commission (mark as Paid) only when admin approves (status = 'Active')
        if (status === 'Active') {
          await connection.query("UPDATE commissions SET status = 'Paid' WHERE retailer_id = ? AND status = 'Pending'", [id]);
        } else {
          await connection.query("UPDATE commissions SET status = 'Pending' WHERE retailer_id = ?", [id]);
        }
        await connection.commit();
        res.json({ success: true });
      } catch (err) {
        await connection.rollback();
        throw err;
      } finally {
        connection.release();
      }
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: "Failed to update retailer status" });
    }
  });


  app.put(
    "/api/retailers/:id/payment",
    authenticateHierarchyOrAdmin(pool),
    async (req: any, res: any) => {
      const reviewer = req.hierarchyUser;
      if (!reviewer || reviewer.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: "Forbidden: Only Admin is authorized to update payment status.",
          message: "Forbidden: Only Admin is authorized to update payment status."
        });
      }

      const { id } = req.params;
      const { payment_status } = req.body;

      if (payment_status !== "Paid" && payment_status !== "Pending") {
        return res.status(400).json({
          success: false,
          message: "Invalid payment status"
        });
      }

      if (payment_status === "Paid" && isOperationsPaused()) {
        return res.status(403).json({
          success: false,
          error: OPERATIONS_PAUSED_ERROR_MESSAGE,
          message: OPERATIONS_PAUSED_ERROR_MESSAGE,
          code: "OPERATIONS_PAUSED"
        });
      }

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();

        const retailerId = Number(id);
        const [retRows]: any = await connection.query(
          "SELECT * FROM retailers WHERE id = ? FOR UPDATE",
          [retailerId]
        );

        if (!retRows || retRows.length === 0) {
          await connection.rollback();
          return res.status(404).json({ success: false, message: "Retailer not found" });
        }

        const retailer = retRows[0];

        // ── PENDING STATE HANDLING ──
        if (payment_status === "Pending") {
          if (retailer.payment_status === "Paid") {
            await connection.query(
              "UPDATE retailers SET payment_status = 'Pending' WHERE id = ?",
              [retailerId]
            );
            await connection.query(
              "UPDATE manual_retailer_payments SET payment_status = 'Pending' WHERE retailer_id = ? AND payment_status = 'Paid'",
              [retailerId]
            );

            // Locate authoritative registration invoice and legitimately update to pending
            const existingInv = await findAuthoritativeRegistrationInvoice(
              connection,
              retailerId,
              retailer.package_id,
              Number(retailer.event_fees || 0)
            );
            if (existingInv && existingInv.paid > 0) {
              await connection.query(
                "UPDATE invoices SET paid = 0.00, balance = grand_total WHERE id = ?",
                [existingInv.id]
              );
            }
          }
          await connection.commit();
          return res.json({ success: true, message: "Payment status updated" });
        }

        // ── PAID STATE HANDLING (Mark Paid) ──
        // INVARIANT: Manual payment retailers MUST be reviewed and approved via the manual payment workflow (/api/admin/retailers/:id/approve-payment)
        if (retailer.payment_method === 'MANUAL') {
          await connection.rollback();
          return res.status(400).json({
            success: false,
            error: "Manual payment retailers must be reviewed and approved via the manual payment approval workflow (/api/admin/retailers/:id/approve-payment)."
          });
        }

        // 1. Concurrency & Idempotency check:
        // Check if coupons already exist for this retailer
        const [existingCoupons]: any = await connection.query(
          "SELECT id FROM coupons WHERE retailer_id = ? LIMIT 1",
          [retailerId]
        );

        const isAlreadyPaid = retailer.payment_status === "Paid" && retailer.status === "Active" && existingCoupons.length > 0;
        if (isAlreadyPaid) {
          // Verify that authoritative registration invoice is fully paid
          const existingInv = await findAuthoritativeRegistrationInvoice(
            connection,
            retailerId,
            retailer.package_id,
            Number(retailer.event_fees || 0)
          );
          if (existingInv && (existingInv.balance > 0 || existingInv.paid < existingInv.grand_total)) {
            await connection.query(
              "UPDATE invoices SET paid = grand_total, balance = 0.00, date = NOW() WHERE id = ?",
              [existingInv.id]
            );
          }
          await connection.commit();
          return res.json({ success: true, message: "Payment status updated", alreadyPaid: true });
        }

        // 2. Resolve package details & authoritative pricing
        let pkg = null;
        if (retailer.package_id) {
          const [pkgRows]: any = await connection.query(
            "SELECT * FROM event_packages WHERE id = ?",
            [retailer.package_id]
          );
          if (pkgRows.length > 0) pkg = pkgRows[0];
        }
        // Legacy fallback for historical records where package_id is null
        if (!pkg && retailer.event_fees) {
          const [pkgRows]: any = await connection.query(
            "SELECT * FROM event_packages WHERE registration_base_fee = ? LIMIT 1",
            [retailer.event_fees]
          );
          if (pkgRows.length > 0) pkg = pkgRows[0];
        }

        const fee = pkg ? Number(pkg.registration_base_fee) : Number(retailer.event_fees || 0);
        const gstRate = pkg ? (pkg.gst_applicable ? Number(pkg.gst_rate) : 0) : 18;
        const gst = Math.round((fee * gstRate) / 100);
        const grandTotal = fee + gst;
        const isUnlimited = pkg ? Boolean(pkg.is_unlimited_coupons) : (fee >= 200000);
        const couponCount = pkg
          ? (isUnlimited ? (pkg.coupon_count > 0 ? pkg.coupon_count : 3333) : Number(pkg.coupon_count))
          : (fee === 11000 ? 40 : fee === 21000 ? 105 : fee === 51000 ? 340 : fee === 100000 ? 1000 : fee === 150000 ? 2000 : fee >= 200000 ? 3333 : Math.floor(fee / 200));

        // 3. Authoritative Invoice Lookup (BEFORE setting paid - NO premature update!)
        const existingInv = await findAuthoritativeRegistrationInvoice(
          connection,
          retailerId,
          pkg ? pkg.id : retailer.package_id,
          fee,
          grandTotal
        );

        let invoiceId = 0;
        let invoiceNo = '';

        if (existingInv) {
          invoiceId = existingInv.id;
          invoiceNo = existingInv.invoice_no;
          await connection.query(
            "UPDATE invoices SET paid = grand_total, balance = 0.00, date = NOW() WHERE id = ?",
            [invoiceId]
          );
        } else {
          // Exactly ONE invoice created ONLY when no authoritative registration invoice exists
          invoiceNo = `INV-PMT-${Date.now().toString().slice(-6)}`;
          const invoiceQty = isUnlimited ? 999999 : (couponCount > 0 ? couponCount : 1);
          const [result]: any = await connection.query(
            `INSERT INTO invoices (invoice_no, retailer_id, date, qty, amount, total_amount, gst, grand_total, paid, balance, package_id) VALUES (?, ?, NOW(), ?, ?, ?, ?, ?, ?, 0.00, ?)`,
            [invoiceNo, retailerId, invoiceQty, fee, fee, gst, grandTotal, grandTotal, pkg ? pkg.id : null]
          );
          invoiceId = result.insertId;
        }

        // 4. Synchronize payment status in retailers and manual_retailer_payments
        await connection.query(
          "UPDATE manual_retailer_payments SET payment_status = 'Paid', reviewed_at = NOW() WHERE retailer_id = ? AND payment_status = 'Pending'",
          [retailerId]
        );
        await connection.query(
          "UPDATE retailers SET payment_status = 'Paid', status = 'Active' WHERE id = ?",
          [retailerId]
        );

        // 5. Generate Coupons if not already generated
        if (existingCoupons.length === 0 && couponCount > 0) {
          const retailerLocId = retailer.location_id || null;
          const lineage = await resolveHierarchyLineage(connection, retailer.bsm_id);

          const expiry = getExpiryDateIST(1);
          const couponsToInsert = [];
          const batchSet = new Set<string>();
          for (let i = 0; i < couponCount; i++) {
            const code = await generateUniqueCouponCode(connection, batchSet);
            couponsToInsert.push([
              code,
              code,
              expiry,
              'Standard',
              'Generated',
              invoiceId,
              retailerId,
              retailerLocId,
              lineage.bsm_id,
              lineage.zsm_id,
              lineage.rsm_id,
              lineage.asm_id
            ]);
          }
          if (couponsToInsert.length > 0) {
            await connection.query(
              `INSERT INTO coupons (id, serial_no, expiry, prize, status, invoice_id, retailer_id, location_id, bsm_id, zsm_id, rsm_id, asm_id) VALUES ?`,
              [couponsToInsert]
            );
          }
        }

        // 6. MLM Commission Logic (If Referred)
        if (retailer.referred_by && fee > 0 && invoiceNo) {
          const [commRows]: any = await connection.query(
            'SELECT id FROM commissions WHERE retailer_id = ? AND invoice_no = ?',
            [retailerId, invoiceNo]
          );
          if (!commRows || commRows.length === 0) {
            let currentRef = retailer.referred_by;
            let uplineDistance = 1;

            const [settingsRows]: any = await connection.query(
              'SELECT level, percentage FROM commission_settings ORDER BY level ASC'
            );
            const commissionRates: Record<number, number> = {};
            for (const r of settingsRows) {
              commissionRates[r.level] = parseFloat(r.percentage);
            }
            const defaultRates: Record<number, number> = { 1: 20, 2: 5, 3: 3, 4: 2 };

            while (currentRef && uplineDistance <= 4) {
              const [uplineRows]: any = await connection.query(
                'SELECT id, referred_by FROM retailers WHERE retailer_ref_id = ?',
                [currentRef]
              );
              if (!uplineRows || uplineRows.length === 0) break;

              const upline = uplineRows[0];
              const pct = commissionRates[uplineDistance] || defaultRates[uplineDistance] || 0;

              if (pct > 0) {
                const commAmount = (fee * pct) / 100;
                await connection.query(
                  `INSERT INTO commissions 
                    (retailer_id, invoice_no, earned_by_id, level_earned, percentage, amount, status)
                   VALUES (?, ?, ?, ?, ?, ?, 'Paid')`,
                  [retailerId, invoiceNo, upline.id, uplineDistance, pct, commAmount]
                );
              }
              currentRef = upline.referred_by;
              uplineDistance++;
            }
          }
        }

        await connection.commit();
        res.json({ success: true, message: "Payment status updated" });
      } catch (err) {
        await connection.rollback();
        console.error("PUT /api/retailers/:id/payment error:", err);
        res.status(500).json({ error: "Failed to update payment status" });
      } finally {
        connection.release();
      }
    }
  );

  // Unified Manual Payment Approval Endpoint (ADMIN ONLY)
  app.post("/api/admin/retailers/:id/approve-payment", authenticateHierarchyOrAdmin(pool), checkOperationsNotPaused, async (req: any, res: any) => {
    try {
      const reviewer = req.hierarchyUser;
      if (!reviewer || reviewer.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: "Forbidden: Only Admin is authorized to approve manual payments.",
          message: "Forbidden: Only Admin is authorized to approve manual payments."
        });
      }

      const retailerId = parseInt(req.params.id, 10);
      const reviewerRole = 'ADMIN';
      const reviewerId = Number(reviewer.id);

      const result = await approveManualRetailerPayment(pool, {
        retailerId,
        reviewerId,
        reviewerRole
      });

      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Manual payment approval route error:", err);
      return res.status(500).json({ success: false, error: "Internal server error during approval." });
    }
  });

  // Unified Manual Payment Rejection Endpoint (ADMIN ONLY)
  app.post("/api/admin/retailers/:id/reject-payment", authenticateHierarchyOrAdmin(pool), async (req: any, res: any) => {
    try {
      const reviewer = req.hierarchyUser;
      if (!reviewer || reviewer.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: "Forbidden: Only Admin is authorized to reject manual payments.",
          message: "Forbidden: Only Admin is authorized to reject manual payments."
        });
      }

      const retailerId = parseInt(req.params.id, 10);
      const reviewerRole = 'ADMIN';
      const reviewerId = Number(reviewer.id);
      const rejectionReason = req.body.rejection_reason || req.body.reason;

      if (!rejectionReason) {
        return res.status(400).json({ success: false, error: "Rejection reason is mandatory." });
      }

      const result = await rejectManualRetailerPayment(pool, {
        retailerId,
        reviewerId,
        reviewerRole,
        rejectionReason
      });

      if (!result.success) {
        return res.status(result.statusCode || 400).json(result);
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Manual payment rejection route error:", err);
      return res.status(500).json({ success: false, error: "Internal server error during rejection." });
    }
  });

  // =========================================================================
  // DYNAMIC EVENT PACKAGES API ENDPOINTS
  // =========================================================================

  // Public: Fetch active event packages for retailer registration
  app.get("/api/event-packages", async (req, res) => {
    try {
      const [rows]: any = await pool.query(
        `SELECT id, name, registration_base_fee, coupon_count, is_unlimited_coupons,
                  single_coupon_price, gst_applicable, gst_rate, is_popular, display_order, status
           FROM event_packages
           WHERE status = 'Active'
           ORDER BY display_order ASC, id ASC`
      );
      res.json(rows);
    } catch (err) {
      console.error("Failed to fetch active event packages:", err);
      res.status(500).json({ error: "Failed to fetch event packages" });
    }
  });

  // Admin: Fetch all event packages (Active & Inactive)
  app.get("/api/admin/event-packages", authenticateToken, async (req, res) => {
    try {
      const [rows]: any = await pool.query(
        `SELECT id, name, registration_base_fee, coupon_count, is_unlimited_coupons,
                  single_coupon_price, gst_applicable, gst_rate, is_popular, display_order, status,
                  created_at, updated_at
           FROM event_packages
           ORDER BY display_order ASC, id ASC`
      );
      res.json(rows);
    } catch (err) {
      console.error("Failed to fetch admin event packages:", err);
      res.status(500).json({ error: "Failed to fetch event packages" });
    }
  });

  // Admin: Create new event package
  app.post("/api/admin/event-packages", authenticateToken, async (req, res) => {
    try {
      const {
        name,
        registration_base_fee,
        coupon_count,
        is_unlimited_coupons,
        single_coupon_price,
        gst_applicable,
        gst_rate,
        is_popular,
        display_order,
        status
      } = req.body;

      if (!name || typeof name !== 'string' || name.trim().length === 0) {
        return res.status(400).json({ error: "Package name is required." });
      }
      if (registration_base_fee === undefined || registration_base_fee === null || isNaN(Number(registration_base_fee)) || Number(registration_base_fee) < 0) {
        return res.status(400).json({ error: "Registration base fee must be a valid non-negative number." });
      }
      if (coupon_count === undefined || coupon_count === null || isNaN(Number(coupon_count)) || Number(coupon_count) < 0) {
        return res.status(400).json({ error: "Coupon count must be a valid non-negative integer." });
      }
      if (single_coupon_price === undefined || single_coupon_price === null || isNaN(Number(single_coupon_price)) || Number(single_coupon_price) < 0) {
        return res.status(400).json({ error: "Single coupon price must be a valid non-negative number." });
      }
      if (gst_rate === undefined || gst_rate === null || isNaN(Number(gst_rate)) || Number(gst_rate) < 0) {
        return res.status(400).json({ error: "GST rate must be a valid non-negative number." });
      }

      const packageStatus = status === 'Inactive' ? 'Inactive' : 'Active';
      const isUnlimited = Boolean(is_unlimited_coupons) ? 1 : 0;
      const isPopular = Boolean(is_popular) ? 1 : 0;
      const gstApplicable = (gst_applicable === undefined || gst_applicable === null) ? 1 : (Boolean(gst_applicable) ? 1 : 0);
      const order = display_order !== undefined && !isNaN(Number(display_order)) ? Number(display_order) : 0;

      const [result]: any = await pool.query(
        `INSERT INTO event_packages
           (name, registration_base_fee, coupon_count, is_unlimited_coupons, single_coupon_price, gst_applicable, gst_rate, is_popular, display_order, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          name.trim(),
          Number(registration_base_fee),
          Math.floor(Number(coupon_count)),
          isUnlimited,
          Number(single_coupon_price),
          gstApplicable,
          Number(gst_rate),
          isPopular,
          order,
          packageStatus
        ]
      );

      const [created]: any = await pool.query('SELECT * FROM event_packages WHERE id = ?', [result.insertId]);
      res.status(201).json({ success: true, package: created[0] });
    } catch (err) {
      console.error("Failed to create event package:", err);
      res.status(500).json({ error: "Failed to create event package." });
    }
  });

  // Admin: Edit existing event package
  app.put("/api/admin/event-packages/:id", authenticateToken, async (req, res) => {
    try {
      const packageId = Number(req.params.id);
      if (!packageId || isNaN(packageId)) {
        return res.status(400).json({ error: "Invalid package ID." });
      }

      const [existing]: any = await pool.query('SELECT id FROM event_packages WHERE id = ?', [packageId]);
      if (existing.length === 0) {
        return res.status(404).json({ error: "Package not found." });
      }

      const {
        name,
        registration_base_fee,
        coupon_count,
        is_unlimited_coupons,
        single_coupon_price,
        gst_applicable,
        gst_rate,
        is_popular,
        display_order,
        status
      } = req.body;

      if (!name || typeof name !== 'string' || name.trim().length === 0) {
        return res.status(400).json({ error: "Package name is required." });
      }
      if (registration_base_fee === undefined || registration_base_fee === null || isNaN(Number(registration_base_fee)) || Number(registration_base_fee) < 0) {
        return res.status(400).json({ error: "Registration base fee must be a valid non-negative number." });
      }
      if (coupon_count === undefined || coupon_count === null || isNaN(Number(coupon_count)) || Number(coupon_count) < 0) {
        return res.status(400).json({ error: "Coupon count must be a valid non-negative integer." });
      }
      if (single_coupon_price === undefined || single_coupon_price === null || isNaN(Number(single_coupon_price)) || Number(single_coupon_price) < 0) {
        return res.status(400).json({ error: "Single coupon price must be a valid non-negative number." });
      }
      if (gst_rate === undefined || gst_rate === null || isNaN(Number(gst_rate)) || Number(gst_rate) < 0) {
        return res.status(400).json({ error: "GST rate must be a valid non-negative number." });
      }

      const packageStatus = status === 'Inactive' ? 'Inactive' : 'Active';
      const isUnlimited = Boolean(is_unlimited_coupons) ? 1 : 0;
      const isPopular = Boolean(is_popular) ? 1 : 0;
      const gstApplicable = (gst_applicable === undefined || gst_applicable === null) ? 1 : (Boolean(gst_applicable) ? 1 : 0);
      const order = display_order !== undefined && !isNaN(Number(display_order)) ? Number(display_order) : 0;

      await pool.query(
        `UPDATE event_packages
           SET name = ?, registration_base_fee = ?, coupon_count = ?, is_unlimited_coupons = ?,
               single_coupon_price = ?, gst_applicable = ?, gst_rate = ?, is_popular = ?,
               display_order = ?, status = ?
           WHERE id = ?`,
        [
          name.trim(),
          Number(registration_base_fee),
          Math.floor(Number(coupon_count)),
          isUnlimited,
          Number(single_coupon_price),
          gstApplicable,
          Number(gst_rate),
          isPopular,
          order,
          packageStatus,
          packageId
        ]
      );

      const [updated]: any = await pool.query('SELECT * FROM event_packages WHERE id = ?', [packageId]);
      res.json({ success: true, package: updated[0] });
    } catch (err) {
      console.error("Failed to update event package:", err);
      res.status(500).json({ error: "Failed to update event package." });
    }
  });

  // Admin: Toggle status of event package (Active <-> Inactive)
  app.patch("/api/admin/event-packages/:id/status", authenticateToken, async (req, res) => {
    try {
      const packageId = Number(req.params.id);
      if (!packageId || isNaN(packageId)) {
        return res.status(400).json({ error: "Invalid package ID." });
      }

      const [existing]: any = await pool.query('SELECT id, status FROM event_packages WHERE id = ?', [packageId]);
      if (existing.length === 0) {
        return res.status(404).json({ error: "Package not found." });
      }

      const targetStatus = req.body.status
        ? (req.body.status === 'Active' ? 'Active' : 'Inactive')
        : (existing[0].status === 'Active' ? 'Inactive' : 'Active');

      await pool.query('UPDATE event_packages SET status = ? WHERE id = ?', [targetStatus, packageId]);
      const [updated]: any = await pool.query('SELECT * FROM event_packages WHERE id = ?', [packageId]);
      res.json({ success: true, package: updated[0] });
    } catch (err) {
      console.error("Failed to toggle package status:", err);
      res.status(500).json({ error: "Failed to toggle package status." });
    }
  });

  const authenticateAdminOrZsm = (req: any, res: any, next: any) => {
    const authHeader = req.headers['authorization'];
    const token = (authHeader && authHeader.split(' ')[1]) || (typeof req.query?.token === 'string' ? req.query.token : undefined);
    if (!token) {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_MISSING',
        error: 'Unauthorized: Authentication token required',
        message: 'Unauthorized: Authentication token required'
      });
    }

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
      if (err) {
        if (err?.name === 'TokenExpiredError') {
          return res.status(401).json({
            success: false,
            code: 'TOKEN_EXPIRED',
            error: 'Unauthorized: Token has expired',
            message: 'Your session has expired. Please log in again.'
          });
        }
        return res.status(401).json({
          success: false,
          code: 'INVALID_TOKEN',
          error: 'Unauthorized: Invalid or expired token',
          message: 'Invalid or expired token'
        });
      }
      const role = (user?.role || '').toLowerCase();
      if (role !== 'admin' && role !== 'zsm') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: `Forbidden: Admin or ${levelLabel('ZSM')} role required`,
          message: `Forbidden: Admin or ${levelLabel('ZSM')} role required`
        });
      }
      req.user = user;
      next();
    });
  };

  // Helper: Retrieve Location-Wise Event Package Purchases Summary Data
  async function getLocationPackageSummaryData(queryParams: any, scope?: { isScoped: boolean; zsmUser?: any }) {
    const search = typeof queryParams.search === 'string' ? queryParams.search.trim() : '';
    const paymentStatusParam = typeof queryParams.payment_status === 'string' ? queryParams.payment_status.trim().toLowerCase() : 'all';

    // 1. Fetch all packages ordered by display_order ASC, id ASC
    const [packages]: any = await pool.query(
      `SELECT id, name, registration_base_fee, coupon_count, is_unlimited_coupons,
              single_coupon_price, gst_applicable, gst_rate, is_popular, display_order, status
       FROM event_packages
       ORDER BY display_order ASC, id ASC`
    );

    const isScoped = Boolean(scope && scope.isScoped && scope.zsmUser);
    const scopedZsmId = isScoped && scope?.zsmUser ? Number(scope.zsmUser.id) : null;

    // 2. Fetch authoritative locations
    let locations: any[] = [];
    if (isScoped) {
      // Authoritative: fetch strictly active locations assigned to this ZSM via locations.zsm_id
      const [locRows]: any = await pool.query(
        `SELECT l.id, l.location_name, l.display_order, l.zsm_id, z.name AS zsm_name
         FROM locations l
         LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
         WHERE l.status = 'active' AND l.zsm_id = ?
         ORDER BY l.display_order ASC, l.location_name ASC`,
        [scopedZsmId]
      );
      locations = locRows || [];
    } else {
      // Global Admin view: fetch all active locations with their mapped ZSM
      const [locRows]: any = await pool.query(
        `SELECT l.id, l.location_name, l.display_order, l.zsm_id, z.name AS zsm_name
         FROM locations l
         LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
         WHERE l.status = 'active'
         ORDER BY l.display_order ASC, l.location_name ASC`
      );
      locations = locRows || [];
    }

    // 3. Build aggregation query: count package purchases by retailer location
    let whereClauses: string[] = ["r.role = 'Retailer'", "r.package_id IS NOT NULL"];
    let params: any[] = [];

    if (paymentStatusParam === 'paid') {
      whereClauses.push("r.payment_status IN ('Paid', 'Success')");
    }

    if (isScoped) {
      // Authoritative: filter strictly by locations.zsm_id of the retailer's location
      whereClauses.push("loc.zsm_id = ?");
      params.push(scopedZsmId);
    }

    const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const [purchases]: any = await pool.query(
      `SELECT 
         r.location_id,
         r.package_id,
         COUNT(DISTINCT r.id) AS retailer_count
       FROM retailers r
       JOIN locations loc ON r.location_id = loc.id
       ${whereSQL}
       GROUP BY r.location_id, r.package_id`,
      params
    );

    // 4. Pivot into fast lookup map: matrix[location_id][package_id] = count
    const matrix: Record<string, Record<number, number>> = {};
    for (const row of purchases) {
      const locKey = row.location_id === null || row.location_id === undefined ? 'unassigned' : String(row.location_id);
      if (!matrix[locKey]) matrix[locKey] = {};
      matrix[locKey][Number(row.package_id)] = Number(row.retailer_count || 0);
    }

    // For Global view ONLY: check if any retailers have NULL location_id or reference non-existent location
    if (!isScoped) {
      let unassignedWhere = ["r.role = 'Retailer'", "r.package_id IS NOT NULL", "(r.location_id IS NULL OR loc.id IS NULL)"];
      let unassignedParams: any[] = [];
      if (paymentStatusParam === 'paid') {
        unassignedWhere.push("r.payment_status IN ('Paid', 'Success')");
      }
      const [unassignedPurchases]: any = await pool.query(
        `SELECT 
           r.package_id,
           COUNT(DISTINCT r.id) AS retailer_count
         FROM retailers r
         LEFT JOIN locations loc ON r.location_id = loc.id
         WHERE ${unassignedWhere.join(' AND ')}
         GROUP BY r.package_id`,
        unassignedParams
      );

      for (const row of unassignedPurchases) {
        if (!matrix['unassigned']) matrix['unassigned'] = {};
        matrix['unassigned'][Number(row.package_id)] = Number(row.retailer_count || 0);
      }
    }

    // 5. Build location rows
    const locationRows: any[] = [];
    for (const loc of locations) {
      const locKey = String(loc.id);
      const pkgCounts: Record<string, number> = {};
      let locAllPackages = 0;
      let locAllCoupons = 0;

      for (const p of packages) {
        const count = (matrix[locKey] && matrix[locKey][p.id]) ? matrix[locKey][p.id] : 0;
        pkgCounts[String(p.id)] = count;
        locAllPackages += count;
        locAllCoupons += count * Number(p.coupon_count || 0);
      }

      locationRows.push({
        location_id: loc.id,
        location_name: loc.location_name,
        display_order: loc.display_order,
        zsm_id: loc.zsm_id ? Number(loc.zsm_id) : null,
        zsm_name: loc.zsm_name ? String(loc.zsm_name) : (loc.zsm_id ? null : 'Unmapped'),
        package_counts: pkgCounts,
        all_packages: locAllPackages,
        all_coupons: locAllCoupons
      });
    }

    // 6. In Global Admin view ONLY: If any retailers are unassigned to any location, show Unassigned Territory
    if (!isScoped && matrix['unassigned']) {
      const pkgCounts: Record<string, number> = {};
      let unassignedAllPackages = 0;
      let unassignedAllCoupons = 0;

      for (const p of packages) {
        const count = matrix['unassigned'][p.id] || 0;
        pkgCounts[String(p.id)] = count;
        unassignedAllPackages += count;
        unassignedAllCoupons += count * Number(p.coupon_count || 0);
      }

      if (unassignedAllPackages > 0) {
        locationRows.push({
          location_id: null,
          location_name: 'Unassigned Territory',
          display_order: 999999,
          zsm_id: null,
          zsm_name: 'Unmapped',
          package_counts: pkgCounts,
          all_packages: unassignedAllPackages,
          all_coupons: unassignedAllCoupons
        });
      }
    }

    // 7. Apply search filter if provided
    let matchingLocations = search
      ? locationRows.filter((l: any) => l.location_name.toLowerCase().includes(search.toLowerCase()))
      : locationRows;

    // 8. Apply only_purchases filter if requested
    const onlyPurchases = queryParams.only_purchases === 'true' || queryParams.only_purchases === '1';
    if (onlyPurchases) {
      matchingLocations = matchingLocations.filter((l: any) => l.all_packages > 0);
    }

    // 9. Calculate totals across ALL matching locations
    const totals = {
      package_counts: {} as Record<string, number>,
      all_packages: 0,
      all_coupons: 0
    };

    packages.forEach((p: any) => {
      totals.package_counts[String(p.id)] = 0;
    });

    for (const loc of matchingLocations) {
      for (const p of packages) {
        totals.package_counts[String(p.id)] += (loc.package_counts[String(p.id)] || 0);
      }
      totals.all_packages += loc.all_packages;
      totals.all_coupons += loc.all_coupons;
    }

    return {
      packages,
      matchingLocations,
      totals,
      search,
      onlyPurchases
    };
  }

  // Admin / ZSM: Location-Wise Event Package Purchases Summary JSON API
  app.get("/api/admin/event-packages/location-summary", authenticateAdminOrZsm, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
      }

      const data = await getLocationPackageSummaryData(req.query, scope);

      // Server-side pagination (default 25 per page, protected max 100)
      const parsedLimit = Math.min(100, Math.max(1, parseInt((req.query.limit || req.query.page_size) as string, 10) || 25));
      const parsedPage = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const totalLocations = data.matchingLocations.length;
      const totalPages = Math.ceil(totalLocations / parsedLimit) || 1;
      const isPaginate = req.query.paginate !== 'false';

      let returnedLocations = data.matchingLocations;
      if (isPaginate) {
        const startIndex = (parsedPage - 1) * parsedLimit;
        returnedLocations = data.matchingLocations.slice(startIndex, startIndex + parsedLimit);
      }

      res.json({
        success: true,
        packages: data.packages,
        locations: returnedLocations,
        pagination: {
          total: totalLocations,
          page: parsedPage,
          limit: parsedLimit,
          totalPages: totalPages,
          startIndex: totalLocations > 0 ? (parsedPage - 1) * parsedLimit + 1 : 0,
          endIndex: Math.min(parsedPage * parsedLimit, totalLocations)
        },
        totals: data.totals
      });
    } catch (err: any) {
      console.error("Failed to fetch location package summary:", err);
      res.status(500).json({ success: false, error: "Failed to fetch location package summary." });
    }
  });

  // Admin / ZSM: Download Location-Wise Event Packages PDF Report
  app.get("/api/admin/event-packages/pdf", authenticateAdminOrZsm, async (req: any, res: any) => {
    try {
      const userRole = (req.user?.role || '').toLowerCase();
      if (userRole !== 'admin' && userRole !== 'zsm') {
        return res.status(403).json({ success: false, error: `Admin or ${levelLabel('ZSM')} role required to download PDF.` });
      }

      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
      }

      const { packages, matchingLocations, totals, search, onlyPurchases } = await getLocationPackageSummaryData(req.query, scope);

      const { jsPDF } = await import("jspdf");
      const autoTableModule = await import("jspdf-autotable");
      const autoTable = (autoTableModule as any).default || autoTableModule;

      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 8;
      const usable = pageW - margin * 2; // 281 mm

      const NAVY: [number, number, number] = [11, 31, 58];
      const BLUE: [number, number, number] = [21, 85, 176];
      const AMBER: [number, number, number] = [253, 186, 40];
      const SKY: [number, number, number] = [96, 165, 250];
      const GREY: [number, number, number] = [170, 178, 189];
      const SOFT_BG: [number, number, number] = [248, 250, 252];
      const fmt = (n: any) => Number(n || 0).toLocaleString("en-IN");

      const normalizedPackages = packages.map((p: any) => {
        const key = String(p.id);
        const name = p.name;
        const cpn = Number(p.coupon_count || 0);
        return { key, id: p.id, name, cpn };
      });

      // ---- Title block ----
      doc.setFont("helvetica", "bold").setFontSize(14).setTextColor(...NAVY);
      const titleSuffix = scope.isScoped && scope.zsmUser ? ` - Diamond: ${scope.zsmUser.name} (#${scope.zsmUser.id})` : "";
      doc.text(`Location-Wise Package Purchases${titleSuffix}`, margin, 12);
      doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(100, 110, 125);
      doc.text("Authoritative count of retailers/shops that purchased each event package by territory location.", margin, 17);
      doc.text(
        `${normalizedPackages.length} Packages  |  ${matchingLocations.length} Locations  |  Generated ${formatISTDateTime(new Date())}`,
        pageW - margin,
        12,
        { align: "right" }
      );

      // ---- Columns ----
      const head = [
        [
          "Location Name",
          ...normalizedPackages.map((p: any) => `${p.name}\n${p.cpn > 0 ? `${p.cpn} cpn/pkg` : "Unlimited"}`),
          "All Packages\nTotal Shops",
          "All Coupons\nTotal Allocation",
        ],
      ];

      const body = matchingLocations.map((r: any) => {
        const locName = r.location_name || "";
        const counts = r.package_counts || {};
        const pkgCounts = normalizedPackages.map((p: any) => Number(counts[p.key] || 0));
        return [
          locName,
          ...pkgCounts,
          r.all_packages,
          r.all_coupons,
        ];
      });

      // Grand total row
      const sums = normalizedPackages.map((_: any, i: number) =>
        body.reduce((s: any, r: any) => s + Number(r[i + 1] || 0), 0)
      );
      const grandShops = body.reduce((s: any, r: any) => s + Number(r[normalizedPackages.length + 1] || 0), 0);
      const grandCoupons = body.reduce((s: any, r: any) => s + Number(r[normalizedPackages.length + 2] || 0), 0);
      const foot = [["Grand Total", ...sums, grandShops, fmt(grandCoupons)]];

      // ---- Widths ----
      const locW = 36;
      const totalW = 30;
      const pkgCount = Math.max(1, normalizedPackages.length);
      const pkgW = (usable - locW - totalW * 2) / pkgCount;

      const columnStyles: Record<number, any> = { 0: { cellWidth: locW, halign: "left", fontStyle: "bold" } };
      normalizedPackages.forEach((_: any, i: number) => { columnStyles[i + 1] = { cellWidth: pkgW, halign: "center" }; });
      columnStyles[normalizedPackages.length + 1] = { cellWidth: totalW, halign: "center", fontStyle: "bold" };
      columnStyles[normalizedPackages.length + 2] = { cellWidth: totalW, halign: "right", fontStyle: "bold" };

      const totalShopsCol = normalizedPackages.length + 1;
      const totalCouponsCol = normalizedPackages.length + 2;

      autoTable(doc, {
        head,
        body,
        foot,
        startY: 21,
        margin: { left: margin, right: margin, bottom: 12 },
        tableWidth: usable,
        theme: "plain",
        showHead: "everyPage", // header repeats on every page
        showFoot: "lastPage",
        styles: { font: "helvetica", fontSize: 7.5, cellPadding: { top: 1.3, bottom: 1.3, left: 2, right: 2 }, valign: "middle", textColor: NAVY, lineColor: [226, 232, 240], lineWidth: { bottom: 0.15 } },
        headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7.5, halign: "center", valign: "middle", cellPadding: 2 },
        footStyles: { fillColor: [232, 238, 247], textColor: NAVY, fontStyle: "bold", halign: "center" },
        alternateRowStyles: { fillColor: [252, 253, 254] },
        columnStyles,
        didParseCell: (d: any) => {
          const c = d.column.index;
          if (d.section === "head") {
            if (c === 0) d.cell.styles.halign = "left";
            if (c === totalCouponsCol) d.cell.styles.halign = "right";
            if (c === totalShopsCol) d.cell.styles.textColor = AMBER;
            if (c === totalCouponsCol) d.cell.styles.textColor = SKY;
          }
          if (d.section === "foot") {
            if (c === 0) d.cell.styles.halign = "left";
            if (c === totalCouponsCol) d.cell.styles.halign = "right";
          }
          if (d.section === "body") {
            // package counts: 0 -> light grey dash, >0 -> blue bold
            if (c >= 1 && c <= normalizedPackages.length) {
              if (Number(d.cell.raw) === 0) {
                d.cell.text = ["-"];
                d.cell.styles.textColor = GREY;
              } else {
                d.cell.styles.textColor = BLUE;
                d.cell.styles.fontStyle = "bold";
              }
            }
            if (c === totalShopsCol) d.cell.styles.textColor = [146, 64, 14];
            if (c === totalCouponsCol) {
              d.cell.text = [fmt(d.cell.raw)];
              d.cell.styles.textColor = BLUE;
            }
            if (c >= totalShopsCol) d.cell.styles.fillColor = SOFT_BG;
          }
        },
        didDrawPage: () => {
          const n = (doc as any).internal.getCurrentPageInfo().pageNumber;
          doc.setFontSize(7).setFont("helvetica", "normal").setTextColor(...GREY);
          doc.text(`Page ${n}`, pageW - margin, pageH - 5, { align: "right" });
          doc.text("Location-Wise Package Purchases", margin, pageH - 5);
        },
      });

      const pdfArrayBuffer = doc.output("arraybuffer");
      const result = Buffer.from(pdfArrayBuffer);
      const filename = "location-wise-package-purchases.pdf";

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Content-Length", String(result.length));
      return res.send(result);
    } catch (err: any) {
      console.error("Failed to generate location package PDF:", err);
      res.status(500).json({ success: false, error: "Failed to generate location package PDF." });
    }
  });

  app.get(
    "/api/admin/invoices",
    authenticateToken,
    async (req, res) => {
      try {
        const scope = await resolveDashboardDiamondScope(req, pool);
        if (scope.error) {
          return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
        }

        let whereClauses: string[] = ["i.invoice_no NOT LIKE 'INV-CUST-%'"];
        let params: any[] = [];

        if (scope.isScoped && scope.zsmUser) {
          const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(zsmPath);
        }

        const paymentModeParam = (req.query.payment_mode || req.query.paymentMode || '').toString().toLowerCase().trim();
        if (paymentModeParam === 'razorpay' || paymentModeParam === 'online') {
          whereClauses.push("(cp.payment_method = 'RAZORPAY' OR (cp.payment_method IS NULL AND r.payment_method = 'RAZORPAY'))");
        } else if (paymentModeParam === 'manual') {
          whereClauses.push("(cp.payment_method = 'MANUAL' OR (cp.payment_method IS NULL AND r.payment_method = 'MANUAL'))");
        }

        const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

        const [rows]: any =
          await pool.query(`
       SELECT
        i.id,
        i.invoice_no,
        i.date,
        i.amount,
        i.gst,
        i.grand_total,
        i.paid,
        r.shop_name,
        r.owner_name,
        r.gst_number AS retailer_gst,
        COALESCE(cp.payment_method, r.payment_method) AS payment_method,
        COALESCE(cp.payment_method, r.payment_method) AS payment_mode
      FROM invoices i
      LEFT JOIN retailers r
      ON r.id = i.retailer_id
      LEFT JOIN hierarchy_users bsm
      ON r.bsm_id = bsm.id
      LEFT JOIN coupon_purchases cp
      ON cp.invoice_id = i.id
      ${whereSQL}
      ORDER BY i.id DESC
      `, params);

        res.json(rows);

      } catch (err) {

        console.error(err);

        res.status(500).json({
          error: "Failed to fetch invoices"
        });

      }
    }
  );

  // Fetch invoices for a retailer or all invoices with search, filters & pagination
  app.get("/api/invoices", async (req, res) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
      }

      const retailer_id = req.query.retailer_id;
      let whereClauses: string[] = [];
      let params: any[] = [];

      whereClauses.push("invoices.invoice_no NOT LIKE 'INV-CUST-%'");

      if (scope.isScoped && scope.zsmUser) {
        const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
        whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
        params.push(zsmPath);
      }

      if (retailer_id) {
        whereClauses.push("invoices.retailer_id = ?");
        params.push(retailer_id);
      }

      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(invoices.invoice_no LIKE ? OR retailers.shop_name LIKE ? OR retailers.owner_name LIKE ? OR retailers.contact_no LIKE ?)");
        params.push(term, term, term, term);
      }

      // Date filter (half-open IST boundaries: >= start 00:00:00 AND < next-day 00:00:00)
      const invoiceDateFilter = buildISTDateFilter(req.query, 'invoices.date');
      if (invoiceDateFilter.sql) {
        whereClauses.push(invoiceDateFilter.sql.replace(/^\s*AND\s+/, ''));
        params.push(...invoiceDateFilter.params);
      }

      const paymentModeParam = (req.query.payment_mode || req.query.paymentMode || '').toString().toLowerCase().trim();
      if (paymentModeParam === 'razorpay' || paymentModeParam === 'online') {
        whereClauses.push("(cp.payment_method = 'RAZORPAY' OR (cp.payment_method IS NULL AND retailers.payment_method = 'RAZORPAY'))");
      } else if (paymentModeParam === 'manual') {
        whereClauses.push("(cp.payment_method = 'MANUAL' OR (cp.payment_method IS NULL AND retailers.payment_method = 'MANUAL'))");
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

      const isPaginated = req.query.page !== undefined || req.query.limit !== undefined;
      const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
      const rawLimit = parseInt(req.query.limit as string, 10);
      const limit = isNaN(rawLimit) || rawLimit < 1 ? 25 : Math.min(100, rawLimit);
      const offset = (page - 1) * limit;

      let total = 0;
      if (isPaginated) {
        const [countResult]: any = await pool.query(`
          SELECT COUNT(*) as total
          FROM invoices
          JOIN retailers ON invoices.retailer_id = retailers.id
          LEFT JOIN hierarchy_users bsm ON retailers.bsm_id = bsm.id
          LEFT JOIN coupon_purchases cp ON cp.invoice_id = invoices.id
          ${whereSQL}
        `, params);
        total = Number(countResult[0]?.total || 0);
      }

      let query = `
        SELECT
          invoices.id,
          invoices.invoice_no,
          invoices.date,
          invoices.qty,
          invoices.amount,
          invoices.total_amount,
          invoices.gst,
          invoices.grand_total,
          invoices.paid,
          invoices.balance,
          COALESCE(cp.payment_method, retailers.payment_method) AS payment_method,
          COALESCE(cp.payment_method, retailers.payment_method) AS payment_mode,
          retailers.id AS retailerId,
          retailers.shop_name AS retailer,
          retailers.contact_no,
          retailers.owner_name,
          retailers.address,
          retailers.city,
          retailers.taluka,
          retailers.district,
          retailers.state,
          retailers.pin AS retailer_pin,
          retailers.gst_number AS retailer_gst,
          retailers.gst_number
        FROM invoices
        JOIN retailers ON invoices.retailer_id = retailers.id
        LEFT JOIN hierarchy_users bsm ON retailers.bsm_id = bsm.id
        LEFT JOIN coupon_purchases cp ON cp.invoice_id = invoices.id
        ${whereSQL}
        ORDER BY invoices.id DESC
      `;

      let queryParams = [...params];
      if (isPaginated) {
        query += ` LIMIT ? OFFSET ?`;
        queryParams.push(limit, offset);
      }

      const [rows]: any = await pool.query(query, queryParams);

      if (isPaginated) {
        return res.json({
          success: true,
          count: rows.length,
          invoices: rows,
          pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1
          }
        });
      }

      res.json({
        success: true,
        count: rows.length,
        invoices: rows
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({
        success: false,
        message: "Failed to get invoices"
      });
    }
  });

  app.get(
    "/api/admin/invoices/:id",
    authenticateToken,
    async (req, res) => {
      try {
        const { id } = req.params;
        const scope = await resolveDashboardDiamondScope(req, pool);
        if (scope.error) {
          return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
        }

        const [rows]: any = await pool.query(
          `
        SELECT
          i.*,
          r.shop_name,
          r.owner_name,
          r.contact_no,
          r.address,
          r.gst_number AS retailer_gst,
          r.gst_number,
          bsm.path AS bsm_path,
          COALESCE(cp.payment_method, r.payment_method) AS payment_method,
          COALESCE(cp.payment_method, r.payment_method) AS payment_mode
        FROM invoices i
        LEFT JOIN retailers r
          ON r.id = i.retailer_id
        LEFT JOIN hierarchy_users bsm
          ON r.bsm_id = bsm.id
        LEFT JOIN coupon_purchases cp
          ON cp.invoice_id = i.id
        WHERE i.id = ?
        `,
          [id]
        );

        if (rows.length === 0) {
          return res.status(404).json({
            error: "Invoice not found"
          });
        }

        const inv = rows[0];
        if (scope.isScoped && scope.zsmUser) {
          const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
          if (!inv.bsm_path || !inv.bsm_path.startsWith(zsmPath)) {
            return res.status(403).json({
              success: false,
              error: "Access denied. Invoice does not belong to selected Diamond scope."
            });
          }
        }

        res.json(inv);

      } catch (err) {
        console.error(err);

        res.status(500).json({
          error: "Failed to fetch invoice"
        });
      }
    }
  );
  function drawRupeeSymbol(doc: any, x: number, y: number, size = 10, color = "#000000") {
    doc.save();
    doc.translate(x, y);
    const scale = size / 16;
    doc.scale(scale);
    doc.strokeColor(color).lineWidth(1.6).lineCap("round").lineJoin("round");
    doc.moveTo(0, 1.5).lineTo(12, 1.5).stroke();
    doc.moveTo(0, 5.5).lineTo(10, 5.5).stroke();
    doc.moveTo(2.5, 1.5).lineTo(2.5, 9.5).bezierCurveTo(7.5, 9.5, 7.5, 1.5, 2.5, 1.5).stroke();
    doc.moveTo(4, 9).lineTo(11, 15).stroke();
    doc.restore();
  }

  function buildAddressString(invoice: any): string {
    const parts = [
      invoice.address,
      invoice.taluka,
      invoice.city,
      invoice.district,
      invoice.state
    ].filter(Boolean);
    let str = parts.join(", ");
    if (invoice.retailer_pin) str += ` - ${invoice.retailer_pin}`;
    return str || "-";
  }

  let cachedLogoBuffer: Buffer | null = null;
  async function getLogoBuffer(): Promise<Buffer | null> {
    if (cachedLogoBuffer) return cachedLogoBuffer;
    const candidateLogos = [
      path.resolve(process.cwd(), "public/logo2.png"),
      path.resolve(process.cwd(), "dist/logo2.png"),
      path.resolve(process.cwd(), "logo2.png")
    ];
    for (const c of candidateLogos) {
      if (fs.existsSync(c)) {
        try {
          const raw = fs.readFileSync(c);
          cachedLogoBuffer = await sharp(raw)
            .resize(300, 300, { fit: "inside" })
            .png({ quality: 90, compressionLevel: 9 })
            .toBuffer();
          return cachedLogoBuffer;
        } catch (e) {
          try {
            cachedLogoBuffer = fs.readFileSync(c);
            return cachedLogoBuffer;
          } catch (_) { }
        }
      }
    }
    return null;
  }

  // Authoritative Proper Tax Invoice PDF Generator (matching Admin InvoiceTemplate UI)
  function renderProperInvoicePage(doc: any, invoice: any, logoImg?: any) {
    // Page is A4: 595.28 x 841.89 pt
    const startX = 28;
    const startY = 28;
    const contentWidth = 539.28;
    const padX = startX + 16;
    const padW = contentWidth - 32;

    // Calculate dynamic height for Section 2 (Client & Invoice Details) based on address text wrapping
    const splitX = padX + Math.round(padW * 0.65); // 65% split (~374 pt)
    const leftColW = splitX - padX;
    const leftInnerPad = 8;
    const leftAvailW = leftColW - (leftInnerPad * 2);

    const addressStr = buildAddressString(invoice);

    doc.font("Helvetica-Bold").fontSize(8);
    const addrLabel = "Address : ";
    const addrLabelW = doc.widthOfString(addrLabel);
    const addrValW = leftAvailW - addrLabelW;

    doc.font("Helvetica").fontSize(8);
    const addrHeight = doc.heightOfString(addressStr, {
      width: addrValW,
      lineGap: 1.5
    });

    const topPad = 7;
    const bottomPad = 7;
    const row1H = 11;
    const gap1 = 3;
    const gap2 = 3;
    const row3H = 11;
    const requiredLeftH = topPad + row1H + gap1 + addrHeight + gap2 + row3H + bottomPad;
    const infoBoxH = Math.max(56, Math.ceil(requiredLeftH));

    // Base card height is 610; expand if infoBoxH exceeds baseline 56
    const cardHeight = 610 + Math.max(0, infoBoxH - 56);

    // 1. Outer Card Box with rounded border matching UI
    doc.save();
    doc.lineWidth(1.2).strokeColor("#000000");
    doc.roundedRect(startX, startY, contentWidth, cardHeight, 10).stroke();
    doc.restore();

    let curY = startY + 16;

    // -------------------------------------------------------------
    // SECTION 1: TOP HEADER ROW
    // -------------------------------------------------------------
    const headerHeight = 78;

    // Left: Logo
    if (logoImg) {
      try {
        doc.image(logoImg, padX + 5, curY, { width: 72, fit: [72, 72] });
      } catch (imgErr) {
        console.warn("Could not render logo image:", imgErr);
      }
    } else {
      const candidateLogos = [
        path.resolve(process.cwd(), "public/logo2.png"),
        path.resolve(process.cwd(), "dist/logo2.png"),
        path.resolve(process.cwd(), "logo2.png")
      ];
      let logoPath: string | null = null;
      for (const c of candidateLogos) {
        if (fs.existsSync(c)) {
          logoPath = c;
          break;
        }
      }
      if (logoPath) {
        try {
          doc.image(logoPath, padX + 5, curY, { width: 72, fit: [72, 72] });
        } catch (imgErr) {
          console.warn("Could not render logo image:", imgErr);
        }
      }
    }

    // Center: Company Information
    const centerX = padX + 90;
    const centerW = padW - 90 - 95;

    doc.font("Helvetica-Bold").fontSize(14).fillColor("#DC2626")
      .text("DHANLAKSHMI MAHAEVENTS", centerX, curY + 2, { width: centerW, align: "center" });

    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#1F2937")
      .text("Akluj ta.malshiras districts Solapur", centerX, curY + 20, { width: centerW, align: "center" })
      .text("GSTIN : 27CCWPB4315H1ZI", centerX, curY + 31, { width: centerW, align: "center" })
      .text("E-MAIL : dhanlkshmimahaevents@gmail.com", centerX, curY + 42, { width: centerW, align: "center" })
      .text("Mo no : 9604025645", centerX, curY + 53, { width: centerW, align: "center" });

    // Right: Tax Invoice Box
    const taxBoxW = 88;
    const taxBoxH = 24;
    const taxBoxX = padX + padW - taxBoxW;
    const taxBoxY = curY + 4;

    doc.save();
    doc.lineWidth(1).strokeColor("#000000");
    doc.rect(taxBoxX, taxBoxY, taxBoxW, taxBoxH).stroke();
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#000000")
      .text("TAX INVOICE", taxBoxX, taxBoxY + 7, { width: taxBoxW, align: "center" });
    doc.restore();

    // Bottom border line for header
    curY += headerHeight;
    doc.save();
    doc.lineWidth(1.5).strokeColor("#000000");
    doc.moveTo(padX, curY).lineTo(padX + padW, curY).stroke();
    doc.restore();

    curY += 10;

    // -------------------------------------------------------------
    // SECTION 2: CLIENT & INVOICE INFO BOX (FIXED DYNAMIC LAYOUT)
    // -------------------------------------------------------------
    const leftTextX = padX + leftInnerPad;
    const rightTextX = splitX + 8;
    const rightAvailW = (padX + padW) - splitX - 16;

    doc.save();
    doc.lineWidth(1.5).strokeColor("#000000");
    doc.rect(padX, curY, padW, infoBoxH).stroke();
    doc.moveTo(splitX, curY).lineTo(splitX, curY + infoBoxH).stroke();
    doc.restore();

    // Left Column Details
    const owner = invoice.owner_name || invoice.retailer || "-";
    const shop = invoice.shop_name || invoice.retailer || "-";
    const clientName = `${owner} (${shop})`;
    const gstinStr = invoice.retailer_gst || invoice.gst_number || "N/A";

    // 1. Client Name
    const line1Y = curY + topPad;
    doc.font("Helvetica-Bold").fontSize(8);
    const clientLabel = "Client Name :- ";
    const clientLabelW = doc.widthOfString(clientLabel);
    const clientValW = leftAvailW - clientLabelW;

    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1F2937")
      .text(clientLabel, leftTextX, line1Y, { width: clientLabelW, lineBreak: false });
    doc.font("Helvetica").fontSize(8).fillColor("#1F2937")
      .text(clientName, leftTextX + clientLabelW, line1Y, { width: clientValW, lineBreak: false, ellipsis: true });

    // 2. Address (Wrapped cleanly inside left column boundaries)
    const line2Y = line1Y + row1H + gap1;
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1F2937")
      .text(addrLabel, leftTextX, line2Y, { width: addrLabelW, lineBreak: false });
    doc.font("Helvetica").fontSize(8).fillColor("#374151")
      .text(addressStr, leftTextX + addrLabelW, line2Y, {
        width: addrValW,
        lineGap: 1.5,
        align: "left"
      });

    // 3. GSTIN No (Positioned dynamically below wrapped address)
    const line3Y = line2Y + addrHeight + gap2;
    const gstLabel = "GSTIN No : ";
    doc.font("Helvetica-Bold").fontSize(8);
    const gstLabelW = doc.widthOfString(gstLabel);
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1F2937")
      .text(gstLabel, leftTextX, line3Y, { width: gstLabelW, lineBreak: false });
    doc.font("Helvetica").fontSize(8).fillColor("#1F2937")
      .text(gstinStr, leftTextX + gstLabelW, line3Y, { width: leftAvailW - gstLabelW, lineBreak: false });

    // Right Column Details (Completely independent from left address)
    const invoiceNo = invoice.invoice_no || "-";
    const invoiceDate = invoice.date ? formatISTDate(invoice.date) : "-";

    const rightLine1Y = curY + topPad;
    const invNoLabel = "Invoice No : ";
    doc.font("Helvetica-Bold").fontSize(8);
    const invNoLabelW = doc.widthOfString(invNoLabel);
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1F2937")
      .text(invNoLabel, rightTextX, rightLine1Y, { width: invNoLabelW, lineBreak: false });
    doc.font("Helvetica").fontSize(8).fillColor("#1F2937")
      .text(invoiceNo, rightTextX + invNoLabelW, rightLine1Y, { width: rightAvailW - invNoLabelW, lineBreak: false });

    const rightLine2Y = rightLine1Y + row1H + 5;
    const invDateLabel = "Invoice Date : ";
    doc.font("Helvetica-Bold").fontSize(8);
    const invDateLabelW = doc.widthOfString(invDateLabel);
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1F2937")
      .text(invDateLabel, rightTextX, rightLine2Y, { width: invDateLabelW, lineBreak: false });
    doc.font("Helvetica").fontSize(8).fillColor("#1F2937")
      .text(invoiceDate, rightTextX + invDateLabelW, rightLine2Y, { width: rightAvailW - invDateLabelW, lineBreak: false });

    curY += infoBoxH + 10;

    // -------------------------------------------------------------
    // SECTION 3: GOODS / SERVICES TABLE
    // -------------------------------------------------------------
    const colWidths = [36, 235, 60, 40, 68, 68]; // Sum = 507 = padW
    const tableHeaderH = 20;
    const tableBodyH = 100;
    const tableTotalH = tableHeaderH + tableBodyH;

    // Header Background
    doc.save();
    doc.fillColor("#F9FAFB").rect(padX, curY, padW, tableHeaderH).fill();
    doc.restore();

    // Table Outer Border
    doc.save();
    doc.lineWidth(1.5).strokeColor("#000000");
    doc.rect(padX, curY, padW, tableTotalH).stroke();
    doc.moveTo(padX, curY + tableHeaderH).lineTo(padX + padW, curY + tableHeaderH).stroke();

    // Vertical Column Dividers
    let colX = padX;
    for (let i = 0; i < colWidths.length - 1; i++) {
      colX += colWidths[i];
      doc.moveTo(colX, curY).lineTo(colX, curY + tableTotalH).stroke();
    }
    doc.restore();

    // Table Header Labels
    const colTitles = ["Sr No", "Description of Goods", "SAC Code", "Qty", "Rate", "Amount"];
    colX = padX;
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#000000");
    for (let i = 0; i < colTitles.length; i++) {
      const align = (i === 0 || i === 2 || i === 3) ? "center" : (i === 1 ? "left" : "right");
      const xPad = (i === 1) ? 6 : (i >= 4 ? -8 : 0);
      doc.text(colTitles[i], colX + xPad, curY + 6, { width: colWidths[i] - (i === 1 ? 12 : 0), align });
      colX += colWidths[i];
    }

    // Table Body Row
    const bodyY = curY + tableHeaderH + 8;
    const baseAmt = parseFloat(invoice.amount || 0).toFixed(2);

    // Sr No
    doc.font("Helvetica").fontSize(8).fillColor("#000000")
      .text("1", padX, bodyY, { width: colWidths[0], align: "center" });

    // Description
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1F2937")
      .text("Event Management Marketing, Promotion, Advertising Charges", padX + colWidths[0] + 6, bodyY, {
        width: colWidths[1] - 12,
        lineGap: 3
      });

    // SAC Code
    doc.font("Helvetica").fontSize(8).fillColor("#000000")
      .text("998396", padX + colWidths[0] + colWidths[1], bodyY, { width: colWidths[2], align: "center" });

    // Qty
    doc.text("1", padX + colWidths[0] + colWidths[1] + colWidths[2], bodyY, { width: colWidths[3], align: "center" });

    // Rate & Amount with Vector Rupee Symbol directly adjacent to the number
    const rateColX = padX + colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3];
    const amtColX = rateColX + colWidths[4];

    doc.font("Helvetica").fontSize(8);
    const numW = doc.widthOfString(baseAmt);

    const rateNumX = rateColX + colWidths[4] - numW - 8;
    drawRupeeSymbol(doc, rateNumX - 9, bodyY - 1, 7.5, "#000000");
    doc.fillColor("#000000").text(baseAmt, rateNumX, bodyY);

    const amtNumX = amtColX + colWidths[5] - numW - 8;
    drawRupeeSymbol(doc, amtNumX - 9, bodyY - 1, 7.5, "#000000");
    doc.fillColor("#000000").text(baseAmt, amtNumX, bodyY);

    curY += tableTotalH + 10;

    // -------------------------------------------------------------
    // SECTION 4: GST AND TOTALS SECTION
    // -------------------------------------------------------------
    const gstSectionH = 80;
    const gstSplitX = padX + Math.round(padW * 0.60); // 60% split
    const gstRightW = padW - (gstSplitX - padX);

    doc.save();
    doc.lineWidth(1.5).strokeColor("#000000");
    doc.rect(padX, curY, padW, gstSectionH).stroke();
    doc.moveTo(gstSplitX, curY).lineTo(gstSplitX, curY + gstSectionH).stroke();
    doc.restore();

    // Left Column: GST agency info & badge
    doc.font("Helvetica").fontSize(7.5).fillColor("#6B7280")
      .text("GST Registered Event Management Agency", padX + 8, curY + 8);

    // GST APPROVED Badge
    doc.save();
    doc.font("Times-Bold").fontSize(20).fillColor("#DC2626")
      .text("GST", padX + 10, curY + 44, { continued: true })
      .font("Helvetica-Bold").fontSize(9).fillColor("#4B5563")
      .text("  APPROVED");
    doc.restore();

    // Right Column: GST Calculation Sub-table (4 rows)
    const gstRowH = 20;
    const gstCol1W = 80;
    const halfGst = (parseFloat(invoice.gst || 0) / 2).toFixed(2);
    const grandTotal = parseFloat(invoice.grand_total || 0).toFixed(2);

    const gstRows = [
      { label: "CGST (9%)", val: halfGst, isTotal: false },
      { label: "SGST (9%)", val: halfGst, isTotal: false },
      { label: "IGST (0%)", val: "0.00", isTotal: false },
      { label: "Total Amt", val: grandTotal, isTotal: true },
    ];

    for (let i = 0; i < gstRows.length; i++) {
      const rowY = curY + i * gstRowH;
      const r = gstRows[i];

      // Background for label or total
      if (r.isTotal) {
        doc.save();
        doc.fillColor("#F3F4F6").rect(gstSplitX, rowY, gstRightW, gstRowH).fill();
        doc.restore();
      } else {
        doc.save();
        doc.fillColor("#F9FAFB").rect(gstSplitX, rowY, gstCol1W, gstRowH).fill();
        doc.restore();
      }

      // Border lines
      doc.save();
      doc.lineWidth(1).strokeColor("#000000");
      if (i > 0) {
        doc.moveTo(gstSplitX, rowY).lineTo(padX + padW, rowY).stroke();
      }
      doc.moveTo(gstSplitX + gstCol1W, rowY).lineTo(gstSplitX + gstCol1W, rowY + gstRowH).stroke();
      doc.restore();

      // Text
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#000000")
        .text(r.label, gstSplitX + 6, rowY + 6);

      const valColor = r.isTotal ? "#312E81" : "#000000";
      const valSize = r.isTotal ? 9.5 : 8;
      const valFont = r.isTotal ? "Helvetica-Bold" : "Helvetica";

      doc.font(valFont).fontSize(valSize);
      const rValW = doc.widthOfString(r.val);
      const rValStartX = padX + padW - rValW - 8;

      drawRupeeSymbol(doc, rValStartX - 9, rowY + 5, r.isTotal ? 8.5 : 7.5, valColor);
      doc.fillColor(valColor).text(r.val, rValStartX, rowY + (r.isTotal ? 5 : 6));
    }

    curY += gstSectionH + 10;

    // -------------------------------------------------------------
    // SECTION 5: BANK DETAILS & SIGNATORY SECTION
    // -------------------------------------------------------------
    const bankSectionH = 100;
    const bankSplitX = gstSplitX;
    const bankRightW = gstRightW;

    doc.save();
    doc.lineWidth(1.5).strokeColor("#000000");
    doc.rect(padX, curY, padW, bankSectionH).stroke();
    doc.moveTo(bankSplitX, curY).lineTo(bankSplitX, curY + bankSectionH).stroke();
    doc.restore();

    // Left Column: Bank Details Table
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#1F2937")
      .text("BANK DETAILS :-", padX + 8, curY + 6);

    const innerBankX = padX + 8;
    const innerBankY = curY + 18;
    const innerBankW = bankSplitX - padX - 16;
    const innerRowH = 17;
    const innerCol1W = 85;
    const innerBankTotalH = innerRowH * 4;

    const bankData = [
      { k: "Bank Name", v: "Axis Bank" },
      { k: "Branch Name", v: "Akluj" },
      { k: "Bank Account No", v: "926020029028853" },
      { k: "Bank IFSC Code", v: "UTIB0001256" },
    ];

    doc.save();
    doc.lineWidth(0.8).strokeColor("#9CA3AF");
    doc.rect(innerBankX, innerBankY, innerBankW, innerBankTotalH).stroke();
    doc.moveTo(innerBankX + innerCol1W, innerBankY).lineTo(innerBankX + innerCol1W, innerBankY + innerBankTotalH).stroke();

    for (let i = 0; i < bankData.length; i++) {
      const rowY = innerBankY + i * innerRowH;
      if (i > 0) {
        doc.moveTo(innerBankX, rowY).lineTo(innerBankX + innerBankW, rowY).stroke();
      }
      // Background for label column
      doc.save();
      doc.fillColor("#F9FAFB").rect(innerBankX + 0.5, rowY + 0.5, innerCol1W - 1, innerRowH - 1).fill();
      doc.restore();

      doc.font("Helvetica-Bold").fontSize(7).fillColor("#000000")
        .text(bankData[i].k, innerBankX + 5, rowY + 5);

      const isMono = (i >= 2);
      doc.font(isMono ? "Courier-Bold" : "Helvetica").fontSize(isMono ? 7.5 : 7.5).fillColor("#000000")
        .text(bankData[i].v, innerBankX + innerCol1W + 6, rowY + 5);
    }
    doc.restore();

    // Right Column: Signatory
    doc.font("Helvetica").fontSize(7.5).fillColor("#6B7280")
      .text("For Dhanlakshmi Mahaevents", bankSplitX + 8, curY + 8, { width: bankRightW - 16, align: "right" });

    const sigLineW = 120;
    const sigLineX = padX + padW - sigLineW - 10;
    const sigLineY = curY + bankSectionH - 24;

    doc.save();
    doc.lineWidth(1).strokeColor("#000000");
    doc.moveTo(sigLineX, sigLineY).lineTo(sigLineX + sigLineW, sigLineY).stroke();
    doc.restore();

    doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#1F2937")
      .text("Auth. Signatory", sigLineX, sigLineY + 5, { width: sigLineW, align: "right" });
  }

  app.get(
    "/api/admin/invoices/:id/pdf",
    authenticateToken,
    async (req: any, res: any) => {
      try {
        const { id } = req.params;
        const scope = await resolveDashboardDiamondScope(req, pool);
        if (scope.error) {
          return res.status(scope.statusCode || 400).json({ error: scope.error });
        }

        if (id === 'filtered' || id === 'all') {
          let whereClauses: string[] = ["i.invoice_no NOT LIKE 'INV-CUST-%'"];
          let params: any[] = [];

          if (scope.isScoped && scope.zsmUser) {
            const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
            whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
            params.push(zsmPath);
          }

          if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
            const term = `%${req.query.search.trim()}%`;
            whereClauses.push("(i.invoice_no LIKE ? OR r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ?)");
            params.push(term, term, term, term);
          }

          // Date filter (half-open IST boundaries: >= start 00:00:00 AND < next-day 00:00:00)
          const filteredPdfDate = buildISTDateFilter(req.query, 'i.date');
          if (filteredPdfDate.sql) {
            whereClauses.push(filteredPdfDate.sql.replace(/^\s*AND\s+/, ''));
            params.push(...filteredPdfDate.params);
          }

          const paymentModeParam = (req.query.payment_mode || req.query.paymentMode || '').toString().toLowerCase().trim();
          if (paymentModeParam === 'razorpay' || paymentModeParam === 'online') {
            whereClauses.push("(cp.payment_method = 'RAZORPAY' OR (cp.payment_method IS NULL AND r.payment_method = 'RAZORPAY'))");
          } else if (paymentModeParam === 'manual') {
            whereClauses.push("(cp.payment_method = 'MANUAL' OR (cp.payment_method IS NULL AND r.payment_method = 'MANUAL'))");
          }

          const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit as string) || 500));
          const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
          const [rows]: any = await pool.query(
            `
            SELECT
              i.*,
              COALESCE(cp.payment_method, r.payment_method) AS payment_method,
              COALESCE(cp.payment_method, r.payment_method) AS payment_mode,
              r.shop_name,
              r.owner_name,
              r.contact_no,
              r.address,
              r.taluka,
              r.city,
              r.district,
              r.state,
              r.pin AS retailer_pin,
              r.gst_number AS retailer_gst,
              r.gst_number
            FROM invoices i
            LEFT JOIN retailers r ON r.id = i.retailer_id
            LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
            LEFT JOIN coupon_purchases cp ON cp.invoice_id = i.id
            ${whereSQL}
            ORDER BY i.id DESC
            LIMIT ?
            `,
            [...params, limit]
          );

          if (rows.length === 0) {
            return res.status(404).send("Invoice not found");
          }

          // Validate invoices before starting stream
          for (const inv of rows) {
            if (!inv || !inv.invoice_no) {
              return res.status(500).json({
                error: `Invalid invoice data for invoice ID: ${inv?.id || 'unknown'}`
              });
            }
          }

          const logoBuf = await getLogoBuffer();
          const doc = new PDFDocument({ size: 'A4', margin: 0 });
          const logoImg = logoBuf ? (doc as any).openImage(logoBuf) : null;

          const chunks: Buffer[] = [];
          doc.on("data", (chunk) => chunks.push(chunk));
          const docEnded = new Promise<void>((resolve, reject) => {
            doc.on("end", resolve);
            doc.on("error", reject);
          });

          rows.forEach((invoice: any, idx: number) => {
            if (idx > 0) doc.addPage({ size: 'A4', margin: 0 });
            renderProperInvoicePage(doc, invoice, logoImg);
          });

          doc.end();
          await docEnded;

          const result = Buffer.concat(chunks);
          res.setHeader("Content-Type", "application/pdf");
          res.setHeader("Content-Disposition", "attachment; filename=Filtered_Invoices.pdf");
          res.setHeader("Content-Length", String(result.length));
          return res.send(result);
        }

        const [rows]: any = await pool.query(
          `
        SELECT
          i.*,
          COALESCE(cp.payment_method, r.payment_method) AS payment_method,
          COALESCE(cp.payment_method, r.payment_method) AS payment_mode,
          r.shop_name,
          r.owner_name,
          r.contact_no,
          r.address,
          r.taluka,
          r.city,
          r.district,
          r.state,
          r.pin AS retailer_pin,
          r.gst_number AS retailer_gst,
          r.gst_number,
          bsm.path AS bsm_path
        FROM invoices i
        LEFT JOIN retailers r
        ON r.id = i.retailer_id
        LEFT JOIN hierarchy_users bsm
        ON r.bsm_id = bsm.id
        LEFT JOIN coupon_purchases cp
        ON cp.invoice_id = i.id
        WHERE i.id = ?
        `,
          [id]
        );

        if (rows.length === 0) {
          return res.status(404).send("Invoice not found");
        }

        const invoice = rows[0];
        if (scope.isScoped && scope.zsmUser) {
          const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
          if (!invoice.bsm_path || !invoice.bsm_path.startsWith(zsmPath)) {
            return res.status(403).json({
              error: "Access denied. Invoice does not belong to selected Diamond scope."
            });
          }
        }

        const logoBuf = await getLogoBuffer();
        const doc = new PDFDocument({
          size: 'A4',
          margin: 0
        });
        const logoImg = logoBuf ? (doc as any).openImage(logoBuf) : null;

        const chunks: Buffer[] = [];
        doc.on("data", (chunk) => chunks.push(chunk));
        const docEnded = new Promise<void>((resolve, reject) => {
          doc.on("end", resolve);
          doc.on("error", reject);
        });

        renderProperInvoicePage(doc, invoice, logoImg);
        doc.end();
        await docEnded;

        const result = Buffer.concat(chunks);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename=${invoice.invoice_no}.pdf`
        );
        res.setHeader("Content-Length", String(result.length));
        return res.send(result);

      } catch (err: any) {
        console.error(err);
        if (!res.headersSent) {
          res.status(500).json({
            error: "Failed to generate PDF",
            message: err?.message
          });
        }
      }
    }
  );

  // =========================================================================
  // AUTHORITATIVE PAYMENT RECEIPT PDF DOWNLOAD ENDPOINT
  // =========================================================================
  app.get(
    ["/api/admin/retailers/:id/receipt-pdf", "/api/admin/retailers/:id/receipt/pdf"],
    authenticateToken,
    async (req: any, res: any) => {
      try {
        const retailerId = parseInt(req.params.id, 10);
        if (isNaN(retailerId)) {
          return res.status(400).json({ success: false, error: "Invalid retailer ID" });
        }

        const [rows]: any = await pool.query(
          `
          SELECT r.*,
                 loc.location_name,
                 bsm.name AS bsm_name,
                 bsm.phone AS bsm_phone,
                 COALESCE(
                   (SELECT inv.grand_total FROM invoices inv WHERE inv.retailer_id = r.id AND (inv.invoice_no NOT LIKE 'INV-CPN-%' OR inv.invoice_no IS NULL) ORDER BY inv.id ASC LIMIT 1),
                   NULLIF(r.total_payable, 0),
                   r.event_fees
                 ) AS amount
          FROM retailers r
          LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
          LEFT JOIN locations loc ON r.location_id = loc.id
          WHERE r.id = ?
          LIMIT 1
          `,
          [retailerId]
        );

        if (!rows || rows.length === 0) {
          return res.status(404).json({ success: false, error: "Retailer record not found" });
        }

        const retailer = rows[0];
        const receiptNumber = `RCP-DM-${String(retailer.id).padStart(6, '0')}`;
        const pdfBuffer = await generatePaymentReceiptPdf(retailer);

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="Dhanlakshmi-Payment-Receipt-${receiptNumber}.pdf"`
        );
        res.setHeader("Content-Length", String(pdfBuffer.length));
        return res.send(pdfBuffer);
      } catch (err: any) {
        console.error("Error generating payment receipt PDF:", err);
        if (!res.headersSent) {
          return res.status(500).json({
            success: false,
            error: "Failed to generate payment receipt PDF",
            message: err?.message || "Internal server error"
          });
        }
      }
    }
  );

  // =========================================================================
  // ADMIN AUTHORIZATION MIDDLEWARE FOR COUPON OPERATIONS
  // =========================================================================
  const requireAdminAuth = (req: any, res: any, next: any) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_MISSING',
        error: 'Unauthorized: Authentication token required',
        message: 'Unauthorized: Authentication token required'
      });
    }

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
      if (err) {
        if (err?.name === 'TokenExpiredError') {
          return res.status(401).json({
            success: false,
            code: 'TOKEN_EXPIRED',
            error: 'Unauthorized: Token has expired',
            message: 'Your session has expired. Please log in again.'
          });
        }
        return res.status(401).json({
          success: false,
          code: 'INVALID_TOKEN',
          error: 'Unauthorized: Invalid or expired token',
          message: 'Invalid or expired token'
        });
      }
      const role = (user?.role || '').toLowerCase();
      if (role !== 'admin') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Forbidden: Admin role required',
          message: 'Forbidden: Admin role required'
        });
      }
      req.user = user;
      return next();
    });
  };

  app.post("/api/admin/coupons/generate", requireAdminAuth, checkOperationsNotPaused, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const { qty, retailer_id } = req.body;

      const numRetailerId = Number(retailer_id);
      if (!retailer_id || !Number.isInteger(numRetailerId) || numRetailerId <= 0) {
        return res.status(400).json({
          success: false,
          error: "Valid retailer_id is required."
        });
      }

      const numQty = Number(qty);
      if (!qty || !Number.isInteger(numQty) || numQty <= 0) {
        return res.status(400).json({
          success: false,
          error: "Quantity must be a positive integer greater than 0."
        });
      }

      if (scope.isScoped && scope.zsmUser) {
        const [retCheck]: any = await pool.query(
          `SELECT r.id, bsm.path FROM retailers r LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id WHERE r.id = ?`,
          [numRetailerId]
        );
        const zsmPath = scope.zsmUser.path.endsWith('/') ? scope.zsmUser.path : `${scope.zsmUser.path}/`;
        if (retCheck.length === 0 || !retCheck[0].path || !retCheck[0].path.startsWith(zsmPath)) {
          return res.status(403).json({
            success: false,
            error: "Access denied. Retailer does not belong to selected Diamond scope."
          });
        }
      }

      const result = await generateBulkCoupons(pool, {
        retailerId: numRetailerId,
        quantity: numQty,
        adminUserId: req.user?.id || null
      });

      // Backward-compatibility: if client explicitly requested array or legacy format for small batch
      if (req.body.return_coupons === true || req.query?.format === 'legacy') {
        if (numQty <= 100) {
          return res.json(result.sample_serials.map(s => ({ id: s, serial: s })));
        }
      }

      return res.json(result);

    } catch (err: any) {
      console.error("Bulk coupon generation error:", err);
      const statusCode = err.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        error: err.message || "Failed to generate coupons"
      });
    }
  });

  app.get("/api/coupons/unassigned", async (req, res) => {
    try {
      const retailer_id = req.query.retailer_id;

      let query = `
      SELECT
        c.id,
        c.serial_no,
        c.expiry,
        c.status,
        c.invoice_id,
        c.location_id,
        l.location_name,
        c.created_at
      FROM coupons c
      LEFT JOIN locations l ON c.location_id = l.id
      WHERE c.status = 'Generated'
    `;
      const params: any[] = [];
      if (retailer_id) {
        query += ` AND c.retailer_id = ?`;
        params.push(retailer_id);
      } else {
        query += ` AND c.retailer_id IS NULL`;
      }
      query += ` ORDER BY c.created_at ASC LIMIT 10000`;

      const [rows]: any = await pool.query(query, params);

      res.json(rows);

    } catch (err) {

      console.error(err);

      res.status(500).json({
        error: "Failed to get coupons"
      });

    }
  });

  // Level 1: Location Summary
  app.get("/api/admin/coupons/distribution/locations", requireAdminAuth, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const isScoped = Boolean(scope.isScoped && scope.zsmUser);
      const scopedZsmId = isScoped ? Number(scope.zsmUser.id) : null;
      const cacheKey = isScoped ? `zsm_${scopedZsmId}` : 'all';

      const now = Date.now();
      let cached = couponDistLocationsCache.get(cacheKey);

      if (!cached || (now - cached.timestamp > 60000)) {
        let allLocs: any[] = [];
        const countMap = new Map<number, any>();
        let unassignedRow: any = null;
        let totalCoupons = 0;
        let assignedCoupons = 0;
        let unassignedCoupons = 0;

        if (isScoped) {
          // Authoritative: fetch strictly the locations assigned to this ZSM via locations.zsm_id
          const [locs]: any = await pool.query(`
            SELECT l.id, l.location_name, l.display_order, l.zsm_id, z.name AS zsm_name
            FROM locations l
            LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
            WHERE l.zsm_id = ?
            ORDER BY l.display_order ASC, l.location_name ASC
          `, [scopedZsmId]);
          allLocs = locs || [];

          // Authoritative counts: strictly for coupons whose location has locations.zsm_id = scopedZsmId
          const [terrCounts]: any = await pool.query(`
            SELECT 
              COALESCE(c.location_id, r.location_id) AS location_id,
              COUNT(DISTINCT c.id) AS total_coupons,
              COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) AS assigned_coupons,
              COUNT(DISTINCT CASE WHEN c.status != 'Assigned' THEN c.id ELSE NULL END) AS unassigned_coupons
            FROM coupons c
            JOIN retailers r ON c.retailer_id = r.id AND r.role = 'Retailer'
            JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id
            WHERE loc.zsm_id = ?
            GROUP BY COALESCE(c.location_id, r.location_id)
          `, [scopedZsmId]);

          for (const row of terrCounts) {
            countMap.set(Number(row.location_id), row);
          }
        } else {
          // Global view: fetch all locations with their mapped ZSM
          const [locs]: any = await pool.query(`
            SELECT l.id, l.location_name, l.display_order, l.zsm_id, z.name AS zsm_name
            FROM locations l
            LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
            ORDER BY l.display_order ASC, l.location_name ASC
          `);
          allLocs = locs || [];

          const [terrCounts]: any = await pool.query(`
            SELECT 
              COALESCE(c.location_id, r.location_id) AS location_id,
              loc.zsm_id,
              COUNT(DISTINCT c.id) AS total_coupons,
              COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) AS assigned_coupons,
              COUNT(DISTINCT CASE WHEN c.status != 'Assigned' THEN c.id ELSE NULL END) AS unassigned_coupons
            FROM coupons c
            JOIN retailers r ON c.retailer_id = r.id AND r.role = 'Retailer'
            LEFT JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id
            GROUP BY COALESCE(c.location_id, r.location_id), loc.zsm_id
          `);

          for (const row of terrCounts) {
            if (row.location_id === null || row.location_id === undefined) {
              unassignedRow = row;
            } else {
              countMap.set(Number(row.location_id), row);
            }
          }
        }

        const formattedLocations: any[] = (allLocs || []).map((l: any) => {
          const c = countMap.get(Number(l.id));
          const tot = c ? Number(c.total_coupons || 0) : 0;
          const asg = c ? Number(c.assigned_coupons || 0) : 0;
          const unasg = c ? Number(c.unassigned_coupons || 0) : 0;
          totalCoupons += tot;
          assignedCoupons += asg;
          unassignedCoupons += unasg;
          const rate = tot > 0 ? Number(((asg / tot) * 100).toFixed(2)) : 0;
          return {
            location_id: Number(l.id),
            location_name: String(l.location_name || 'Unknown Territory'),
            display_order: Number(l.display_order || 999999),
            total_coupons: tot,
            assigned_coupons: asg,
            unassigned_coupons: unasg,
            assignment_rate: rate,
            zsm_id: l.zsm_id ? Number(l.zsm_id) : null,
            zsm_name: l.zsm_name ? String(l.zsm_name) : null
          };
        });

        // For global scope ONLY: explicitly handle records with missing or invalid location mappings
        if (!isScoped && unassignedRow && Number(unassignedRow.total_coupons || 0) > 0) {
          const tot = Number(unassignedRow.total_coupons);
          const asg = Number(unassignedRow.assigned_coupons || 0);
          const unasg = Number(unassignedRow.unassigned_coupons || 0);
          totalCoupons += tot;
          assignedCoupons += asg;
          unassignedCoupons += unasg;
          const rate = tot > 0 ? Number(((asg / tot) * 100).toFixed(2)) : 0;
          formattedLocations.push({
            location_id: null,
            location_name: 'Unassigned Territory',
            display_order: 999999,
            total_coupons: tot,
            assigned_coupons: asg,
            unassigned_coupons: unasg,
            assignment_rate: rate,
            zsm_id: null,
            zsm_name: 'Unassigned'
          });
        }

        formattedLocations.sort((a: any, b: any) => {
          if (b.total_coupons !== a.total_coupons) return b.total_coupons - a.total_coupons;
          if (a.display_order !== b.display_order) return a.display_order - b.display_order;
          return a.location_name.localeCompare(b.location_name);
        });

        cached = {
          timestamp: now,
          summary: {
            total_coupons: totalCoupons,
            assigned_coupons: assignedCoupons,
            unassigned_coupons: unassignedCoupons
          },
          locations: formattedLocations
        };
        couponDistLocationsCache.set(cacheKey, cached);
      }

      const filteredLocations = search
        ? cached.locations.filter((loc: any) => loc.location_name.toLowerCase().includes(search.toLowerCase()))
        : cached.locations;

      res.json({
        success: true,
        summary: cached.summary,
        locations: filteredLocations
      });
    } catch (err: any) {
      console.error("Error fetching coupon distribution locations:", err);
      res.status(500).json({ success: false, error: "Failed to fetch coupon distribution locations" });
    }
  });

  // Level 2: Retailer Distribution for selected location
  app.get("/api/admin/coupons/distribution/retailers", requireAdminAuth, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const isScoped = Boolean(scope.isScoped && scope.zsmUser);
      const scopedZsmId = isScoped ? Number(scope.zsmUser.id) : null;

      const locationIdParam = req.query.location_id;
      const isUnassigned = !locationIdParam || locationIdParam === 'unassigned' || locationIdParam === 'null' || locationIdParam === '0';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      let locationId: number | null = null;
      let locationName = 'Unassigned Territory';

      if (isScoped) {
        if (isUnassigned) {
          return res.status(403).json({
            success: false,
            error: "Access denied. Unassigned territory cannot be viewed under a specific Diamond scope."
          });
        }
        locationId = Number(locationIdParam);
        if (isNaN(locationId) || locationId <= 0) {
          return res.status(400).json({ success: false, error: "Valid location_id is required" });
        }
        const [locRows]: any = await pool.query(
          'SELECT id, location_name, zsm_id FROM locations WHERE id = ?',
          [locationId]
        );
        if (!locRows || locRows.length === 0) {
          return res.status(404).json({ success: false, error: "Territory location not found." });
        }
        if (Number(locRows[0].zsm_id) !== scopedZsmId) {
          return res.status(403).json({
            success: false,
            error: "Access denied. Location does not belong to selected Diamond territory."
          });
        }
        locationName = locRows[0].location_name;
      } else {
        if (!isUnassigned) {
          locationId = Number(locationIdParam);
          const [locRows]: any = await pool.query('SELECT id, location_name FROM locations WHERE id = ?', [locationId]);
          if (locRows && locRows.length > 0) {
            locationName = locRows[0].location_name;
          } else {
            locationName = `Territory #${locationId}`;
          }
        }
      }

      // Summary query for this territory
      const summaryParams: any[] = [];
      let summaryWhere = "r.role = 'Retailer'";

      if (isUnassigned) {
        summaryWhere += ' AND (COALESCE(c.location_id, r.location_id) IS NULL OR loc.id IS NULL)';
      } else {
        summaryWhere += ' AND COALESCE(c.location_id, r.location_id) = ?';
        summaryParams.push(locationId);
      }

      const [[summary]]: any = await pool.query(`
        SELECT 
          COUNT(DISTINCT c.id) AS total_coupons,
          COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) AS assigned_coupons,
          COUNT(DISTINCT CASE WHEN c.status != 'Assigned' THEN c.id ELSE NULL END) AS unassigned_coupons
        FROM coupons c
        JOIN retailers r ON c.retailer_id = r.id
        LEFT JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id
        WHERE ${summaryWhere}
      `, summaryParams);

      const summaryTotal = Number(summary?.total_coupons || 0);
      const summaryAssigned = Number(summary?.assigned_coupons || 0);
      const summaryUnassigned = Number(summary?.unassigned_coupons || 0);

      // Retailers query
      const queryParams: any[] = [];
      let whereSql = "r.role = 'Retailer'";

      if (isUnassigned) {
        whereSql += ' AND (COALESCE(c.location_id, r.location_id) IS NULL OR loc.id IS NULL)';
      } else {
        whereSql += ' AND COALESCE(c.location_id, r.location_id) = ?';
        queryParams.push(locationId);
      }

      if (search) {
        whereSql += ' AND (r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ?)';
        const s = `%${search}%`;
        queryParams.push(s, s, s);
      }

      const [retailerRows]: any = await pool.query(`
        SELECT 
          r.id AS retailer_id,
          r.shop_name,
          r.owner_name,
          r.contact_no,
          COUNT(DISTINCT c.id) AS total_coupons,
          COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) AS assigned_coupons,
          COUNT(DISTINCT CASE WHEN c.status != 'Assigned' THEN c.id ELSE NULL END) AS unassigned_coupons
        FROM retailers r
        JOIN coupons c ON c.retailer_id = r.id
        LEFT JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id
        WHERE ${whereSql}
        GROUP BY r.id, r.shop_name, r.owner_name, r.contact_no
        ORDER BY total_coupons DESC, r.shop_name ASC
      `, queryParams);

      const retailers = (retailerRows || []).map((row: any) => {
        const tot = Number(row.total_coupons || 0);
        const asg = Number(row.assigned_coupons || 0);
        const unasg = Number(row.unassigned_coupons || 0);
        const rate = tot > 0 ? Number(((asg / tot) * 100).toFixed(2)) : 0;
        return {
          retailer_id: Number(row.retailer_id),
          shop_name: String(row.shop_name || 'Unnamed Shop'),
          owner_name: String(row.owner_name || '—'),
          contact_no: String(row.contact_no || '—'),
          total_coupons: tot,
          assigned_coupons: asg,
          unassigned_coupons: unasg,
          assignment_rate: rate
        };
      });

      res.json({
        success: true,
        location: {
          id: locationId,
          name: locationName
        },
        summary: {
          total_coupons: summaryTotal,
          assigned_coupons: summaryAssigned,
          unassigned_coupons: summaryUnassigned
        },
        retailers
      });
    } catch (err: any) {
      console.error("Error fetching coupon distribution retailers:", err);
      res.status(500).json({ success: false, error: "Failed to fetch coupon distribution retailers" });
    }
  });

  // Level 3: Customer Coupon List for selected retailer
  app.get("/api/admin/coupons/distribution/customers", requireAdminAuth, async (req: any, res: any) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error });
      }

      const retailerId = Number(req.query.retailer_id);
      if (!retailerId || isNaN(retailerId)) {
        return res.status(400).json({ success: false, error: "Valid retailer_id is required" });
      }
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      // Verify retailer and check territory scope via locations.zsm_id
      const [retRows]: any = await pool.query(`
        SELECT r.id, r.shop_name, r.owner_name, r.contact_no, r.role, r.location_id, l.location_name, l.zsm_id
        FROM retailers r
        LEFT JOIN locations l ON r.location_id = l.id
        WHERE r.id = ?
      `, [retailerId]);

      if (!retRows || retRows.length === 0) {
        return res.status(404).json({ success: false, error: "Retailer not found" });
      }

      const retailer = retRows[0];
      if (retailer.role !== 'Retailer') {
        return res.status(400).json({ success: false, error: "Selected account is not a Retailer" });
      }

      if (scope.isScoped && scope.zsmUser) {
        const scopedZsmId = Number(scope.zsmUser.id);
        if (!retailer.zsm_id || Number(retailer.zsm_id) !== scopedZsmId) {
          return res.status(403).json({
            success: false,
            error: "Access denied. Retailer territory does not belong to selected Diamond scope."
          });
        }
      }

      // Summary cards for customer coupons
      const [[summary]]: any = await pool.query(`
        SELECT 
          COUNT(DISTINCT cc.coupon_id) AS total_customer_coupons,
          COUNT(DISTINCT cust.id) AS total_customers,
          COALESCE(SUM(cc.amount), 0) AS total_coupon_value
        FROM customer_coupons cc
        JOIN customers cust ON cc.customer_id = cust.id
        JOIN coupons c ON cc.coupon_id = c.id
        JOIN retailers r ON c.retailer_id = r.id
        WHERE r.id = ?
      `, [retailerId]);

      // Customer coupons list query
      const queryParams: any[] = [retailerId];
      let searchSql = '';
      if (search) {
        searchSql = ` AND (cust.name LIKE ? OR cust.mobile LIKE ? OR c.serial_no LIKE ? OR cc.loan_number LIKE ?)`;
        const s = `%${search}%`;
        queryParams.push(s, s, s, s);
      }

      const [customerRows]: any = await pool.query(`
        SELECT 
          cc.id AS assignment_id,
          cc.coupon_id,
          c.serial_no AS coupon_number,
          cc.loan_number,
          cc.amount AS coupon_amount,
          cc.assigned_at,
          cust.id AS customer_id,
          cust.name AS customer_name,
          cust.mobile AS customer_mobile,
          r.id AS retailer_id,
          r.shop_name,
          COALESCE(l.location_name, 'Unassigned Territory') AS territory_name
        FROM customer_coupons cc
        JOIN customers cust ON cc.customer_id = cust.id
        JOIN coupons c ON cc.coupon_id = c.id
        JOIN retailers r ON c.retailer_id = r.id
        LEFT JOIN locations l ON COALESCE(c.location_id, r.location_id) = l.id
        WHERE r.id = ? ${searchSql}
        ORDER BY cc.assigned_at DESC, cust.name ASC
      `, queryParams);

      const customers = (customerRows || []).map((row: any) => ({
        assignment_id: Number(row.assignment_id),
        coupon_id: String(row.coupon_id),
        coupon_number: String(row.coupon_number || row.coupon_id),
        loan_number: row.loan_number ? String(row.loan_number) : null,
        coupon_amount: Number(row.coupon_amount || 0),
        assigned_at: row.assigned_at ? new Date(row.assigned_at).toISOString() : null,
        customer_id: Number(row.customer_id),
        customer_name: String(row.customer_name || '—'),
        customer_mobile: String(row.customer_mobile || '—'),
        territory_name: String(row.territory_name || 'Unassigned Territory')
      }));

      res.json({
        success: true,
        retailer: {
          id: Number(retailer.id),
          shop_name: String(retailer.shop_name || 'Unnamed Shop'),
          owner_name: String(retailer.owner_name || '—'),
          contact_no: String(retailer.contact_no || '—'),
          location_name: String(retailer.location_name || 'Unassigned Territory')
        },
        summary: {
          total_customer_coupons: Number(summary?.total_customer_coupons || 0),
          total_customers: Number(summary?.total_customers || 0),
          total_coupon_value: Number(summary?.total_coupon_value || 0)
        },
        customers
      });
    } catch (err: any) {
      console.error("Error fetching coupon distribution customers:", err);
      res.status(500).json({ success: false, error: "Failed to fetch coupon distribution customers" });
    }
  });


  app.get("/api/coupons", async (req, res) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ success: false, error: scope.error, message: scope.error });
      }

      const { page, limit, search, status, retailer_id, location_id, source, startDate, endDate, export: isExport } = req.query as any;

      // If no pagination and no filter parameters are passed and NOT scoped, maintain 100% legacy backward compatibility
      const isLegacyCall = !scope.isScoped && !page && !limit && !search && !status && !retailer_id && !location_id && !source && !startDate && !endDate && !isExport;

      if (isLegacyCall) {
        const [rows] = await pool.query(`
          SELECT
            c.id,
            c.serial_no,
            c.prize,
            c.expiry,
            c.status,
            c.location_id,
            l.location_name,
            c.created_at,
            r.shop_name as retailer_name,
            cust.name as customer_name,
            cust.mobile as customer_mobile
          FROM coupons c
          LEFT JOIN locations l ON c.location_id = l.id
          LEFT JOIN retailers r ON c.retailer_id = r.id
          LEFT JOIN customer_coupons cc ON c.id = cc.coupon_id
          LEFT JOIN customers cust ON cc.customer_id = cust.id
          ORDER BY c.created_at DESC
        `);
        return res.json(rows);
      }

      const isScoped = scope.isScoped && scope.zsmUser;
      const scopedZsmId = isScoped ? Number(scope.zsmUser.id) : null;
      const cacheKey = isScoped ? `zsm_${scopedZsmId}` : 'all';

      // Dynamic Filter Building
      const whereClauses: string[] = ["r.role = 'Retailer'"];
      const params: any[] = [];

      if (isScoped) {
        whereClauses.push("loc.zsm_id = ?");
        params.push(scopedZsmId);
      }

      if (search && typeof search === 'string' && search.trim() !== '') {
        const s = `%${search.trim()}%`;
        whereClauses.push(`(
          c.serial_no LIKE ? OR 
          c.id LIKE ? OR 
          r.shop_name LIKE ? OR 
          r.owner_name LIKE ? OR
          cust.name LIKE ? OR 
          cust.mobile LIKE ? OR
          i.invoice_no LIKE ? OR
          cc.loan_number LIKE ?
        )`);
        params.push(s, s, s, s, s, s, s, s);
      }

      if (status && typeof status === 'string' && status.trim() !== '' && status.toLowerCase() !== 'all') {
        const st = status.trim();
        if (st.toLowerCase() === 'winner') {
          whereClauses.push(`(c.is_winner = 1 OR w.id IS NOT NULL)`);
        } else if (st.toLowerCase() === 'available' || st.toLowerCase() === 'generated') {
          whereClauses.push(`c.status = 'Generated'`);
        } else if (st.toLowerCase() === 'assigned') {
          whereClauses.push(`c.status = 'Assigned'`);
        } else {
          whereClauses.push(`c.status = ?`);
          params.push(st);
        }
      }

      if (retailer_id && typeof retailer_id === 'string' && retailer_id.trim() !== '' && retailer_id.toLowerCase() !== 'all') {
        whereClauses.push(`c.retailer_id = ?`);
        params.push(Number(retailer_id));
      }

      if (location_id && typeof location_id === 'string' && location_id.trim() !== '' && location_id.toLowerCase() !== 'all') {
        const locTrim = location_id.trim();
        if (locTrim === 'unassigned' || locTrim === 'null' || locTrim === '0') {
          whereClauses.push(`COALESCE(c.location_id, r.location_id) IS NULL`);
        } else {
          whereClauses.push(`COALESCE(c.location_id, r.location_id) = ?`);
          params.push(Number(locTrim));
        }
      }

      if (source && typeof source === 'string' && source.trim() !== '' && source.toLowerCase() !== 'all') {
        const src = source.trim().toLowerCase();
        if (src === 'package_registration' || src === 'package') {
          whereClauses.push(`i.invoice_no LIKE 'INV-REG-%'`);
        } else if (src === 'additional_purchase' || src === 'single') {
          whereClauses.push(`i.invoice_no LIKE 'INV-CPN-%'`);
        } else if (src === 'direct' || src === 'initial') {
          whereClauses.push(`(i.invoice_no IS NULL OR (i.invoice_no NOT LIKE 'INV-REG-%' AND i.invoice_no NOT LIKE 'INV-CPN-%'))`);
        }
      }

      // Date filter (half-open IST boundaries: >= start 00:00:00 AND < next-day 00:00:00)
      const couponDateFilter = buildISTDateFilter(req.query, 'c.created_at');
      if (couponDateFilter.sql) {
        whereClauses.push(couponDateFilter.sql.replace(/^\s*AND\s+/, ''));
        params.push(...couponDateFilter.params);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      // Determine strictly required joins for COUNT and ID search
      const hasSearch = Boolean(search && typeof search === 'string' && search.trim() !== '');
      const hasWinnerFilter = Boolean(status && status.trim().toLowerCase() === 'winner');
      const hasInvoiceFilter = Boolean(hasSearch || (source && typeof source === 'string' && source.trim() !== '' && source.toLowerCase() !== 'all'));

      let leanJoinSQL = `FROM coupons c `;
      if (!isScoped && !hasSearch && !hasInvoiceFilter && !hasWinnerFilter) {
        leanJoinSQL += `STRAIGHT_JOIN retailers r ON c.retailer_id = r.id `;
      } else {
        leanJoinSQL += `JOIN retailers r ON c.retailer_id = r.id `;
      }
      if (isScoped) {
        leanJoinSQL += `JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id `;
      }
      if (hasSearch) {
        leanJoinSQL += `LEFT JOIN customer_coupons cc ON c.id = cc.coupon_id `;
        leanJoinSQL += `LEFT JOIN customers cust ON cc.customer_id = cust.id `;
      }
      if (hasInvoiceFilter) {
        leanJoinSQL += `LEFT JOIN invoices i ON c.invoice_id = i.id `;
      }
      if (hasWinnerFilter) {
        leanJoinSQL += `LEFT JOIN winners w ON c.id = w.coupon_id `;
      }

      // 1. Fetch Total Matching Count using lean joins
      const [countRows]: any = await pool.query(`SELECT COUNT(DISTINCT c.id) as total ${leanJoinSQL} ${whereSQL}`, params);
      const totalFiltered = Number(countRows[0]?.total || 0);

      // 2. Fetch Authoritative Physical Inventory Statistics (Cached by scope with 60s TTL)
      const nowTime = Date.now();
      let stats = couponStatsCache.get(cacheKey);
      if (!stats || (nowTime - stats.timestamp > 60000)) {
        let statsJoin = '';
        let statsWhere = "WHERE r.role = 'Retailer'";
        const statsParams: any[] = [];
        if (isScoped) {
          statsJoin = 'JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id';
          statsWhere += " AND loc.zsm_id = ?";
          statsParams.push(scopedZsmId);
        }

        const [[statsRow]]: any = await pool.query(`
          SELECT 
            COUNT(DISTINCT c.id) as totalCoupons,
            COUNT(DISTINCT CASE WHEN c.status = 'Generated' THEN c.id ELSE NULL END) as availableCoupons,
            COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) as assignedCoupons,
            COUNT(DISTINCT CASE WHEN (c.is_winner = 1 OR w.id IS NOT NULL) THEN c.id ELSE NULL END) as winnerCoupons,
            COUNT(DISTINCT CASE WHEN i.invoice_no LIKE 'INV-REG-%' THEN c.id ELSE NULL END) as packageRegCoupons,
            COUNT(DISTINCT CASE WHEN i.invoice_no LIKE 'INV-CPN-%' THEN c.id ELSE NULL END) as additionalPurchaseCoupons,
            COUNT(DISTINCT CASE WHEN (i.invoice_no IS NULL OR (i.invoice_no NOT LIKE 'INV-REG-%' AND i.invoice_no NOT LIKE 'INV-CPN-%')) THEN c.id ELSE NULL END) as directSetupCoupons
          FROM coupons c
          JOIN retailers r ON c.retailer_id = r.id
          ${statsJoin}
          LEFT JOIN invoices i ON c.invoice_id = i.id
          LEFT JOIN winners w ON c.id = w.coupon_id
          ${statsWhere}
        `, statsParams);

        stats = {
          timestamp: nowTime,
          data: {
            totalCoupons: Number(statsRow?.totalCoupons || 0),
            availableCoupons: Number(statsRow?.availableCoupons || 0),
            assignedCoupons: Number(statsRow?.assignedCoupons || 0),
            winnerCoupons: Number(statsRow?.winnerCoupons || 0),
            packageRegCoupons: Number(statsRow?.packageRegCoupons || 0),
            additionalPurchaseCoupons: Number(statsRow?.additionalPurchaseCoupons || 0),
            directSetupCoupons: Number(statsRow?.directSetupCoupons || 0)
          }
        };
        couponStatsCache.set(cacheKey, stats);
      }

      // 2.5 Fetch Authoritative Location/Territory-wise Customer Coupon Statistics (Cached by scope with 60s TTL)
      let terrStats = couponTerritoryCache.get(cacheKey);
      if (!terrStats || (nowTime - terrStats.timestamp > 60000)) {
        let allLocs: any[] = [];
        const countMap = new Map<number, any>();
        let unassignedRow: any = null;
        let overallTerritoryTotal = 0;
        let overallTerritoryAssigned = 0;
        let overallTerritoryUnassigned = 0;

        if (isScoped) {
          // Authoritative: fetch strictly the locations assigned to this ZSM via locations.zsm_id
          const [locs]: any = await pool.query(`
            SELECT l.id, l.location_name, l.display_order, l.zsm_id, z.name AS zsm_name
            FROM locations l
            LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
            WHERE l.zsm_id = ?
            ORDER BY l.display_order ASC, l.location_name ASC
          `, [scopedZsmId]);
          allLocs = locs || [];

          // Authoritative counts: strictly for coupons whose location has locations.zsm_id = scopedZsmId
          const [terrCounts]: any = await pool.query(`
            SELECT 
              COALESCE(c.location_id, r.location_id) AS location_id,
              COUNT(DISTINCT c.id) AS total_coupons,
              COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) AS assigned_coupons,
              COUNT(DISTINCT CASE WHEN c.status != 'Assigned' THEN c.id ELSE NULL END) AS unassigned_coupons
            FROM coupons c
            JOIN retailers r ON c.retailer_id = r.id AND r.role = 'Retailer'
            JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id
            WHERE loc.zsm_id = ?
            GROUP BY COALESCE(c.location_id, r.location_id)
          `, [scopedZsmId]);

          for (const row of terrCounts) {
            countMap.set(Number(row.location_id), row);
          }
        } else {
          // Global view: fetch all locations with their mapped ZSM
          const [locs]: any = await pool.query(`
            SELECT l.id, l.location_name, l.display_order, l.zsm_id, z.name AS zsm_name
            FROM locations l
            LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
            ORDER BY l.display_order ASC, l.location_name ASC
          `);
          allLocs = locs || [];

          const [terrCounts]: any = await pool.query(`
            SELECT 
              COALESCE(c.location_id, r.location_id) AS location_id,
              COUNT(DISTINCT c.id) AS total_coupons,
              COUNT(DISTINCT CASE WHEN c.status = 'Assigned' THEN c.id ELSE NULL END) AS assigned_coupons,
              COUNT(DISTINCT CASE WHEN c.status != 'Assigned' THEN c.id ELSE NULL END) AS unassigned_coupons
            FROM coupons c
            JOIN retailers r ON c.retailer_id = r.id AND r.role = 'Retailer'
            LEFT JOIN locations loc ON COALESCE(c.location_id, r.location_id) = loc.id
            GROUP BY COALESCE(c.location_id, r.location_id)
          `);

          for (const row of terrCounts) {
            if (row.location_id === null || row.location_id === undefined) {
              unassignedRow = row;
            } else {
              countMap.set(Number(row.location_id), row);
            }
          }
        }

        const formattedTerritories: any[] = (allLocs || []).map((l: any) => {
          const c = countMap.get(Number(l.id));
          const tot = c ? Number(c.total_coupons || 0) : 0;
          const asg = c ? Number(c.assigned_coupons || 0) : 0;
          const unasg = c ? Number(c.unassigned_coupons || 0) : 0;
          overallTerritoryTotal += tot;
          overallTerritoryAssigned += asg;
          overallTerritoryUnassigned += unasg;
          return {
            location_id: Number(l.id),
            location_name: String(l.location_name || 'Unknown Territory'),
            display_order: Number(l.display_order || 999999),
            total_coupons: tot,
            assigned_coupons: asg,
            unassigned_coupons: unasg,
            zsm_id: l.zsm_id ? Number(l.zsm_id) : null,
            zsm_name: l.zsm_name ? String(l.zsm_name) : null
          };
        });

        // For global scope ONLY: explicitly handle records with missing or invalid location mappings
        if (!isScoped && unassignedRow && Number(unassignedRow.total_coupons || 0) > 0) {
          const tot = Number(unassignedRow.total_coupons);
          const asg = Number(unassignedRow.assigned_coupons || 0);
          const unasg = Number(unassignedRow.unassigned_coupons || 0);
          overallTerritoryTotal += tot;
          overallTerritoryAssigned += asg;
          overallTerritoryUnassigned += unasg;
          formattedTerritories.push({
            location_id: null,
            location_name: 'Unassigned Territory',
            display_order: 999999,
            total_coupons: tot,
            assigned_coupons: asg,
            unassigned_coupons: unasg,
            zsm_id: null,
            zsm_name: null
          });
        }

        formattedTerritories.sort((a: any, b: any) => {
          if (b.total_coupons !== a.total_coupons) return b.total_coupons - a.total_coupons;
          if (a.display_order !== b.display_order) return a.display_order - b.display_order;
          return a.location_name.localeCompare(b.location_name);
        });

        terrStats = {
          timestamp: nowTime,
          data: {
            locations: formattedTerritories,
            overall: {
              total_coupons: overallTerritoryTotal,
              assigned_coupons: overallTerritoryAssigned,
              unassigned_coupons: overallTerritoryUnassigned
            }
          }
        };
        couponTerritoryCache.set(cacheKey, terrStats);
      }

      // 3. Fetch Paginated / Export Records (Deferred Join / Late Row Lookup)
      const parsedLimit = isExport ? 50000 : Math.min(Math.max(1, Number(limit) || 25), 100);
      const parsedPage = isExport ? 1 : Math.max(1, Number(page) || 1);
      const offset = (parsedPage - 1) * parsedLimit;

      const idParams = [...params, parsedLimit, offset];
      const [idRows]: any = await pool.query(`
        SELECT c.id
        ${leanJoinSQL}
        ${whereSQL}
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT ? OFFSET ?
      `, idParams);

      let rows: any[] = [];
      if (idRows && idRows.length > 0) {
        const ids = idRows.map((r: any) => r.id);
        const [detailRows]: any = await pool.query(`
          SELECT 
            c.id,
            c.serial_no,
            c.expiry,
            c.status,
            c.invoice_id,
            c.retailer_id,
            COALESCE(c.location_id, r.location_id) AS location_id,
            l.location_name,
            l.zsm_id,
            z.name AS zsm_name,
            c.created_at,
            CASE WHEN (c.is_winner = 1 OR w.id IS NOT NULL) THEN 1 ELSE 0 END AS is_winner,
            COALESCE(p.name, c.prize) AS prize_name,
            p.tier AS prize_tier,
            w.won_at,
            r.shop_name AS retailer_name,
            r.owner_name AS retailer_owner,
            r.contact_no AS retailer_mobile,
            cust.id AS customer_id,
            cust.name AS customer_name,
            cust.mobile AS customer_mobile,
            cc.loan_number AS customer_loan_number,
            cc.amount AS customer_amount,
            cc.assigned_at,
            i.invoice_no,
            i.grand_total AS invoice_total,
            CASE 
              WHEN i.invoice_no LIKE 'INV-REG-%' THEN 'Package Registration'
              WHEN i.invoice_no LIKE 'INV-CPN-%' THEN 'Additional Purchase'
              WHEN c.invoice_id IS NOT NULL THEN 'Invoiced'
              ELSE 'Direct / System'
            END AS source_type
          FROM coupons c
          JOIN retailers r ON c.retailer_id = r.id
          LEFT JOIN locations l ON COALESCE(c.location_id, r.location_id) = l.id
          LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
          LEFT JOIN customer_coupons cc ON c.id = cc.coupon_id
          LEFT JOIN customers cust ON cc.customer_id = cust.id
          LEFT JOIN invoices i ON c.invoice_id = i.id
          LEFT JOIN winners w ON c.id = w.coupon_id
          LEFT JOIN prizes p ON w.prize_id = p.id
          WHERE c.id IN (?)
          ORDER BY c.created_at DESC, c.id DESC
        `, [ids]);
        rows = detailRows;
      }

      res.json({
        success: true,
        coupons: rows,
        pagination: {
          total: totalFiltered,
          page: parsedPage,
          limit: parsedLimit,
          totalPages: Math.ceil(totalFiltered / parsedLimit) || 1
        },
        stats: stats.data,
        territoryStats: terrStats.data
      });

    } catch (err) {
      console.error("Fetch coupons error:", err);
      res.status(500).json({
        success: false,
        message: "Failed to fetch coupons"
      });
    }
  });

  app.get("/api/admin/notifications", authenticateToken, async (req, res) => {
    try {

      const [rows] = await pool.query(`
        SELECT *
        FROM notifications
        ORDER BY created_at DESC
        LIMIT 100
      `);

      res.json(rows);

    } catch (err) {
      console.error(err);

      res.status(500).json({
        error: "Failed to fetch notifications"
      });
    }
  });

  app.get("/api/draw-settings", async (req, res) => {
    try {
      const [rows]: any = await pool.query(
        "SELECT id, event_start, event_end, draw_date, is_draw_completed FROM draw_settings WHERE id = 1"
      );

      if (rows.length === 0) {
        return res.json({ id: 1, draw_date: "" });
      }

      const row = rows[0];
      let formattedDate = "";

      if (row.draw_date) {
        const d = new Date(row.draw_date);
        if (!isNaN(d.getTime())) {
          formattedDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        }
      }

      res.json({
        ...row,
        draw_date: formattedDate
      });
    } catch (err: any) {
      console.error("GET /api/draw-settings error:", err.message);
      res.json({ id: 1, draw_date: "" });
    }
  });

  app.put("/api/admin/draw-settings", requireStrictSuperAdmin, async (req, res) => {
    let { draw_date } = req.body || {};
    try {
      if (!draw_date) {
        return res.status(400).json({ success: false, message: "Draw date is required" });
      }

      // Handle DD-MM-YYYY format
      if (draw_date.match(/^\d{2}-\d{2}-\d{4}$/)) {
        const parts = draw_date.split('-');
        draw_date = `${parts[2]}-${parts[1]}-${parts[0]}`;
      } else if (!draw_date.match(/^\d{4}-\d{2}-\d{2}$/)) {
        // Try to parse it and convert to YYYY-MM-DD
        const d = new Date(draw_date);
        if (isNaN(d.getTime())) {
          return res.status(400).json({ success: false, message: "Invalid date format" });
        }
        draw_date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }

      await pool.query(
        `
      INSERT INTO draw_settings (id, draw_date, event_start, event_end) VALUES (1, ?, NOW(), NOW())
      ON DUPLICATE KEY UPDATE draw_date = ?
      `,
        [draw_date, draw_date]
      );

      res.json({
        success: true,
        message: "Draw date updated successfully"
      });

    } catch (err: any) {

      console.error("PUT /api/admin/draw-settings error:", err.message);

      if (err.code === 'ER_NO_SUCH_TABLE') {
        try {
          await pool.query(`
              CREATE TABLE IF NOT EXISTS draw_settings (
                id INT PRIMARY KEY,
                draw_date DATE
              )
            `);
          await pool.query(
            `INSERT INTO draw_settings (id, draw_date) VALUES (1, ?)`,
            [draw_date]
          );
          return res.json({ success: true, message: "Draw date updated successfully (Table created)" });
        } catch (createErr) {
          console.error("Failed to create table:", createErr);
        }
      }

      res.status(500).json({
        success: false,
        message: "Failed to update draw date"
      });

    }
  });

  app.get("/api/admin/coupon-status", authenticateToken, async (req, res) => {
    try {
      const scope = await resolveDashboardDiamondScope(req, pool);
      if (scope.error) {
        return res.status(scope.statusCode || 400).json({ error: scope.error });
      }

      let remainingCoupons = 0;
      if (scope.isScoped && scope.zsmUser) {
        const [rows]: any = await pool.query(`
          SELECT COUNT(*) AS remainingCoupons
          FROM coupons c
          JOIN retailers r ON c.retailer_id = r.id
          JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
          WHERE r.role = 'Retailer' AND c.status = 'Generated' AND bsm.path LIKE CONCAT(?, '%')
        `, [scope.zsmUser.path]);
        remainingCoupons = Number(rows[0]?.remainingCoupons || 0);
      } else {
        const [rows]: any = await pool.query(`
          SELECT COUNT(*) AS remainingCoupons
          FROM coupons c
          JOIN retailers r ON c.retailer_id = r.id
          WHERE r.role = 'Retailer' AND c.status = 'Generated'
        `);
        remainingCoupons = Number(rows[0]?.remainingCoupons || 0);
      }

      res.json({
        remainingCoupons,
        isLow: remainingCoupons <= 100
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({
        message: "Failed to fetch coupon status"
      });
    }
  });




  app.put("/api/admin/notifications/read", authenticateToken, async (req, res) => {
    try {

      await pool.query(`
      UPDATE notifications
      SET is_read = TRUE
      WHERE type = 'LOW_COUPON'
      AND is_read = FALSE;
    `);

      res.json({
        success: true
      });

    } catch (err) {

      console.error(err);

      res.status(500).json({
        success: false
      });

    }
  });


  // Hierarchy-portal winners + admin winners options / export (scope from the token only)
  registerWinnersRoutes(app, pool);

  app.get("/api/admin/winners", authenticateToken, async (req, res) => {
    // Paged, filtered list for the admin Winners page; without `page` the legacy full array is returned
    if (req.query.page !== undefined) return handleAdminWinnersPaged(pool, req, res);
    try {
      const { draw_level, prize_id, search } = req.query as any;

      let whereClauses: string[] = [];
      let params: any[] = [];

      if (draw_level && String(draw_level).trim() !== '' && draw_level !== 'ALL') {
        whereClauses.push('COALESCE(b.draw_level, "BSM") = ?');
        params.push(String(draw_level).trim());
      }

      if (prize_id && Number(prize_id) > 0) {
        whereClauses.push('w.prize_id = ?');
        params.push(Number(prize_id));
      }

      if (search && String(search).trim() !== '') {
        const q = `%${String(search).trim()}%`;
        whereClauses.push(`(
          c.name LIKE ? OR 
          COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(c.loan_number), ''), NULLIF(TRIM(cc.loan_number), '')) LIKE ? OR 
          COALESCE(b.scope_name, loc.location_name, '') LIKE ? OR 
          r.shop_name LIKE ? OR 
          p.name LIKE ? OR
          w.coupon_id LIKE ?
        )`);
        params.push(q, q, q, q, q, q);
      }

      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      const [rows]: any = await pool.query(`
        SELECT
          w.id,
          w.batch_id,
          w.reveal_order,
          w.announced,
          w.location_id,
          w.bsm_id,
          w.asm_id,
          w.rsm_id,
          w.zsm_id,
          w.reference_coupon_ids,

          c.name AS customer_name,
          c.mobile AS customer_mobile,
          COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,

          r.shop_name,
          r.owner_name AS retailer_name,
          r.contact_no AS retailer_mobile,

          p.id AS prize_id,
          p.name AS prize_name,
          p.image_url AS prize_image,
          p.tier,

          w.coupon_id,
          cp.serial_no AS coupon_serial,

          w.won_at,
          COALESCE(b.draw_level, 'BSM') AS draw_level,
          COALESCE(loc.location_name, b.scope_name, 'General') AS location_name,
          loc.location_name AS winner_location_name,
          COALESCE(NULLIF(TRIM(bsm_hu.full_name), ''), bsm_hu.name) AS bsm_name,
          COALESCE(NULLIF(TRIM(asm_hu.full_name), ''), asm_hu.name) AS asm_name,
          COALESCE(NULLIF(TRIM(rsm_hu.full_name), ''), rsm_hu.name) AS rsm_name,
          COALESCE(NULLIF(TRIM(zsm_hu.full_name), ''), zsm_hu.name, hu.full_name, hu.name) AS zsm_name,
          hu.full_name AS zsm_full_name,
          dbp.candidates_hash,
          dbp.winners_hash,
          dbp.algorithm_version

        FROM winners w
        JOIN customers c ON c.id = w.customer_id
        LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
        JOIN retailers r ON r.id = w.retailer_id
        JOIN prizes p ON p.id = w.prize_id
        LEFT JOIN coupons cp ON cp.id = w.coupon_id
        LEFT JOIN draw_batches b ON b.batch_id = w.batch_id
        LEFT JOIN draw_batch_proofs dbp ON dbp.batch_id = w.batch_id
        LEFT JOIN locations loc ON loc.id = COALESCE(w.location_id, b.scope_id, r.location_id)
        LEFT JOIN hierarchy_users bsm_hu ON bsm_hu.id = w.bsm_id
        LEFT JOIN hierarchy_users asm_hu ON asm_hu.id = w.asm_id
        LEFT JOIN hierarchy_users rsm_hu ON rsm_hu.id = w.rsm_id
        LEFT JOIN hierarchy_users zsm_hu ON zsm_hu.id = w.zsm_id
        LEFT JOIN hierarchy_users hu ON hu.id = COALESCE(w.zsm_id, b.zsm_id)
        ${whereSql}
        ORDER BY w.won_at DESC, w.id DESC
      `, params);

      res.json(rows);
    } catch (err) {
      console.error(err);
      res.status(500).json({
        success: false,
        message: "Failed to fetch winners"
      });
    }
  });

  app.get("/api/admin/prizes", authenticateToken, async (req, res) => {
    try {
      const [prizes]: any = await pool.query(`
  SELECT
    p.id,
    p.name,
    p.image_url,
    p.tier,
    p.total_quantity,
    p.batch_size,
    (COALESCE(p.total_quantity, 0) - COALESCE(p.drawn_quantity, 0)) AS remaining_quantity,
    p.drawn_quantity,
    p.is_locked,
    COALESCE(p.draw_order, 0) AS draw_order,
    COALESCE(p.draw_order, 0) AS display_order,

    (
      SELECT COUNT(*)
      FROM winners w
      WHERE w.prize_id = p.id
    ) AS winner_count

  FROM prizes p

  ORDER BY p.tier ASC, p.draw_order DESC, p.id DESC
`);

      res.json(prizes);

    } catch (error) {
      console.error("Failed to load admin prizes", error);

      res.status(500).json({
        success: false,
        message: "Failed to load prizes"
      });
    }
  });

  // Public statistics endpoint for homepage trust highlights
  app.get("/api/public/stats", async (req, res) => {
    try {
      const now = Date.now();
      const bypassCache = req.query.fresh === 'true' || req.query.nocache === 'true';
      if (!bypassCache && publicStatsCache && (now - publicStatsCache.timestamp < 30000)) {
        return res.json(publicStatsCache.data);
      }

      const [rows]: any = await pool.query(`
        SELECT
          (SELECT COUNT(*) FROM retailers WHERE role = 'Retailer') AS retailers,
          (SELECT COUNT(*) FROM customers WHERE is_disqualified = 0 OR is_disqualified IS NULL) AS customers,
          (SELECT COUNT(*) FROM coupons) AS coupons,
          (SELECT COUNT(*) FROM winners) AS winners
      `);

      const statsRow = rows?.[0] || {};
      const retailers = Number(statsRow.retailers || 0);
      const customers = Number(statsRow.customers || 0);
      const coupons = Number(statsRow.coupons || 0);
      const winners = Number(statsRow.winners || 0);

      const responseData = {
        success: true,
        retailers,
        customers,
        coupons,
        winners
      };

      publicStatsCache = {
        timestamp: now,
        data: responseData
      };

      res.json(responseData);
    } catch (error) {
      console.error("Failed to load public stats", error);
      if (publicStatsCache) {
        return res.json(publicStatsCache.data);
      }
      res.status(500).json({
        success: false,
        error: "Failed to load public stats",
        retailers: 0,
        customers: 0,
        coupons: 0,
        winners: 0
      });
    }
  });

  // Public prizes endpoint - single source of truth for public website
  app.get("/api/public/prizes", async (req, res) => {
    try {
      const [prizes]: any = await pool.query(`
        SELECT
          p.id,
          p.name,
          p.image_url,
          p.tier,
          p.total_quantity,
          p.drawn_quantity,
          p.is_locked,
          COALESCE(p.draw_order, 0) AS draw_order,
          COALESCE(p.draw_order, 0) AS display_order
        FROM prizes p
        WHERE p.is_locked = 0 OR p.is_locked IS NULL
        ORDER BY p.tier ASC, p.draw_order DESC, p.id DESC
      `);

      res.json(prizes);
    } catch (error) {
      console.error("Failed to load public prizes", error);
      res.status(500).json({
        success: false,
        message: "Failed to load prizes"
      });
    }
  });

  app.post("/api/admin/generate-prize-winners", requireStrictSuperAdmin, requireLegacyDrawEnabled, async (req, res) => {

    const connection = await pool.getConnection();

    try {

      await connection.beginTransaction();

      const { prizeId } = req.body;

      const [prizes]: any = await connection.query(
        `
      SELECT p.*, (COALESCE(p.total_quantity, 0) - COALESCE(p.drawn_quantity, 0)) AS remaining_quantity
      FROM prizes p
      WHERE p.id = ?
      HAVING remaining_quantity > 0
      `,
        [prizeId]
      );

      if (prizes.length === 0) {
        await connection.rollback();

        return res.status(404).json({
          success: false,
          message: "Prize not available"
        });
      }

      const prize = prizes[0];

      const reservedSets = await loadActiveReservedSets(connection);
      const reservedCustIds = Array.from(reservedSets.customerIds);
      const reservedFilterSql = reservedCustIds.length > 0 ? ` AND cu.id NOT IN (${reservedCustIds.map(Number).join(',')})` : '';

      const [participants]: any = await connection.query(`
  SELECT
    cc.customer_id,
    cc.coupon_id,
    c.retailer_id
  FROM customer_coupons cc
  JOIN customers cu ON cu.id = cc.customer_id
  JOIN coupons c ON c.id = cc.coupon_id
  JOIN retailers r ON r.id = c.retailer_id
  WHERE
    cu.is_disqualified = FALSE
    AND r.is_disqualified = FALSE
    AND r.payment_status = 'Paid'
    AND cc.coupon_id NOT IN (
      SELECT coupon_id FROM winners
    )
    AND ${notPreviousWinnerSql('cu', 'cc')}${reservedFilterSql}
    AND cu.id NOT IN (
      SELECT w.customer_id 
      FROM winners w 
      JOIN prizes p ON w.prize_id = p.id 
      WHERE p.tier = 1
    )
    AND r.id NOT IN (
      SELECT w.retailer_id 
      FROM winners w 
      JOIN prizes p ON w.prize_id = p.id 
      WHERE p.tier = 1
    )
`);

      if (participants.length === 0) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "No eligible participants found"
        });
      }

      const shuffled = fisherYatesShuffle<any>(participants);

      const selectedWinners = [];
      const usedCustomers = new Set();
      const usedRetailers = new Set();

      for (const p of shuffled) {
        if (selectedWinners.length >= prize.remaining_quantity) break;

        if (prize.tier === 1) {
          if (usedCustomers.has(p.customer_id) || usedRetailers.has(p.retailer_id)) {
            continue;
          }
          usedCustomers.add(p.customer_id);
          usedRetailers.add(p.retailer_id);
        }

        selectedWinners.push(p);
      }

      const winnerResults: any[] = [];

      // Final pre-insert barrier: never award a reserved preassigned customer
      await assertNoReservedWinnersOnConnection(
        connection,
        selectedWinners.map((w: any) => ({ customer_id: Number(w.customer_id), coupon_id: String(w.coupon_id) }))
      );

      for (const winner of selectedWinners) {

        const [winnerInsertRes]: any = await connection.query(
          `
        INSERT INTO winners
        (
          customer_id,
          retailer_id,
          coupon_id,
          prize_id
        )
        VALUES
        (
          ?, ?, ?, ?
        )
        `,
          [
            winner.customer_id,
            winner.retailer_id,
            winner.coupon_id,
            prize.id
          ]
        );
        const [winnerInfo]: any =
          await connection.query(
            `
SELECT
  c.name AS customer_name,
  c.mobile AS customer_mobile,

  r.shop_name,
  r.contact_no AS retailer_mobile

FROM customers c,
     retailers r

WHERE c.id = ?
AND r.id = ?
`,
            [
              winner.customer_id,
              winner.retailer_id
            ]
          );

        if (winnerInfo.length > 0) {

          const data = winnerInfo[0];

          const customerMessage =
            `🎉 Congratulations ${data.customer_name}

Your Coupon:
${winner.coupon_id}

Prize Won:
${prize.name}

Thank you for participating in BJ Dhanlakshmi Lucky Draw.`;

          const retailerMessage =
            `🎉 Winner Alert

Shop:
${data.shop_name}

Customer:
${data.customer_name}

Mobile:
${data.customer_mobile}

Coupon:
${winner.coupon_id}

Prize:
${prize.name}`;

          // Winner messages: always routed through the central gate (WINNER_NOTIFICATIONS_ENABLED).
          // Recorded on the draw transaction's connection so a rolled-back draw leaves no queue rows.
          // No approved winner-message sender exists yet, so no `send` is supplied.
          const legacyWinnerId = Number(winnerInsertRes?.insertId || 0) || null;
          await sendWinnerNotification(connection, {
            winnerId: legacyWinnerId,
            customerId: winner.customer_id,
            channel: 'WHATSAPP',
            template: 'LEGACY_GENERATE_PRIZE_WINNERS_CUSTOMER',
            payload: { mobile: data.customer_mobile, customer_name: data.customer_name, prize_id: prize.id, prize_name: prize.name, coupon_id: winner.coupon_id, message: customerMessage }
          });
          await sendWinnerNotification(connection, {
            winnerId: legacyWinnerId,
            customerId: winner.customer_id,
            channel: 'WHATSAPP',
            template: 'LEGACY_GENERATE_PRIZE_WINNERS_RETAILER',
            payload: { mobile: data.retailer_mobile, shop_name: data.shop_name, prize_id: prize.id, prize_name: prize.name, coupon_id: winner.coupon_id, message: retailerMessage }
          });
        }

        if (prize.tier === 1) {

          await connection.query(
            `
          UPDATE customers
          SET is_disqualified = TRUE
          WHERE id = ?
          `,
            [
              winner.customer_id
            ]
          );

          await connection.query(
            `
          UPDATE retailers
          SET is_disqualified = TRUE
          WHERE id = ?
          `,
            [
              winner.retailer_id
            ]
          );
        }

        if (prize.tier === 1) {

          await connection.query(
            `
    INSERT INTO notifications
    (
      user_id,
      type,
      message
    )
    VALUES
    (
      1,
      'HIGH_VALUE_WINNER',
      ?
    )
    `,
            [
              `${prize.name} won. Customer ${winner.customer_id} and Retailer ${winner.retailer_id} removed from future draws`
            ]
          );

        }
        winnerResults.push(winner);

      }

      await connection.query(
        `
      UPDATE prizes
      SET remaining_quantity =
          remaining_quantity - ?
      WHERE id = ?
      `,
        [
          selectedWinners.length,
          prize.id
        ]
      );

      await connection.query(
        `
      INSERT INTO notifications
      (
        user_id,
        type,
        message
      )
      VALUES
      (
        1,
        'WINNER_GENERATED',
        ?
      )
      `,
        [
          `${selectedWinners.length} winners generated for ${prize.name}`
        ]
      );

      await connection.commit();

      res.json({
        success: true,
        prize: prize.name,
        totalWinners: selectedWinners.length,
        winners: winnerResults
      });

    } catch (err) {

      console.error("DRAW ERROR:", err);

      await connection.rollback();

      res.status(500).json({
        success: false,
        message: "Failed to generate winners",
        error: err
      });

    } finally {

      connection.release();

    }
  });

  app.get("/api/admin/winners-by-prize/:prizeId", authenticateToken, async (req, res) => {
    try {

      const { prizeId } = req.params;

      const page = Number(req.query.page || 1);
      const limit = Number(req.query.limit || 20);

      const offset = (page - 1) * limit;

      const [rows]: any = await pool.query(
        `
  SELECT
      w.id,
      w.coupon_id,
      w.reference_coupon_ids,
      w.won_at,
      w.announced,
      w.reveal_order,
      w.location_id,
      w.bsm_id,
      w.asm_id,
      w.rsm_id,
      w.zsm_id,

      c.name AS customer_name,
      c.mobile AS customer_mobile,
      COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,

      r.shop_name,
      r.owner_name AS retailer_name,
      r.contact_no AS retailer_contact,

      p.id AS prize_id,
      p.name,
      p.name AS prize_name,
      p.image_url AS prize_image,
      p.tier,
      
      cp.serial_no AS coupon_serial,
      COALESCE(b.draw_level, 'BSM') AS draw_level,
      COALESCE(loc.location_name, b.scope_name, 'General') AS location_name,
      COALESCE(NULLIF(TRIM(bsm_hu.full_name), ''), bsm_hu.name) AS bsm_name,
      COALESCE(NULLIF(TRIM(asm_hu.full_name), ''), asm_hu.name) AS asm_name,
      COALESCE(NULLIF(TRIM(rsm_hu.full_name), ''), rsm_hu.name) AS rsm_name,
      COALESCE(NULLIF(TRIM(zsm_hu.full_name), ''), zsm_hu.name) AS zsm_name

  FROM winners w

  JOIN customers c
  ON c.id = w.customer_id

  LEFT JOIN customer_coupons cc
  ON w.coupon_id = cc.coupon_id

  JOIN retailers r
  ON r.id = w.retailer_id

  JOIN prizes p
  ON p.id = w.prize_id

  LEFT JOIN coupons cp
  ON cp.id = w.coupon_id

  LEFT JOIN draw_batches b
  ON b.batch_id = w.batch_id

  LEFT JOIN locations loc
  ON loc.id = COALESCE(w.location_id, b.scope_id, r.location_id)

  LEFT JOIN hierarchy_users bsm_hu ON bsm_hu.id = w.bsm_id
  LEFT JOIN hierarchy_users asm_hu ON asm_hu.id = w.asm_id
  LEFT JOIN hierarchy_users rsm_hu ON rsm_hu.id = w.rsm_id
  LEFT JOIN hierarchy_users zsm_hu ON zsm_hu.id = w.zsm_id

  WHERE w.prize_id = ?

  ORDER BY w.id DESC

  LIMIT ?
  OFFSET ?
  `,
        [
          prizeId,
          limit,
          offset
        ]
      );
      const [countRows]: any = await pool.query(
        `
  SELECT COUNT(*) AS total
  FROM winners
  WHERE prize_id = ?
  `,
        [prizeId]
      );

      const total = countRows[0].total;
      const totalPages = Math.ceil(total / limit);
      res.json({
        success: true,
        page,
        limit,
        total,
        totalPages,
        winners: rows
      });

    } catch (err) {

      console.error(err);

      res.status(500).json({
        success: false,
        message: "Failed to fetch winners"
      });

    }
  });


  app.get("/api/gallery", async (req, res) => {
    try {

      const [rows] = await pool.query(
        `
      SELECT *
      FROM gallery
      ORDER BY created_at DESC
      `
      );

      res.json(rows);

    } catch (err) {

      console.error(err);

      res.status(500).json({
        success: false,
        message: "Failed to fetch gallery"
      });

    }
  });
  app.post("/api/gallery", async (req, res) => {
    try {

      const { admin_id } = req.body;

      const [admin]: any = await pool.query(
        `
      SELECT id
      FROM admins
      WHERE id = ?
      `,
        [admin_id]
      );

      if (admin.length === 0) {
        return res.status(401).json({
          success: false,
          message: "Invalid admin"
        });
      }

      const {
        media_url,
        media_type,
        title
      } = req.body;

      await pool.query(
        `
      INSERT INTO gallery
      (
        media_url,
        media_type,
        title
      )
      VALUES (?, ?, ?)
      `,
        [
          media_url,
          media_type,
          title
        ]
      );

      res.json({
        success: true,
        message: "Gallery item added successfully"
      });

    } catch (err) {

      console.error(err);

      res.status(500).json({
        success: false,
        message: "Failed to add gallery item"
      });

    }
  });

  app.delete("/api/gallery/:id", async (req, res) => {
    try {

      const { admin_id } = req.body;

      const [admin]: any = await pool.query(
        `
      SELECT id
      FROM admins
      WHERE id = ?
      `,
        [admin_id]
      );

      if (admin.length === 0) {
        return res.status(401).json({
          success: false,
          message: "Invalid admin"
        });
      }

      await pool.query(
        `
      DELETE FROM gallery
      WHERE id = ?
      `,
        [req.params.id]
      );

      res.json({
        success: true,
        message: "Gallery item deleted successfully"
      });

    } catch (err) {

      console.error(err);

      res.status(500).json({
        success: false,
        message: "Failed to delete gallery item"
      });

    }
  });

  // ── PUBLIC CONTACT FORM & INQUIRY SYSTEM ──
  interface ContactRateLimitRecord {
    timestamps: number[];
  }
  const contactRateLimitMap = new Map<string, ContactRateLimitRecord>();
  const CONTACT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
  const CONTACT_RATE_LIMIT_MAX = 5;

  // Periodic cleanup of expired rate limit records every 5 minutes
  setInterval(() => {
    const now = Date.now();
    for (const [ip, rec] of contactRateLimitMap.entries()) {
      rec.timestamps = rec.timestamps.filter(ts => now - ts < CONTACT_RATE_LIMIT_WINDOW_MS);
      if (rec.timestamps.length === 0) {
        contactRateLimitMap.delete(ip);
      }
    }
  }, 5 * 60 * 1000);

  // 1. Public contact message submission
  app.post("/api/contact", async (req, res) => {
    try {
      const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || req.socket?.remoteAddress || 'unknown';

      // Rate limit check
      const now = Date.now();
      const userRecord = contactRateLimitMap.get(clientIp) || { timestamps: [] };
      userRecord.timestamps = userRecord.timestamps.filter(ts => now - ts < CONTACT_RATE_LIMIT_WINDOW_MS);
      if (userRecord.timestamps.length >= CONTACT_RATE_LIMIT_MAX) {
        return res.status(429).json({
          success: false,
          message: "Too many contact submissions from your IP. Please wait a few minutes before trying again."
        });
      }

      const { name, mobile, email, subject, message } = req.body || {};

      // Name validation
      if (!name || typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 150) {
        return res.status(400).json({
          success: false,
          message: "Please enter a valid full name between 2 and 150 characters."
        });
      }

      // Mobile validation (10 digits Indian mobile)
      if (!mobile || (typeof mobile !== 'string' && typeof mobile !== 'number')) {
        return res.status(400).json({
          success: false,
          message: "Please enter a valid 10-digit mobile number."
        });
      }
      const rawMobile = String(mobile).trim().replace(/\D/g, '');
      let normalizedMobile = rawMobile;
      if (normalizedMobile.length === 12 && normalizedMobile.startsWith('91')) {
        normalizedMobile = normalizedMobile.slice(2);
      } else if (normalizedMobile.length === 11 && normalizedMobile.startsWith('0')) {
        normalizedMobile = normalizedMobile.slice(1);
      }
      if (normalizedMobile.length !== 10 || !/^[6-9]\d{9}$/.test(normalizedMobile)) {
        return res.status(400).json({
          success: false,
          message: "Please provide a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9."
        });
      }

      // Email validation (optional)
      let cleanedEmail: string | null = null;
      if (email && typeof email === 'string' && email.trim().length > 0) {
        const trimmedEmail = email.trim();
        if (trimmedEmail.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
          return res.status(400).json({
            success: false,
            message: "Please enter a valid email address."
          });
        }
        cleanedEmail = trimmedEmail;
      }

      // Subject validation
      if (!subject || typeof subject !== 'string' || subject.trim().length < 2 || subject.trim().length > 150) {
        return res.status(400).json({
          success: false,
          message: "Please provide a valid subject between 2 and 150 characters."
        });
      }

      // Message validation
      if (!message || typeof message !== 'string' || message.trim().length < 5 || message.trim().length > 3000) {
        return res.status(400).json({
          success: false,
          message: "Please provide a message between 5 and 3000 characters."
        });
      }

      // Insert into DB
      await pool.query(
        `INSERT INTO contact_messages (name, mobile, email, subject, message, status, ip_address)
         VALUES (?, ?, ?, ?, ?, 'new', ?)`,
        [name.trim(), normalizedMobile, cleanedEmail, subject.trim(), message.trim(), clientIp.slice(0, 50)]
      );

      // Record rate limit timestamp
      userRecord.timestamps.push(now);
      contactRateLimitMap.set(clientIp, userRecord);

      return res.json({
        success: true,
        message: "Your message has been received successfully. Our team will contact you shortly."
      });
    } catch (error: any) {
      console.error("Error submitting contact message:", error);
      return res.status(500).json({
        success: false,
        message: "An unexpected error occurred while processing your message. Please try again later."
      });
    }
  });

  // 2. Admin: List contact messages (paginated, filtered, searched)
  app.get("/api/admin/contact-messages", authenticateToken, async (req: any, res) => {
    try {
      if (req.user?.role !== 'admin') {
        return res.status(403).json({ success: false, message: "Forbidden: Admin access required" });
      }

      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
      const offset = (page - 1) * limit;
      const status = req.query.status as string;
      const search = (req.query.search as string)?.trim();

      const whereClauses: string[] = [];
      const queryParams: any[] = [];

      if (status && ['new', 'read', 'responded', 'archived'].includes(status)) {
        whereClauses.push("status = ?");
        queryParams.push(status);
      }

      if (search) {
        whereClauses.push("(name LIKE ? OR mobile LIKE ? OR email LIKE ? OR subject LIKE ?)");
        const term = `%${search}%`;
        queryParams.push(term, term, term, term);
      }

      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

      // Counts by status
      const [countRows]: any = await pool.query(`
        SELECT 
          COUNT(*) as total,
          SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) as \`new\`,
          SUM(CASE WHEN status = 'read' THEN 1 ELSE 0 END) as \`read\`,
          SUM(CASE WHEN status = 'responded' THEN 1 ELSE 0 END) as \`responded\`,
          SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) as \`archived\`
        FROM contact_messages
      `);
      const counts = {
        total: Number(countRows[0]?.total || 0),
        new: Number(countRows[0]?.new || 0),
        read: Number(countRows[0]?.read || 0),
        responded: Number(countRows[0]?.responded || 0),
        archived: Number(countRows[0]?.archived || 0),
      };

      // Filtered total count
      const [totalRows]: any = await pool.query(
        `SELECT COUNT(*) as filteredTotal FROM contact_messages ${whereSql}`,
        queryParams
      );
      const filteredTotal = Number(totalRows[0]?.filteredTotal || 0);

      // Records query
      const [rows]: any = await pool.query(
        `SELECT id, name, mobile, email, subject, message, status, ip_address, created_at, updated_at
         FROM contact_messages
         ${whereSql}
         ORDER BY created_at DESC
         LIMIT ? OFFSET ?`,
        [...queryParams, limit, offset]
      );

      return res.json({
        success: true,
        data: rows,
        pagination: {
          page,
          limit,
          total: filteredTotal,
          totalPages: Math.ceil(filteredTotal / limit) || 1
        },
        counts
      });
    } catch (error: any) {
      console.error("Error fetching contact messages:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to load contact messages"
      });
    }
  });

  // 3. Admin: Update contact message status
  app.patch("/api/admin/contact-messages/:id/status", authenticateToken, async (req: any, res) => {
    try {
      if (req.user?.role !== 'admin') {
        return res.status(403).json({ success: false, message: "Forbidden: Admin access required" });
      }

      const id = parseInt(req.params.id);
      if (isNaN(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid message ID" });
      }

      const { status } = req.body || {};
      const allowed = ['new', 'read', 'responded', 'archived'];
      if (!status || !allowed.includes(status)) {
        return res.status(400).json({
          success: false,
          message: `Invalid status. Allowed values: ${allowed.join(', ')}`
        });
      }

      const [result]: any = await pool.query(
        `UPDATE contact_messages SET status = ?, updated_at = NOW() WHERE id = ?`,
        [status, id]
      );

      if (result.affectedRows === 0) {
        return res.status(404).json({ success: false, message: "Contact message not found" });
      }

      const [updated]: any = await pool.query(
        `SELECT id, name, mobile, email, subject, message, status, created_at, updated_at FROM contact_messages WHERE id = ?`,
        [id]
      );

      return res.json({
        success: true,
        message: `Message status updated to ${status}.`,
        data: updated[0]
      });
    } catch (error: any) {
      console.error("Error updating contact message status:", error);
      return res.status(500).json({
        success: false,
        message: "Failed to update contact message status"
      });
    }
  });

  // Mount Hierarchy Management & Authorization Routes (Phase H3)
  setupHierarchyRoutes(app, pool);

  // Mount BSM-wise Retailer Registration & Revenue Report Routes
  setupBsmRetailerReportRoutes(app, pool);

  // Which build this server runs: compare frontendBundle with dist/assets/index-*.js of the deployed release
  const serverStartedAt = new Date().toISOString();
  app.get('/api/build-info', (_req, res) => {
    let frontendBundle: string | null = null;
    try {
      const html = fs.readFileSync(path.join(process.cwd(), 'dist', 'index.html'), 'utf8');
      frontendBundle = html.match(/assets\/(index-[\w-]+\.js)/)?.[1] || null;
    } catch {
      frontendBundle = null;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, frontendBundle, serverStartedAt, mode: process.env.NODE_ENV === 'production' ? 'production' : 'development' });
  });

  // Explicit API 404 handler: guarantees that any unmatched API request returns JSON, NEVER index.html
  app.all('/api/*', (req, res) => {
    res.status(404).json({
      success: false,
      error: `API route not found: ${req.method} ${req.originalUrl || req.url}`,
      message: `API endpoint not found: ${req.method} ${req.originalUrl || req.url}`
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    try {
      // Loaded lazily: vite is a dev-only package (absent after `npm ci --omit=dev`),
      // so production must not require it at startup.
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: { server }
        },
        appType: "spa",
      });
      app.use(vite.middlewares);

      // Serve SPA index.html for all non-API client routes in development
      app.get('*', async (req, res, next) => {
        const url = req.originalUrl;
        try {
          let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
          template = await vite.transformIndexHtml(url, template);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
        } catch (e) {
          vite.ssrFixStacktrace(e as Error);
          next(e);
        }
      });
    } catch (e) {
      console.log("Vite not available, skipping dev server setup.", e);
    }
  } else {
    // Production serving
    const distPath = path.join(process.cwd(), 'dist');
    const publicAssetsPath = path.join(process.cwd(), 'public', 'assets');
    // dist/ also holds the server bundle: never serve dist/server.cjs(.map) as a static file.
    app.use((req, res, next) => {
      if (isServerBundlePath(req.path)) return res.status(404).send('Not found');
      next();
    });
    if (fs.existsSync(publicAssetsPath)) {
      app.use('/assets', express.static(publicAssetsPath, { maxAge: 0 }));
    }
    // index.html is never cached (browsers / proxies re-check it), so a deploy shows at once; the hashed
    // bundles it points to change name on every build and may be cached.
    const noCacheHtml = (res: any) => res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) noCacheHtml(res);
      }
    }));
    app.use(['/assets', '/images'], (req, res) => {
      res.status(404).send('Static asset not found');
    });
    app.get('*', (req, res) => {
      noCacheHtml(res);
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Start listening once all middlewares and routes are mounted
  server.listen(Number(PORT), "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
    startDrawListSnapshotKeepWarm(pool);
  });
}
startServer().catch((err) => {
  console.error("FATAL START SERVER ERROR:", err);
});
