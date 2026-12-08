import { Express, Request, Response } from 'express';
import { isOperationsPaused, OPERATIONS_PAUSED_ERROR_MESSAGE } from '../systemSettingsService';
import {
  hashPassword,
  comparePassword,
  generateHierarchyToken,
  formatHierarchyPath,
  isDescendantPath,
  authenticateHierarchyToken,
  authenticateHierarchyOrAdmin,
  verifyHierarchyOwnership,
  generateBsmRegistrationToken,
  verifyBsmRegistrationToken
} from './hierarchyAuth';
import {
  validateChildRole,
  validateProfileInput,
  validateSelfProfileInput,
  validateChangePinInput,
  validateHierarchyLoginInput,
  validatePagination,
  validateSorting,
  validateShopInput,
  validateBsmAssignment,
  validateReportQuery,
  validateAdminChangePasswordInput
} from './hierarchyValidators';
import { levelLabel } from '../../utils/levelLabels';
import {
  buildHierarchyTree,
  getScopedHierarchyStats,
  isPhoneRegistered,
  isEmailRegistered,
  getNextHierarchyName,
  recordShopAssignmentAudit,
  verifyBsmAssignmentTarget,
  verifyShopTerritoryOwnership,
  isRetailerContactRegistered,
  resolveHierarchyLineage
} from './hierarchyService';
import {
  getHierarchyOverviewReport,
  getHierarchyPerformanceReport,
  getScopedShopReports,
  getScopedShopDetail,
  getScopedCustomerReports,
  getScopedCustomerDetail,
  getScopedCouponReports,
  getScopedInvoiceReports,
  getScopedBsmPerformanceReports,
  parseDateRangeFilter
} from './hierarchyReportService';
import { ensureZsmPaymentSettingsRecord } from '../zsmPaymentService';
import ExcelJS from 'exceljs';
import {
  formatISTDate,
  formatISTDateTime,
  formatISTDateOnly,
  getTodayIST,
  getYesterdayIST,
  getTomorrowIST,
  getNextDayYMD,
  buildISTDateFilter
} from '../../utils/timezone';

/**
 * Maps hierarchy role abbreviations to human-readable performance category titles.
 */
export function getPerformanceRoleTitle(role: string): string {
  switch (String(role).toUpperCase().trim()) {
    case 'RSM': return 'Platinum';
    case 'ASM': return 'Gold';
    case 'BSM': return 'Silver';
    case 'ZSM': return 'Diamond';
    case 'ALL':
    case 'COMBINED': return 'Combined';
    default: return role;
  }
}

/**
 * Helper to parse ZSM date filter for Customer-Assigned Coupons in territory shops.
 * Options supported:
 * - 'today'
 * - 'yesterday'
 * - 'custom' (with date or start_date/end_date in YYYY-MM-DD)
 * - 'all' (default, no filter)
 * Evaluated strictly in Asia/Kolkata (IST) calendar day boundaries.
 */
