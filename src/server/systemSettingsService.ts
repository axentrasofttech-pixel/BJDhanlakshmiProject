/**
 * ============================================================================
 * SYSTEM SETTINGS SERVICE (AUTHORITATIVE & PERSISTENT)
 * Project: Dhanlakshmi Mahaevents
 * 
 * Manages global system-level settings:
 * 1. "apply_revenue_adjustment": When ON, displayed revenue/financial totals
 *    are reduced by 10% (displaying 90% of original value).
 *    Original database records, invoices, payments, and ledger values remain untouched.
 * 2. "pause_operations": Global lockdown toggle. When ON:
 *    - Blocks all new retailer registrations (Razorpay & Manual)
 *    - Blocks all new coupon generation & issuance
 *    - Blocks all new coupon assignments to customers & retailers
 *    - All existing records, logins, reports, and data viewing remain fully accessible.
 * 
 * In-memory caching ensures zero-overhead checks while persistent MySQL storage
 * guarantees settings survive server restarts. Dynamic updates apply instantly
 * across backend and frontend without server restart.
 * ============================================================================
 */

import { Request, Response, NextFunction } from 'express';

export interface SystemSettingsState {
  apply_revenue_adjustment: boolean;
  revenue_adjustment_percentage: number;
  revenue_adjustment_factor: number;
  pause_operations: boolean;
  updated_at: string;
}

// In-memory cache for ultra-fast, zero-overhead lookups
let cachedSettings: SystemSettingsState = {
  apply_revenue_adjustment: false,
  revenue_adjustment_percentage: 10,
  revenue_adjustment_factor: 0.9,
  pause_operations: false,
  updated_at: new Date().toISOString()
};

let isInitialized = false;

export const REVENUE_ADJUSTMENT_FACTOR = 0.9;
export const OPERATIONS_PAUSED_ERROR_MESSAGE = "Registrations and coupon operations are temporarily paused by administrator.";

/**
 * Initializes the system_settings table in MySQL if it doesn't already exist,
 * seeds default values, and loads current settings into in-memory cache.
 */
export async function initSystemSettings(pool: any): Promise<SystemSettingsState> {
  try {
    // 1. Ensure table exists
    await pool.query(`
      CREATE TABLE IF NOT EXISTS \`system_settings\` (
        \`setting_key\` VARCHAR(100) NOT NULL PRIMARY KEY,
        \`setting_value\` VARCHAR(255) NOT NULL,
        \`description\` VARCHAR(255) NULL,
        \`updated_by\` INT NULL,
        \`updated_at\` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 2. Ensure initial default rows
    await pool.query(`
      INSERT IGNORE INTO \`system_settings\` (\`setting_key\`, \`setting_value\`, \`description\`)
      VALUES 
        ('apply_revenue_adjustment', '0', 'Apply Revenue Adjustment to displayed financial totals'),
        ('revenue_adjustment_percentage', '10', 'Revenue display adjustment reduction percentage (e.g. 10 for 10% reduction)'),
        ('pause_operations', '0', 'Pause Registrations & Coupon Operations lockdown flag');
    `);

    // 2a. DRAW LOCK row (src/server/drawLock.ts): seeded LOCKED, never overwritten here. It is not part of
    //     this cache or of updateSystemSettings: only the database changes it, and every draw/revert reads it
    //     fresh from the database.
    await pool.query(`
      INSERT IGNORE INTO \`system_settings\` (\`setting_key\`, \`setting_value\`, \`description\`)
      VALUES ('draws_locked', '1', 'DRAW LOCK: 1 = draws and reverts refused (HTTP 423), 0 = allowed. Change in the DB only.');
    `);

    // 2b. Ensure updated_by column exists even if table was created in an earlier migration
    try {
      const [colRows]: any = await pool.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'system_settings' AND COLUMN_NAME = 'updated_by'"
      );
      if (!colRows || colRows.length === 0) {
        await pool.query("ALTER TABLE `system_settings` ADD COLUMN `updated_by` INT NULL AFTER `description`");
      }
    } catch (colErr: any) {
      console.warn('[SystemSettings] Column check for updated_by:', colErr.message);
    }

    // 3. Load from database into cache
    const [rows]: any = await pool.query('SELECT setting_key, setting_value, updated_at FROM system_settings');
    let maxUpdated = new Date().toISOString();

    for (const row of rows) {
      if (row.setting_key === 'apply_revenue_adjustment') {
        cachedSettings.apply_revenue_adjustment = row.setting_value === '1' || row.setting_value === 'true';
      } else if (row.setting_key === 'revenue_adjustment_percentage') {
        const parsed = parseFloat(row.setting_value);
        if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) {
          cachedSettings.revenue_adjustment_percentage = parsed;
        }
      } else if (row.setting_key === 'pause_operations') {
        cachedSettings.pause_operations = row.setting_value === '1' || row.setting_value === 'true';
      }
      if (row.updated_at) {
        const d = new Date(row.updated_at).toISOString();
        if (d > maxUpdated) maxUpdated = d;
      }
    }

    // Recompute factor based on configured percentage: e.g. 10% -> 0.90, 15% -> 0.85
    cachedSettings.revenue_adjustment_factor = Math.round((1 - cachedSettings.revenue_adjustment_percentage / 100) * 10000) / 10000;
    cachedSettings.updated_at = maxUpdated;
    isInitialized = true;
    console.log('[SystemSettings] Initialized settings cache:', cachedSettings);
    return { ...cachedSettings };
  } catch (err: any) {
    console.error('[SystemSettings] Failed to initialize system_settings:', err.message);
    return { ...cachedSettings };
  }
}

/**
 * Synchronous in-memory check if Revenue Adjustment is enabled.
 */
export function isRevenueAdjustmentEnabled(): boolean {
  return cachedSettings.apply_revenue_adjustment;
}

/**
 * Returns currently configured reduction percentage (e.g. 10 for 10% reduction).
 */
export function getRevenueAdjustmentPercentage(): number {
  return cachedSettings.revenue_adjustment_percentage;
}

/**
 * Synchronous in-memory check if Operations Lockdown is active.
 */
export function isOperationsPaused(): boolean {
  return cachedSettings.pause_operations;
}

/**
 * Returns current revenue adjustment multiplier: dynamic factor (e.g. 0.9 for 10%) if ON, 1.0 if OFF.
 */
export function getRevenueAdjustmentMultiplier(): number {
  return cachedSettings.apply_revenue_adjustment ? cachedSettings.revenue_adjustment_factor : 1.0;
}

/**
 * Adjusts a financial amount by the configured reduction factor if revenue adjustment is enabled.
 * Formats output as a 2-decimal string.
 * Preserves 0.00 and handles null/undefined gracefully.
 * Never mutates database or raw data.
 */
export function adjustRevenueAmount(rawAmount: number | string | null | undefined): string {
  const num = Number(rawAmount || 0);
  if (isNaN(num)) return '0.00';
  if (!cachedSettings.apply_revenue_adjustment) {
    return num.toFixed(2);
  }
  const factor = cachedSettings.revenue_adjustment_factor;
  const adjusted = Math.round(num * factor * 100) / 100;
  return adjusted.toFixed(2);
}

/**
 * Adjusts a financial amount number by the configured reduction factor if revenue adjustment is enabled.
 * Returns a rounded number.
 */
export function adjustRevenueNumber(rawAmount: number | string | null | undefined): number {
  const num = Number(rawAmount || 0);
  if (isNaN(num)) return 0;
  if (!cachedSettings.apply_revenue_adjustment) {
    return num;
  }
  const factor = cachedSettings.revenue_adjustment_factor;
  return Math.round(num * factor * 100) / 100;
}

/**
 * Retrieves current system settings. Can query DB if pool provided or return cached settings.
 */
export async function getSystemSettings(pool?: any): Promise<SystemSettingsState> {
  if (pool && !isInitialized) {
    await initSystemSettings(pool);
  }
  return { ...cachedSettings };
}

/**
 * Authoritatively updates one or both system settings in MySQL and updates in-memory cache.
 */