export function parseZsmAssignedCouponsDateFilter(query: any): {
  hasFilter: boolean;
  startStr: string;
  nextStr: string;
  label: string;
  error?: string;
} {
  const rawPreset = (query.date_filter || query.range || query.date_preset || '').toString().toLowerCase().trim();
  const rawDate = (query.date || query.start_date || query.startDate || query.from || query.from_date || '').toString().trim();
  const rawEndDate = (query.end_date || query.endDate || query.to || query.to_date || '').toString().trim();

  if (rawPreset === 'today') {
    const today = getTodayIST();
    const nextDay = getNextDayYMD(today);
    return {
      hasFilter: true,
      startStr: `${today} 00:00:00`,
      nextStr: `${nextDay} 00:00:00`,
      label: 'Today'
    };
  }

  if (rawPreset === 'tomorrow') {
    const tomorrow = getTomorrowIST();
    const nextDay = getNextDayYMD(tomorrow);
    return {
      hasFilter: true,
      startStr: `${tomorrow} 00:00:00`,
      nextStr: `${nextDay} 00:00:00`,
      label: 'Tomorrow'
    };
  }

  if (rawPreset === 'yesterday') {
    const yesterday = getYesterdayIST();
    const today = getTodayIST();
    return {
      hasFilter: true,
      startStr: `${yesterday} 00:00:00`,
      nextStr: `${today} 00:00:00`,
      label: 'Yesterday'
    };
  }

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

  // Single Custom Date
  if (rawPreset === 'custom') {
    if (!rawDate) {
      return { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates', error: 'Please select a custom date.' };
    }
    if (!dateRegex.test(rawDate)) {
      return { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates', error: 'Invalid date format (YYYY-MM-DD required).' };
    }
    const nextDay = getNextDayYMD(rawDate);
    return {
      hasFilter: true,
      startStr: `${rawDate} 00:00:00`,
      nextStr: `${nextDay} 00:00:00`,
      label: formatISTDate(rawDate)
    };
  }

  // Custom Date Range
  if (rawPreset === 'custom_range' || rawPreset === 'range') {
    if (!rawDate || !rawEndDate) {
      return { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates', error: 'Please select both From Date and To Date.' };
    }
    if (!dateRegex.test(rawDate) || !dateRegex.test(rawEndDate)) {
      return { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates', error: 'Invalid date format (YYYY-MM-DD required).' };
    }
    if (rawDate > rawEndDate) {
      return { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates', error: 'From Date cannot be later than To Date.' };
    }
    const nextDay = getNextDayYMD(rawEndDate);
    const label = rawDate === rawEndDate 
      ? formatISTDate(rawDate) 
      : `${formatISTDate(rawDate)} to ${formatISTDate(rawEndDate)}`;
    return {
      hasFilter: true,
      startStr: `${rawDate} 00:00:00`,
      nextStr: `${nextDay} 00:00:00`,
      label
    };
  }

  // Backwards compatibility for raw date passed without preset
  if (!rawPreset && rawDate && dateRegex.test(rawDate)) {
    const endDate = rawEndDate && dateRegex.test(rawEndDate) && rawEndDate >= rawDate ? rawEndDate : rawDate;
    const nextDay = getNextDayYMD(endDate);
    const label = rawDate === endDate ? formatISTDate(rawDate) : `${formatISTDate(rawDate)} to ${formatISTDate(endDate)}`;
    return {
      hasFilter: true,
      startStr: `${rawDate} 00:00:00`,
      nextStr: `${nextDay} 00:00:00`,
      label
    };
  }

  return { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates' };
}

/**
 * Returns a human-readable display label for the retailer registration date filter.
 */
export function getRegistrationDateFilterLabel(query: any): string {
  if (!query) return '';
  const preset = (query.date_filter || query.range || query.date_preset || '').toString().toLowerCase().trim();
  const rawDate = (query.date || query.start_date || query.startDate || query.from || query.from_date || '').toString().trim();
  const rawEndDate = (query.end_date || query.endDate || query.to || query.to_date || '').toString().trim();

  if (preset === 'today') return 'Today';
  if (preset === 'tomorrow') return 'Tomorrow';
  if (preset === 'yesterday') return 'Yesterday';
  if (preset === 'custom' && rawDate) {
    return formatISTDate(rawDate);
  }
  if ((preset === 'custom_range' || preset === 'range') && rawDate && rawEndDate) {
    return rawDate === rawEndDate
      ? formatISTDate(rawDate)
      : `${formatISTDate(rawDate)} to ${formatISTDate(rawEndDate)}`;
  }
  if (rawDate && rawEndDate) {
    return rawDate === rawEndDate
      ? formatISTDate(rawDate)
      : `${formatISTDate(rawDate)} to ${formatISTDate(rawEndDate)}`;
  }
  if (rawDate) return formatISTDate(rawDate);
  return '';
}

export function setupHierarchyRoutes(app: Express, pool: any) {

  // ============================================================
  // AUTHENTICATION
  // ============================================================

  /**
   * POST /api/hierarchy/login
   * Authenticate hierarchy manager (Mobile Number + Password/PIN)
   * Hierarchy operators log in strictly using 10-digit Mobile Number and Password/PIN (bcrypt).
   * Rejects system name (Diamond, Platinum...), full name, or email as login identifier.
   */
  app.post('/api/hierarchy/login', async (req: Request, res: Response) => {
    try {
      const loginVal = validateHierarchyLoginInput(req.body);
      if (!loginVal.valid || !loginVal.data) {
        return res.status(400).json({
          success: false,
          message: loginVal.error || "Mobile number and password are required"
        });
      }

      const { mobile, password } = loginVal.data;

      const [rows]: any = await pool.query(
        `SELECT id, role, parent_id, name, full_name, email, phone, status, path, password_hash 
         FROM hierarchy_users 
         WHERE phone = ?`,
        [mobile]
      );

      // Generic authentication failure (prevents user enumeration)
      if (rows.length === 0) {
        return res.status(401).json({
          success: false,
          message: "Invalid credentials"
        });
      }

      const user = rows[0];

      // Only Active users can authenticate
      if (user.status !== 'Active') {
        return res.status(401).json({
          success: false,
          message: "Account is inactive or suspended"
        });
      }

      // Verify bcrypt password/PIN
      const passwordValid = await comparePassword(password, user.password_hash);
      if (!passwordValid) {
        return res.status(401).json({
          success: false,
          message: "Invalid credentials"
        });
      }

      // Generate 8-hour JWT
      const token = generateHierarchyToken({ id: user.id, role: user.role });

      // Return user info strictly omitting password_hash
      const { password_hash, ...safeUser } = user;

      return res.json({
        success: true,
        message: "Login successful",
        token,
        user: {
          ...safeUser,
          mobile: safeUser.phone
        }
      });
    } catch (err: any) {
      console.error("Hierarchy login error:", err.message);
      return res.status(500).json({
        success: false,
        message: "Internal authentication error"
      });
    }
  });

  /**
   * GET /api/hierarchy/next-name
   * Previews the next auto-generated sequence name for a hierarchy role (Diamond, Platinum, Gold, Silver).
   */
  app.get('/api/hierarchy/next-name', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const roleParam = String(req.query.role || '').toUpperCase();
      if (!['ZSM', 'RSM', 'ASM', 'BSM'].includes(roleParam)) {
        return res.status(400).json({ success: false, message: "Invalid or missing role parameter" });
      }
      const nextName = await getNextHierarchyName(pool, roleParam);
      return res.json({ success: true, role: roleParam, nextName });
    } catch (err: any) {
      console.error("Error generating next hierarchy tier name:", err.message);
      return res.status(500).json({ success: false, message: "Error generating next tier name" });
    }
  });


  // ============================================================
  // CALLER IDENTITY & HIERARCHY SUBTREE
  // ============================================================

  /**
   * GET /api/hierarchy/me, /api/profile/me
   * Retrieve authenticated user profile
   */
  app.get(['/api/hierarchy/me', '/api/profile/me'], authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    const user: any = { ...req.hierarchyUser };
    user.mobile = user.phone;
    if (user.role === 'BSM') {
      const lineage = await resolveHierarchyLineage(pool, user.id);
      const effectiveZsmId = lineage.zsm_id || null;
      user.zsm_id = effectiveZsmId;

      const [locs]: any = await pool.query(
        `SELECT l.id, l.location_name, l.base_name, l.display_order, l.zsm_id 
         FROM locations l 
         JOIN bsm_locations bl ON l.id = bl.location_id 
         WHERE bl.bsm_id = ? AND l.status = 'active' 
         ORDER BY l.display_order ASC, l.location_name ASC`,
        [user.id]
      );
      user.locations = locs.map((loc: any) => ({
        ...loc,
        zsm_id: loc.zsm_id !== null && loc.zsm_id !== undefined ? loc.zsm_id : effectiveZsmId
      }));
    } else if (user.role === 'ASM' || user.role === 'RSM') {
      const [locs]: any = await pool.query(
        `SELECT DISTINCT l.id, l.location_name, l.base_name, l.display_order, l.zsm_id 
         FROM locations l 
         JOIN bsm_locations bl ON l.id = bl.location_id 
         JOIN hierarchy_users bsm ON bl.bsm_id = bsm.id 
         WHERE bsm.path LIKE CONCAT(?, '%') AND l.status = 'active' 
         ORDER BY l.display_order ASC, l.location_name ASC`,
        [user.path]
      );
      user.locations = locs;
    } else if (user.role === 'ZSM') {
      const [locs]: any = await pool.query(
        `SELECT l.id, l.location_name, l.base_name, l.display_order, l.zsm_id 
         FROM locations l 
         WHERE l.zsm_id = ? AND l.status = 'active' 
         ORDER BY l.display_order ASC, l.location_name ASC`,
        [user.id]
      );
      user.locations = locs;
    }
    return res.json({
      success: true,
      user
    });
  });

  /**
   * PUT /api/hierarchy/me, /api/profile/me
   * Self-service profile update for logged-in ZSM, RSM, ASM, and BSM users.
   * Permitted fields: full_name, address, email, pin_code, phone/mobile.
   * Strictly uses caller ID from authenticated session/token (req.hierarchyUser.id).
   * Never trusts a user ID supplied by the client.
   * Strictly disallows changing role, parent_id, path, status, password, or permissions.
   * Prevents mass assignment by strictly rejecting unexpected or administrative fields.
   */
  app.put(['/api/hierarchy/me', '/api/profile/me'], authenticateHierarchyToken(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;

      // Super Admin uses central admin profile endpoints
      if ((caller.role as string) === 'ADMIN') {
        return res.status(400).json({
          success: false,
          message: "Super Admin should manage profile via administrative settings."
        });
      }

      // Validate input fields and reject unexpected fields (mass assignment prevention)
      const val = validateSelfProfileInput(req.body);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const p = val.data;

      // Uniqueness check for email against other users
      if (p.email && p.email !== caller.email) {
        const emailTaken = await isEmailRegistered(pool, p.email, caller.id);
        if (emailTaken) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
      }

      // Phone number editing is strictly disabled - phone numbers are permanent login identifiers
      if (p.phone && p.phone !== caller.phone) {
        return res.status(403).json({
          success: false,
          code: 'PHONE_UPDATE_FORBIDDEN',
          message: "Phone number editing has been disabled. Phone numbers are permanent login identifiers and cannot be changed."
        });
      }

      // Construct parameterized update strictly targeting caller.id
      const updateFields: string[] = [];
      const updateParams: any[] = [];

      if (p.full_name !== undefined) {
        updateFields.push("full_name = ?");
        updateParams.push(p.full_name);
      }
      if (p.address !== undefined) {
        updateFields.push("address = ?");
        updateParams.push(p.address);
      }
      if (p.email !== undefined) {
        updateFields.push("email = ?");
        updateParams.push(p.email);
      }
      if (p.pin_code !== undefined) {
        updateFields.push("pin_code = ?");
        updateParams.push(p.pin_code);
      }

      if (updateFields.length === 0) {
        return res.status(400).json({ success: false, message: "No valid profile fields provided for update" });
      }

      updateParams.push(caller.id);
      await pool.query(
        `UPDATE hierarchy_users SET ${updateFields.join(', ')} WHERE id = ?`,
        updateParams
      );

      // Fetch fresh updated user row from DB
      const [rows]: any = await pool.query(
        `SELECT id, role, parent_id, name, full_name, email, phone, address, pin_code, status, path, created_at, updated_at 
         FROM hierarchy_users 
         WHERE id = ?`,
        [caller.id]
      );

      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: "User not found" });
      }

      const updatedUser: any = rows[0];
      updatedUser.mobile = updatedUser.phone;

      if (updatedUser.role === 'BSM') {
        const [locs]: any = await pool.query(
          `SELECT l.id, l.location_name, l.base_name, l.display_order 
           FROM locations l 
           JOIN bsm_locations bl ON l.id = bl.location_id 
           WHERE bl.bsm_id = ? AND l.status = 'active' 
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [updatedUser.id]
        );
        updatedUser.locations = locs;
      }

      return res.json({
        success: true,
        message: "Profile updated successfully",
        user: updatedUser
      });
    } catch (err: any) {
      console.error("Error updating self profile:", err.message);
      return res.status(500).json({ success: false, message: "Error updating profile" });
    }
  });

  /**
   * PUT /api/hierarchy/me/pin, POST /api/hierarchy/me/pin
   * Self-service login PIN change for authenticated hierarchy users (ZSM, RSM, ASM, BSM).
   * Strictly uses caller ID from authenticated session/token (req.hierarchyUser.id).
   * Verifies current PIN against stored password_hash before applying update.
   * Validates new PIN is strictly 4 numeric digits.
   * Hashes new PIN with bcrypt (work factor 12) and updates hierarchy_users.password_hash.
   */
  app.all(['/api/hierarchy/me/pin', '/api/profile/me/pin'], authenticateHierarchyToken(pool), async (req: Request, res: Response) => {
    if (req.method !== 'PUT' && req.method !== 'POST') {
      return res.status(405).json({ success: false, message: "Method not allowed. Use PUT or POST." });
    }

    try {
      const caller = req.hierarchyUser!;

      // 1. Live status check
      if (caller.status !== 'Active') {
        return res.status(403).json({ success: false, message: "Account is not active" });
      }

      // 2. Super Admin manages credentials centrally
      if ((caller.role as string) === 'ADMIN') {
        return res.status(400).json({
          success: false,
          message: "Super Admin should manage credentials via administrative settings."
        });
      }

      // 3. Validate input payload
      const val = validateChangePinInput(req.body);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const { current_pin, new_pin } = val.data;

      // 4. Fetch stored password_hash from DB for caller.id
      const [rows]: any = await pool.query(
        "SELECT id, role, password_hash, status FROM hierarchy_users WHERE id = ?",
        [caller.id]
      );

      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: "User not found" });
      }

      const userRecord = rows[0];

      // 5. Verify current PIN against stored password_hash
      const isCurrentValid = await comparePassword(current_pin, userRecord.password_hash);
      if (!isCurrentValid) {
        return res.status(400).json({
          success: false,
          message: "Current PIN is incorrect"
        });
      }

      // 6. Hash new PIN with bcrypt (work factor 12)
      const newPasswordHash = await hashPassword(new_pin);

      // 7. Update password_hash strictly for caller.id leaving all other columns untouched
      await pool.query(
        "UPDATE hierarchy_users SET password_hash = ? WHERE id = ?",
        [newPasswordHash, caller.id]
      );

      console.log(`[SECURITY_AUDIT] Self-service PIN changed for ${caller.role} ID ${caller.id} (${caller.name})`);

      return res.json({
        success: true,
        message: "PIN changed successfully"
      });
    } catch (err: any) {
      console.error("Error changing self PIN:", err.message);
      return res.status(500).json({ success: false, message: "Error changing PIN" });
    }
  });

  /**
   * GET /api/hierarchy/me/children
   * Retrieve immediate subordinates (WHERE parent_id = caller.id)
   * Supports pagination, search, status filter, and sorting.
   */
  app.get('/api/hierarchy/me/children', authenticateHierarchyToken(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const { page, limit, offset } = validatePagination(req.query);
      const { sortBy, sortOrder } = validateSorting(req.query, ['name', 'created_at', 'status', 'role'], 'id', 'ASC');

      let whereClause = "WHERE parent_id = ?";
      const params: any[] = [caller.id];

      // Status filter
      if (req.query.status && ['Active', 'Inactive', 'Suspended'].includes(req.query.status as string)) {
        whereClause += " AND status = ?";
        params.push(req.query.status);
      }

      // Search filter
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClause += " AND (name LIKE ? OR full_name LIKE ? OR phone LIKE ? OR email LIKE ?)";
        params.push(term, term, term, term);
      }

      // Total count
      const [countRows]: any = await pool.query(
        `SELECT COUNT(*) as total FROM hierarchy_users ${whereClause}`,
        params
      );
      const total = Number(countRows[0]?.total || 0);

      // Data query
      const dataParams = [...params, limit, offset];
      const [children]: any = await pool.query(
        `SELECT id, role, parent_id, name, full_name, email, phone, status, path, created_at, updated_at 
         FROM hierarchy_users 
         ${whereClause} 
         ORDER BY ${sortBy} ${sortOrder} 
         LIMIT ? OFFSET ?`,
        dataParams
      );

      // Attach assigned locations for BSM children
      const bsmChildIds = children.filter((c: any) => c.role === 'BSM').map((c: any) => c.id);
      if (bsmChildIds.length > 0) {
        const [locRows]: any = await pool.query(
          `SELECT bl.bsm_id, l.id, l.location_name, l.base_name, l.display_order
           FROM locations l
           JOIN bsm_locations bl ON l.id = bl.location_id
           WHERE bl.bsm_id IN (?) AND l.status = 'active'
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [bsmChildIds]
        );
        const locsByBsm: Record<number, any[]> = {};
        for (const r of locRows) {
          if (!locsByBsm[r.bsm_id]) locsByBsm[r.bsm_id] = [];
          locsByBsm[r.bsm_id].push({
            id: r.id,
            location_name: r.location_name,
            base_name: r.base_name,
            display_order: r.display_order
          });
        }
        for (const c of children) {
          if (c.role === 'BSM') {
            c.locations = locsByBsm[c.id] || [];
          }
        }
      }

      return res.json({
        success: true,
        children,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      });
    } catch (err: any) {
      console.error("Error fetching children:", err.message);
      return res.status(500).json({ success: false, message: "Error fetching direct subordinates" });
    }
  });

  /**
   * GET /api/hierarchy/me/children/export
   * Exports all direct subordinates of the caller to an Excel spreadsheet.
   */
  app.get('/api/hierarchy/me/children/export', authenticateHierarchyToken(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const { sortBy, sortOrder } = validateSorting(req.query, ['name', 'created_at', 'status', 'role'], 'id', 'ASC');

      let whereClause = "WHERE parent_id = ?";
      const params: any[] = [caller.id];

      if (req.query.status && ['Active', 'Inactive', 'Suspended'].includes(req.query.status as string)) {
        whereClause += " AND status = ?";
        params.push(req.query.status);
      }

      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClause += " AND (name LIKE ? OR full_name LIKE ? OR phone LIKE ? OR email LIKE ?)";
        params.push(term, term, term, term);
      }

      const [children]: any = await pool.query(
        `SELECT id, role, parent_id, name, full_name, email, phone, status, path, created_at, updated_at 
         FROM hierarchy_users 
         ${whereClause} 
         ORDER BY ${sortBy} ${sortOrder}`,
        params
      );

      if (children.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No downline team members found matching the selected filters to export.'
        });
      }

      // Attach locations for BSM children
      const bsmChildIds = children.filter((c: any) => c.role === 'BSM').map((c: any) => c.id);
      if (bsmChildIds.length > 0) {
        const [locRows]: any = await pool.query(
          `SELECT bl.bsm_id, l.location_name
           FROM locations l
           JOIN bsm_locations bl ON l.id = bl.location_id
           WHERE bl.bsm_id IN (?) AND l.status = 'active'
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [bsmChildIds]
        );
        const locsByBsm: Record<number, string[]> = {};
        for (const r of locRows) {
          if (!locsByBsm[r.bsm_id]) locsByBsm[r.bsm_id] = [];
          locsByBsm[r.bsm_id].push(r.location_name);
        }
        for (const c of children) {
          if (c.role === 'BSM') {
            c.location_names = (locsByBsm[c.id] || []).join(', ');
          }
        }
      }

      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'B.J. Dhanlakshmi Mahaevents';
      workbook.lastModifiedBy = caller.name || 'Hierarchy Manager';
      workbook.created = new Date();
      workbook.modified = new Date();

      const worksheet = workbook.addWorksheet('Downline Team', {
        views: [{ showGridLines: true }]
      });

      // Title Banner
      worksheet.mergeCells('A1:I1');
      const titleCell = worksheet.getCell('A1');
      titleCell.value = 'B.J. DHANLAKSHMI MAHAEVENTS — DOWNLINE TEAM REPORT';
      titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 36;

      // Subtitle
      worksheet.mergeCells('A2:I2');
      const subtitleCell = worksheet.getCell('A2');
      const generatedAt = formatISTDateTime(new Date());
      const scopeDetails = [
        `Generated: ${generatedAt}`,
        `Supervising Manager: ${caller.name || 'Manager'} (${caller.role})`,
        req.query.status ? `Status: ${req.query.status}` : '',
        req.query.search ? `Search: "${req.query.search}"` : ''
      ].filter(Boolean).join('  |  ');
      subtitleCell.value = scopeDetails;
      subtitleCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
      subtitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      subtitleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(2).height = 20;

      // Headers Row 4
      const headers = [
        '#',
        'Role',
        'Officer Name',
        'System Username',
        'Mobile Number',
        'Email',
        'Assigned Territory Locations',
        'Status',
        'Joined Date'
      ];

      const headerRow = worksheet.getRow(4);
      headerRow.values = headers;
      headerRow.height = 26;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });

      let currentRowIdx = 5;
      children.forEach((c: any, idx: number) => {
        const row = worksheet.getRow(currentRowIdx);
        row.values = [
          idx + 1,
          getPerformanceRoleTitle(c.role) || c.role,
          c.full_name || c.name || '—',
          c.name || '—',
          c.phone || '—',
          c.email || '—',
          c.location_names || (c.role === 'BSM' ? 'None assigned' : '—'),
          c.status || 'Active',
          c.created_at ? formatISTDate(c.created_at) : '—'
        ];
        row.height = 20;

        const isAlt = idx % 2 === 1;
        row.eachCell((cell, colNum) => {
          cell.font = { name: 'Calibri', size: 10 };
          if (isAlt) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFF1F5F9' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFF1F5F9' } },
            right: { style: 'thin', color: { argb: 'FFF1F5F9' } }
          };
          if (colNum === 1 || colNum === 2 || colNum === 8 || colNum === 9) {
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: 'left', vertical: 'middle' };
          }
        });

        currentRowIdx++;
      });

      // Total Row
      const totalRow = worksheet.getRow(currentRowIdx);
      totalRow.values = [
        '',
        `TOTAL (${children.length} OFFICERS)`,
        '',
        '',
        '',
        '',
        '',
        '',
        ''
      ];
      totalRow.height = 24;
      totalRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0B1F3A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } }
        };
      });

      worksheet.columns = [
        { width: 6 },
        { width: 14 },
        { width: 24 },
        { width: 18 },
        { width: 16 },
        { width: 24 },
        { width: 30 },
        { width: 14 },
        { width: 16 }
      ];

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const filename = `Downline_Team_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

      await workbook.xlsx.write(res);
      res.end();
    } catch (err: any) {
      console.error('Error exporting downline team to Excel:', err.message);
      return res.status(500).json({ success: false, message: 'Failed to export downline team to Excel' });
    }
  });

  /**
   * GET /api/hierarchy/me/tree
   * Returns in-memory nested hierarchy tree of caller's downline (children: [...])
   * Strictly excludes password_hash.
   */
  app.get('/api/hierarchy/me/tree', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;

      let query: string;
      let params: any[];

      if (caller.role === 'ADMIN') {
        query = `SELECT id, role, parent_id, name, full_name, email, phone, status, path, created_at, updated_at 
                 FROM hierarchy_users 
                 ORDER BY path ASC`;
        params = [];
      } else {
        query = `SELECT id, role, parent_id, name, full_name, email, phone, status, path, created_at, updated_at 
                 FROM hierarchy_users 
                 WHERE path LIKE CONCAT(?, '%') 
                 ORDER BY path ASC`;
        params = [caller.path];
      }

      const [flatUsers]: any = await pool.query(query, params);

      // Build nested in-memory tree
      const rootId = caller.role === 'ADMIN' ? null : caller.id;
      const tree = buildHierarchyTree(flatUsers, rootId);

      // Collect all BSM users in the scope
      const bsmUsers = flatUsers.filter((u: any) => u.role === 'BSM');
      const bsmIds = bsmUsers.map((u: any) => u.id);

      if (bsmIds.length > 0) {
        // 1. Batch query all assigned Retailer/Shop records for these BSMs
        // Strictly filters r.role = 'Retailer' to prevent displaying Reseller records
        const [shops]: any = await pool.query(
          `SELECT r.id, r.shop_name as name, 'SHOP' as role, r.status, r.contact_no as phone,
                  r.bsm_id, r.location_id, loc.location_name, r.created_at
           FROM retailers r
           LEFT JOIN locations loc ON r.location_id = loc.id
           WHERE r.role = 'Retailer'
             AND r.bsm_id IN (?)
           ORDER BY r.shop_name ASC`,
          [bsmIds]
        );

        const shopIds = shops.map((s: any) => s.id);
        const couponCountMap = new Map<number, number>();
        const customersByShopId = new Map<number, any[]>();

        if (shopIds.length > 0) {
          // 2. Batch query total coupon counts per shop
          const [couponCounts]: any = await pool.query(
            `SELECT retailer_id, COUNT(*) as coupons_count
             FROM coupons
             WHERE retailer_id IN (?)
             GROUP BY retailer_id`,
            [shopIds]
          );
          for (const c of couponCounts) {
            couponCountMap.set(c.retailer_id, Number(c.coupons_count || 0));
          }

          // 3. Batch query associated customers with aggregated loan numbers and coupon counts
          const [customers]: any = await pool.query(
            `SELECT cust.id, cust.name, 'CUSTOMER' as role, cust.mobile as phone, 'Active' as status, cust.created_at,
                    c.retailer_id,
                    COUNT(DISTINCT cc.coupon_id) as coupons_count,
                    GROUP_CONCAT(DISTINCT cc.loan_number ORDER BY cc.id SEPARATOR ', ') as loan_numbers
             FROM customer_coupons cc
             JOIN customers cust ON cc.customer_id = cust.id
             JOIN coupons c ON cc.coupon_id = c.id
             WHERE c.retailer_id IN (?)
             GROUP BY cust.id, cust.name, cust.mobile, cust.created_at, c.retailer_id
             ORDER BY cust.name ASC`,
            [shopIds]
          );

          for (const cust of customers) {
            if (!customersByShopId.has(cust.retailer_id)) {
              customersByShopId.set(cust.retailer_id, []);
            }
            customersByShopId.get(cust.retailer_id)!.push({
              id: cust.id,
              role: 'CUSTOMER',
              parent_id: cust.retailer_id,
              name: cust.name,
              phone: cust.phone || null,
              status: cust.status,
              created_at: cust.created_at ? new Date(cust.created_at).toISOString() : new Date().toISOString(),
              loan_numbers: cust.loan_numbers ? String(cust.loan_numbers).trim() : null,
              coupons_count: Number(cust.coupons_count || 0),
              children: []
            });
          }
        }

        // Group shops by bsm_id
        const shopsByBsmId = new Map<number, any[]>();
        for (const s of shops) {
          const shopCusts = customersByShopId.get(s.id) || [];
          const shopNode = {
            id: s.id,
            role: 'SHOP',
            parent_id: s.bsm_id,
            name: s.name,
            phone: s.phone || null,
            status: s.status || 'Active',
            location_id: s.location_id || null,
            location_name: s.location_name || null,
            coupons_count: couponCountMap.get(s.id) || 0,
            customers_count: shopCusts.length,
            created_at: s.created_at ? new Date(s.created_at).toISOString() : new Date().toISOString(),
            children: shopCusts
          };
          if (!shopsByBsmId.has(s.bsm_id)) {
            shopsByBsmId.set(s.bsm_id, []);
          }
          shopsByBsmId.get(s.bsm_id)!.push(shopNode);
        }

        // Attach shops to each BSM in the tree
        const attachShopsToBsm = (nodes: any[]) => {
          for (const node of nodes) {
            if (node.role === 'BSM') {
              node.children = shopsByBsmId.get(node.id) || [];
            } else if (node.children && node.children.length > 0) {
              attachShopsToBsm(node.children);
            }
          }
        };

        attachShopsToBsm(tree);
      }

      return res.json({
        success: true,
        tree: tree.length === 1 && caller.role !== 'ADMIN' ? tree[0] : tree,
        descendants: flatUsers.filter((u: any) => u.id !== caller.id)
      });
    } catch (err: any) {
      console.error("Error fetching tree:", err.message);
      return res.status(500).json({ success: false, message: "Error generating hierarchy tree" });
    }
  });

  /**
   * GET /api/hierarchy/me/stats
   * Subtree statistics: counts of ZSM, RSM, ASM, BSM, assigned shops, and distinct customers.
   */
  app.get('/api/hierarchy/me/stats', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const stats = await getScopedHierarchyStats(pool, req.hierarchyUser!);
      return res.json({
        success: true,
        stats
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy stats:", err.message);
      return res.status(500).json({ success: false, message: "Error calculating hierarchy statistics" });
    }
  });

  // ============================================================
  // UNIFIED CHILD CREATION
  // ============================================================

  /**
   * Helper function for hierarchy user creation logic
   */
  async function handleChildCreation(req: Request, res: Response) {
    const connection = await pool.getConnection();
    try {
      const caller = req.hierarchyUser!;

      // Identify effective parent if caller is ADMIN creating a child with parent_id
      let effectiveParent = caller;
      if (caller.role === 'ADMIN' && (req.body.parent_id || req.body.asm_id)) {
        const requestedParentId = Number(req.body.parent_id || req.body.asm_id);
        const [pRows]: any = await connection.query(
          "SELECT id, role, status, path, parent_id FROM hierarchy_users WHERE id = ?",
          [requestedParentId]
        );
        if (pRows.length === 0 || pRows[0].status !== 'Active') {
          return res.status(403).json({
            success: false,
            message: "Forbidden: Parent manager not found or inactive"
          });
        }
        effectiveParent = pRows[0];
      } else if (caller.role !== 'ADMIN') {
        const [parentRows]: any = await connection.query(
          "SELECT id, role, status, path, parent_id FROM hierarchy_users WHERE id = ?",
          [caller.id]
        );

        if (parentRows.length === 0 || parentRows[0].status !== 'Active') {
          return res.status(403).json({
            success: false,
            message: "Forbidden: Inactive or suspended parent cannot create subordinates"
          });
        }
        effectiveParent = parentRows[0];
      }

      // 2. Enforce strict role mapping:
      // ADMIN -> ZSM, ZSM -> RSM, RSM -> ASM, ASM -> BSM, BSM -> Forbidden
      const roleCheck = validateChildRole(effectiveParent.role, req.body.role);
      if (!roleCheck.allowed || !roleCheck.childRole) {
        return res.status(roleCheck.statusCode || 403).json({
          success: false,
          message: roleCheck.error || "Role creation forbidden"
        });
      }
      const targetRole = roleCheck.childRole;

      // 2b. If target is BSM, validate mandatory assigned locations
      let validatedLocationIds: number[] = [];
      if (targetRole === 'BSM') {
        const rawLocs = req.body.location_ids;
        if (!Array.isArray(rawLocs) || rawLocs.length === 0) {
          return res.status(400).json({
            success: false,
            message: "At least one assigned location is required for Silver."
          });
        }
        const parsedIds = Array.from(new Set(rawLocs.map(id => Number(id)).filter(id => !isNaN(id) && id > 0)));
        if (parsedIds.length === 0) {
          return res.status(400).json({
            success: false,
            message: "Invalid location IDs provided."
          });
        }

        // Dynamically resolve the parent ASM's root ZSM ID from hierarchy
        let parentAsmZsmId: number | null = null;
        if (effectiveParent.path) {
          const parts = effectiveParent.path.split('/').filter(Boolean);
          if (parts.length > 0) {
            const parsed = parseInt(parts[0], 10);
            if (!isNaN(parsed) && parsed > 0) parentAsmZsmId = parsed;
          }
        }
        if (!parentAsmZsmId && effectiveParent.parent_id) {
          const [parentChain]: any = await connection.query(
            `SELECT zsm.id as zsm_id 
             FROM hierarchy_users asm
             JOIN hierarchy_users rsm ON asm.parent_id = rsm.id
             JOIN hierarchy_users zsm ON rsm.parent_id = zsm.id
             WHERE asm.id = ?`,
            [effectiveParent.id]
          );
          if (parentChain.length > 0) {
            parentAsmZsmId = parentChain[0].zsm_id;
          }
        }

        if (!parentAsmZsmId) {
          return res.status(400).json({
            success: false,
            message: "Could not resolve Diamond hierarchy for the parent Gold manager."
          });
        }

        // STRICT TERRITORY VALIDATION: locations must have zsm_id = parentAsmZsmId, zsm_id IS NOT NULL, and status = 'active'
        const [existingLocs]: any = await connection.query(
          "SELECT id, location_name, base_name, zsm_id FROM locations WHERE id IN (?) AND status = 'active' AND zsm_id = ? AND zsm_id IS NOT NULL",
          [parsedIds, parentAsmZsmId]
        );
        if (existingLocs.length !== parsedIds.length) {
          return res.status(400).json({
            success: false,
            message: "One or more selected locations do not belong to the authorized Diamond territory or are inactive."
          });
        }
        validatedLocationIds = parsedIds;
      }

      // 3. Validate profile inputs
      const val = validateProfileInput(req.body, true);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const profile = val.data;

      // 4. Begin transaction before locking, checking uniqueness, and sequence generation
      await connection.beginTransaction();

      // 5. Check mobile / phone uniqueness (mandatory for new operators)
      if (profile.phone) {
        const [phoneRows]: any = await connection.query(
          "SELECT id FROM hierarchy_users WHERE phone = ? FOR UPDATE",
          [profile.phone]
        );
        if (phoneRows.length > 0) {
          await connection.rollback();
          return res.status(409).json({
            success: false,
            message: "Mobile number already registered"
          });
        }
      }

      // 6. Check email uniqueness (if email provided)
      if (profile.email) {
        const [emailRows]: any = await connection.query(
          "SELECT id FROM hierarchy_users WHERE LOWER(email) = ? FOR UPDATE",
          [profile.email]
        );
        if (emailRows.length > 0) {
          await connection.rollback();
          return res.status(409).json({
            success: false,
            message: "Email address already registered"
          });
        }
      }

      // 7. Generate server-authoritative tier sequence name with row locking
      const assignedName = await getNextHierarchyName(connection, targetRole, true);

      // 8. Hash 4-digit PIN with bcrypt (work factor 12)
      const rawPin = profile.pin || profile.password!;
      const password_hash = await hashPassword(rawPin);

      const parent_id = effectiveParent.role === 'ADMIN' ? null : effectiveParent.id;

      const [insertRes]: any = await connection.query(
        `INSERT INTO hierarchy_users 
         (role, parent_id, name, full_name, email, phone, address, pin_code, password_hash, status) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`,
        [targetRole, parent_id, assignedName, profile.full_name, profile.email, profile.phone, profile.address, profile.pin_code, password_hash]
      );

      const insertId = insertRes.insertId;
      const parentPath = effectiveParent.role === 'ADMIN' ? null : effectiveParent.path;
      const path = formatHierarchyPath(insertId, parentPath);

      await connection.query("UPDATE hierarchy_users SET path = ? WHERE id = ?", [path, insertId]);

      // 9. Assign BSM locations in junction table
      let assignedLocations: any[] = [];
      if (targetRole === 'BSM' && validatedLocationIds.length > 0) {
        const bsmLocValues = validatedLocationIds.map(locId => [insertId, locId]);
        await connection.query(
          "INSERT INTO bsm_locations (bsm_id, location_id) VALUES ?",
          [bsmLocValues]
        );
        const [locRows]: any = await connection.query(
          "SELECT id, location_name, base_name, display_order FROM locations WHERE id IN (?) ORDER BY display_order ASC, location_name ASC",
          [validatedLocationIds]
        );
        assignedLocations = locRows;
      }

      await connection.commit();

      return res.status(201).json({
        success: true,
        message: `${targetRole} created successfully`,
        user: {
          id: insertId,
          role: targetRole,
          parent_id,
          name: assignedName,
          full_name: profile.full_name,
          phone: profile.phone,
          mobile: profile.phone,
          email: profile.email,
          address: profile.address,
          pin_code: profile.pin_code,
          status: 'Active',
          path,
          locations: assignedLocations
        }
      });
    } catch (err: any) {
      await connection.rollback();
      console.error("Child creation error:", err.message);
      if (err.code === 'ER_DUP_ENTRY') {
        const msg = String(err.message || '').toLowerCase();
        if (msg.includes('name') || msg.includes('idx_hierarchy_users_name')) {
          return res.status(409).json({ success: false, message: "User name already exists" });
        }
        if (msg.includes('phone') || msg.includes('unique_phone')) {
          return res.status(409).json({ success: false, message: "Mobile number already registered" });
        }
        if (msg.includes('email') || msg.includes('idx_hierarchy_users_email')) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
        return res.status(409).json({ success: false, message: "Mobile number or email already exists" });
      }
      return res.status(500).json({ success: false, message: "Error creating hierarchy child" });
    } finally {
      connection.release();
    }
  }

  /**
   * POST /api/hierarchy/children
   * Unified child creation endpoint
   */
  app.post('/api/hierarchy/children', authenticateHierarchyOrAdmin(pool), handleChildCreation);

  /**
   * POST /api/hierarchy/users
   * Maintained for backward compatibility with H3 test suite
   */
  app.post('/api/hierarchy/users', authenticateHierarchyOrAdmin(pool), handleChildCreation);

  // ============================================================
  // USER DETAILS, PROFILE UPDATE & STATUS MANAGEMENT
  // ============================================================

  /**
   * GET /api/hierarchy/users/:id
   * View single user details with strict IDOR verification
   */
  app.get('/api/hierarchy/users/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const targetId = parseInt(req.params.id, 10);
      if (isNaN(targetId)) {
        return res.status(400).json({ success: false, message: "Invalid user ID" });
      }

      const result = await verifyHierarchyOwnership(pool, targetId, req.hierarchyUser!);
      if (!result.allowed) {
        return res.status(result.status || 403).json({ success: false, message: result.message });
      }

      const { password_hash, ...safeTarget }: any = result.target;

      if (safeTarget.role === 'BSM') {
        const [locs]: any = await pool.query(
          `SELECT l.id, l.location_name, l.base_name, l.display_order 
           FROM locations l 
           JOIN bsm_locations bl ON l.id = bl.location_id 
           WHERE bl.bsm_id = ? AND l.status = 'active' 
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [targetId]
        );
        safeTarget.locations = locs;
      }

      // Enforce territory boundary when explicit Diamond scope is active
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
        const scopedZsmId = parseInt(String(rawZsm).trim(), 10);
        if (!isNaN(scopedZsmId) && scopedZsmId > 0) {
          const prefix = `/${scopedZsmId}/`;
          if (!safeTarget.path?.startsWith(prefix)) {
            return res.status(403).json({ success: false, message: "Access denied: Entity is outside selected Diamond territory" });
          }
        }
      }

      return res.json({
        success: true,
        user: safeTarget
      });
    } catch (err: any) {
      console.error("Error fetching user:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving user details" });
    }
  });

  /**
   * GET /api/locations
   * Public list of active locations, or filtered by:
   *  - ?bsm_id: returns locations assigned to this BSM with dynamically resolved authoritative Diamond/ZSM ID
   *  - ?asm_id: resolves parent ASM's ZSM ID and returns locations assigned under that territory
   *  - ?zsm_id: returns locations assigned under that Diamond territory
   */
  app.get('/api/locations', async (req: Request, res: Response) => {
    try {
      const bsmId = req.query.bsm_id ? parseInt(req.query.bsm_id as string, 10) : null;
      if (bsmId !== null && !isNaN(bsmId)) {
        // Validate BSM exists and is active
        const [bsmRows]: any = await pool.query(
          "SELECT id, name, role, status FROM hierarchy_users WHERE id = ? AND role = 'BSM'",
          [bsmId]
        );
        if (bsmRows.length === 0 || bsmRows[0].status !== 'Active') {
          return res.status(404).json({ success: false, message: "Silver not found or inactive", locations: [] });
        }

        // Authoritatively derive root Diamond/ZSM ID from BSM's hierarchy lineage
        const lineage = await resolveHierarchyLineage(pool, bsmId);
        const effectiveZsmId = lineage.zsm_id || null;

        const [locations]: any = await pool.query(
          `SELECT l.id, l.location_name, l.base_name, l.display_order, l.zsm_id 
           FROM locations l 
           JOIN bsm_locations bl ON l.id = bl.location_id 
           WHERE bl.bsm_id = ? AND l.status = 'active' 
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [bsmId]
        );

        const mappedLocations = locations.map((loc: any) => ({
          ...loc,
          zsm_id: loc.zsm_id !== null && loc.zsm_id !== undefined ? loc.zsm_id : effectiveZsmId
        }));

        return res.json({ success: true, zsm_id: effectiveZsmId, locations: mappedLocations });
      }

      // Filter by ASM ID -> dynamically resolve ASM's root ZSM ID
      const asmId = req.query.asm_id ? parseInt(req.query.asm_id as string, 10) : null;
      if (asmId !== null && !isNaN(asmId)) {
        const [asmRows]: any = await pool.query(
          "SELECT id, role, parent_id, path FROM hierarchy_users WHERE id = ? AND role = 'ASM'",
          [asmId]
        );
        if (asmRows.length === 0) {
          return res.status(404).json({ success: false, message: "Gold manager not found", locations: [] });
        }
        const asmUser = asmRows[0];
        let resolvedZsmId: number | null = null;
        if (asmUser.path) {
          const parts = asmUser.path.split('/').filter(Boolean);
          if (parts.length > 0) {
            const parsed = parseInt(parts[0], 10);
            if (!isNaN(parsed) && parsed > 0) resolvedZsmId = parsed;
          }
        }
        if (!resolvedZsmId && asmUser.parent_id) {
          const [parentChain]: any = await pool.query(
            `SELECT zsm.id as zsm_id 
             FROM hierarchy_users asm
             JOIN hierarchy_users rsm ON asm.parent_id = rsm.id
             JOIN hierarchy_users zsm ON rsm.parent_id = zsm.id
             WHERE asm.id = ?`,
            [asmId]
          );
          if (parentChain.length > 0) resolvedZsmId = parentChain[0].zsm_id;
        }

        if (!resolvedZsmId) {
          return res.status(400).json({ success: false, message: "Could not resolve Diamond hierarchy for this Gold manager", locations: [] });
        }

        const [locations]: any = await pool.query(
          `SELECT DISTINCT l.id, l.location_name, l.base_name, l.display_order, COALESCE(l.zsm_id, ?) as zsm_id 
           FROM locations l 
           LEFT JOIN bsm_locations bl ON l.id = bl.location_id 
           LEFT JOIN hierarchy_users bsm ON bl.bsm_id = bsm.id AND bsm.role = 'BSM' 
           WHERE l.status = 'active' 
             AND (
               l.zsm_id = ? 
               OR (bsm.path LIKE ? AND bsm.status = 'Active')
             ) 
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [resolvedZsmId, resolvedZsmId, `%/${resolvedZsmId}/%`]
        );
        return res.json({ success: true, zsm_id: resolvedZsmId, locations });
      }

      // Filter by explicit ZSM ID
      const zsmId = req.query.zsm_id ? parseInt(req.query.zsm_id as string, 10) : null;
      if (zsmId !== null && !isNaN(zsmId)) {
        const [locations]: any = await pool.query(
          `SELECT DISTINCT l.id, l.location_name, l.base_name, l.display_order, COALESCE(l.zsm_id, ?) as zsm_id 
           FROM locations l 
           LEFT JOIN bsm_locations bl ON l.id = bl.location_id 
           LEFT JOIN hierarchy_users bsm ON bl.bsm_id = bsm.id AND bsm.role = 'BSM' 
           WHERE l.status = 'active' 
             AND (
               l.zsm_id = ? 
               OR (bsm.path LIKE ? AND bsm.status = 'Active')
             ) 
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [zsmId, zsmId, `%/${zsmId}/%`]
        );
        return res.json({ success: true, zsm_id: zsmId, locations });
      }

      // Filter by Location ID
      const locId = (req.query.location_id || req.query.id) ? parseInt((req.query.location_id || req.query.id) as string, 10) : null;
      if (locId !== null && !isNaN(locId)) {
        const [locations]: any = await pool.query(
          `SELECT l.id, l.location_name, l.base_name, l.display_order,
                  COALESCE(
                    l.zsm_id,
                    (
                      SELECT CAST(SUBSTRING_INDEX(TRIM(BOTH '/' FROM bsm.path), '/', 1) AS UNSIGNED)
                      FROM bsm_locations bl
                      JOIN hierarchy_users bsm ON bl.bsm_id = bsm.id AND bsm.role = 'BSM' AND bsm.status = 'Active'
                      WHERE bl.location_id = l.id AND bsm.path IS NOT NULL AND bsm.path != ''
                      LIMIT 1
                    )
                  ) as zsm_id
           FROM locations l
           WHERE l.id = ? AND l.status = 'active'
           LIMIT 1`,
          [locId]
        );
        if (locations.length === 0) {
          return res.status(404).json({ success: false, message: "Location not found", locations: [] });
        }
        return res.json({ success: true, zsm_id: locations[0].zsm_id, locations });
      }

      const [locations]: any = await pool.query(
        `SELECT l.id, l.location_name, l.base_name, l.display_order,
                COALESCE(
                  l.zsm_id,
                  (
                    SELECT CAST(SUBSTRING_INDEX(TRIM(BOTH '/' FROM bsm.path), '/', 1) AS UNSIGNED)
                    FROM bsm_locations bl
                    JOIN hierarchy_users bsm ON bl.bsm_id = bsm.id AND bsm.role = 'BSM' AND bsm.status = 'Active'
                    WHERE bl.location_id = l.id AND bsm.path IS NOT NULL AND bsm.path != ''
                    LIMIT 1
                  )
                ) as zsm_id
         FROM locations l
         WHERE l.status = 'active'
         ORDER BY l.display_order ASC, l.location_name ASC`
      );
      return res.json({ success: true, locations });
    } catch (err: any) {
      console.error("Error fetching locations:", err.message);
      return res.status(500).json({ success: false, message: "Error fetching locations" });
    }
  });

  /**
   * GET /api/hierarchy/bsms/:bsmId/locations
   * Authenticated route for fetching locations assigned to a BSM
   */
  app.get('/api/hierarchy/bsms/:bsmId/locations', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const bsmId = parseInt(req.params.bsmId, 10);
      if (isNaN(bsmId)) {
        return res.status(400).json({ success: false, message: "Invalid Silver ID" });
      }
      const check = await verifyHierarchyOwnership(pool, bsmId, req.hierarchyUser!);
      if (!check.allowed) {
        return res.status(check.status || 403).json({ success: false, message: check.message });
      }
      if (check.target.role !== 'BSM') {
        return res.status(400).json({ success: false, message: "Specified user is not a Silver" });
      }
      const lineage = await resolveHierarchyLineage(pool, bsmId);
      const effectiveZsmId = lineage.zsm_id || null;

      const [locations]: any = await pool.query(
        `SELECT l.id, l.location_name, l.base_name, l.display_order, l.zsm_id 
         FROM locations l 
         JOIN bsm_locations bl ON l.id = bl.location_id 
         WHERE bl.bsm_id = ? AND l.status = 'active' 
         ORDER BY l.display_order ASC, l.location_name ASC`,
        [bsmId]
      );

      const mappedLocations = locations.map((loc: any) => ({
        ...loc,
        zsm_id: loc.zsm_id !== null && loc.zsm_id !== undefined ? loc.zsm_id : effectiveZsmId
      }));

      return res.json({ success: true, zsm_id: effectiveZsmId, locations: mappedLocations });
    } catch (err: any) {
      console.error("Error fetching BSM locations:", err.message);
      return res.status(500).json({ success: false, message: "Error fetching assigned locations" });
    }
  });

  /**
   * PUT /api/hierarchy/users/:id
   * Update profile fields (name, email, phone, address, pin_code) and BSM assigned locations.
   * Strictly disallows changing role, parent_id, path, status, or password.
   */
  app.put('/api/hierarchy/users/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const targetId = parseInt(req.params.id, 10);
      if (isNaN(targetId)) {
        return res.status(400).json({ success: false, message: "Invalid user ID" });
      }

      const caller = req.hierarchyUser!;

      // Check ownership
      const check = await verifyHierarchyOwnership(pool, targetId, caller);
      if (!check.allowed) {
        return res.status(check.status || 403).json({ success: false, message: check.message });
      }

      // Role boundary check: BSM can only edit self
      if (caller.role === 'BSM' && caller.id !== targetId) {
        return res.status(403).json({ success: false, message: "Forbidden: Silver can only edit own profile" });
      }

      // Validate input fields (creation = false)
      const val = validateProfileInput(req.body, false);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const p = val.data;

      // If email is updated, verify uniqueness
      if (p.email && p.email !== check.target.email) {
        const emailTaken = await isEmailRegistered(pool, p.email, targetId);
        if (emailTaken) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
      }

      // Phone number editing is strictly disabled for all hierarchy roles
      if (p.phone && p.phone !== check.target.phone) {
        return res.status(403).json({
          success: false,
          code: 'PHONE_UPDATE_FORBIDDEN',
          message: "Phone number editing has been disabled. Phone numbers are permanent login identifiers and cannot be changed."
        });
      }

      // Construct parameterized update
      const updateFields: string[] = [];
      const updateParams: any[] = [];

      if (p.full_name !== undefined && p.full_name !== null) {
        updateFields.push("full_name = ?");
        updateParams.push(p.full_name);
      }
      if (p.name) {
        updateFields.push("name = ?");
        updateParams.push(p.name);
      }
      if (req.body.email !== undefined) {
        updateFields.push("email = ?");
        updateParams.push(p.email);
      }
      if (req.body.address !== undefined) {
        updateFields.push("address = ?");
        updateParams.push(p.address);
      }
      if (req.body.pin_code !== undefined) {
        updateFields.push("pin_code = ?");
        updateParams.push(p.pin_code);
      }

      // Handle BSM Location Assignment Sync (only ASM or ADMIN parent, BSM cannot edit own locations)
      let locationsUpdated = false;
      if (check.target.role === 'BSM' && req.body.location_ids !== undefined) {
        if (caller.role === 'BSM') {
          return res.status(403).json({ success: false, message: "Forbidden: Silver cannot edit own territory assignments" });
        }
        const rawLocs = req.body.location_ids;
        if (!Array.isArray(rawLocs) || rawLocs.length === 0) {
          return res.status(400).json({ success: false, message: "At least one assigned location is required for Silver." });
        }
        const parsedIds = Array.from(new Set(rawLocs.map(id => Number(id)).filter(id => !isNaN(id) && id > 0)));
        if (parsedIds.length === 0) {
          return res.status(400).json({ success: false, message: "Invalid location IDs provided." });
        }
        // Dynamically resolve target BSM's parent ZSM from hierarchy
        let bsmZsmId: number | null = null;
        if (check.target.path) {
          const parts = check.target.path.split('/').filter(Boolean);
          if (parts.length > 0) {
            const parsed = parseInt(parts[0], 10);
            if (!isNaN(parsed) && parsed > 0) bsmZsmId = parsed;
          }
        }
        if (!bsmZsmId && check.target.parent_id) {
          const [parentChain]: any = await pool.query(
            `SELECT zsm.id as zsm_id 
             FROM hierarchy_users bsm
             JOIN hierarchy_users asm ON bsm.parent_id = asm.id
             JOIN hierarchy_users rsm ON asm.parent_id = rsm.id
             JOIN hierarchy_users zsm ON rsm.parent_id = zsm.id
             WHERE bsm.id = ?`,
            [targetId]
          );
          if (parentChain.length > 0) bsmZsmId = parentChain[0].zsm_id;
        }

        let locQuery = "SELECT id FROM locations WHERE id IN (?) AND status = 'active'";
        const locParams: any[] = [parsedIds];
        if (bsmZsmId) {
          locQuery += " AND zsm_id = ? AND zsm_id IS NOT NULL";
          locParams.push(bsmZsmId);
        }
        const [existingLocs]: any = await pool.query(locQuery, locParams);
        if (existingLocs.length !== parsedIds.length) {
          return res.status(400).json({ success: false, message: "One or more selected locations are invalid, inactive, or do not belong to the authorized Diamond territory." });
        }

        // Safe replacement/sync model
        const conn = await pool.getConnection();
        try {
          await conn.beginTransaction();
          await conn.query(
            "DELETE FROM bsm_locations WHERE bsm_id = ? AND location_id NOT IN (?)",
            [targetId, parsedIds]
          );
          const insertTuples = parsedIds.map(locId => [targetId, locId]);
          await conn.query(
            "INSERT IGNORE INTO bsm_locations (bsm_id, location_id) VALUES ?",
            [insertTuples]
          );
          await conn.commit();
          locationsUpdated = true;
        } catch (e) {
          await conn.rollback();
          throw e;
        } finally {
          conn.release();
        }
      }

      if (updateFields.length === 0 && !locationsUpdated) {
        return res.status(400).json({ success: false, message: "No valid profile fields provided for update" });
      }

      if (updateFields.length > 0) {
        updateParams.push(targetId);
        await pool.query(
          `UPDATE hierarchy_users SET ${updateFields.join(', ')} WHERE id = ?`,
          updateParams
        );
      }

      // Return updated user with locations
      const [updatedRows]: any = await pool.query(
        "SELECT id, role, parent_id, name, full_name, email, phone, address, pin_code, status, path, created_at, updated_at FROM hierarchy_users WHERE id = ?",
        [targetId]
      );
      const userResp: any = updatedRows[0];
      userResp.mobile = userResp.phone;
      if (userResp.role === 'BSM') {
        const [locs]: any = await pool.query(
          `SELECT l.id, l.location_name, l.base_name, l.display_order 
           FROM locations l 
           JOIN bsm_locations bl ON l.id = bl.location_id 
           WHERE bl.bsm_id = ? AND l.status = 'active' 
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [targetId]
        );
        userResp.locations = locs;
      }

      return res.json({
        success: true,
        message: "Profile updated successfully",
        user: userResp
      });
    } catch (err: any) {
      console.error("Profile update error:", err.message);
      if (err.code === 'ER_DUP_ENTRY') {
        if (err.message && err.message.toLowerCase().includes('email')) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
        return res.status(409).json({ success: false, message: "Phone number or email already exists" });
      }
      return res.status(500).json({ success: false, message: "Error updating profile" });
    }
  });

  /**
   * PUT /api/hierarchy/users/:id/status
   * Activate / Deactivate / Suspend account.
   * Enforces that lower levels cannot modify peers/superiors and prevents self-deactivation.
   */
  app.put('/api/hierarchy/users/:id/status', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const targetId = parseInt(req.params.id, 10);
      const { status } = req.body;

      if (!status || !['Active', 'Inactive', 'Suspended'].includes(status)) {
        return res.status(400).json({ success: false, message: "Valid status required: Active, Inactive, Suspended" });
      }

      const caller = req.hierarchyUser!;

      // BSM cannot manage user statuses
      if (caller.role === 'BSM') {
        return res.status(403).json({ success: false, message: "Forbidden: Silver cannot modify user statuses" });
      }

      // Check IDOR ownership
      const check = await verifyHierarchyOwnership(pool, targetId, caller);
      if (!check.allowed) {
        return res.status(check.status || 403).json({ success: false, message: check.message });
      }

      const target = check.target;

      // Prevent self-deactivation
      if (caller.role !== 'ADMIN' && target.id === caller.id) {
        return res.status(403).json({ success: false, message: "Self-deactivation is not permitted" });
      }

      // Prevent modifying peers or superiors
      if (caller.role !== 'ADMIN') {
        if (target.role === caller.role) {
          return res.status(403).json({ success: false, message: `Cannot modify status of another ${caller.role}` });
        }
        // ASM can only modify BSM
        if (caller.role === 'ASM' && target.role !== 'BSM') {
          return res.status(403).json({ success: false, message: "Gold can only modify status of Silver subordinates" });
        }
      }

      await pool.query("UPDATE hierarchy_users SET status = ? WHERE id = ?", [status, targetId]);

      return res.json({
        success: true,
        message: `User status updated to ${status}`,
        id: targetId,
        status
      });
    } catch (err: any) {
      console.error("Error updating user status:", err.message);
      return res.status(500).json({ success: false, message: "Error updating status" });
    }
  });

  /**
   * PUT /api/hierarchy/users/:id/pin
   * Creator / Direct-Parent hierarchy user PIN reset.
   * Permissions:
   *   - ADMIN: Can reset PIN of any hierarchy user (ZSM, RSM, ASM, BSM).
   *   - ZSM: Can reset PIN of DIRECT RSM subordinates only (target.role === 'RSM' && target.parent_id === caller.id).
   *   - RSM: Can reset PIN of DIRECT ASM subordinates only (target.role === 'ASM' && target.parent_id === caller.id).
   *   - ASM: Can reset PIN of DIRECT BSM subordinates only (target.role === 'BSM' && target.parent_id === caller.id).
   *   - BSM / Others: 403 Forbidden.
   * Request body: { pin: "1234" } (strictly 4 numeric digits).
   * Hashes with bcrypt (work factor 12) and updates hierarchy_users.password_hash.
   */
  app.put('/api/hierarchy/users/:id/pin', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const targetId = parseInt(req.params.id, 10);
      if (isNaN(targetId)) {
        return res.status(400).json({ success: false, message: "Invalid user ID" });
      }

      const { pin } = req.body;
      if (!pin || typeof pin !== 'string' || !/^\d{4}$/.test(pin.trim())) {
        return res.status(400).json({
          success: false,
          message: "PIN is required and must be exactly 4 numeric digits"
        });
      }
      const cleanPin = pin.trim();

      const caller = req.hierarchyUser!;

      // 1. Live status check
      if (caller.status !== 'Active') {
        return res.status(403).json({ success: false, message: "Account is not active" });
      }

      // 2. Fetch target user
      const [rows]: any = await pool.query(
        "SELECT id, role, parent_id, path, status, name, full_name, phone FROM hierarchy_users WHERE id = ?",
        [targetId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: "Target user not found" });
      }

      const target = rows[0];

      // 3. Strict Direct-Parent / Role Authorization
      if (caller.role === 'ADMIN') {
        // Admin can reset any hierarchy user's PIN
      } else if (caller.role === 'ZSM') {
        // ZSM can only reset direct RSM subordinates
        if (target.role !== 'RSM') {
          return res.status(403).json({
            success: false,
            message: "Access denied: Diamond can only reset PIN of direct Platinum subordinates"
          });
        }
        if (target.parent_id !== caller.id) {
          return res.status(403).json({
            success: false,
            message: "Access denied: Target user is not your direct subordinate"
          });
        }
      } else if (caller.role === 'RSM') {
        // RSM can only reset direct ASM subordinates
        if (target.role !== 'ASM') {
          return res.status(403).json({
            success: false,
            message: "Access denied: Platinum can only reset PIN of direct Gold subordinates"
          });
        }
        if (target.parent_id !== caller.id) {
          return res.status(403).json({
            success: false,
            message: "Access denied: Target user is not your direct subordinate"
          });
        }
      } else if (caller.role === 'ASM') {
        // ASM can only reset direct BSM subordinates
        if (target.role !== 'BSM') {
          return res.status(403).json({
            success: false,
            message: "Access denied: Gold can only reset PIN of direct Silver subordinates"
          });
        }
        if (target.parent_id !== caller.id) {
          return res.status(403).json({
            success: false,
            message: "Access denied: Target user is not your direct subordinate"
          });
        }
      } else {
        // BSM and non-supervisory hierarchy roles cannot reset manager PINs
        return res.status(403).json({
          success: false,
          message: "Forbidden: Silver managers cannot reset hierarchy manager PINs"
        });
      }

      // 4. Subtree safety check
      if (caller.role !== 'ADMIN' && !isDescendantPath(target.path, caller.path)) {
        return res.status(403).json({
          success: false,
          message: "Access denied: Entity is outside your operational territory"
        });
      }

      // 5. Hash PIN with bcrypt (work factor 12)
      const password_hash = await hashPassword(cleanPin);

      // 6. Update password_hash strictly leaving all other columns untouched
      await pool.query(
        "UPDATE hierarchy_users SET password_hash = ? WHERE id = ?",
        [password_hash, targetId]
      );

      console.log(`[SECURITY_AUDIT] Hierarchy PIN reset for ${target.role} ID ${targetId} by ${caller.role} ID ${caller.id}`);

      return res.json({
        success: true,
        message: `${target.role} PIN updated successfully`,
        id: targetId
      });
    } catch (err: any) {
      console.error("Error updating hierarchy user PIN:", err.message);
      return res.status(500).json({ success: false, message: "Error updating PIN" });
    }
  });

  /**
   * PUT /api/admin/hierarchy/users/:id/password
   * Secure Admin PIN/credential management for ASM, BSM, and RSM hierarchy users.
   *
   * Security & Authorization Requirements:
   *  - Strictly requires authenticated Admin role (req.hierarchyUser.role === 'ADMIN').
   *  - Rejects non-admin users with 403 Forbidden.
   *  - Validates target exists in hierarchy_users.
   *  - Enforces eligible role: strictly 'ASM', 'BSM', or 'RSM'.
   *  - Prevents modifying Super Admins, ZSMs, or unrelated protected accounts.
   *  - Enforces active Diamond territory scope if specified.
   *  - Validates PIN strictly as 4 numeric digits (/^\d{4}$/) and confirmation match.
   *  - Uses bcrypt with existing system cost factor 12 (via hashPassword).
   *  - Updates hierarchy_users.password_hash via parameterized SQL query.
   *  - Emits security audit log without logging plaintext credentials or hashes.
   *  - Never returns PIN or password_hash in response.
   */
  app.put('/api/admin/hierarchy/users/:id/password', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser;
      if (!caller || caller.role !== 'ADMIN') {
        return res.status(403).json({
          success: false,
          message: "Forbidden: Only administrators can change hierarchy user credentials"
        });
      }

      const targetId = parseInt(req.params.id, 10);
      if (isNaN(targetId) || targetId <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid user ID"
        });
      }

      // Query target hierarchy user
      const [rows]: any = await pool.query(
        "SELECT id, role, parent_id, path, status, name, full_name, phone FROM hierarchy_users WHERE id = ?",
        [targetId]
      );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Hierarchy user not found"
        });
      }

      const target = rows[0];

      // Verify eligible role: strictly ASM, BSM, or RSM
      const eligibleRoles = ['ASM', 'BSM', 'RSM'];
      if (!eligibleRoles.includes(target.role)) {
        return res.status(400).json({
          success: false,
          message: `PIN change via this endpoint is only permitted for ${levelLabel('ASM')}, ${levelLabel('BSM')}, and ${levelLabel('RSM')} users. Target user role is ${levelLabel(target.role)}.`
        });
      }

      // Enforce territory boundary when explicit Diamond scope is active
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
        const scopedZsmId = parseInt(String(rawZsm).trim(), 10);
        if (!isNaN(scopedZsmId) && scopedZsmId > 0) {
          const prefix = `/${scopedZsmId}/`;
          if (!target.path?.startsWith(prefix)) {
            return res.status(403).json({
              success: false,
              message: "Access denied: Entity is outside selected Diamond territory"
            });
          }
        }
      }

      // Validate 4-digit PIN payload
      const val = validateAdminChangePasswordInput(req.body);
      if (!val.valid || !val.data) {
        return res.status(400).json({
          success: false,
          message: val.error || "Invalid PIN payload"
        });
      }

      const cleanPin = val.data.pin;

      // Hash PIN using bcryptjs with work factor 12
      const password_hash = await hashPassword(cleanPin);

      // Parameterized update targeting selected user record and eligible role
      const [updateResult]: any = await pool.query(
        "UPDATE hierarchy_users SET password_hash = ?, updated_at = NOW() WHERE id = ? AND role IN ('ASM', 'BSM', 'RSM')",
        [password_hash, targetId]
      );

      if (updateResult.affectedRows === 0) {
        return res.status(404).json({
          success: false,
          message: "Hierarchy user not found or PIN could not be updated"
        });
      }

      console.log(`[SECURITY_AUDIT] Security PIN changed for ${target.role} ID ${target.id} (${target.name}) by Admin ID ${caller.id}`);

      return res.json({
        success: true,
        message: `${target.role} PIN updated successfully`,
        data: {
          id: target.id,
          role: target.role,
          name: target.name
        }
      });
    } catch (err: any) {
      console.error("Error updating hierarchy user PIN:", err.message);
      return res.status(500).json({
        success: false,
        message: "Internal server error updating PIN"
      });
    }
  });



  // ============================================================
  // SCOPED SHOPS MANAGEMENT (PHASE H4.2)
  // ============================================================

  /**
   * GET /api/hierarchy/shops
   * Scoped retail shops within caller's operational territory.
   * Supports pagination, search, status filter, BSM filter, location filter, and whitelisted sorting.
   * Includes coupon assignment counts, unique customer counts, and territory summary totals.
   */
  app.get('/api/hierarchy/shops', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const { page, limit, offset } = validatePagination(req.query);
      const { sortBy, sortOrder } = validateSorting(
        req.query,
        ['id', 'shop_name', 'owner_name', 'created_at', 'status', 'city', 'district'],
        'id',
        'DESC'
      );

      let whereClauses: string[] = ["r.role = 'Retailer'"];
      const params: any[] = [];

      // Hierarchy scoping & BSM filtering
      if (caller.role === 'BSM') {
        whereClauses.push("r.bsm_id = ?");
        params.push(caller.id);
      } else if (caller.role !== 'ADMIN') {
        // ZSM, RSM, ASM: optionally filter by a specific bsm_id
        if (req.query.bsm_id) {
          const reqBsmId = parseInt(req.query.bsm_id as string, 10);
          if (isNaN(reqBsmId)) {
            return res.status(400).json({ success: false, message: "Invalid bsm_id filter" });
          }

          const [targetBsm]: any = await pool.query(
            "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'BSM'",
            [reqBsmId]
          );

          if (targetBsm.length === 0 || !isDescendantPath(targetBsm[0].path, caller.path)) {
            return res.json({
              success: true,
              shops: [],
              pagination: { total: 0, page, limit, totalPages: 0 },
              summary: { total_shops: 0, total_coupons: 0, total_customers: 0, total_customer_assigned: 0, total_remaining_stock: 0 }
            });
          }

          whereClauses.push("r.bsm_id = ?");
          params.push(reqBsmId);
        } else {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(caller.path);
        }
      } else {
        // Admin: optional Diamond scope and bsm_id filter
        const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
        if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
          const zsmId = parseInt(String(rawZsm).trim(), 10);
          if (isNaN(zsmId) || zsmId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid Diamond ID specified" });
          }
          const [zsmRows]: any = await pool.query(
            "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
            [zsmId]
          );
          if (zsmRows.length === 0) {
            return res.status(404).json({ success: false, message: "Diamond manager not found" });
          }
          whereClauses.push("bsm.path LIKE ?");
          params.push(`/${zsmId}/%`);
        }

        if (req.query.bsm_id) {
          const reqBsmId = parseInt(req.query.bsm_id as string, 10);
          if (!isNaN(reqBsmId)) {
            whereClauses.push("r.bsm_id = ?");
            params.push(reqBsmId);
          }
        }
      }

      // Status filter
      if (req.query.status && typeof req.query.status === 'string' && req.query.status.trim() !== '') {
        whereClauses.push("r.status = ?");
        params.push(req.query.status.trim());
      }

      // Payment status filter (e.g. for pending payment review tab)
      if (req.query.payment_status && typeof req.query.payment_status === 'string' && req.query.payment_status.trim() !== '') {
        whereClauses.push("r.payment_status = ?");
        params.push(req.query.payment_status.trim());
      }

      // Payment method filter (e.g. MANUAL)
      if (req.query.payment_method && typeof req.query.payment_method === 'string' && req.query.payment_method.trim() !== '') {
        whereClauses.push("r.payment_method = ?");
        params.push(req.query.payment_method.trim());
      }

      // Search filter
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ? OR r.city LIKE ?)");
        params.push(term, term, term, term);
      }

      // Location filter
      if (req.query.location_id && typeof req.query.location_id === 'string' && req.query.location_id.trim() !== '' && req.query.location_id.toLowerCase() !== 'all') {
        whereClauses.push("r.location_id = ?");
        params.push(Number(req.query.location_id));
      }

      // Registration date filter (r.created_at) - evaluated strictly in IST
      const regDateFilter = buildISTDateFilter(req.query, 'r.created_at');
      if (regDateFilter.error) {
        return res.status(400).json({ success: false, message: regDateFilter.error });
      }
      if (regDateFilter.sql) {
        whereClauses.push(regDateFilter.sql.replace(/^\s*AND\s+/i, ''));
        params.push(...regDateFilter.params);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      // Count query
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      const needsBsmJoin = caller.role !== 'ADMIN'
        ? (caller.role !== 'BSM' && !req.query.bsm_id)
        : Boolean(rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL');
      const joinSQL = needsBsmJoin
        ? "JOIN hierarchy_users bsm ON r.bsm_id = bsm.id"
        : "";

      const [countRows]: any = await pool.query(
        `SELECT COUNT(*) as total FROM retailers r ${joinSQL} ${whereSQL}`,
        params
      );
      const total = Number(countRows[0]?.total || 0);

      // Data query with shop code
      const selectJoinSQL = `
        LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        LEFT JOIN locations loc ON r.location_id = loc.id
        LEFT JOIN event_packages ep ON r.package_id = ep.id
      `;
      const dataParams = [...params, limit, offset];
      const [shops]: any = await pool.query(
        `SELECT r.id, r.retailer_ref_id, r.shop_name, r.owner_name, r.contact_no, r.address, r.taluka, r.pin, r.country, r.email, r.city, r.district, r.state, 
                r.category, r.gst_number, r.status, r.payment_status, r.payment_method, r.transaction_id, r.payment_proof,
                r.event_fees, r.total_payable, r.bsm_id, r.location_id, loc.location_name, r.created_at,
                bsm.name as bsm_name, bsm.phone as bsm_phone,
                ep.name as package_name
         FROM retailers r 
         ${selectJoinSQL}
         ${whereSQL} 
         ORDER BY r.${sortBy} ${sortOrder} 
         LIMIT ? OFFSET ?`,
        dataParams
      );

      // Date filter for customer-assigned coupons (only applied if explicitly requested for coupon assignments)
      const zsmDateFilter = (req.query.assigned_date_filter || req.query.coupon_date_filter)
        ? parseZsmAssignedCouponsDateFilter({
            date_filter: req.query.assigned_date_filter || req.query.coupon_date_filter,
            date: req.query.assigned_date,
            start_date: req.query.assigned_start_date,
            end_date: req.query.assigned_end_date,
          })
        : { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates' };

      if (zsmDateFilter.error) {
        return res.status(400).json({ success: false, message: zsmDateFilter.error });
      }

      // Fast, exact aggregation for paginated subset of shops
      if (shops.length > 0) {
        const pageShopIds = shops.map((s: any) => s.id);
        const couponMap = new Map<number, { total: number; assigned: number; remaining: number }>();
        const custMap = new Map<number, number>();

        if (zsmDateFilter.hasFilter) {
          const [
            [couponStats],
            [assignedStats],
            [custStats]
          ]: any = await Promise.all([
            pool.query(
              `SELECT 
                 retailer_id,
                 COUNT(*) as total_coupons,
                 SUM(CASE WHEN status = 'Generated' THEN 1 ELSE 0 END) as remaining_retailer_stock
               FROM coupons
               WHERE retailer_id IN (?)
               GROUP BY retailer_id`,
              [pageShopIds]
            ),
            pool.query(
              `SELECT 
                 cc.retailer_id,
                 COUNT(DISTINCT cc.coupon_id) as customer_assigned_coupons
               FROM customer_coupons cc
               WHERE cc.retailer_id IN (?)
                 AND cc.assigned_at >= ? AND cc.assigned_at < ?
               GROUP BY cc.retailer_id`,
              [pageShopIds, zsmDateFilter.startStr, zsmDateFilter.nextStr]
            ),
            pool.query(
              `SELECT 
                 cc.retailer_id,
                 COUNT(DISTINCT cc.customer_id) as customer_count
               FROM customer_coupons cc
               WHERE cc.retailer_id IN (?)
                 AND cc.assigned_at >= ? AND cc.assigned_at < ?
               GROUP BY cc.retailer_id`,
              [pageShopIds, zsmDateFilter.startStr, zsmDateFilter.nextStr]
            )
          ]);

          for (const c of couponStats) {
            couponMap.set(c.retailer_id, {
              total: Number(c.total_coupons || 0),
              assigned: 0,
              remaining: Number(c.remaining_retailer_stock || 0)
            });
          }
          for (const a of assignedStats) {
            const entry = couponMap.get(a.retailer_id);
            if (entry) {
              entry.assigned = Number(a.customer_assigned_coupons || 0);
            }
          }
          for (const c of custStats) {
            custMap.set(c.retailer_id, Number(c.customer_count || 0));
          }
        } else {
          // Combined coupon query fetching total, remaining, and all-time customer-assigned in a single query
          const [
            [couponStats],
            [custStats]
          ]: any = await Promise.all([
            pool.query(
              `SELECT 
                 retailer_id,
                 COUNT(*) as total_coupons,
                 SUM(CASE WHEN status = 'Generated' THEN 1 ELSE 0 END) as remaining_retailer_stock,
                 SUM(CASE WHEN status = 'Assigned' OR status = 'Active' THEN 1 ELSE 0 END) as customer_assigned_coupons
               FROM coupons
               WHERE retailer_id IN (?)
               GROUP BY retailer_id`,
              [pageShopIds]
            ),
            pool.query(
              `SELECT 
                 cc.retailer_id,
                 COUNT(DISTINCT cc.customer_id) as customer_count
               FROM customer_coupons cc
               WHERE cc.retailer_id IN (?)
               GROUP BY cc.retailer_id`,
              [pageShopIds]
            )
          ]);

          for (const c of couponStats) {
            couponMap.set(c.retailer_id, {
              total: Number(c.total_coupons || 0),
              assigned: Number(c.customer_assigned_coupons || 0),
              remaining: Number(c.remaining_retailer_stock || 0)
            });
          }
          for (const c of custStats) {
            custMap.set(c.retailer_id, Number(c.customer_count || 0));
          }
        }

        shops.forEach((shop: any) => {
          const c = couponMap.get(shop.id) || { total: 0, assigned: 0, remaining: 0 };
          shop.total_coupons = c.total;
          shop.customer_assigned_coupons = c.assigned;
          shop.remaining_retailer_stock = c.remaining;
          shop.customer_count = custMap.get(shop.id) || 0;
        });
      }

      // Summary totals across all matching territory shops
      let summary = {
        total_shops: total,
        total_coupons: 0,
        total_customer_assigned: 0,
        total_remaining_stock: 0,
        total_customers: 0
      };

      if (total > 0) {
        if (zsmDateFilter.hasFilter) {
          const [
            [[couponAgg]],
            [[assignedAgg]]
          ]: any = await Promise.all([
            pool.query(
              `SELECT 
                 COUNT(c.id) as total_coupons,
                 SUM(CASE WHEN c.status = 'Generated' THEN 1 ELSE 0 END) as remaining_stock
               FROM retailers r
               ${joinSQL}
               JOIN coupons c ON c.retailer_id = r.id
               ${whereSQL}`,
              params
            ),
            pool.query(
              `SELECT 
                 COUNT(DISTINCT cc.coupon_id) as customer_assigned,
                 COUNT(DISTINCT cc.customer_id) as filtered_customers
               FROM retailers r
               ${joinSQL}
               JOIN customer_coupons cc ON cc.retailer_id = r.id
               ${whereSQL}
                 AND cc.assigned_at >= ? AND cc.assigned_at < ?`,
              [...params, zsmDateFilter.startStr, zsmDateFilter.nextStr]
            )
          ]);

          summary.total_coupons = Number(couponAgg?.total_coupons || 0);
          summary.total_remaining_stock = Number(couponAgg?.remaining_stock || 0);
          summary.total_customer_assigned = Number(assignedAgg?.customer_assigned || 0);
          summary.total_customers = Number(assignedAgg?.filtered_customers || 0);
        } else {
          const [
            [[couponAgg]],
            [[custAgg]]
          ]: any = await Promise.all([
            pool.query(
              `SELECT 
                 COUNT(c.id) as total_coupons,
                 SUM(CASE WHEN c.status = 'Generated' THEN 1 ELSE 0 END) as remaining_stock,
                 SUM(CASE WHEN c.status = 'Assigned' OR c.status = 'Active' THEN 1 ELSE 0 END) as all_time_assigned
               FROM retailers r
               ${joinSQL}
               JOIN coupons c ON c.retailer_id = r.id
               ${whereSQL}`,
              params
            ),
            pool.query(
              `SELECT COUNT(DISTINCT cc.customer_id) as sum_shop_customers
               FROM retailers r
               ${joinSQL}
               JOIN customer_coupons cc ON cc.retailer_id = r.id
               ${whereSQL}`,
              params
            )
          ]);

          summary.total_coupons = Number(couponAgg?.total_coupons || 0);
          summary.total_remaining_stock = Number(couponAgg?.remaining_stock || 0);
          summary.total_customer_assigned = Number(couponAgg?.all_time_assigned || 0);
          summary.total_customers = Number(custAgg?.sum_shop_customers || 0);
        }
      }

      return res.json({
        success: true,
        shops,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        },
        summary
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy shops:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving shops" });
    }
  });

  /**
   * GET /api/hierarchy/shops/export
   * Generates and downloads a valid .xlsx file containing all territory shops matching
   * the authenticated manager's territory scope and active filters.
   */
  app.get('/api/hierarchy/shops/export', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const { sortBy, sortOrder } = validateSorting(
        req.query,
        ['id', 'shop_name', 'owner_name', 'created_at', 'status', 'city', 'district'],
        'id',
        'DESC'
      );

      let whereClauses: string[] = ["r.role = 'Retailer'"];
      const params: any[] = [];

      // Hierarchy scoping & BSM filtering
      if (caller.role === 'BSM') {
        whereClauses.push("r.bsm_id = ?");
        params.push(caller.id);
      } else if (caller.role !== 'ADMIN') {
        if (req.query.bsm_id) {
          const reqBsmId = parseInt(req.query.bsm_id as string, 10);
          if (isNaN(reqBsmId)) {
            return res.status(400).json({ success: false, message: "Invalid bsm_id filter" });
          }
          const [targetBsm]: any = await pool.query(
            "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'BSM'",
            [reqBsmId]
          );
          if (targetBsm.length === 0 || !isDescendantPath(targetBsm[0].path, caller.path)) {
            return res.status(403).json({ success: false, message: "Target Silver is outside your territory" });
          }
          whereClauses.push("r.bsm_id = ?");
          params.push(reqBsmId);
        } else {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(caller.path);
        }
      } else {
        const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
        if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
          const zsmId = parseInt(String(rawZsm).trim(), 10);
          if (isNaN(zsmId) || zsmId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid Diamond ID specified" });
          }
          whereClauses.push("bsm.path LIKE ?");
          params.push(`/${zsmId}/%`);
        }
        if (req.query.bsm_id) {
          const reqBsmId = parseInt(req.query.bsm_id as string, 10);
          if (!isNaN(reqBsmId)) {
            whereClauses.push("r.bsm_id = ?");
            params.push(reqBsmId);
          }
        }
      }

      // Status filter
      if (req.query.status && typeof req.query.status === 'string' && req.query.status.trim() !== '') {
        whereClauses.push("r.status = ?");
        params.push(req.query.status.trim());
      }

      // Payment status filter
      if (req.query.payment_status && typeof req.query.payment_status === 'string' && req.query.payment_status.trim() !== '') {
        whereClauses.push("r.payment_status = ?");
        params.push(req.query.payment_status.trim());
      }

      // Payment method filter
      if (req.query.payment_method && typeof req.query.payment_method === 'string' && req.query.payment_method.trim() !== '') {
        whereClauses.push("r.payment_method = ?");
        params.push(req.query.payment_method.trim());
      }

      // Search filter
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ? OR r.city LIKE ?)");
        params.push(term, term, term, term);
      }

      // Location filter
      let locationNameFilter = '';
      if (req.query.location_id && typeof req.query.location_id === 'string' && req.query.location_id.trim() !== '' && req.query.location_id.toLowerCase() !== 'all') {
        const locId = Number(req.query.location_id);
        whereClauses.push("r.location_id = ?");
        params.push(locId);
        const [locRow]: any = await pool.query("SELECT location_name FROM locations WHERE id = ?", [locId]);
        if (locRow.length > 0) locationNameFilter = locRow[0].location_name;
      }

      // Registration date filter (r.created_at) - evaluated strictly in IST
      const regDateFilter = buildISTDateFilter(req.query, 'r.created_at');
      if (regDateFilter.error) {
        return res.status(400).json({ success: false, message: regDateFilter.error });
      }
      if (regDateFilter.sql) {
        whereClauses.push(regDateFilter.sql.replace(/^\s*AND\s+/i, ''));
        params.push(...regDateFilter.params);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const selectJoinSQL = `
        LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        LEFT JOIN locations loc ON r.location_id = loc.id
        LEFT JOIN event_packages ep ON r.package_id = ep.id
      `;

      // Fetch ALL matching shops (not paginated)
      const [shops]: any = await pool.query(
        `SELECT r.id, r.retailer_ref_id, r.shop_name, r.owner_name, r.contact_no, r.address, r.taluka, r.pin, r.country, r.email, r.city, r.district, r.state, 
                r.category, r.gst_number, r.status, r.payment_status, r.payment_method, r.transaction_id, r.payment_proof,
                r.event_fees, r.total_payable, r.bsm_id, r.location_id, loc.location_name, r.created_at,
                bsm.name as bsm_name, bsm.phone as bsm_phone,
                ep.name as package_name
         FROM retailers r 
         ${selectJoinSQL}
         ${whereSQL} 
         ORDER BY r.${sortBy} ${sortOrder}`,
        params
      );

      if (shops.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No shops found matching the selected filters to export.'
        });
      }

      // Aggregates for all matching shops
      const shopIds = shops.map((s: any) => s.id);
      const couponMap = new Map<number, { total: number; assigned: number; remaining: number }>();
      const custMap = new Map<number, number>();

      const isZsm = caller.role === 'ZSM';
      const zsmDateFilter = (req.query.assigned_date_filter || req.query.coupon_date_filter)
        ? parseZsmAssignedCouponsDateFilter({
            date_filter: req.query.assigned_date_filter || req.query.coupon_date_filter,
            date: req.query.assigned_date,
            start_date: req.query.assigned_start_date,
            end_date: req.query.assigned_end_date,
          })
        : { hasFilter: false, startStr: '', nextStr: '', label: 'All Dates' };

      if (zsmDateFilter.error) {
        return res.status(400).json({ success: false, message: zsmDateFilter.error });
      }

      if (shopIds.length > 0) {
        const [couponStats]: any = await pool.query(
          `SELECT 
             retailer_id,
             COUNT(*) as total_coupons,
             SUM(CASE WHEN status = 'Generated' THEN 1 ELSE 0 END) as remaining_retailer_stock
           FROM coupons
           WHERE retailer_id IN (?)
           GROUP BY retailer_id`,
          [shopIds]
        );
        for (const c of couponStats) {
          couponMap.set(c.retailer_id, {
            total: Number(c.total_coupons || 0),
            assigned: 0,
            remaining: Number(c.remaining_retailer_stock || 0)
          });
        }

        if (zsmDateFilter.hasFilter) {
          const [assignedStats]: any = await pool.query(
            `SELECT 
               cc.retailer_id,
               COUNT(DISTINCT cc.coupon_id) as customer_assigned_coupons
             FROM customer_coupons cc
             WHERE cc.retailer_id IN (?)
               AND cc.assigned_at >= ? AND cc.assigned_at < ?
             GROUP BY cc.retailer_id`,
            [shopIds, zsmDateFilter.startStr, zsmDateFilter.nextStr]
          );
          for (const a of assignedStats) {
            const entry = couponMap.get(a.retailer_id);
            if (entry) {
              entry.assigned = Number(a.customer_assigned_coupons || 0);
            }
          }
        } else {
          const [allAssignedStats]: any = await pool.query(
            `SELECT 
               retailer_id,
               SUM(CASE WHEN status = 'Assigned' OR status = 'Active' THEN 1 ELSE 0 END) as customer_assigned_coupons
             FROM coupons
             WHERE retailer_id IN (?)
             GROUP BY retailer_id`,
            [shopIds]
          );
          for (const a of allAssignedStats) {
            const entry = couponMap.get(a.retailer_id);
            if (entry) {
              entry.assigned = Number(a.customer_assigned_coupons || 0);
            }
          }
        }

        let custStats: any[] = [];
        if (zsmDateFilter.hasFilter) {
          const [filteredCustStats]: any = await pool.query(
            `SELECT 
               cc.retailer_id,
               COUNT(DISTINCT cc.customer_id) as customer_count
             FROM customer_coupons cc
             WHERE cc.retailer_id IN (?)
               AND cc.assigned_at >= ? AND cc.assigned_at < ?
             GROUP BY cc.retailer_id`,
            [shopIds, zsmDateFilter.startStr, zsmDateFilter.nextStr]
          );
          custStats = filteredCustStats;
        } else {
          const [allCustStats]: any = await pool.query(
            `SELECT 
               cc.retailer_id,
               COUNT(DISTINCT cc.customer_id) as customer_count
             FROM customer_coupons cc
             WHERE cc.retailer_id IN (?)
             GROUP BY cc.retailer_id`,
            [shopIds]
          );
          custStats = allCustStats;
        }
        for (const c of custStats) {
          custMap.set(c.retailer_id, Number(c.customer_count || 0));
        }
      }

      shops.forEach((shop: any) => {
        const c = couponMap.get(shop.id) || { total: 0, assigned: 0, remaining: 0 };
        shop.total_coupons = c.total;
        shop.customer_assigned_coupons = c.assigned;
        shop.remaining_retailer_stock = c.remaining;
        shop.customer_count = custMap.get(shop.id) || 0;
      });

      // Compute summary totals for header & total row
      let sumCoupons = 0;
      let sumCustAssigned = 0;
      let sumRemaining = 0;
      let sumCustomers = 0;
      for (const s of shops) {
        sumCoupons += s.total_coupons;
        sumCustAssigned += s.customer_assigned_coupons;
        sumRemaining += s.remaining_retailer_stock;
        sumCustomers += s.customer_count;
      }

      // Build Excel Workbook
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'B.J. Dhanlakshmi Mahaevents';
      workbook.lastModifiedBy = caller.name || 'Hierarchy Manager';
      workbook.created = new Date();
      workbook.modified = new Date();

      const worksheet = workbook.addWorksheet('Territory Shops', {
        views: [{ showGridLines: true }]
      });

      // Row 1: Report Title Banner
      worksheet.mergeCells(isZsm ? 'A1:O1' : 'A1:K1');
      const titleCell = worksheet.getCell('A1');
      titleCell.value = 'B.J. DHANLAKSHMI MAHAEVENTS — TERRITORY SHOPS REPORT';
      titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0B1F3A' }
      };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 36;

      // Row 2: Subtitle / Scope
      worksheet.mergeCells(isZsm ? 'A2:O2' : 'A2:K2');
      const subtitleCell = worksheet.getCell('A2');
      const generatedAt = formatISTDateTime(new Date());
      const regDateLabel = getRegistrationDateFilterLabel(req.query);
      const scopeDetails = [
        `Generated: ${generatedAt}`,
        `Manager: ${caller.name || 'Manager'} (${caller.role})`,
        locationNameFilter ? `Territory: ${locationNameFilter}` : 'Scope: All Authorized Territories',
        regDateLabel ? `Registration Date: ${regDateLabel}` : '',
        zsmDateFilter.hasFilter ? `Assigned Coupons Date: ${zsmDateFilter.label}` : '',
        req.query.status ? `Status: ${req.query.status}` : '',
        req.query.payment_status ? `Payment: ${req.query.payment_status}` : '',
        req.query.search ? `Search: "${req.query.search}"` : ''
      ].filter(Boolean).join('  |  ');
      subtitleCell.value = scopeDetails;
      subtitleCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
      subtitleCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF8FAFC' }
      };
      subtitleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(2).height = 22;

      // Row 3: Blank separator
      worksheet.getRow(3).height = 8;

      // Row 4: Summary Cards Block
      worksheet.getCell('A4').value = caller.role === 'BSM' ? 'Total Assigned Shops:' : 'Total Territory Shops:';
      worksheet.getCell('B4').value = shops.length;
      worksheet.getCell('A4').font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
      worksheet.getCell('B4').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1557B0' } };
      worksheet.getCell('B4').alignment = { horizontal: 'left' };
      worksheet.getCell('B4').numFmt = '#,##0';

      if (isZsm) {
        worksheet.getCell('D4').value = 'Total Coupons:';
        worksheet.getCell('E4').value = sumCoupons;
        worksheet.getCell('G4').value = 'Total Registered Customers:';
        worksheet.getCell('H4').value = sumCustomers;
        worksheet.getCell('J4').value = zsmDateFilter.hasFilter
          ? `Assigned to Customer (${zsmDateFilter.label}):`
          : 'Assigned to Customer:';
        worksheet.getCell('K4').value = sumCustAssigned;
        worksheet.getCell('M4').value = 'Remaining Retailer Stock:';
        worksheet.getCell('N4').value = sumRemaining;

        ['D4', 'G4', 'J4', 'M4'].forEach(c => {
          worksheet.getCell(c).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
        });
        ['E4', 'H4', 'K4', 'N4'].forEach(c => {
          const cell = worksheet.getCell(c);
          cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1557B0' } };
          cell.alignment = { horizontal: 'left' };
          cell.numFmt = '#,##0';
        });
      }
      worksheet.getRow(4).height = 22;

      // Row 5: Blank separator
      worksheet.getRow(5).height = 8;

      // Row 6: Column Headings
      const headers = isZsm
        ? [
            '#',
            'Shop Code',
            'Shop / Retailer Name',
            'Owner Name',
            'Contact Number',
            'Territory / Location',
            'City / District',
            'Shop Status',
            'Payment Status',
            'Assigned Silver',
            'Total Coupons',
            'Customer Count',
            zsmDateFilter.hasFilter
              ? `Assigned to Customer (${zsmDateFilter.label})`
              : 'Assigned to Customer',
            'Remaining Retailer Stock',
            'Registered Date'
          ]
        : [
            '#',
            'Shop Code',
            'Shop / Retailer Name',
            'Owner Name',
            'Contact Number',
            'Territory / Location',
            'City / District',
            'Shop Status',
            'Payment Status',
            'Assigned Silver',
            'Registered Date'
          ];

      const headerRow = worksheet.getRow(6);
      headerRow.values = headers;
      headerRow.height = 26;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF1557B0' }
        };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });

      // Data Rows
      let currentRowIdx = 7;
      shops.forEach((s: any, idx: number) => {
        const row = worksheet.getRow(currentRowIdx);
        const shopCode = s.retailer_ref_id ? s.retailer_ref_id : `RET-${s.id}`;
        const locationText = s.location_name || s.city || '—';
        const cityDistrict = [s.city, s.district].filter(Boolean).join(', ') || '—';
        const bsmText = s.bsm_name ? `${s.bsm_name}${s.bsm_phone ? ` (${s.bsm_phone})` : ''}` : 'Unassigned';
        const regDate = s.created_at ? formatISTDate(s.created_at) : '—';

        if (isZsm) {
          row.values = [
            idx + 1,
            shopCode,
            s.shop_name || '—',
            s.owner_name || '—',
            s.contact_no || '—',
            locationText,
            cityDistrict,
            s.status || 'Active',
            s.payment_status || 'Pending',
            bsmText,
            s.total_coupons,
            s.customer_count,
            s.customer_assigned_coupons,
            s.remaining_retailer_stock,
            regDate
          ];
          row.getCell(1).alignment = { horizontal: 'center' };
          row.getCell(2).alignment = { horizontal: 'center' };
          row.getCell(5).alignment = { horizontal: 'center' };
          row.getCell(8).alignment = { horizontal: 'center' };
          row.getCell(9).alignment = { horizontal: 'center' };
          row.getCell(15).alignment = { horizontal: 'center' };

          // Numbers right-aligned
          [11, 12, 13, 14].forEach(colIndex => {
            row.getCell(colIndex).alignment = { horizontal: 'right' };
            row.getCell(colIndex).numFmt = '#,##0';
          });
        } else {
          row.values = [
            idx + 1,
            shopCode,
            s.shop_name || '—',
            s.owner_name || '—',
            s.contact_no || '—',
            locationText,
            cityDistrict,
            s.status || 'Active',
            s.payment_status || 'Pending',
            bsmText,
            regDate
          ];
          row.getCell(1).alignment = { horizontal: 'center' };
          row.getCell(2).alignment = { horizontal: 'center' };
          row.getCell(5).alignment = { horizontal: 'center' };
          row.getCell(8).alignment = { horizontal: 'center' };
          row.getCell(9).alignment = { horizontal: 'center' };
          row.getCell(11).alignment = { horizontal: 'center' };
        }
        row.height = 20;

        // Alternating zebra fill
        const rowFill = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
        row.eachCell((cell) => {
          if (!cell.fill || (cell.fill as any).type !== 'pattern') {
            cell.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: rowFill }
            };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
          };
        });

        currentRowIdx++;
      });

      // Total Row at the Bottom
      const totalRow = worksheet.getRow(currentRowIdx);
      if (isZsm) {
        totalRow.values = [
          '',
          '',
          `TOTAL (${shops.length} SHOPS)`,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          sumCoupons,
          sumCustomers,
          sumCustAssigned,
          sumRemaining,
          ''
        ];
      } else {
        totalRow.values = [
          '',
          '',
          `TOTAL (${shops.length} SHOPS)`,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          ''
        ];
      }
      totalRow.height = 24;
      totalRow.eachCell((cell, colIndex) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0B1F3A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF1F5F9' }
        };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          bottom: { style: 'double', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
        if (isZsm && colIndex >= 11 && colIndex <= 14) {
          cell.alignment = { horizontal: 'right' };
          cell.numFmt = '#,##0';
        }
      });

      // Set explicit Column Widths
      worksheet.columns = isZsm
        ? [
            { width: 6 },   // #
            { width: 14 },  // Shop Code
            { width: 34 },  // Shop Name
            { width: 25 },  // Owner Name
            { width: 16 },  // Contact
            { width: 22 },  // Territory / Location
            { width: 22 },  // City / District
            { width: 14 },  // Status
            { width: 16 },  // Payment
            { width: 24 },  // Assigned Silver
            { width: 24 },  // Total Coupons
            { width: 18 },  // Customers
            { width: 26 },  // Assigned to Customer
            { width: 24 },  // Remaining Stock
            { width: 16 }   // Registered Date
          ]
        : [
            { width: 6 },   // #
            { width: 14 },  // Shop Code
            { width: 34 },  // Shop Name
            { width: 25 },  // Owner Name
            { width: 16 },  // Contact
            { width: 22 },  // Territory / Location
            { width: 22 },  // City / District
            { width: 14 },  // Status
            { width: 16 },  // Payment
            { width: 24 },  // Assigned Silver
            { width: 16 }   // Registered Date
          ];

      const todayStr = formatISTDateOnly(new Date());
      const rolePrefix = caller.role === 'ZSM' ? 'ZSM' : (caller.role || 'Territory');
      const filename = `${rolePrefix}_Territory_Shops_${todayStr}.xlsx`;

      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', buffer.byteLength);
      return res.send(Buffer.from(buffer));
    } catch (err: any) {
      console.error("Error exporting territory shops to Excel:", err.message);
      return res.status(500).json({ success: false, message: "Error exporting shops to Excel" });
    }
  });

  /**
   * GET /api/hierarchy/shop-registration-link
   * Generates a personal, secure, signed shop registration link for the authenticated BSM.
   * Derives BSM ID strictly from req.hierarchyUser.id (caller cannot specify another BSM).
   */
  app.get('/api/hierarchy/shop-registration-link', authenticateHierarchyToken(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;

      if (caller.role !== 'BSM') {
        return res.status(403).json({
          success: false,
          message: "Forbidden: Only Silver can generate a shop registration link"
        });
      }

      if (caller.status !== 'Active') {
        return res.status(403).json({
          success: false,
          message: "Forbidden: Inactive or suspended Silver cannot generate a registration link"
        });
      }

      const token = generateBsmRegistrationToken(caller.id);

      return res.json({
        success: true,
        registrationRef: token,
        registrationUrl: `/shop-register?ref=${token}`,
        bsm: {
          id: caller.id,
          name: caller.name,
          role: caller.role,
          status: caller.status
        }
      });
    } catch (err: any) {
      console.error("Error generating BSM shop registration link:", err.message);
      return res.status(500).json({ success: false, message: "Error generating registration link" });
    }
  });

  /**
   * GET /api/shop-registration/resolve
   * Public endpoint called by Shop Owner to resolve a BSM registration link reference.
   * Cryptographically verifies the token and validates that the BSM is active.
   */
  app.get('/api/shop-registration/resolve', async (req: Request, res: Response) => {
    try {
      const ref = req.query.ref as string;

      if (!ref) {
        return res.status(400).json({
          success: false,
          message: "Unable to verify the registration link."
        });
      }

      const verification = verifyBsmRegistrationToken(ref);
      if (!verification.valid || !verification.bsmId) {
        return res.status(400).json({
          success: false,
          message: verification.error || "Invalid shop registration link."
        });
      }

      const [rows]: any = await pool.query(
        "SELECT id, name, role, status FROM hierarchy_users WHERE id = ?",
        [verification.bsmId]
      );

      if (rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Silver not found"
        });
      }

      const bsm = rows[0];

      if (bsm.role !== 'BSM') {
        return res.status(400).json({
          success: false,
          message: "Invalid Silver: registration link does not belong to a Silver"
        });
      }

      if (bsm.status !== 'Active') {
        return res.status(400).json({
          success: false,
          message: "Shop registration is currently unavailable for this Silver."
        });
      }

      const lineage = await resolveHierarchyLineage(pool, bsm.id);
      const effectiveZsmId = lineage.zsm_id || null;

      const [locs]: any = await pool.query(
        `SELECT l.id, l.location_name, l.base_name, l.display_order, l.zsm_id 
         FROM locations l 
         JOIN bsm_locations bl ON l.id = bl.location_id 
         WHERE bl.bsm_id = ? AND l.status = 'active' 
         ORDER BY l.display_order ASC, l.location_name ASC`,
        [bsm.id]
      );

      const mappedLocs = locs.map((loc: any) => ({
        ...loc,
        zsm_id: loc.zsm_id !== null && loc.zsm_id !== undefined ? loc.zsm_id : effectiveZsmId
      }));

      return res.json({
        success: true,
        bsm: {
          id: bsm.id,
          name: bsm.name,
          role: bsm.role,
          status: bsm.status,
          zsm_id: effectiveZsmId,
          locations: mappedLocs
        }
      });
    } catch (err: any) {
      console.error("Error resolving registration link:", err.message);
      return res.status(500).json({ success: false, message: "Error resolving registration link" });
    }
  });

  /**
   * POST /api/hierarchy/shops
   * BSM Shop Registration.
   * Only authenticated Active BSMs can register shops through this endpoint.
   * Server strictly enforces retailers.bsm_id = caller.id and role = 'Retailer'.
   */
  app.post('/api/hierarchy/shops', authenticateHierarchyToken(pool), async (req: Request, res: Response) => {
    if (isOperationsPaused()) {
      return res.status(403).json({
        success: false,
        error: OPERATIONS_PAUSED_ERROR_MESSAGE,
        message: OPERATIONS_PAUSED_ERROR_MESSAGE,
        code: "OPERATIONS_PAUSED"
      });
    }
    return res.status(400).json({
      success: false,
      error: "Direct shop creation without online payment is disabled. All shop registrations must be completed through the Razorpay payment gateway order flow.",
      message: "Direct shop creation without online payment is disabled. All shop registrations must be completed through the Razorpay payment gateway order flow."
    });
  });

  /**
   * GET /api/hierarchy/shops/:id
   * Detail view of single shop with territory boundary verification.
   */
  app.get('/api/hierarchy/shops/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId)) {
        return res.status(400).json({ success: false, message: "Invalid shop ID" });
      }

      const result = await verifyShopTerritoryOwnership(pool, shopId, req.hierarchyUser!);
      if (!result.allowed) {
        return res.status(result.status).json({ success: false, message: result.message });
      }

      // Enforce Diamond territory boundary when explicit Diamond scope is active
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
        const scopedZsmId = parseInt(String(rawZsm).trim(), 10);
        if (!isNaN(scopedZsmId) && scopedZsmId > 0) {
          const [shopBsm]: any = await pool.query(
            "SELECT bsm.path FROM retail_shops r JOIN hierarchy_users bsm ON r.bsm_id = bsm.id WHERE r.id = ?",
            [shopId]
          );
          const prefix = `/${scopedZsmId}/`;
          if (shopBsm.length === 0 || !shopBsm[0].path?.startsWith(prefix)) {
            return res.status(403).json({ success: false, message: "Access denied: Shop is outside selected Diamond territory" });
          }
        }
      }

      return res.json({
        success: true,
        shop: result.shop
      });
    } catch (err: any) {
      console.error("Error fetching shop details:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving shop details" });
    }
  });

  /**
   * PUT /api/hierarchy/shops/:id
   * Shop profile updates.
   * Only allows modifying whitelisted profile fields.
   * Strictly disallows altering bsm_id, role, referred_by, status, or financial fields.
   */
  app.put('/api/hierarchy/shops/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    const connection = await pool.getConnection();
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId)) {
        return res.status(400).json({ success: false, message: "Invalid shop ID" });
      }

      const caller = req.hierarchyUser!;

      // Verify territory ownership
      const check = await verifyShopTerritoryOwnership(connection, shopId, caller);
      if (!check.allowed) {
        return res.status(check.status).json({ success: false, message: check.message });
      }
      const existingShop = check.shop;

      // Validate input fields (creation = false)
      const val = validateShopInput(req.body, false);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const s = val.data;

      // Phone number editing is strictly disabled for retailer shops
      if (s.contact_no && s.contact_no !== existingShop.contact_no) {
        return res.status(403).json({
          success: false,
          code: 'PHONE_UPDATE_FORBIDDEN',
          message: "Shop phone number editing has been disabled. Phone numbers are permanent login identifiers and cannot be changed."
        });
      }

      // Build parameterized update strictly for permitted fields
      const updateFields: string[] = [];
      const updateParams: any[] = [];

      if (s.shop_name) {
        updateFields.push("shop_name = ?");
        updateParams.push(s.shop_name);
      }
      if (s.owner_name) {
        updateFields.push("owner_name = ?");
        updateParams.push(s.owner_name);
      }
      if (req.body.address !== undefined) {
        updateFields.push("address = ?");
        updateParams.push(s.address);
      }
      if (req.body.city !== undefined) {
        updateFields.push("city = ?");
        updateParams.push(s.city);
      }
      if (req.body.state !== undefined) {
        updateFields.push("state = ?");
        updateParams.push(s.state);
      }
      if (req.body.district !== undefined) {
        updateFields.push("district = ?");
        updateParams.push(s.district);
      }
      if (req.body.taluka !== undefined) {
        updateFields.push("taluka = ?");
        updateParams.push(s.taluka);
      }
      if (req.body.category !== undefined) {
        updateFields.push("category = ?");
        updateParams.push(s.category);
      }
      if (req.body.gst_number !== undefined) {
        updateFields.push("gst_number = ?");
        updateParams.push(s.gst_number);
      }
      if (req.body.email !== undefined) {
        updateFields.push("email = ?");
        updateParams.push(s.email);
      }
      if (req.body.country !== undefined) {
        updateFields.push("country = ?");
        updateParams.push(s.country);
      }

      if (updateFields.length === 0) {
        return res.status(400).json({ success: false, message: "No valid update fields provided" });
      }

      updateParams.push(shopId);

      await connection.query(
        `UPDATE retailers SET ${updateFields.join(', ')} WHERE id = ?`,
        updateParams
      );

      const [updatedRows]: any = await connection.query(
        "SELECT id, shop_name, owner_name, contact_no, address, pin, city, state, district, taluka, country, category, gst_number, email, bsm_id, role, status, payment_status FROM retailers WHERE id = ?",
        [shopId]
      );

      return res.json({
        success: true,
        message: "Shop profile updated successfully",
        shop: updatedRows[0]
      });
    } catch (err: any) {
      console.error("Error updating shop profile:", err.message);
      return res.status(500).json({ success: false, message: "Error updating shop profile" });
    } finally {
      connection.release();
    }
  });

  /**
   * PUT /api/hierarchy/shops/:id/pin
   * Reset PIN for a Retailer / Shop.
   * Permissions:
   *   - ADMIN: Can reset PIN of any retailer shop.
   *   - BSM: Can reset PIN ONLY if retailer.role === 'Retailer' AND retailer.bsm_id === caller.id.
   *   - ZSM, RSM, ASM: 403 Forbidden (only BSM or Admin directly manages retailer credentials).
   * Request body: { pin: "1234" } (strictly 4 numeric digits).
   * Updates retailers.pin in plaintext (compatible with existing retailer login system).
   */
  app.put('/api/hierarchy/shops/:id/pin', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId)) {
        return res.status(400).json({ success: false, message: "Invalid shop ID" });
      }

      const { pin } = req.body;
      if (!pin || typeof pin !== 'string' || !/^\d{4}$/.test(pin.trim())) {
        return res.status(400).json({
          success: false,
          message: "PIN is required and must be exactly 4 numeric digits"
        });
      }
      const cleanPin = pin.trim();

      const caller = req.hierarchyUser!;

      // 1. Live status check
      if (caller.status !== 'Active') {
        return res.status(403).json({ success: false, message: "Account is not active" });
      }

      // 2. Fetch target shop
      const [rows]: any = await pool.query(
        "SELECT id, shop_name, owner_name, contact_no, pin, role, status, bsm_id FROM retailers WHERE id = ?",
        [shopId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: "Shop not found" });
      }

      const shop = rows[0];

      // 3. Must be role = 'Retailer'
      if (shop.role !== 'Retailer') {
        return res.status(403).json({
          success: false,
          message: "Only Retailer shops can have PIN reset"
        });
      }

      // 4. Role Authorization
      if (caller.role === 'ADMIN') {
        // Admin can reset any retailer PIN
      } else if (caller.role === 'BSM') {
        // BSM can only reset PIN of shops currently assigned to them
        if (shop.bsm_id !== caller.id) {
          return res.status(403).json({
            success: false,
            message: "Access denied: Shop does not belong to your territory"
          });
        }
      } else {
        // ZSM, RSM, ASM cannot reset shop PINs directly
        return res.status(403).json({
          success: false,
          message: "Forbidden: Only Silver or Admin can reset shop PIN"
        });
      }

      // 5. Update retailers.pin (plaintext, matching current retailer login architecture)
      await pool.query(
        "UPDATE retailers SET pin = ? WHERE id = ?",
        [cleanPin, shopId]
      );

      console.log(`[SECURITY_AUDIT] Retailer PIN reset for Shop ID ${shopId} by ${caller.role} ID ${caller.id}`);

      return res.json({
        success: true,
        message: "Shop PIN updated successfully",
        id: shopId
      });
    } catch (err: any) {
      console.error("Error updating shop PIN:", err.message);
      return res.status(500).json({ success: false, message: "Error updating shop PIN" });
    }
  });

  /**
   * PUT /api/hierarchy/shops/:id/assign-bsm
   * Manager Shop Assignment (ZSM, RSM, ASM).
   * BSMs are strictly prohibited from assigning or reassigning shops (403).
   * Managers can only assign shops to BSMs within their operational territory.
   */
  app.put('/api/hierarchy/shops/:id/assign-bsm', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    const connection = await pool.getConnection();
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId)) {
        return res.status(400).json({ success: false, message: "Invalid shop ID" });
      }

      const caller = req.hierarchyUser!;

      // 1. BSM role cannot assign/reassign shops
      if (caller.role === 'BSM') {
        return res.status(403).json({
          success: false,
          message: "Forbidden: Silvers cannot assign or reassign shops"
        });
      }

      // 2. Verify caller status is Active
      if (caller.role !== 'ADMIN' && caller.status !== 'Active') {
        return res.status(403).json({
          success: false,
          message: "Forbidden: Inactive or suspended manager cannot assign shops"
        });
      }

      // 3. Retailer existence check
      const [retRows]: any = await connection.query(
        "SELECT id, bsm_id, role FROM retailers WHERE id = ?",
        [shopId]
      );
      if (retRows.length === 0) {
        return res.status(404).json({ success: false, message: "Retailer not found" });
      }
      const prevBsmId = retRows[0].bsm_id;

      // 4. If shop is currently assigned to another BSM, verify current BSM is within caller's territory
      if (prevBsmId && caller.role !== 'ADMIN') {
        const [currBsmRows]: any = await connection.query(
          "SELECT id, path FROM hierarchy_users WHERE id = ?",
          [prevBsmId]
        );
        if (currBsmRows.length > 0 && !isDescendantPath(currBsmRows[0].path, caller.path)) {
          return res.status(403).json({
            success: false,
            message: "Forbidden: Cannot reassign a shop outside your operational territory"
          });
        }
      }

      // 5. Validate target bsm_id and location_id
      const val = validateBsmAssignment(req.body);
      if (!val.valid || val.bsmId === null) {
        return res.status(400).json({
          success: false,
          message: val.error || "Valid bsm_id is required"
        });
      }
      const targetBsmId = val.bsmId;
      const targetLocationId = val.locationId;

      // 6. Verify target BSM exists, is Active, has role BSM, and is within caller's subtree
      const targetCheck = await verifyBsmAssignmentTarget(connection, caller, targetBsmId);
      if (!targetCheck.allowed) {
        return res.status(targetCheck.status).json({
          success: false,
          message: targetCheck.message
        });
      }

      // 7. Verify territory location exists and is active
      const [locRows]: any = await connection.query(
        "SELECT id, location_name, status FROM locations WHERE id = ?",
        [targetLocationId]
      );
      if (locRows.length === 0 || locRows[0].status !== 'active') {
        return res.status(400).json({
          success: false,
          message: "Selected territory location does not exist or is inactive"
        });
      }

      // 8. Verify territory location is assigned to the selected Silver Manager
      const [bsmLocRows]: any = await connection.query(
        "SELECT id FROM bsm_locations WHERE bsm_id = ? AND location_id = ?",
        [targetBsmId, targetLocationId]
      );
      if (bsmLocRows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Selected territory location is not assigned to this Silver Manager"
        });
      }

      // 9. Execute assignment transaction
      await connection.beginTransaction();

      await connection.query(
        "UPDATE retailers SET bsm_id = ?, location_id = ? WHERE id = ?",
        [targetBsmId, targetLocationId, shopId]
      );

      await recordShopAssignmentAudit(connection, {
        retailerId: shopId,
        previousBsmId: prevBsmId,
        newBsmId: targetBsmId,
        performedByType: caller.role === 'ADMIN' ? 'ADMIN' : 'HIERARCHY',
        performedById: caller.id,
        action: prevBsmId ? 'REASSIGN' : 'ASSIGN'
      });

      await connection.commit();

      return res.json({
        success: true,
        message: "Shop assigned successfully",
        shop: {
          id: shopId,
          bsm_id: targetBsmId,
          location_id: targetLocationId
        }
      });
    } catch (err: any) {
      await connection.rollback();
      console.error("Error in manager shop assignment:", err.message);
      return res.status(500).json({ success: false, message: "Error assigning shop" });
    } finally {
      connection.release();
    }
  });

  /**
   * PUT /api/admin/shops/:id/assign-bsm
   * Explicit Admin Shop Assignment / Reassignment.
   * Allows setting bsm_id to any Active BSM or NULL (unassign).
   */
  app.put('/api/admin/shops/:id/assign-bsm', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    const connection = await pool.getConnection();
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId)) {
        return res.status(400).json({ success: false, message: "Invalid shop ID" });
      }

      const caller = req.hierarchyUser!;
      if (caller.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied: Admin only" });
      }

      // Verify retailer exists
      const [retRows]: any = await connection.query(
        "SELECT id, bsm_id, role FROM retailers WHERE id = ?",
        [shopId]
      );
      if (retRows.length === 0) {
        return res.status(404).json({ success: false, message: "Retailer not found" });
      }
      const prevBsmId = retRows[0].bsm_id;

      // Validate bsm_id input
      const val = validateBsmAssignment(req.body);
      if (!val.valid) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const targetBsmId = val.bsmId;

      await connection.beginTransaction();

      if (targetBsmId === null) {
        // Unassign shop: clear both bsm_id and location_id
        await connection.query("UPDATE retailers SET bsm_id = NULL, location_id = NULL WHERE id = ?", [shopId]);

        await recordShopAssignmentAudit(connection, {
          retailerId: shopId,
          previousBsmId: prevBsmId,
          newBsmId: null,
          performedByType: 'ADMIN',
          performedById: caller.id,
          action: 'UNASSIGN'
        });

        await connection.commit();

        return res.json({
          success: true,
          message: "Shop unassigned successfully",
          shop: {
            id: shopId,
            bsm_id: null,
            location_id: null
          }
        });
      }

      // If targetBsmId provided, verify BSM role and active status
      const targetCheck = await verifyBsmAssignmentTarget(connection, caller, targetBsmId);
      if (!targetCheck.allowed) {
        await connection.rollback();
        return res.status(targetCheck.status).json({ success: false, message: targetCheck.message });
      }

      const targetLocationId = val.locationId;

      // Verify territory location exists and is active
      const [locRows]: any = await connection.query(
        "SELECT id, location_name, status FROM locations WHERE id = ?",
        [targetLocationId]
      );
      if (locRows.length === 0 || locRows[0].status !== 'active') {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Selected territory location does not exist or is inactive"
        });
      }

      // Verify territory location is assigned to the selected Silver Manager
      const [bsmLocRows]: any = await connection.query(
        "SELECT id FROM bsm_locations WHERE bsm_id = ? AND location_id = ?",
        [targetBsmId, targetLocationId]
      );
      if (bsmLocRows.length === 0) {
        await connection.rollback();
        return res.status(400).json({
          success: false,
          message: "Selected territory location is not assigned to this Silver Manager"
        });
      }

      await connection.query("UPDATE retailers SET bsm_id = ?, location_id = ? WHERE id = ?", [targetBsmId, targetLocationId, shopId]);

      await recordShopAssignmentAudit(connection, {
        retailerId: shopId,
        previousBsmId: prevBsmId,
        newBsmId: targetBsmId,
        performedByType: 'ADMIN',
        performedById: caller.id,
        action: prevBsmId ? 'REASSIGN' : 'ASSIGN'
      });

      await connection.commit();

      return res.json({
        success: true,
        message: "Shop assigned successfully",
        shop: {
          id: shopId,
          bsm_id: targetBsmId,
          location_id: targetLocationId
        }
      });
    } catch (err: any) {
      await connection.rollback();
      console.error("Error in admin shop assignment:", err.message);
      return res.status(500).json({ success: false, message: "Error assigning shop" });
    } finally {
      connection.release();
    }
  });

  /**
   * GET /api/hierarchy/shops/:id/assignment-history
   * Retrieve chronological audit trail for a shop's BSM assignments.
   */
  app.get('/api/hierarchy/shops/:id/assignment-history', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId)) {
        return res.status(400).json({ success: false, message: "Invalid shop ID" });
      }

      const check = await verifyShopTerritoryOwnership(pool, shopId, req.hierarchyUser!);
      if (!check.allowed) {
        return res.status(check.status).json({ success: false, message: check.message });
      }

      const [history]: any = await pool.query(
        `SELECT a.id, a.retailer_id, a.previous_bsm_id, a.new_bsm_id, 
                a.performed_by_type, a.performed_by_id, a.action, a.created_at,
                prev.name as previous_bsm_name, prev.phone as previous_bsm_phone,
                curr.name as new_bsm_name, curr.phone as new_bsm_phone
         FROM shop_assignment_audits a
         LEFT JOIN hierarchy_users prev ON a.previous_bsm_id = prev.id
         LEFT JOIN hierarchy_users curr ON a.new_bsm_id = curr.id
         WHERE a.retailer_id = ?
         ORDER BY a.id ASC`,
        [shopId]
      );

      return res.json({
        success: true,
        history
      });
    } catch (err: any) {
      console.error("Error fetching assignment history:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving assignment history" });
    }
  });

  // ============================================================
  // SCOPED CUSTOMERS MANAGEMENT
  // ============================================================

  /**
   * GET /api/hierarchy/customers
   * Scoped customers dynamically derived via coupons issued by authorized territory shops.
   * Supports optional retailer_id / shop_id to scope customers to a specific authorized retailer.
   */
  const handleGetHierarchyCustomers = async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const { page, limit, offset } = validatePagination(req.query);

      let whereClauses: string[] = [];
      const params: any[] = [];

      // Hierarchy scoping
      if (caller.role === 'BSM') {
        whereClauses.push("r.bsm_id = ?");
        params.push(caller.id);
      } else if (caller.role !== 'ADMIN') {
        whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
        params.push(caller.path);
      } else if (req.query.zsm_id) {
        const [zsmRows]: any = await pool.query(
          "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
          [req.query.zsm_id]
        );
        if (zsmRows.length > 0) {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(zsmRows[0].path);
        }
      }

      // Retailer ID scoping (if viewing a specific shop's customers)
      const rawRetailerId = req.query.retailer_id || req.query.shop_id || req.params.id;
      let targetShop: any = null;
      if (rawRetailerId) {
        const retailerId = parseInt(String(rawRetailerId), 10);
        if (isNaN(retailerId) || retailerId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid retailer ID" });
        }
        const ownership = await verifyShopTerritoryOwnership(pool, retailerId, caller);
        if (!ownership.allowed) {
          return res.status(ownership.status).json({ success: false, message: ownership.message });
        }
        targetShop = ownership.shop;
        whereClauses.push("r.id = ?");
        params.push(retailerId);
      }

      // Search filter
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(cust.name LIKE ? OR cust.mobile LIKE ? OR cc.loan_number LIKE ?)");
        params.push(term, term, term);
      }

      // Date filter on customer_coupons.assigned_at
      const dateFilter = parseZsmAssignedCouponsDateFilter(req.query);
      if (dateFilter.error) {
        return res.status(400).json({ success: false, message: dateFilter.error });
      }
      if (dateFilter.hasFilter) {
        whereClauses.push("cc.assigned_at >= ? AND cc.assigned_at < ?");
        params.push(dateFilter.startStr, dateFilter.nextStr);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      // Optimized count join (uses cc.retailer_id directly, no coupons table scan)
      const countJoinSQL = `
        FROM customer_coupons cc
        JOIN customers cust ON cc.customer_id = cust.id
        JOIN retailers r ON cc.retailer_id = r.id
        ${caller.role !== 'ADMIN' && caller.role !== 'BSM' ? 'JOIN hierarchy_users bsm ON r.bsm_id = bsm.id' : ''}
      `;

      const dataJoinSQL = `
        FROM customer_coupons cc
        JOIN customers cust ON cc.customer_id = cust.id
        JOIN retailers r ON cc.retailer_id = r.id
        LEFT JOIN locations loc ON r.location_id = loc.id
        ${caller.role !== 'ADMIN' && caller.role !== 'BSM' ? 'JOIN hierarchy_users bsm ON r.bsm_id = bsm.id' : ''}
      `;

      const dataParams = [...params, limit, offset];

      const [
        [countRows],
        [customers]
      ]: any = await Promise.all([
        pool.query(
          `SELECT COUNT(DISTINCT cust.id) as total ${countJoinSQL} ${whereSQL}`,
          params
        ),
        pool.query(
          `SELECT cust.id, cust.name, cust.mobile, cust.created_at, cust.is_disqualified,
                  COUNT(DISTINCT cc.coupon_id) as total_coupons,
                  GROUP_CONCAT(DISTINCT cc.loan_number SEPARATOR ', ') as loan_numbers,
                  GROUP_CONCAT(DISTINCT r.shop_name SEPARATOR ', ') as shop_names,
                  GROUP_CONCAT(DISTINCT loc.location_name SEPARATOR ', ') as location_names,
                  MAX(cc.assigned_at) as latest_assigned_at
           ${dataJoinSQL}
           ${whereSQL}
           GROUP BY cust.id, cust.name, cust.mobile, cust.created_at, cust.is_disqualified
           ORDER BY cust.id DESC
           LIMIT ? OFFSET ?`,
          dataParams
        )
      ]);

      const total = Number(countRows[0]?.total || 0);

      return res.json({
        success: true,
        customers,
        shop: targetShop,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy customers:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving customers" });
    }
  };

  app.get('/api/hierarchy/customers', authenticateHierarchyOrAdmin(pool), handleGetHierarchyCustomers);
  app.get('/api/hierarchy/shops/:id/customers', authenticateHierarchyOrAdmin(pool), handleGetHierarchyCustomers);

  /**
   * GET /api/hierarchy/customers/export
   * Exports all scoped territory customers matching filters to an Excel (.xlsx) file.
   * Supports retailer_id / shop_id scoping.
   */
  const handleExportHierarchyCustomers = async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;

      let whereClauses: string[] = [];
      const params: any[] = [];

      // Hierarchy scoping
      if (caller.role === 'BSM') {
        whereClauses.push("r.bsm_id = ?");
        params.push(caller.id);
      } else if (caller.role !== 'ADMIN') {
        whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
        params.push(caller.path);
      } else if (req.query.zsm_id) {
        const [zsmRows]: any = await pool.query(
          "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
          [req.query.zsm_id]
        );
        if (zsmRows.length > 0) {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(zsmRows[0].path);
        }
      }

      // Retailer ID scoping (if exporting a specific shop's customers)
      const rawRetailerId = req.query.retailer_id || req.query.shop_id || req.params.id;
      let targetShop: any = null;
      if (rawRetailerId) {
        const retailerId = parseInt(String(rawRetailerId), 10);
        if (isNaN(retailerId) || retailerId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid retailer ID" });
        }
        const ownership = await verifyShopTerritoryOwnership(pool, retailerId, caller);
        if (!ownership.allowed) {
          return res.status(ownership.status).json({ success: false, message: ownership.message });
        }
        targetShop = ownership.shop;
        whereClauses.push("r.id = ?");
        params.push(retailerId);
      }

      // Search filter (name, mobile, loan_number)
      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(cust.name LIKE ? OR cust.mobile LIKE ? OR cc.loan_number LIKE ?)");
        params.push(term, term, term);
      }

      // Date filter on customer_coupons.assigned_at
      const dateFilter = parseZsmAssignedCouponsDateFilter(req.query);
      if (dateFilter.error) {
        return res.status(400).json({ success: false, message: dateFilter.error });
      }

      if (dateFilter.hasFilter) {
        whereClauses.push("cc.assigned_at >= ? AND cc.assigned_at < ?");
        params.push(dateFilter.startStr, dateFilter.nextStr);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      const joinSQL = `
        FROM customer_coupons cc
        JOIN customers cust ON cc.customer_id = cust.id
        JOIN coupons cou ON cc.coupon_id = cou.id
        JOIN retailers r ON cou.retailer_id = r.id
        LEFT JOIN locations loc ON r.location_id = loc.id
        ${caller.role !== 'ADMIN' && caller.role !== 'BSM' ? 'JOIN hierarchy_users bsm ON r.bsm_id = bsm.id' : ''}
      `;

      // Fetch all matching records without pagination
      const [customers]: any = await pool.query(
        `SELECT 
           cust.id,
           cust.name,
           cust.mobile,
           cust.created_at,
           cust.is_disqualified,
           COUNT(DISTINCT cc.coupon_id) as total_coupons,
           GROUP_CONCAT(DISTINCT cc.loan_number SEPARATOR ', ') as loan_numbers,
           GROUP_CONCAT(DISTINCT r.shop_name SEPARATOR ', ') as shop_names,
           GROUP_CONCAT(DISTINCT loc.location_name SEPARATOR ', ') as location_names,
           MAX(cc.assigned_at) as latest_assigned_at
         ${joinSQL}
         ${whereSQL}
         GROUP BY cust.id, cust.name, cust.mobile, cust.created_at, cust.is_disqualified
         ORDER BY cust.id DESC`,
        params
      );

      if (customers.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No customer records found matching the selected filters to export.'
        });
      }

      // Build Excel Workbook using ExcelJS
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'B.J. Dhanlakshmi Mahaevents';
      workbook.lastModifiedBy = caller.name || 'Hierarchy Manager';
      workbook.created = new Date();
      workbook.modified = new Date();

      const sheetName = targetShop ? 'Retailer Customers' : 'Territory Customers';
      const worksheet = workbook.addWorksheet(sheetName, {
        views: [{ showGridLines: true }]
      });

      // Row 1: Report Title Banner
      worksheet.mergeCells('A1:J1');
      const titleCell = worksheet.getCell('A1');
      titleCell.value = targetShop
        ? `B.J. DHANLAKSHMI MAHAEVENTS — ${targetShop.shop_name.toUpperCase()} CUSTOMERS REPORT`
        : 'B.J. DHANLAKSHMI MAHAEVENTS — TERRITORY CUSTOMERS REPORT';
      titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0B1F3A' }
      };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 36;

      // Row 2: Subtitle / Scope Details
      worksheet.mergeCells('A2:J2');
      const subtitleCell = worksheet.getCell('A2');
      const generatedAt = formatISTDateTime(new Date());
      const scopeDetails = [
        `Generated: ${generatedAt}`,
        targetShop ? `Retailer: ${targetShop.shop_name} (Owner: ${targetShop.owner_name || 'N/A'})` : '',
        targetShop?.location_name ? `Territory: ${targetShop.location_name}` : '',
        `Manager: ${caller.name || 'Manager'} (${caller.role})`,
        dateFilter.hasFilter ? `Assignment Date: ${dateFilter.label}` : 'Assignment Date: All Dates',
        req.query.search ? `Search: "${req.query.search}"` : '',
        `Total Customers: ${customers.length}`
      ].filter(Boolean).join('  |  ');
      subtitleCell.value = scopeDetails;
      subtitleCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
      subtitleCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF8FAFC' }
      };
      subtitleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(2).height = 22;

      // Row 3: Blank separator
      worksheet.getRow(3).height = 8;

      // Calculate total coupons across customers
      let totalCouponsCount = 0;
      for (const c of customers) {
        totalCouponsCount += Number(c.total_coupons || 0);
      }

      // Row 4: Summary Cards Block
      worksheet.getCell('A4').value = 'Total Customers:';
      worksheet.getCell('B4').value = customers.length;
      worksheet.getCell('D4').value = 'Assigned to Customer:';
      worksheet.getCell('E4').value = totalCouponsCount;
      worksheet.getCell('G4').value = 'Date Filter:';
      worksheet.getCell('H4').value = dateFilter.label;

      ['A4', 'D4', 'G4'].forEach(c => {
        worksheet.getCell(c).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
      });
      ['B4', 'E4'].forEach(c => {
        const cell = worksheet.getCell(c);
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1557B0' } };
        cell.alignment = { horizontal: 'left' };
        cell.numFmt = '#,##0';
      });
      worksheet.getCell('H4').font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1557B0' } };
      worksheet.getRow(4).height = 22;

      // Row 5: Blank separator
      worksheet.getRow(5).height = 8;

      // Row 6: Column Headings
      const headers = [
        '#',
        'Customer Name',
        'Mobile Number',
        'Loan Number(s)',
        'Assigned to Customer',
        'Retailer / Shop Name(s)',
        'Territory / Location',
        'Latest Assignment Date',
        'Registered Date',
        'Status'
      ];
      const headerRow = worksheet.getRow(6);
      headerRow.values = headers;
      headerRow.height = 26;
      headerRow.eachCell((cell, colIndex) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FF1557B0' }
        };
        cell.alignment = {
          horizontal: colIndex === 1 || colIndex === 3 || colIndex === 8 || colIndex === 9 || colIndex === 10 ? 'center' : (colIndex === 5 ? 'right' : 'left'),
          vertical: 'middle'
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
        };
      });

      // Data Rows
      customers.forEach((cust: any, idx: number) => {
        const rowIndex = 7 + idx;
        const row = worksheet.getRow(rowIndex);
        const latestDate = cust.latest_assigned_at ? formatISTDate(cust.latest_assigned_at) : '—';
        const regDate = cust.created_at ? formatISTDate(cust.created_at) : '—';
        const statusText = cust.is_disqualified ? 'Disqualified' : 'Active';

        row.values = [
          idx + 1,
          cust.name || '—',
          cust.mobile || '—',
          cust.loan_numbers || '—',
          Number(cust.total_coupons || 0),
          cust.shop_names || '—',
          cust.location_names || '—',
          latestDate,
          regDate,
          statusText
        ];

        row.getCell(1).alignment = { horizontal: 'center' };
        row.getCell(3).alignment = { horizontal: 'center' };
        row.getCell(5).alignment = { horizontal: 'right' };
        row.getCell(5).numFmt = '#,##0';
        row.getCell(8).alignment = { horizontal: 'center' };
        row.getCell(9).alignment = { horizontal: 'center' };
        row.getCell(10).alignment = { horizontal: 'center' };

        row.height = 20;

        // Alternating zebra striping
        const rowFill = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
        row.eachCell((cell) => {
          cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: rowFill }
          };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
          };
        });
      });

      // Total Row
      const totalRowIndex = 7 + customers.length;
      const totalRow = worksheet.getRow(totalRowIndex);
      totalRow.values = [
        '',
        `TOTAL (${customers.length} CUSTOMERS)`,
        '',
        '',
        totalCouponsCount,
        '',
        '',
        '',
        '',
        ''
      ];
      totalRow.height = 24;
      totalRow.eachCell((cell, colIndex) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0B1F3A' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF1F5F9' }
        };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          bottom: { style: 'double', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
        if (colIndex === 5) {
          cell.alignment = { horizontal: 'right' };
          cell.numFmt = '#,##0';
        }
      });

      // Set explicit Column Widths
      worksheet.columns = [
        { width: 6 },   // #
        { width: 28 },  // Customer Name
        { width: 16 },  // Mobile
        { width: 22 },  // Loan Number(s)
        { width: 18 },  // Coupons Issued
        { width: 32 },  // Retailer / Shop Name(s)
        { width: 24 },  // Territory / Location
        { width: 22 },  // Latest Assignment Date
        { width: 18 },  // Registered Date
        { width: 14 }   // Status
      ];

      const todayStr = formatISTDateOnly(new Date());
      const rolePrefix = caller.role === 'ZSM' ? 'ZSM' : (caller.role || 'Territory');
      const filename = targetShop
        ? `${rolePrefix}_Customers_${targetShop.shop_name.replace(/[^a-zA-Z0-9_-]/g, '_')}_${todayStr}.xlsx`
        : `${rolePrefix}_Territory_Customers_${todayStr}.xlsx`;

      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', buffer.byteLength);
      return res.send(Buffer.from(buffer));
    } catch (err: any) {
      console.error("Error exporting territory customers to Excel:", err.message);
      return res.status(500).json({ success: false, message: "Error exporting customers to Excel" });
    }
  };

  app.get('/api/hierarchy/customers/export', authenticateHierarchyOrAdmin(pool), handleExportHierarchyCustomers);
  app.get('/api/hierarchy/shops/:id/customers/export', authenticateHierarchyOrAdmin(pool), handleExportHierarchyCustomers);

  // ============================================================
  // ADMIN SPECIFIC HIERARCHY ENDPOINTS
  // ============================================================

  /**
   * POST /api/admin/zsm
   * Admin creates root ZSM (parent_id = null, path = '/${id}/')
   */
  app.post('/api/admin/zsm', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    const connection = await pool.getConnection();
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Only Super Admin can create Diamond accounts" });
      }

      const val = validateProfileInput(req.body, true);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const p = val.data;

      // 3. Begin transaction before locking, checking uniqueness, and sequence generation
      await connection.beginTransaction();

      // Check mobile / phone uniqueness (mandatory for new operators)
      if (p.phone) {
        const [phoneRows]: any = await connection.query(
          "SELECT id FROM hierarchy_users WHERE phone = ? FOR UPDATE",
          [p.phone]
        );
        if (phoneRows.length > 0) {
          await connection.rollback();
          return res.status(409).json({ success: false, message: "Mobile number already registered" });
        }
      }

      // Check email uniqueness (if email provided)
      if (p.email) {
        const [emailRows]: any = await connection.query(
          "SELECT id FROM hierarchy_users WHERE LOWER(email) = ? FOR UPDATE",
          [p.email]
        );
        if (emailRows.length > 0) {
          await connection.rollback();
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
      }

      // Server-authoritative sequence naming for ZSM (Diamond, Diamond1, Diamond2...)
      const assignedName = await getNextHierarchyName(connection, 'ZSM', true);

      // Hash 4-digit PIN
      const rawPin = p.pin || p.password!;
      const password_hash = await hashPassword(rawPin);

      const [insertRes]: any = await connection.query(
        `INSERT INTO hierarchy_users 
         (role, parent_id, name, full_name, email, phone, address, pin_code, password_hash, status) 
         VALUES ('ZSM', NULL, ?, ?, ?, ?, ?, ?, ?, 'Active')`,
        [assignedName, p.full_name, p.email, p.phone, p.address, p.pin_code, password_hash]
      );

      const insertId = insertRes.insertId;
      const path = formatHierarchyPath(insertId, null); // /${insertId}/

      await connection.query("UPDATE hierarchy_users SET path = ? WHERE id = ?", [path, insertId]);

      // Automatically create unconfigured default payment settings record for new ZSM
      await ensureZsmPaymentSettingsRecord(connection, insertId);

      await connection.commit();

      return res.status(201).json({
        success: true,
        message: "Diamond created successfully",
        user: {
          id: insertId,
          role: 'ZSM',
          parent_id: null,
          name: assignedName,
          full_name: p.full_name,
          phone: p.phone,
          mobile: p.phone,
          email: p.email,
          address: p.address,
          pin_code: p.pin_code,
          status: 'Active',
          path,
          payment_configured: false,
          payment_settings_status: 'Not Configured'
        }
      });
    } catch (err: any) {
      await connection.rollback();
      console.error("Error creating ZSM:", err.message);
      if (err.code === 'ER_DUP_ENTRY') {
        const msg = String(err.message || '').toLowerCase();
        if (msg.includes('name') || msg.includes('idx_hierarchy_users_name')) {
          return res.status(409).json({ success: false, message: "User name already exists" });
        }
        if (msg.includes('phone') || msg.includes('unique_phone')) {
          return res.status(409).json({ success: false, message: "Mobile number already registered" });
        }
        if (msg.includes('email') || msg.includes('idx_hierarchy_users_email')) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
        return res.status(409).json({ success: false, message: "Mobile number or email already exists" });
      }
      return res.status(500).json({ success: false, message: "Error creating Diamond" });
    } finally {
      connection.release();
    }
  });

  /**
   * GET /api/admin/zsm
   * Paginated list of all ZSMs with search and status filter
   */
  app.get('/api/admin/zsm', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const { page, limit, offset } = validatePagination(req.query);
      const { sortBy, sortOrder } = validateSorting(req.query, ['id', 'name', 'status', 'created_at'], 'id', 'DESC');

      let whereClause = "WHERE u.role = 'ZSM'";
      const params: any[] = [];

      // Global Diamond Scope filter
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
        const zsmId = parseInt(String(rawZsm).trim(), 10);
        if (isNaN(zsmId) || zsmId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid Diamond ID specified" });
        }
        const [zsmRows]: any = await pool.query(
          "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
          [zsmId]
        );
        if (zsmRows.length === 0) {
          return res.status(404).json({ success: false, message: "Diamond manager not found" });
        }
        whereClause += " AND u.id = ?";
        params.push(zsmId);
      }

      if (req.query.status && ['Active', 'Inactive', 'Suspended'].includes(req.query.status as string)) {
        whereClause += " AND u.status = ?";
        params.push(req.query.status);
      }

      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClause += " AND (u.name LIKE ? OR u.full_name LIKE ? OR u.phone LIKE ? OR u.email LIKE ?)";
        params.push(term, term, term, term);
      }

      const [countRows]: any = await pool.query(`SELECT COUNT(*) as total FROM hierarchy_users u ${whereClause}`, params);
      const total = Number(countRows[0]?.total || 0);

      const dataParams = [...params, limit, offset];
      const [zsms]: any = await pool.query(
        `SELECT 
           u.id, u.role, u.parent_id, u.name, u.full_name, u.email, u.phone, u.address, u.pin_code, u.status, u.path, u.created_at, u.updated_at,
           COALESCE(zps.status, 'Not Configured') as payment_settings_status,
           COALESCE(zps.payment_mode, 'NONE') as payment_mode,
           COALESCE(zps.manual_payment_enabled, 0) as manual_payment_enabled,
           COALESCE(zps.razorpay_enabled, 0) as razorpay_enabled
         FROM hierarchy_users u
         LEFT JOIN zsm_payment_settings zps ON u.id = zps.zsm_id
         ${whereClause} 
         ORDER BY u.${sortBy} ${sortOrder} 
         LIMIT ? OFFSET ?`,
        dataParams
      );

      return res.json({
        success: true,
        zsms,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      });
    } catch (err: any) {
      console.error("Error fetching ZSMs:", err.message);
      return res.status(500).json({ success: false, message: "Error listing Diamonds" });
    }
  });

  /**
   * GET /api/admin/zsm/:id
   * Get single ZSM details
   */
  app.get('/api/admin/zsm/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const zsmId = parseInt(req.params.id, 10);
      if (isNaN(zsmId) || zsmId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid Diamond ID" });
      }

      // Enforce Diamond scope check if active
      const rawZsm = req.query.zsm_id || req.headers['x-diamond-scope'];
      if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
        const scopedZsmId = parseInt(String(rawZsm).trim(), 10);
        if (!isNaN(scopedZsmId) && scopedZsmId > 0 && scopedZsmId !== zsmId) {
          return res.status(403).json({ success: false, message: "Access denied: Diamond does not match selected scope" });
        }
      }

      const [rows]: any = await pool.query(
        `SELECT 
           u.id, u.role, u.parent_id, u.name, u.full_name, u.email, u.phone, u.address, u.pin_code, u.status, u.path, u.created_at, u.updated_at,
           COALESCE(zps.status, 'Not Configured') as payment_settings_status,
           COALESCE(zps.payment_mode, 'NONE') as payment_mode,
           COALESCE(zps.manual_payment_enabled, 0) as manual_payment_enabled,
           COALESCE(zps.razorpay_enabled, 0) as razorpay_enabled
         FROM hierarchy_users u
         LEFT JOIN zsm_payment_settings zps ON u.id = zps.zsm_id
         WHERE u.id = ? AND u.role = 'ZSM'`,
        [zsmId]
      );

      if (rows.length === 0) {
        return res.status(404).json({ success: false, message: "Diamond not found" });
      }

      const zsmResp: any = rows[0];
      zsmResp.mobile = zsmResp.phone;

      return res.json({ success: true, zsm: zsmResp });
    } catch (err: any) {
      console.error("Error fetching ZSM:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving Diamond" });
    }
  });

  /**
   * PUT /api/admin/zsm/:id
   * Admin updates ZSM profile
   */
  app.put('/api/admin/zsm/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const zsmId = parseInt(req.params.id, 10);
      const [existing]: any = await pool.query("SELECT id, phone, email FROM hierarchy_users WHERE id = ? AND role = 'ZSM'", [zsmId]);
      if (existing.length === 0) {
        return res.status(404).json({ success: false, message: "Diamond not found" });
      }

      const val = validateProfileInput(req.body, false);
      if (!val.valid || !val.data) {
        return res.status(400).json({ success: false, message: val.error });
      }
      const p = val.data;

      if (p.email && p.email !== existing[0].email) {
        const emailTaken = await isEmailRegistered(pool, p.email, zsmId);
        if (emailTaken) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
      }

      // Phone number editing is strictly disabled - phone numbers are permanent login identifiers
      if (p.phone && p.phone !== existing[0].phone) {
        return res.status(403).json({
          success: false,
          code: 'PHONE_UPDATE_FORBIDDEN',
          message: "Phone number editing has been disabled. Phone numbers are permanent login identifiers and cannot be changed."
        });
      }

      const updateFields: string[] = [];
      const updateParams: any[] = [];

      if (p.full_name !== undefined && p.full_name !== null) {
        updateFields.push("full_name = ?");
        updateParams.push(p.full_name);
      }
      if (p.name) {
        updateFields.push("name = ?");
        updateParams.push(p.name);
      }
      if (req.body.email !== undefined) {
        updateFields.push("email = ?");
        updateParams.push(p.email);
      }
      if (req.body.address !== undefined) {
        updateFields.push("address = ?");
        updateParams.push(p.address);
      }
      if (req.body.pin_code !== undefined) {
        updateFields.push("pin_code = ?");
        updateParams.push(p.pin_code);
      }

      if (updateFields.length === 0) {
        return res.status(400).json({ success: false, message: "No valid fields provided for update" });
      }

      updateParams.push(zsmId);
      await pool.query(
        `UPDATE hierarchy_users SET ${updateFields.join(', ')} WHERE id = ?`,
        updateParams
      );

      const [updated]: any = await pool.query(
        "SELECT id, role, parent_id, name, full_name, email, phone, address, pin_code, status, path, created_at, updated_at FROM hierarchy_users WHERE id = ?",
        [zsmId]
      );
      const updatedZsm = updated[0];
      updatedZsm.mobile = updatedZsm.phone;

      return res.json({ success: true, message: "Diamond updated successfully", zsm: updatedZsm });
    } catch (err: any) {
      console.error("Error updating ZSM:", err.message);
      if (err.code === 'ER_DUP_ENTRY') {
        if (err.message && err.message.toLowerCase().includes('email')) {
          return res.status(409).json({ success: false, message: "Email address already registered" });
        }
        if (err.message && (err.message.toLowerCase().includes('phone') || err.message.toLowerCase().includes('unique_phone'))) {
          return res.status(409).json({ success: false, message: "Mobile number already registered" });
        }
        return res.status(409).json({ success: false, message: "Phone number or email already exists" });
      }
      return res.status(500).json({ success: false, message: "Error updating Diamond" });
    }
  });

  /**
   * PUT /api/admin/zsm/:id/status
   * Admin updates ZSM status
   */
  app.put('/api/admin/zsm/:id/status', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const zsmId = parseInt(req.params.id, 10);
      const { status } = req.body;
      if (!status || !['Active', 'Inactive', 'Suspended'].includes(status)) {
        return res.status(400).json({ success: false, message: "Valid status required: Active, Inactive, Suspended" });
      }

      const [resUpdate]: any = await pool.query("UPDATE hierarchy_users SET status = ? WHERE id = ? AND role = 'ZSM'", [status, zsmId]);
      if (resUpdate.affectedRows === 0) {
        return res.status(404).json({ success: false, message: "Diamond not found" });
      }

      return res.json({ success: true, message: `Diamond status updated to ${status}`, id: zsmId, status });
    } catch (err: any) {
      console.error("Error updating ZSM status:", err.message);
      return res.status(500).json({ success: false, message: "Error updating status" });
    }
  });

  /**
   * PUT /api/admin/zsm/:id/pin
   * Admin resets or assigns a 4-digit PIN for a ZSM (e.g. ZSM #179)
   */
  app.put('/api/admin/zsm/:id/pin', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const zsmId = parseInt(req.params.id, 10);
      if (isNaN(zsmId)) {
        return res.status(400).json({ success: false, message: "Invalid Diamond ID" });
      }

      const { pin, confirmPin } = req.body;
      if (!pin || typeof pin !== 'string' || !/^\d{4}$/.test(pin.trim())) {
        return res.status(400).json({ success: false, message: "PIN is required and must be exactly 4 numeric digits" });
      }

      if (confirmPin !== undefined && confirmPin !== null) {
        if (typeof confirmPin !== 'string' || !/^\d{4}$/.test(confirmPin.trim())) {
          return res.status(400).json({ success: false, message: "Confirm PIN must be exactly 4 numeric digits" });
        }
        if (pin.trim() !== confirmPin.trim()) {
          return res.status(400).json({ success: false, message: "PIN and Confirm PIN do not match" });
        }
      }

      const [existing]: any = await pool.query("SELECT id FROM hierarchy_users WHERE id = ? AND role = 'ZSM'", [zsmId]);
      if (existing.length === 0) {
        return res.status(404).json({ success: false, message: "Diamond not found" });
      }

      const password_hash = await hashPassword(pin.trim());
      await pool.query("UPDATE hierarchy_users SET password_hash = ? WHERE id = ? AND role = 'ZSM'", [password_hash, zsmId]);

      return res.json({ success: true, message: "Diamond PIN updated successfully", id: zsmId });
    } catch (err: any) {
      console.error("Error updating ZSM PIN:", err.message);
      return res.status(500).json({ success: false, message: "Error updating Diamond PIN" });
    }
  });

  /**
   * GET /api/admin/hierarchy/tree
   * Complete corporate hierarchy tree across all zones
   */
  app.get('/api/admin/hierarchy/tree', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const [flatUsers]: any = await pool.query(
        `SELECT id, role, parent_id, name, full_name, email, phone, status, path, created_at, updated_at 
         FROM hierarchy_users 
         ORDER BY path ASC`
      );

      const tree = buildHierarchyTree(flatUsers, null);

      // Collect all BSM users in the tree
      const bsmUsers = flatUsers.filter((u: any) => u.role === 'BSM');
      const bsmIds = bsmUsers.map((u: any) => u.id);

      if (bsmIds.length > 0) {
        // Batch query all assigned Retailer/Shop records for these BSMs
        // Strictly filters r.role = 'Retailer' to prevent displaying Reseller records
        const [shops]: any = await pool.query(
          `SELECT r.id, r.shop_name as name, 'SHOP' as role, r.status, r.contact_no as phone,
                  r.bsm_id, r.location_id, loc.location_name, r.created_at
           FROM retailers r
           LEFT JOIN locations loc ON r.location_id = loc.id
           WHERE r.role = 'Retailer'
             AND r.bsm_id IN (?)
           ORDER BY r.shop_name ASC`,
          [bsmIds]
        );

        // Group shops by bsm_id
        const shopsByBsmId = new Map<number, any[]>();
        for (const s of shops) {
          const shopNode = {
            id: s.id,
            role: 'SHOP',
            parent_id: s.bsm_id,
            name: s.name,
            phone: s.phone || null,
            status: s.status || 'Active',
            location_id: s.location_id || null,
            location_name: s.location_name || null,
            created_at: s.created_at ? new Date(s.created_at).toISOString() : new Date().toISOString(),
            children: []
          };
          if (!shopsByBsmId.has(s.bsm_id)) {
            shopsByBsmId.set(s.bsm_id, []);
          }
          shopsByBsmId.get(s.bsm_id)!.push(shopNode);
        }

        // Attach shops to each BSM in the tree
        const attachShopsToBsm = (nodes: any[]) => {
          for (const node of nodes) {
            if (node.role === 'BSM') {
              node.children = shopsByBsmId.get(node.id) || [];
            } else if (node.children && node.children.length > 0) {
              attachShopsToBsm(node.children);
            }
          }
        };

        attachShopsToBsm(tree);
      }

      return res.json({
        success: true,
        tree,
        totalUsers: flatUsers.length
      });
    } catch (err: any) {
      console.error("Error generating admin tree:", err.message);
      return res.status(500).json({ success: false, message: "Error retrieving complete tree" });
    }
  });

  /**
   * GET /api/admin/hierarchy/stats
   * Global hierarchy metrics
   */
  app.get('/api/admin/hierarchy/stats', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const stats = await getScopedHierarchyStats(pool, req.hierarchyUser);
      return res.json({
        success: true,
        stats
      });
    } catch (err: any) {
      console.error("Error fetching admin hierarchy stats:", err.message);
      return res.status(500).json({ success: false, message: "Error calculating global statistics" });
    }
  });

  /**
   * GET /api/admin/hierarchy/users
   * Query all hierarchy users with role, status, search, and pagination
   */
  app.get('/api/admin/hierarchy/users', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      if (req.hierarchyUser?.role !== 'ADMIN') {
        return res.status(403).json({ success: false, message: "Access denied" });
      }

      const { page, limit, offset } = validatePagination(req.query);
      const { sortBy, sortOrder } = validateSorting(req.query, ['name', 'created_at', 'status', 'role', 'phone'], 'id', 'DESC');

      const whereClauses: string[] = [];
      const params: any[] = [];

      // Global Diamond Scope filter
      // Note: If querying for role === 'ZSM' and no explicit zsm_id query param was given,
      // an ambient X-Diamond-Scope session header must not prune other authorized Diamonds from discovery.
      const isZsmDiscovery = req.query.role === 'ZSM' && !req.query.zsm_id;
      const rawZsm = isZsmDiscovery ? null : (req.query.zsm_id || req.headers['x-diamond-scope']);
      if (rawZsm && String(rawZsm).trim().toUpperCase() !== 'ALL') {
        const zsmId = parseInt(String(rawZsm).trim(), 10);
        if (isNaN(zsmId) || zsmId <= 0) {
          return res.status(400).json({ success: false, message: "Invalid Diamond ID specified" });
        }
        const [zsmRows]: any = await pool.query(
          "SELECT id, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
          [zsmId]
        );
        if (zsmRows.length === 0) {
          return res.status(404).json({ success: false, message: "Diamond manager not found" });
        }
        whereClauses.push("path LIKE ?");
        params.push(`/${zsmId}/%`);
      }

      if (req.query.role && ['ZSM', 'RSM', 'ASM', 'BSM'].includes(req.query.role as string)) {
        whereClauses.push("role = ?");
        params.push(req.query.role);
      }

      if (req.query.status && ['Active', 'Inactive', 'Suspended'].includes(req.query.status as string)) {
        whereClauses.push("status = ?");
        params.push(req.query.status);
      }

      if (req.query.search && typeof req.query.search === 'string' && req.query.search.trim() !== '') {
        const term = `%${req.query.search.trim()}%`;
        whereClauses.push("(name LIKE ? OR phone LIKE ? OR email LIKE ?)");
        params.push(term, term, term);
      }

      const whereSQL = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

      const [countRows]: any = await pool.query(`SELECT COUNT(*) as total FROM hierarchy_users ${whereSQL}`, params);
      const total = Number(countRows[0]?.total || 0);

      const dataParams = [...params, limit, offset];
      const [users]: any = await pool.query(
        `SELECT id, role, parent_id, name, full_name, email, phone, address, pin_code, status, path, created_at, updated_at 
         FROM hierarchy_users 
         ${whereSQL} 
         ORDER BY ${sortBy} ${sortOrder} 
         LIMIT ? OFFSET ?`,
        dataParams
      );

      // Batch query bsm_locations JOIN locations for BSM users
      const bsmIds = users.filter((u: any) => u.role === 'BSM').map((u: any) => u.id);
      if (bsmIds.length > 0) {
        const [locRows]: any = await pool.query(
          `SELECT bl.bsm_id, l.id, l.location_name, l.base_name, l.display_order
           FROM locations l
           JOIN bsm_locations bl ON l.id = bl.location_id
           WHERE bl.bsm_id IN (?) AND l.status = 'active'
           ORDER BY l.display_order ASC, l.location_name ASC`,
          [bsmIds]
        );
        const locsByBsm: Record<number, any[]> = {};
        for (const r of locRows) {
          if (!locsByBsm[r.bsm_id]) locsByBsm[r.bsm_id] = [];
          locsByBsm[r.bsm_id].push({
            id: r.id,
            location_name: r.location_name,
            base_name: r.base_name,
            display_order: r.display_order
          });
        }
        for (const u of users) {
          if (u.role === 'BSM') {
            u.locations = locsByBsm[u.id] || [];
          }
        }
      }

      return res.json({
        success: true,
        users,
        pagination: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit)
        }
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy users:", err.message);
      return res.status(500).json({ success: false, message: "Error querying hierarchy users" });
    }
  });

  // ============================================================
  // HIERARCHY REPORTS & ANALYTICS (PHASE H4.3)
  // ============================================================

  /**
   * GET /api/hierarchy/reports/overview
   * Authorized operational territory overview for the authenticated user.
   */
  app.get('/api/hierarchy/reports/overview', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const result = await getHierarchyOverviewReport(pool, req.hierarchyUser!, req.query);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error generating hierarchy overview report:", err.message);
      return res.status(500).json({ success: false, message: "Error generating hierarchy overview report" });
    }
  });

  /**
   * GET /api/hierarchy/reports/performance
   * Aggregated performance by immediate subordinates in operational territory.
   */
  app.get('/api/hierarchy/reports/performance', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const result = await getHierarchyPerformanceReport(pool, req.hierarchyUser!, req.query);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error generating hierarchy performance report:", err.message);
      return res.status(500).json({ success: false, message: "Error generating hierarchy performance report" });
    }
  });

  /**
   * GET /api/hierarchy/reports/performance/export
   * Generates and downloads an Excel file for the requested performance category (RSM, ASM, BSM)
   * scoped strictly to caller's downline and respecting active date, status, and search filters.
   */
  app.get('/api/hierarchy/reports/performance/export', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const result = await getHierarchyPerformanceReport(pool, caller, req.query);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }

      const items: any[] = result.items || [];
      const role = result.groupBy || 'Performance';
      const roleTitle = getPerformanceRoleTitle(role);

      if (items.length === 0) {
        return res.status(404).json({
          success: false,
          message: `No ${roleTitle} performance records found matching the selected filters to export.`
        });
      }

      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'B.J. Dhanlakshmi Mahaevents';
      workbook.lastModifiedBy = caller.name || 'Hierarchy Manager';
      workbook.created = new Date();
      workbook.modified = new Date();

      const worksheet = workbook.addWorksheet(`${roleTitle} Performance`, {
        views: [{ showGridLines: true }]
      });

      // Banner Row
      const isCallerAdmin = caller.role === 'ADMIN';
      const lastCol = isCallerAdmin ? 'L' : 'K';
      worksheet.mergeCells(`A1:${lastCol}1`);
      const titleCell = worksheet.getCell('A1');
      titleCell.value = `B.J. DHANLAKSHMI MAHAEVENTS — ${roleTitle.toUpperCase()} PERFORMANCE REPORT`;
      titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 36;

      // Subtitle / Scope Details Row
      worksheet.mergeCells(`A2:${lastCol}2`);
      const subtitleCell = worksheet.getCell('A2');
      const generatedAt = formatISTDateTime(new Date());
      const dateFilter = parseZsmAssignedCouponsDateFilter(req.query);
      const scopeDetails = [
        `Generated: ${generatedAt}`,
        `Manager: ${caller.name || 'Manager'} (${caller.role})`,
        `Role Category: ${roleTitle} (${role})`,
        dateFilter.hasFilter ? `Date Range: ${dateFilter.label}` : '',
        req.query.status ? `Status: ${req.query.status}` : '',
        req.query.search ? `Search: "${req.query.search}"` : ''
      ].filter(Boolean).join('  |  ');
      subtitleCell.value = scopeDetails;
      subtitleCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
      subtitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      subtitleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(2).height = 20;

      // Headers Row 4
      const headers = [
        '#',
        'Officer Name',
        'Role',
        'Mobile Number',
        'Email',
        'Status',
        'Shops Assigned',
        'Active Shops',
        'Customers',
        'Total Coupons',
        'Invoices'
      ];
      if (isCallerAdmin) {
        headers.push('Total Revenue (₹)');
      }

      const headerRow = worksheet.getRow(4);
      headerRow.values = headers;
      headerRow.height = 26;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });

      let currentRowIdx = 5;
      let sumShops = 0;
      let sumActiveShops = 0;
      let sumCustomers = 0;
      let sumCoupons = 0;
      let sumInvoices = 0;
      let sumRevenue = 0;

      items.forEach((p: any, idx: number) => {
        const row = worksheet.getRow(currentRowIdx);
        sumShops += Number(p.shops_count || 0);
        sumActiveShops += Number(p.active_shops_count || 0);
        sumCustomers += Number(p.customers_count || 0);
        sumCoupons += Number(p.coupons_count || 0);
        sumInvoices += Number(p.invoices_count || 0);
        if (isCallerAdmin) sumRevenue += Number(p.revenue || 0);

        const rowValues: any[] = [
          idx + 1,
          p.name || '—',
          getPerformanceRoleTitle(p.role || role),
          p.phone || '—',
          p.email || '—',
          p.status || 'Active',
          p.shops_count || 0,
          p.active_shops_count || 0,
          p.customers_count || 0,
          p.coupons_count || 0,
          p.invoices_count || 0
        ];
        if (isCallerAdmin) {
          rowValues.push(Number(p.revenue || 0).toFixed(2));
        }

        row.values = rowValues;
        row.height = 20;

        const isAlt = idx % 2 === 1;
        row.eachCell((cell, colNum) => {
          cell.font = { name: 'Calibri', size: 10 };
          if (isAlt) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFF1F5F9' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFF1F5F9' } },
            right: { style: 'thin', color: { argb: 'FFF1F5F9' } }
          };
          if (colNum >= 7) {
            cell.alignment = { horizontal: 'right', vertical: 'middle' };
          } else if (colNum === 1 || colNum === 3 || colNum === 6) {
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: 'left', vertical: 'middle' };
          }
        });

        currentRowIdx++;
      });

      // Total Row
      const totalRow = worksheet.getRow(currentRowIdx);
      const totalValues: any[] = [
        '',
        `TOTAL (${items.length} OFFICERS)`,
        '',
        '',
        '',
        '',
        sumShops,
        sumActiveShops,
        sumCustomers,
        sumCoupons,
        sumInvoices
      ];
      if (isCallerAdmin) {
        totalValues.push(sumRevenue.toFixed(2));
      }
      totalRow.values = totalValues;
      totalRow.height = 24;
      totalRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0B1F3A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
        if (colNum >= 7) {
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        }
      });

      worksheet.columns = [
        { width: 6 },
        { width: 26 },
        { width: 14 },
        { width: 16 },
        { width: 24 },
        { width: 12 },
        { width: 16 },
        { width: 15 },
        { width: 14 },
        { width: 14 },
        { width: 14 },
        ...(isCallerAdmin ? [{ width: 18 }] : [])
      ];

      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const filename = `${roleTitle}_Performance_Report_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', buffer.byteLength);

      return res.send(Buffer.from(buffer));
    } catch (err: any) {
      console.error('Error exporting performance report to Excel:', err.message);
      return res.status(500).json({
        success: false,
        message: err.message ? `Failed to export performance report: ${err.message}` : 'Failed to export performance report to Excel'
      });
    }
  });

  /**
   * GET /api/hierarchy/reports/shops
   * Scoped shop report with search, status, date filtering, and territory-bounded BSM filtering.
   */
  app.get('/api/hierarchy/reports/shops', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'shop_name', 'owner_name', 'created_at', 'status', 'city'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const dateRange = parseDateRangeFilter(validation.options, 'r.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }

      const result = await getScopedShopReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });

      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error querying scoped shops report:", err.message);
      return res.status(500).json({ success: false, message: "Error querying shop report" });
    }
  });

  /**
   * GET /api/hierarchy/reports/shops/:id
   * Scoped shop detail with associated coupons, customers, and invoices.
   */
  app.get('/api/hierarchy/reports/shops/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const shopId = parseInt(req.params.id, 10);
      if (isNaN(shopId) || shopId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid shop id" });
      }

      const result = await getScopedShopDetail(pool, req.hierarchyUser!, shopId);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error fetching shop report detail:", err.message);
      return res.status(500).json({ success: false, message: "Error fetching shop detail" });
    }
  });

  /**
   * GET /api/hierarchy/reports/customers
   * Scoped customer report derived via coupons and shop assignment.
   */
  app.get('/api/hierarchy/reports/customers', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'name', 'mobile', 'created_at'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const dateRange = parseDateRangeFilter(validation.options, 'cust.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }

      const result = await getScopedCustomerReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });

      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error querying scoped customers report:", err.message);
      return res.status(500).json({ success: false, message: "Error querying customer report" });
    }
  });

  /**
   * GET /api/hierarchy/reports/customers/:id
   * Scoped customer detail with coupons and shops inside caller's territory.
   */
  app.get('/api/hierarchy/reports/customers/:id', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const customerId = parseInt(req.params.id, 10);
      if (isNaN(customerId) || customerId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid customer id" });
      }

      const result = await getScopedCustomerDetail(pool, req.hierarchyUser!, customerId);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error fetching customer detail report:", err.message);
      return res.status(500).json({ success: false, message: "Error fetching customer detail" });
    }
  });

  /**
   * GET /api/hierarchy/reports/coupons
   * Scoped coupon metrics and paginated coupon list.
   */
  app.get('/api/hierarchy/reports/coupons', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'created_at', 'assigned_at', 'status', 'shop_name'],
        'created_at',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const result = await getScopedCouponReports(pool, req.hierarchyUser!, {
        ...validation.options,
        location_id: req.query.location_id !== undefined ? req.query.location_id : validation.options?.location_id,
        date_filter: req.query.date_filter || validation.options?.date_filter,
        date: req.query.date || validation.options?.date,
        start_date: req.query.start_date || validation.options?.start_date,
        end_date: req.query.end_date || validation.options?.end_date,
        range: req.query.range || validation.options?.range,
        skip_summary: req.query.skip_summary === 'true' || req.query.skipSummary === 'true' || validation.options?.skip_summary
      });

      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error querying scoped coupons report:", err.message);
      return res.status(500).json({ success: false, message: "Error querying coupon report" });
    }
  });

  /**
   * GET /api/hierarchy/coupons/export
   * Exports all scoped territory coupons matching filters to an Excel spreadsheet.
   */
  app.get('/api/hierarchy/coupons/export', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      const validation = validateReportQuery(
        req.query,
        ['id', 'created_at', 'assigned_at', 'status', 'shop_name'],
        'created_at',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const result = await getScopedCouponReports(pool, caller, {
        ...validation.options,
        page: 1,
        limit: 50000,
        offset: 0,
        location_id: req.query.location_id !== undefined ? req.query.location_id : validation.options?.location_id,
        date_filter: req.query.date_filter || validation.options?.date_filter,
        date: req.query.date || validation.options?.date,
        start_date: req.query.start_date || validation.options?.start_date,
        end_date: req.query.end_date || validation.options?.end_date,
        range: req.query.range || validation.options?.range
      });

      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }

      const coupons: any[] = (result as any).coupons || [];

      if (coupons.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No coupons found matching the selected filters to export.'
        });
      }

      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'B.J. Dhanlakshmi Mahaevents';
      workbook.lastModifiedBy = caller.name || 'Hierarchy Manager';
      workbook.created = new Date();
      workbook.modified = new Date();

      const worksheet = workbook.addWorksheet('Coupons Report', {
        views: [{ showGridLines: true }]
      });

      // Banner Row
      worksheet.mergeCells('A1:J1');
      const titleCell = worksheet.getCell('A1');
      titleCell.value = 'B.J. DHANLAKSHMI MAHAEVENTS — TERRITORY COUPONS REPORT';
      titleCell.font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FFFFFFFF' } };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 36;

      // Subtitle
      worksheet.mergeCells('A2:J2');
      const subtitleCell = worksheet.getCell('A2');
      const generatedAt = formatISTDateTime(new Date());
      const scopeDetails = [
        `Generated: ${generatedAt}`,
        `Manager: ${caller.name || 'Manager'} (${caller.role})`,
        req.query.status ? `Status: ${req.query.status}` : '',
        req.query.location_id && req.query.location_id !== 'all' ? `Territory ID: ${req.query.location_id}` : '',
        req.query.date_filter ? `Date Filter: ${req.query.date_filter}` : '',
        req.query.search ? `Search: "${req.query.search}"` : ''
      ].filter(Boolean).join('  |  ');
      subtitleCell.value = scopeDetails;
      subtitleCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
      subtitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      subtitleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(2).height = 20;

      // Headers Row 4
      const headers = [
        '#',
        'Coupon Code',
        'Retailer / Shop Name',
        'Territory / Location',
        'Assigned Customer Name',
        'Customer Mobile Number',
        'Coupon Status',
        'Generated Date',
        'Assigned to Customer Date',
        'Winner Status'
      ];

      const headerRow = worksheet.getRow(4);
      headerRow.values = headers;
      headerRow.height = 26;
      headerRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });

      let currentRowIdx = 5;
      coupons.forEach((coupon: any, idx: number) => {
        const row = worksheet.getRow(currentRowIdx);
        const isAssigned = Boolean(coupon.customer?.id || coupon.customer_id || coupon.loan_number || String(coupon.status).toUpperCase() === 'ASSIGNED');
        const displayStatus = isAssigned ? 'ASSIGNED' : 'GENERATED';
        row.values = [
          idx + 1,
          coupon.serial_no || coupon.id,
          coupon.shop?.name || coupon.shop_name || '—',
          coupon.location_name || '—',
          coupon.customer?.name || coupon.customer_name || '—',
          coupon.customer?.mobile || coupon.customer_mobile || '—',
          displayStatus,
          coupon.created_at ? formatISTDate(coupon.created_at) : '—',
          (isAssigned && coupon.assigned_at) ? formatISTDate(coupon.assigned_at) : '—',
          coupon.is_winner ? 'WINNER' : '—'
        ];
        row.height = 20;

        const isAlt = idx % 2 === 1;
        row.eachCell((cell, colNum) => {
          cell.font = { name: 'Calibri', size: 10 };
          if (isAlt) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
          }
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFF1F5F9' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFF1F5F9' } },
            right: { style: 'thin', color: { argb: 'FFF1F5F9' } }
          };
          if (colNum === 1 || colNum === 2 || colNum === 7 || colNum === 8 || colNum === 9 || colNum === 10) {
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
          } else {
            cell.alignment = { horizontal: 'left', vertical: 'middle' };
          }
        });

        currentRowIdx++;
      });

      // Total Row
      const totalRow = worksheet.getRow(currentRowIdx);
      totalRow.values = [
        '',
        `TOTAL (${coupons.length} COUPONS)`,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        ''
      ];
      totalRow.height = 24;
      totalRow.eachCell((cell) => {
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0B1F3A' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
        cell.border = {
          top: { style: 'medium', color: { argb: 'FF0B1F3A' } },
          bottom: { style: 'medium', color: { argb: 'FF0B1F3A' } }
        };
      });

      worksheet.columns = [
        { width: 6 },
        { width: 22 },
        { width: 28 },
        { width: 22 },
        { width: 24 },
        { width: 20 },
        { width: 16 },
        { width: 18 },
        { width: 24 },
        { width: 16 }
      ];

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      const filename = `Territory_Coupons_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

      await workbook.xlsx.write(res);
      res.end();
    } catch (err: any) {
      console.error('Error exporting coupons inventory to Excel:', err.message);
      return res.status(500).json({ success: false, message: 'Failed to export coupons inventory to Excel' });
    }
  });

  /**
   * GET /api/hierarchy/reports/invoices
   * Scoped invoice and sales financial metrics.
   */
  app.get('/api/hierarchy/reports/invoices', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'date', 'created_at', 'grand_total', 'shop_name'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const dateRange = parseDateRangeFilter(validation.options, 'i.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }

      const result = await getScopedInvoiceReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });

      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error querying scoped invoices report:", err.message);
      return res.status(500).json({ success: false, message: "Error querying invoice report" });
    }
  });

  /**
   * GET /api/hierarchy/reports/bsms
   * Scoped BSM performance report.
   */
  app.get('/api/hierarchy/reports/bsms', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'name', 'phone', 'status', 'created_at'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const result = await getScopedBsmPerformanceReports(pool, req.hierarchyUser!, validation.options);

      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Error querying scoped BSMs report:", err.message);
      return res.status(500).json({ success: false, message: "Error querying Silver report" });
    }
  });

  // ============================================================
  // ADMIN GLOBAL REPORTING ENDPOINTS
  // ============================================================

  /**
   * Middleware to ensure caller is Super Admin
   */
  const requireAdminOnly = (req: Request, res: Response, next: any) => {
    if (req.hierarchyUser?.role !== 'ADMIN') {
      return res.status(403).json({ success: false, message: "Access denied: Admin privileges required" });
    }
    next();
  };

  /**
   * GET /api/admin/reports/overview
   */
  app.get('/api/admin/reports/overview', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const headerScope = req.headers['x-diamond-scope'];
      const queryToPass = { ...req.query };
      // The Diamond selector header never overrides an explicit member (user_id) or Diamond (zsm_id).
      if (headerScope && !queryToPass.zsm_id && !queryToPass.user_id) {
        queryToPass.zsm_id = String(headerScope);
      }
      const result = await getHierarchyOverviewReport(pool, req.hierarchyUser!, queryToPass);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Admin overview report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin overview report" });
    }
  });

  /**
   * GET /api/admin/reports/hierarchy-performance
   */
  app.get('/api/admin/reports/hierarchy-performance', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const result = await getHierarchyPerformanceReport(pool, req.hierarchyUser!, req.query);
      if ((result as any).error) {
        return res.status((result as any).statusCode || 400).json({ success: false, message: (result as any).error });
      }
      return res.json(result);
    } catch (err: any) {
      console.error("Admin performance report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin performance report" });
    }
  });

  /**
   * GET /api/admin/reports/shops
   */
  app.get('/api/admin/reports/shops', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'shop_name', 'owner_name', 'created_at', 'status', 'city'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }
      const dateRange = parseDateRangeFilter(validation.options, 'r.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }
      const result = await getScopedShopReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Admin shop report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin shop report" });
    }
  });

  /**
   * GET /api/admin/reports/customers
   */
  app.get('/api/admin/reports/customers', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'name', 'mobile', 'created_at'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }
      const dateRange = parseDateRangeFilter(validation.options, 'cust.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }
      const result = await getScopedCustomerReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Admin customer report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin customer report" });
    }
  });

  /**
   * GET /api/admin/reports/coupons
   */
  app.get('/api/admin/reports/coupons', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'created_at', 'status', 'shop_name'],
        'created_at',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }
      const dateRange = parseDateRangeFilter(validation.options, 'c.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }
      const result = await getScopedCouponReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Admin coupon report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin coupon report" });
    }
  });

  /**
   * GET /api/admin/reports/invoices
   */
  app.get('/api/admin/reports/invoices', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'date', 'created_at', 'grand_total', 'shop_name'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }
      const dateRange = parseDateRangeFilter(validation.options, 'i.created_at');
      if (dateRange.error) {
        return res.status(400).json({ success: false, message: dateRange.error });
      }
      const result = await getScopedInvoiceReports(pool, req.hierarchyUser!, {
        ...validation.options,
        dateRange
      });
      return res.json(result);
    } catch (err: any) {
      console.error("Admin invoice report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin invoice report" });
    }
  });

  /**
   * GET /api/admin/reports/bsms
   */
  app.get('/api/admin/reports/bsms', authenticateHierarchyOrAdmin(pool), requireAdminOnly, async (req: Request, res: Response) => {
    try {
      const validation = validateReportQuery(
        req.query,
        ['id', 'name', 'phone', 'status', 'created_at'],
        'id',
        'DESC'
      );
      if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.error });
      }
      const result = await getScopedBsmPerformanceReports(pool, req.hierarchyUser!, validation.options);
      return res.json(result);
    } catch (err: any) {
      console.error("Admin BSM report error:", err.message);
      return res.status(500).json({ success: false, message: "Error generating admin Silver report" });
    }
  });

  // =========================================================================
  // HIERARCHY COUPON DISTRIBUTION DRILL-DOWN APIS (SCOPED FOR DIAMOND/ZSM)
  // =========================================================================

  /**
   * GET /api/hierarchy/coupons/distribution/locations  /**
   * Level 1: Territory / Location Summary for authenticated Hierarchy User
   */
  app.get('/api/hierarchy/coupons/distribution/locations', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      if (!caller || !caller.path) {
        return res.status(401).json({ success: false, error: "Unauthorized: Invalid hierarchy session" });
      }

      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const dateFilter = parseZsmAssignedCouponsDateFilter(req.query);
      if (dateFilter.error) {
        return res.status(400).json({ success: false, message: dateFilter.error });
      }

      // Determine caller's root ZSM ID
      let callerZsmId: number | null = null;
      if (caller.role === 'ZSM') {
        callerZsmId = Number(caller.id);
      } else if (caller.role !== 'ADMIN' && caller.path) {
        const parts = caller.path.split('/').filter(Boolean);
        if (parts.length > 0) {
          callerZsmId = Number(parts[0]);
        }
      }

      let locRows: any[] = [];
      if (callerZsmId !== null) {
        // Scoped hierarchy view (ZSM / RSM / ASM / BSM): Strictly authoritative locations where locations.zsm_id = callerZsmId
        const [rows]: any = await pool.query(`
          SELECT 
            l.id AS location_id,
            l.location_name,
            l.display_order,
            l.zsm_id,
            z.name AS zsm_name
          FROM locations l
          LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
          WHERE l.zsm_id = ?
          ORDER BY l.display_order ASC, l.location_name ASC
        `, [callerZsmId]);
        locRows = rows || [];
      } else {
        // Admin view: fetch all locations with ZSM mapping
        const [rows]: any = await pool.query(`
          SELECT 
            l.id AS location_id,
            l.location_name,
            l.display_order,
            l.zsm_id,
            z.name AS zsm_name
          FROM locations l
          LEFT JOIN hierarchy_users z ON l.zsm_id = z.id
          ORDER BY l.display_order ASC, l.location_name ASC
        `);
        locRows = rows || [];
      }

      const locIds = locRows.map((l: any) => l.location_id).filter((id: any) => id !== null && id !== undefined);

      // 1. All-time inventory aggregation (total coupons & current unassigned stock)
      const invMap = new Map<number, { total: number; unassigned: number; allTimeAssigned: number }>();
      if (locIds.length > 0) {
        const [invRows]: any = await pool.query(`
          SELECT 
            location_id,
            COUNT(*) as total_coupons,
            SUM(CASE WHEN status = 'Generated' THEN 1 ELSE 0 END) as unassigned_coupons,
            SUM(CASE WHEN status = 'Assigned' OR status = 'Active' THEN 1 ELSE 0 END) as all_time_assigned_coupons
          FROM coupons
          WHERE location_id IN (?)
          GROUP BY location_id
        `, [locIds]);

        for (const row of invRows) {
          invMap.set(Number(row.location_id), {
            total: Number(row.total_coupons || 0),
            unassigned: Number(row.unassigned_coupons || 0),
            allTimeAssigned: Number(row.all_time_assigned_coupons || 0)
          });
        }
      }

      // 2. Date-filtered customer coupon assignments (or all-time)
      const dateAssignedMap = new Map<number, number>();
      if (dateFilter.hasFilter && locIds.length > 0) {
        const [dateRows]: any = await pool.query(`
          SELECT 
            location_id,
            COUNT(DISTINCT coupon_id) as assigned_coupons
          FROM customer_coupons
          WHERE location_id IN (?)
            AND assigned_at >= ? AND assigned_at < ?
          GROUP BY location_id
        `, [locIds, dateFilter.startStr, dateFilter.nextStr]);

        for (const row of dateRows) {
          dateAssignedMap.set(Number(row.location_id), Number(row.assigned_coupons || 0));
        }
      }

      // 3. Format location entries
      let totalCoupons = 0;
      let assignedCoupons = 0;
      let unassignedCoupons = 0;

      const formattedLocations: any[] = locRows.map((row: any) => {
        const locId = Number(row.location_id);
        const inv = invMap.get(locId) || { total: 0, unassigned: 0, allTimeAssigned: 0 };
        const asg = dateFilter.hasFilter
          ? (dateAssignedMap.get(locId) || 0)
          : inv.allTimeAssigned;

        totalCoupons += inv.total;
        assignedCoupons += asg;
        unassignedCoupons += inv.unassigned;

        const rate = inv.total > 0 ? Number(((asg / inv.total) * 100).toFixed(2)) : 0;

        return {
          location_id: locId,
          location_name: String(row.location_name || 'Unknown Territory'),
          display_order: Number(row.display_order || 999999),
          total_coupons: inv.total,
          assigned_coupons: asg,
          unassigned_coupons: inv.unassigned,
          assignment_rate: rate,
          zsm_id: row.zsm_id ? Number(row.zsm_id) : null,
          zsm_name: row.zsm_name ? String(row.zsm_name) : null
        };
      });

      // 4. Admin Unassigned Territory handling
      if (callerZsmId === null) {
        const [[unassignedInv]]: any = await pool.query(`
          SELECT 
            COUNT(*) AS total_coupons,
            SUM(CASE WHEN status = 'Generated' THEN 1 ELSE 0 END) AS unassigned_coupons,
            SUM(CASE WHEN status = 'Assigned' OR status = 'Active' THEN 1 ELSE 0 END) AS all_time_assigned_coupons
          FROM coupons
          WHERE location_id IS NULL
        `);

        if (unassignedInv && Number(unassignedInv.total_coupons || 0) > 0) {
          let unasgAssigned = Number(unassignedInv.all_time_assigned_coupons || 0);
          if (dateFilter.hasFilter) {
            const [[unassignedDate]]: any = await pool.query(`
              SELECT COUNT(DISTINCT coupon_id) AS assigned_coupons
              FROM customer_coupons
              WHERE location_id IS NULL
                AND assigned_at >= ? AND assigned_at < ?
            `, [dateFilter.startStr, dateFilter.nextStr]);
            unasgAssigned = Number(unassignedDate?.assigned_coupons || 0);
          }

          const tot = Number(unassignedInv.total_coupons || 0);
          const unasg = Number(unassignedInv.unassigned_coupons || 0);
          totalCoupons += tot;
          assignedCoupons += unasgAssigned;
          unassignedCoupons += unasg;
          const rate = tot > 0 ? Number(((unasgAssigned / tot) * 100).toFixed(2)) : 0;

          formattedLocations.push({
            location_id: null,
            location_name: 'Unassigned Territory',
            display_order: 999999,
            total_coupons: tot,
            assigned_coupons: unasgAssigned,
            unassigned_coupons: unasg,
            assignment_rate: rate,
            zsm_id: null,
            zsm_name: null
          });
        }
      }

      const filteredLocations = search
        ? formattedLocations.filter((loc: any) => loc.location_name.toLowerCase().includes(search.toLowerCase()))
        : formattedLocations;

      return res.json({
        success: true,
        summary: {
          total_coupons: totalCoupons,
          assigned_coupons: assignedCoupons,
          unassigned_coupons: unassignedCoupons
        },
        date_filter: {
          has_filter: dateFilter.hasFilter,
          label: dateFilter.label,
          start: dateFilter.startStr,
          next: dateFilter.nextStr
        },
        locations: filteredLocations
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy coupon distribution locations:", err);
      return res.status(500).json({ success: false, error: "Failed to fetch territory coupon distribution" });
    }
  });

  /**
   * GET /api/hierarchy/coupons/distribution/retailers
   * Level 2: Retailer Distribution for selected location, scoped strictly to caller's hierarchy subtree
   */
  app.get('/api/hierarchy/coupons/distribution/retailers', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      if (!caller || !caller.path) {
        return res.status(401).json({ success: false, error: "Unauthorized: Invalid hierarchy session" });
      }

      // Determine caller's root ZSM ID
      let callerZsmId: number | null = null;
      if (caller.role === 'ZSM') {
        callerZsmId = Number(caller.id);
      } else if (caller.role !== 'ADMIN' && caller.path) {
        const parts = caller.path.split('/').filter(Boolean);
        if (parts.length > 0) {
          callerZsmId = Number(parts[0]);
        }
      }

      const locationIdParam = req.query.location_id;
      const isUnassigned = !locationIdParam || locationIdParam === 'unassigned' || locationIdParam === 'null' || locationIdParam === '0';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const dateFilter = parseZsmAssignedCouponsDateFilter(req.query);
      if (dateFilter.error) {
        return res.status(400).json({ success: false, message: dateFilter.error });
      }

      // Enforce territory boundary: non-admins cannot access unassigned territory
      if (callerZsmId !== null && isUnassigned) {
        return res.status(403).json({ success: false, error: "Access denied: Unassigned territory is outside your assigned Diamond zone" });
      }

      let locationId: number | null = null;
      let locationName = 'Unassigned Territory';

      if (!isUnassigned) {
        locationId = Number(locationIdParam);
        if (isNaN(locationId)) {
          return res.status(400).json({ success: false, error: "Valid location_id is required" });
        }
        const [locRows]: any = await pool.query('SELECT id, location_name, zsm_id FROM locations WHERE id = ?', [locationId]);
        if (!locRows || locRows.length === 0) {
          return res.status(404).json({ success: false, error: "Territory location not found" });
        }
        if (callerZsmId !== null && Number(locRows[0].zsm_id) !== callerZsmId) {
          return res.status(403).json({ success: false, error: "Access denied: Territory location is outside your assigned Diamond zone" });
        }
        locationName = locRows[0].location_name;
      }

      // Retailers query scoped strictly to caller's hierarchy subtree
      const queryParams: any[] = [];
      const whereClauses: string[] = ["r.role = 'Retailer'"];

      let bsmJoin = '';
      if (caller.role !== 'ADMIN') {
        bsmJoin = 'JOIN hierarchy_users bsm ON r.bsm_id = bsm.id';
        whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
        queryParams.push(caller.path);
      }

      if (isUnassigned) {
        whereClauses.push("r.location_id IS NULL");
      } else {
        whereClauses.push("r.location_id = ?");
        queryParams.push(locationId);
      }

      if (search) {
        whereClauses.push("(r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ?)");
        const s = `%${search}%`;
        queryParams.push(s, s, s);
      }

      const [retailerRows]: any = await pool.query(`
        SELECT 
          r.id AS retailer_id,
          r.shop_name,
          r.owner_name,
          r.contact_no
        FROM retailers r
        ${bsmJoin}
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY r.shop_name ASC
      `, queryParams);

      const retIds = (retailerRows || []).map((r: any) => Number(r.retailer_id));

      // 1. All-time inventory per retailer using idx_coupons_ret_status
      const retInvMap = new Map<number, { total: number; unassigned: number; allTimeAssigned: number }>();
      if (retIds.length > 0) {
        const [invRows]: any = await pool.query(`
          SELECT 
            retailer_id,
            COUNT(*) as total_coupons,
            SUM(CASE WHEN status = 'Generated' THEN 1 ELSE 0 END) as unassigned_coupons,
            SUM(CASE WHEN status = 'Assigned' OR status = 'Active' THEN 1 ELSE 0 END) as all_time_assigned_coupons
          FROM coupons
          WHERE retailer_id IN (?)
          GROUP BY retailer_id
        `, [retIds]);

        for (const row of invRows) {
          retInvMap.set(Number(row.retailer_id), {
            total: Number(row.total_coupons || 0),
            unassigned: Number(row.unassigned_coupons || 0),
            allTimeAssigned: Number(row.all_time_assigned_coupons || 0)
          });
        }
      }

      // 2. Date-filtered customer coupons per retailer using idx_cc_ret_assigned
      const retDateMap = new Map<number, number>();
      if (dateFilter.hasFilter && retIds.length > 0) {
        const [dateRows]: any = await pool.query(`
          SELECT 
            retailer_id,
            COUNT(DISTINCT coupon_id) as assigned_coupons
          FROM customer_coupons
          WHERE retailer_id IN (?)
            AND assigned_at >= ? AND assigned_at < ?
          GROUP BY retailer_id
        `, [retIds, dateFilter.startStr, dateFilter.nextStr]);

        for (const row of dateRows) {
          retDateMap.set(Number(row.retailer_id), Number(row.assigned_coupons || 0));
        }
      }

      let summaryTotal = 0;
      let summaryAssigned = 0;
      let summaryUnassigned = 0;

      const retailers = (retailerRows || []).map((row: any) => {
        const retId = Number(row.retailer_id);
        const inv = retInvMap.get(retId) || { total: 0, unassigned: 0, allTimeAssigned: 0 };
        const asg = dateFilter.hasFilter
          ? (retDateMap.get(retId) || 0)
          : inv.allTimeAssigned;

        summaryTotal += inv.total;
        summaryAssigned += asg;
        summaryUnassigned += inv.unassigned;

        const rate = inv.total > 0 ? Number(((asg / inv.total) * 100).toFixed(2)) : 0;
        return {
          retailer_id: retId,
          shop_name: String(row.shop_name || 'Unnamed Shop'),
          owner_name: String(row.owner_name || '—'),
          contact_no: String(row.contact_no || '—'),
          total_coupons: inv.total,
          assigned_coupons: asg,
          unassigned_coupons: inv.unassigned,
          assignment_rate: rate
        };
      });

      // Sort by total_coupons DESC, shop_name ASC
      retailers.sort((a: any, b: any) => b.total_coupons - a.total_coupons || a.shop_name.localeCompare(b.shop_name));

      return res.json({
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
        date_filter: {
          has_filter: dateFilter.hasFilter,
          label: dateFilter.label,
          start: dateFilter.startStr,
          next: dateFilter.nextStr
        },
        retailers
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy coupon distribution retailers:", err);
      return res.status(500).json({ success: false, error: "Failed to fetch retailer coupon distribution" });
    }
  });

  /**
   * GET /api/hierarchy/coupons/distribution/customers
   * Level 3: Customer Coupon List for selected retailer, verifying ownership server-side
   */
  app.get('/api/hierarchy/coupons/distribution/customers', authenticateHierarchyOrAdmin(pool), async (req: Request, res: Response) => {
    try {
      const caller = req.hierarchyUser!;
      if (!caller || !caller.path) {
        return res.status(401).json({ success: false, error: "Unauthorized: Invalid hierarchy session" });
      }

      // Determine caller's root ZSM ID
      let callerZsmId: number | null = null;
      if (caller.role === 'ZSM') {
        callerZsmId = Number(caller.id);
      } else if (caller.role !== 'ADMIN' && caller.path) {
        const parts = caller.path.split('/').filter(Boolean);
        if (parts.length > 0) {
          callerZsmId = Number(parts[0]);
        }
      }

      const retailerId = Number(req.query.retailer_id);
      if (!retailerId || isNaN(retailerId)) {
        return res.status(400).json({ success: false, error: "Valid retailer_id is required" });
      }
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const dateFilter = parseZsmAssignedCouponsDateFilter(req.query);
      if (dateFilter.error) {
        return res.status(400).json({ success: false, message: dateFilter.error });
      }

      // 1. Verify retailer ownership in caller's operational territory
      const check = await verifyShopTerritoryOwnership(pool, retailerId, caller);
      if (!check.allowed) {
        return res.status(check.status).json({ success: false, error: check.message });
      }

      // 2. Verify account role is strictly Retailer (no Resellers)
      if (check.shop.role !== 'Retailer') {
        return res.status(400).json({ success: false, error: "Selected account is not a Retailer" });
      }

      // 2.5 Verify retailer location belongs to caller's ZSM
      if (callerZsmId !== null) {
        const [retLocRows]: any = await pool.query(`
          SELECT r.id, r.location_id, l.zsm_id 
          FROM retailers r
          LEFT JOIN locations l ON r.location_id = l.id
          WHERE r.id = ?
        `, [retailerId]);
        if (retLocRows.length > 0 && retLocRows[0].zsm_id !== null && Number(retLocRows[0].zsm_id) !== callerZsmId) {
          return res.status(403).json({ success: false, error: "Access denied: Retailer territory does not belong to your Diamond zone" });
        }
      }

      // 3. Retrieve retailer location name
      const [retLocRows]: any = await pool.query(`
        SELECT r.id, r.shop_name, r.owner_name, r.contact_no, l.location_name
        FROM retailers r
        LEFT JOIN locations l ON r.location_id = l.id
        WHERE r.id = ?
      `, [retailerId]);
      const retailer = retLocRows[0] || check.shop;

      // 4. Date filter SQL
      let dateSql = '';
      const dateParams: any[] = [];
      if (dateFilter.hasFilter) {
        dateSql = ' AND cc.assigned_at >= ? AND cc.assigned_at < ?';
        dateParams.push(dateFilter.startStr, dateFilter.nextStr);
      }

      // 5. Summary cards (filtered by date if active)
      const [[summary]]: any = await pool.query(`
        SELECT 
          COUNT(DISTINCT cc.coupon_id) AS total_customer_coupons,
          COUNT(DISTINCT cust.id) AS total_customers,
          COALESCE(SUM(cc.amount), 0) AS total_coupon_value
        FROM customer_coupons cc
        JOIN customers cust ON cc.customer_id = cust.id
        WHERE cc.retailer_id = ? ${dateSql}
      `, [retailerId, ...dateParams]);

      // 6. Customer list query
      const queryParams: any[] = [retailerId, ...dateParams];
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
        JOIN retailers r ON cc.retailer_id = r.id
        LEFT JOIN locations l ON cc.location_id = l.id
        WHERE cc.retailer_id = ? ${dateSql} ${searchSql}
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

      return res.json({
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
        date_filter: {
          has_filter: dateFilter.hasFilter,
          label: dateFilter.label,
          start: dateFilter.startStr,
          next: dateFilter.nextStr
        },
        customers
      });
    } catch (err: any) {
      console.error("Error fetching hierarchy coupon distribution customers:", err);
      return res.status(500).json({ success: false, error: "Failed to fetch customer coupon assignments" });
    }
  });
}