export async function updateSystemSettings(
  pool: any,
  updates: {
    apply_revenue_adjustment?: boolean | string | number;
    revenue_adjustment_percentage?: number | string;
    pause_operations?: boolean | string | number;
  },
  adminUserId?: number | null
): Promise<{ success: boolean; settings: SystemSettingsState; message: string }> {
  try {
    if (updates.apply_revenue_adjustment !== undefined) {
      const boolVal = updates.apply_revenue_adjustment === true || updates.apply_revenue_adjustment === '1' || updates.apply_revenue_adjustment === 1;
      const strVal = boolVal ? '1' : '0';
      try {
        await pool.query(
          `INSERT INTO system_settings (setting_key, setting_value, updated_by, updated_at) 
           VALUES ('apply_revenue_adjustment', ?, ?, NOW()) 
           ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), updated_at = NOW()`,
          [strVal, adminUserId || null]
        );
      } catch (sqlErr: any) {
        if (sqlErr.message && sqlErr.message.includes("Unknown column 'updated_by'")) {
          await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value, updated_at) 
             VALUES ('apply_revenue_adjustment', ?, NOW()) 
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = NOW()`,
            [strVal]
          );
        } else {
          throw sqlErr;
        }
      }
      cachedSettings.apply_revenue_adjustment = boolVal;
    }

    if (updates.revenue_adjustment_percentage !== undefined) {
      const parsed = parseFloat(String(updates.revenue_adjustment_percentage));
      if (!isNaN(parsed) && parsed >= 0 && parsed <= 100) {
        try {
          await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value, updated_by, updated_at) 
             VALUES ('revenue_adjustment_percentage', ?, ?, NOW()) 
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), updated_at = NOW()`,
            [String(parsed), adminUserId || null]
          );
        } catch (sqlErr: any) {
          if (sqlErr.message && sqlErr.message.includes("Unknown column 'updated_by'")) {
            await pool.query(
              `INSERT INTO system_settings (setting_key, setting_value, updated_at) 
               VALUES ('revenue_adjustment_percentage', ?, NOW()) 
               ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = NOW()`,
              [String(parsed)]
            );
          } else {
            throw sqlErr;
          }
        }
        cachedSettings.revenue_adjustment_percentage = parsed;
        cachedSettings.revenue_adjustment_factor = Math.round((1 - parsed / 100) * 10000) / 10000;
      }
    }

    if (updates.pause_operations !== undefined) {
      const boolVal = updates.pause_operations === true || updates.pause_operations === '1' || updates.pause_operations === 1;
      const strVal = boolVal ? '1' : '0';
      try {
        await pool.query(
          `INSERT INTO system_settings (setting_key, setting_value, updated_by, updated_at) 
           VALUES ('pause_operations', ?, ?, NOW()) 
           ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), updated_at = NOW()`,
          [strVal, adminUserId || null]
        );
      } catch (sqlErr: any) {
        if (sqlErr.message && sqlErr.message.includes("Unknown column 'updated_by'")) {
          await pool.query(
            `INSERT INTO system_settings (setting_key, setting_value, updated_at) 
             VALUES ('pause_operations', ?, NOW()) 
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = NOW()`,
            [strVal]
          );
        } else {
          throw sqlErr;
        }
      }
      cachedSettings.pause_operations = boolVal;
    }

    cachedSettings.updated_at = new Date().toISOString();

    console.log(`[SystemSettings] Settings updated by Admin #${adminUserId || 'SYSTEM'}:`, cachedSettings);

    return {
      success: true,
      settings: { ...cachedSettings },
      message: "System settings updated successfully."
    };
  } catch (err: any) {
    console.error("[SystemSettings] Failed to update settings in database:", err.message);
    throw err;
  }
}

/**
 * Express middleware to strictly block operations when pause_operations is ON.
 * Enforces lockdown on backend APIs, preventing bypass through direct HTTP calls.
 */
export function checkOperationsNotPaused(req: Request, res: Response, next: NextFunction) {
  if (isOperationsPaused()) {
    return res.status(403).json({
      success: false,
      error: OPERATIONS_PAUSED_ERROR_MESSAGE,
      message: OPERATIONS_PAUSED_ERROR_MESSAGE,
      code: "OPERATIONS_PAUSED"
    });
  }
  return next();
}
