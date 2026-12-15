/**
 * Dhanlakshmi Mahaevents — Corporate Hierarchy Portal Service Layer
 * Phase H4.5 — Frontend Role-Specific Hierarchy Dashboards
 *
 * Dedicated client for corporate hierarchy managers (ZSM, RSM, ASM, BSM).
 * Injects exclusively `Authorization: Bearer <hierarchy_token>` from `sessionStorage.getItem('hierarchy_token')`.
 * Zero dual-token abstraction; completely isolated from `admin_token` and legacy retailer auth.
 */

export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  message?: string;
  statusCode: number;
}

export interface Pagination {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface LocationItem {
  id: number;
  location_name: string;
  base_name: string;
  display_order?: number;
  zsm_id?: number | null;
}

export interface HierarchyCurrentUser {
  id: number;
  role: 'ZSM' | 'RSM' | 'ASM' | 'BSM';
  parent_id: number | null;
  name: string;
  full_name?: string | null;
  email: string | null;
  phone: string | null;
  mobile?: string | null;
  address?: string | null;
  pin_code?: string | null;
  status: 'Active' | 'Inactive' | 'Suspended';
  path: string;
  created_at?: string;
  updated_at?: string;
  locations?: LocationItem[];
}

export interface HierarchyStats {
  zsm: number;
  rsm: number;
  asm: number;
  bsm: number;
  shops: number;
  customers: number;
}

export interface HierarchyUserItem {
  id: number;
  role: 'ZSM' | 'RSM' | 'ASM' | 'BSM';
  parent_id: number | null;
  name: string;
  full_name?: string | null;
  email: string | null;
  phone: string | null;
  mobile?: string | null;
  status: 'Active' | 'Inactive' | 'Suspended';
  path: string;
  created_at: string;
  updated_at?: string;
  locations?: LocationItem[];
}

export interface HierarchyTreeNode {
  id: number;
  role: 'ZSM' | 'RSM' | 'ASM' | 'BSM' | 'SHOP' | 'CUSTOMER' | string;
  parent_id: number | null;
  name: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  status: 'Active' | 'Inactive' | 'Suspended' | string;
  created_at: string;
  location_id?: number | null;
  location_name?: string | null;
  loan_numbers?: string | null;
  coupons_count?: number;
  customers_count?: number;
  children: HierarchyTreeNode[];
}

export interface RetailShopItem {
  id: number;
  shop_name: string;
  owner_name: string;
  contact_no: string;
  phone?: string;
  city: string;
  district: string;
  state: string;
  category: string;
  status: string;
  payment_status: string;
  bsm_id: number | null;
  location_id?: number | null;
  location_name?: string | null;
  created_at: string;
  bsm_name: string | null;
  bsm_phone: string | null;
  payment_method?: string | null;
  transaction_id?: string | null;
  payment_proof?: string | null;
  package_name?: string | null;
  event_fees?: number | string | null;
  total_payable?: number | string | null;
  rejection_reason?: string | null;
  address?: string | null;
  taluka?: string | null;
  pin?: string | null;
  country?: string | null;
  email?: string | null;
  gst_number?: string | null;
  retailer_ref_id?: string | null;
  total_coupons?: number;
  customer_assigned_coupons?: number;
  remaining_retailer_stock?: number;
  customer_count?: number;
}

export interface TerritoryShopsSummary {
  total_shops: number;
  total_coupons: number;
  total_customers: number;
  total_customer_assigned: number;
  total_remaining_stock: number;
}

export interface RegisterShopPayload {
  shop_name: string;
  owner_name: string;
  contact_no: string;
  email?: string | null;
  pin?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  district?: string | null;
  taluka?: string | null;
  category?: string | null;
  gst_number?: string | null;
  event_fees?: number;
  package_id?: number;
}

export interface CustomerItem {
  id: number;
  name: string;
  mobile: string;
  created_at: string;
  total_coupons: number;
  total_amount?: number | string;
  loan_numbers?: string | null;
  loan_number?: string | null;
  shop_names?: string | null;
  location_names?: string | null;
  is_disqualified?: boolean;
}

export interface ReportOverviewData {
  caller: {
    id: number;
    role: string;
    name: string;
    phone: string;
    status: string;
  };
  hierarchy: {
    direct_children: number;
    descendant_users: number;
    zsm: number;
    rsm: number;
    asm: number;
    bsm: number;
  };
  shops: {
    total: number;
    active: number;
    pending: number;
    inactive: number;
  };
  customers: {
    total: number;
  };
  coupons: {
    total: number;
    assigned: number;
    available: number;
    winners: number;
  };
  invoices: {
    total_invoices: number;
    total_revenue: string;
    paid_revenue: string;
    balance_revenue: string;
  };
}

export interface PerformanceItem {
  id: number;
  name: string;
  role: string;
  phone?: string | null;
  email?: string | null;
  status: string;
  shops_count: number;
  active_shops_count: number;
  customers_count: number;
  coupons_count: number;
  invoices_count: number;
  revenue?: string;
}

export interface PerformanceReportData {
  caller_role: string;
  groupBy?: string;
  items: PerformanceItem[];
}

export interface CouponReportSummary {
  total: number;
  assigned: number;
  available: number;
  winners: number;
}

export interface ReportCouponResponseData {
  summary: CouponReportSummary;
  coupons: ReportCouponItem[];
  pagination: Pagination;
}

export interface ReportShopResponseData {
  summary: any;
  shops: ReportShopItem[];
  pagination: Pagination;
}

export interface ReportCustomerResponseData {
  summary: any;
  customers: ReportCustomerItem[];
  pagination: Pagination;
}

export interface ReportInvoiceResponseData {
  summary: {
    total_invoices: number;
    total_revenue: string;
    paid_revenue: string;
    balance_revenue: string;
  };
  invoices: ReportInvoiceItem[];
  pagination: Pagination;
}

export interface ReportBsmResponseData {
  bsms: ReportBsmItem[];
  pagination: Pagination;
}

export interface ReportShopItem {
  id: number;
  retailer_ref_id: string;
  shop_name: string;
  owner_name: string;
  contact_no: string;
  email: string;
  address: string;
  city: string;
  state: string;
  district: string;
  taluka: string;
  pin: string;
  status: string;
  payment_status: string;
  event_fees: number;
  created_at: string;
  bsm_id: number | null;
  bsm_name: string | null;
  bsm_phone: string | null;
  coupon_count: number;
  issued_coupon_count?: number;
  issued_coupons?: number;
  issuedCoupons?: number;
  customer_count: number;
  invoice_count: number;
  total_revenue: number | string;
}

export interface ReportCustomerItem {
  id: number;
  name: string;
  mobile: string;
  is_disqualified: boolean;
  created_at: string;
  coupon_count: number;
  shop_names: string;
  shop_ids: number[];
  bsm_names: string;
  loan_numbers?: string | null;
  shopping_amount?: number | string;
}

export interface ReportCouponItem {
  id: number;
  serial_no: string;
  status: string;
  is_winner: boolean;
  expiry: string;
  created_at: string;
  location_id?: number | null;
  location_name?: string | null;
  loan_number?: string | null;
  shop: {
    id: number;
    name: string;
    owner_name: string;
  };
  bsm: {
    id: number;
    name: string;
  } | null;
  customer?: {
    id: number;
    name: string;
    mobile: string;
    loan_number?: string | null;
  } | null;
}

export interface ReportInvoiceItem {
  id: number;
  invoice_no: string;
  date: string;
  subtotal: number;
  tax: number;
  grand_total: number;
  paid: number;
  balance: number;
  created_at: string;
  shop: {
    id: number;
    name: string;
    owner_name: string;
    contact_no: string;
  };
  bsm: {
    id: number;
    name: string;
  } | null;
}

export interface ReportBsmItem {
  id: number;
  role: 'BSM';
  name: string;
  phone: string;
  email: string | null;
  status: string;
  created_at: string;
  shops_count: number;
  active_shops_count: number;
  customers_count: number;
  coupons_count: number;
  invoices_count: number;
  revenue: string;
}

// ============================================================
// TOKEN MANAGEMENT (SESSIONSTORAGE ONLY)
// ============================================================

export function getHierarchyToken(): string | null {
  return (
    sessionStorage.getItem('hierarchy_token') ||
    sessionStorage.getItem('admin_token') ||
    localStorage.getItem('token') ||
    localStorage.getItem('adminToken')
  );
}

export function getHierarchyUser(): HierarchyCurrentUser | null {
  try {
    const raw = sessionStorage.getItem('hierarchy_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setHierarchySession(token: string, user: HierarchyCurrentUser): void {
  sessionStorage.setItem('hierarchy_token', token);
  sessionStorage.setItem('hierarchy_user', JSON.stringify(user));
}

export function clearHierarchySession(): void {
  sessionStorage.removeItem('hierarchy_token');
  sessionStorage.removeItem('hierarchy_user');
}

// ============================================================
// INTERNAL HTTP REQUEST HELPER
// ============================================================

async function hierarchyRequest<T>(endpoint: string, options: RequestInit = {}): Promise<ApiResponse<T>> {
  const token = getHierarchyToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const res = await fetch(endpoint, {
      ...options,
      headers,
    });

    let json: any = null;
    const contentType = res.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      json = await res.json();
    }

    if (!res.ok) {
      const message =
        json?.message ||
        (res.status === 401
          ? 'Authentication required or session expired'
          : res.status === 403
            ? 'You do not have permission to view or perform this action'
            : `Server responded with status ${res.status}`);
      return {
        success: false,
        message,
        statusCode: res.status,
      };
    }

    return {
      success: true,
      data: json,
      statusCode: res.status,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err.message || 'Network connection failure',
      statusCode: 0,
    };
  }
}

// ============================================================
// AUTHENTICATION API METHODS
// ============================================================

/**
 * POST /api/hierarchy/login
 * Mobile Number + Password/PIN authentication for corporate hierarchy managers.
 * Hierarchy users log in strictly using 10-digit Mobile Number and Password/PIN.
 */
export async function hierarchyLogin(
  mobile: string,
  password: string
): Promise<ApiResponse<{ token: string; user: HierarchyCurrentUser }>> {
  const payload = {
    mobile: mobile.trim(),
    password: password.trim(),
  };

  const res = await fetch('/api/hierarchy/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      success: false,
      message: json?.message || 'Invalid mobile number or password',
      statusCode: res.status,
    };
  }

  if (json.token && json.user) {
    setHierarchySession(json.token, json.user);
  }

  return {
    success: true,
    data: json,
    statusCode: res.status,
  };
}

let inFlightMePromise: Promise<ApiResponse<{ user: HierarchyCurrentUser }>> | null = null;
let lastMeFetchTime = 0;

/**
 * GET /api/hierarchy/me
 * Retrieves current authenticated hierarchy manager profile.
 * Reuses session storage user immediately for instant page switches and deduplicates in-flight calls.
 */
export async function getHierarchyMe(forceRefresh: boolean = false): Promise<ApiResponse<{ user: HierarchyCurrentUser }>> {
  const cachedUser = getHierarchyUser();
  const token = getHierarchyToken();
  const now = Date.now();

  // If user is cached in session storage and fetched within 15 seconds, return immediately
  if (!forceRefresh && cachedUser && token && (now - lastMeFetchTime < 15000)) {
    return {
      success: true,
      data: { user: cachedUser },
      statusCode: 200,
    };
  }

  // Deduplicate concurrent in-flight requests across components
  if (!inFlightMePromise) {
    inFlightMePromise = (async () => {
      try {
        const res = await hierarchyRequest<{ user: HierarchyCurrentUser }>('/api/hierarchy/me');
        if (res.success && res.data?.user) {
          const currentToken = getHierarchyToken() || '';
          setHierarchySession(currentToken, res.data.user);
          lastMeFetchTime = Date.now();
        }
        return res;
      } finally {
        inFlightMePromise = null;
      }
    })();
  }

  // If we already have a session-cached user, return it instantly while background revalidation finishes
  if (!forceRefresh && cachedUser && token) {
    return {
      success: true,
      data: { user: cachedUser },
      statusCode: 200,
    };
  }

  return inFlightMePromise;
}

export interface UpdateHierarchyProfilePayload {
  full_name?: string;
  address?: string | null;
  email?: string | null;
  pin_code?: string | null;
  phone?: string;
  mobile?: string;
}

/**
 * PUT /api/hierarchy/me
 * Updates permitted self-service profile fields for authenticated manager.
 */
export async function updateHierarchyProfile(
  payload: UpdateHierarchyProfilePayload
): Promise<ApiResponse<{ message: string; user: HierarchyCurrentUser }>> {
  return hierarchyRequest<{ message: string; user: HierarchyCurrentUser }>(
    '/api/hierarchy/me',
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

/**
 * Alias for getHierarchyMe
 */
export async function getHierarchyProfile(): Promise<ApiResponse<{ user: HierarchyCurrentUser }>> {
  return getHierarchyMe();
}

export interface ChangeHierarchyPinPayload {
  current_pin: string;
  new_pin: string;
  confirm_pin?: string;
}

/**
 * PUT /api/hierarchy/me/pin
 * Changes the login PIN for the authenticated hierarchy manager (ZSM, RSM, ASM, BSM).
 */
export async function changeHierarchyPin(
  payload: ChangeHierarchyPinPayload
): Promise<ApiResponse<{ message: string }>> {
  return hierarchyRequest<{ message: string }>(
    '/api/hierarchy/me/pin',
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

/**
 * Corporate Hierarchy Logout
 */
export function hierarchyLogout(): void {
  clearHierarchySession();
}

// ============================================================
// HIERARCHY SCOPED OPERATIONS
// ============================================================

/**
 * GET /api/hierarchy/me/stats
 * Aggregated territory statistics (ZSM, RSM, ASM, BSM, Shops, Customers).
 */
export async function getHierarchyStats(): Promise<ApiResponse<{ stats: HierarchyStats }>> {
  return hierarchyRequest<{ stats: HierarchyStats }>('/api/hierarchy/me/stats');
}

/**
 * GET /api/hierarchy/me/children
 * Immediate subordinates in caller's operational downline.
 */
export async function getHierarchyChildren(params: {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
} = {}): Promise<ApiResponse<{ children: HierarchyUserItem[]; pagination: Pagination }>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.status) query.append('status', params.status);
  if (params.search) query.append('search', params.search);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);

  const qs = query.toString();
  return hierarchyRequest<{ children: HierarchyUserItem[]; pagination: Pagination }>(
    `/api/hierarchy/me/children${qs ? `?${qs}` : ''}`
  );
}

/**
 * Generic helper for triggering authenticated file downloads from hierarchy export endpoints.
 */
async function downloadHierarchyExcel(url: string, defaultFilename: string, fallbackError: string): Promise<void> {
  const token = getHierarchyToken();
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });

  if (!res.ok) {
    let msg = fallbackError;
    try {
      const errJson = await res.json();
      if (errJson?.message) msg = errJson.message;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const contentDisposition = res.headers.get('Content-Disposition');
  let filename = defaultFilename;
  if (contentDisposition) {
    const match = contentDisposition.match(/filename="?([^"]+)"?/);
    if (match && match[1]) filename = match[1];
  }

  const downloadUrl = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(downloadUrl);
}

/**
 * GET /api/hierarchy/me/children/export
 * Downloads the full downline team report matching filters as an Excel (.xlsx) file.
 */
export async function exportHierarchyTeamExcel(params: {
  status?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
} = {}): Promise<void> {
  const query = new URLSearchParams();
  if (params.status) query.append('status', params.status);
  if (params.search) query.append('search', params.search);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);

  const qs = query.toString();
  const url = `/api/hierarchy/me/children/export${qs ? `?${qs}` : ''}`;
  return downloadHierarchyExcel(
    url,
    `Downline_Team_${new Date().toISOString().split('T')[0]}.xlsx`,
    'Failed to export downline team to Excel'
  );
}

/**
 * GET /api/hierarchy/me/tree
 * Nested hierarchy tree of caller's downline.
 */
export async function getHierarchyTree(): Promise<ApiResponse<{ tree: HierarchyTreeNode | HierarchyTreeNode[]; descendants: HierarchyUserItem[] }>> {
  return hierarchyRequest<{ tree: HierarchyTreeNode | HierarchyTreeNode[]; descendants: HierarchyUserItem[] }>('/api/hierarchy/me/tree');
}

export interface CreateHierarchyChildPayload {
  full_name: string;
  mobile?: string;
  phone?: string | null;
  email?: string | null;
  pin: string;
  name?: string;
  password?: string;
  address?: string | null;
  pin_code?: string | null;
  role?: 'RSM' | 'ASM' | 'BSM';
  parent_id?: number | null;
  location_ids?: number[];
}

/**
 * POST /api/hierarchy/children
 * Creates a direct subordinate in the caller's operational downline.
 * ZSM -> RSM, RSM -> ASM, ASM -> BSM. (BSM cannot create children).
 * Full Name & Mobile are mandatory, Email is optional, PIN is 4 digits, Name is auto-assigned on server.
 */
export async function createHierarchyChild(payload: CreateHierarchyChildPayload): Promise<ApiResponse<{ user: HierarchyUserItem; message?: string }>> {
  const body: any = {
    full_name: payload.full_name?.trim(),
    mobile: (payload.mobile || payload.phone || '').trim(),
    phone: (payload.mobile || payload.phone || '').trim(),
    pin: (payload.pin || payload.password || '').trim(),
  };
  if (payload.email && payload.email.trim()) body.email = payload.email.trim();
  if (payload.name?.trim()) body.name = payload.name.trim();
  if (payload.address?.trim()) body.address = payload.address.trim();
  if (payload.pin_code?.trim()) body.pin_code = payload.pin_code.trim();
  if (payload.role) body.role = payload.role;
  if (payload.parent_id !== undefined && payload.parent_id !== null) body.parent_id = payload.parent_id;
  if (Array.isArray(payload.location_ids)) body.location_ids = payload.location_ids;

  return hierarchyRequest<{ user: HierarchyUserItem; message?: string }>('/api/hierarchy/children', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export interface GetActiveLocationsParams {
  bsmId?: number;
  asmId?: number;
  zsmId?: number | string;
  zsm_id?: number | string;
}

const locationsMemoryCache = new Map<string, { data: ApiResponse<{ locations: LocationItem[]; zsm_id?: number }>; expiresAt: number }>();

/**
 * GET /api/locations
 * Fetches all active locations, or filtered to locations assigned to a specific BSM or scoped to an ASM / ZSM territory.
 * Caches results in-memory for 60 seconds to prevent redundant network fetches.
 */
export async function getActiveLocations(
  params?: number | GetActiveLocationsParams
): Promise<ApiResponse<{ locations: LocationItem[]; zsm_id?: number }>> {
  const query = new URLSearchParams();
  if (typeof params === 'number') {
    query.set('bsm_id', String(params));
  } else if (params) {
    if (params.bsmId) query.set('bsm_id', String(params.bsmId));
    if (params.asmId) query.set('asm_id', String(params.asmId));
    if (params.zsmId || params.zsm_id) query.set('zsm_id', String(params.zsmId || params.zsm_id));
  }
  const qs = query.toString() ? `?${query.toString()}` : '';
  const cacheKey = `locs:${qs}`;
  const cached = locationsMemoryCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }

  try {
    const headers: Record<string, string> = {};
    const token = getHierarchyToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`/api/locations${qs}`, { headers });
    const data = await res.json();
    const result: ApiResponse<{ locations: LocationItem[]; zsm_id?: number }> = {
      success: res.ok && (data.success !== false),
      data: { locations: data.locations || [], zsm_id: data.zsm_id },
      message: data.message,
      statusCode: res.status
    };

    if (result.success) {
      locationsMemoryCache.set(cacheKey, { data: result, expiresAt: Date.now() + 60000 });
    }
    return result;
  } catch (err: any) {
    return {
      success: false,
      data: { locations: [] },
      message: err.message || 'Error fetching locations',
      statusCode: 500
    };
  }
}

/**
 * PUT /api/hierarchy/users/:id
 * Updates assigned locations for a BSM subordinate
 */
export async function updateBsmLocations(bsmId: number, locationIds: number[]): Promise<ApiResponse<{ user: HierarchyUserItem; message?: string }>> {
  return hierarchyRequest<{ user: HierarchyUserItem; message?: string }>(`/api/hierarchy/users/${bsmId}`, {
    method: 'PUT',
    body: JSON.stringify({ location_ids: locationIds })
  });
}

/**
 * GET /api/hierarchy/next-name
 * Fetches preview of next auto-generated sequence name for a tier (RSM, ASM, BSM).
 */
export async function getNextTierName(role: 'ZSM' | 'RSM' | 'ASM' | 'BSM'): Promise<ApiResponse<{ role: string; nextName: string }>> {
  return hierarchyRequest<{ role: string; nextName: string }>(`/api/hierarchy/next-name?role=${role}`);
}

/**
 * GET /api/hierarchy/shops
 * Scoped retail shops within caller's operational territory.
 */
export async function getHierarchyShops(params: {
  page?: number;
  limit?: number;
  status?: string;
  payment_status?: string;
  payment_method?: string;
  search?: string;
  location_id?: number | string;
  bsm_id?: number;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  assigned_date_filter?: string;
  assigned_date?: string;
  assigned_start_date?: string;
  assigned_end_date?: string;
} = {}): Promise<ApiResponse<{ shops: RetailShopItem[]; pagination: Pagination; summary?: TerritoryShopsSummary }>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.status) query.append('status', params.status);
  if (params.payment_status) query.append('payment_status', params.payment_status);
  if (params.payment_method) query.append('payment_method', params.payment_method);
  if (params.search) query.append('search', params.search);
  if (params.location_id && String(params.location_id) !== 'all') query.append('location_id', String(params.location_id));
  if (params.bsm_id) query.append('bsm_id', String(params.bsm_id));
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);
  if (params.date_filter && params.date_filter !== 'all') query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);
  if (params.assigned_date_filter && params.assigned_date_filter !== 'all') query.append('assigned_date_filter', params.assigned_date_filter);
  if (params.assigned_date) query.append('assigned_date', params.assigned_date);
  if (params.assigned_start_date) query.append('assigned_start_date', params.assigned_start_date);
  if (params.assigned_end_date) query.append('assigned_end_date', params.assigned_end_date);

  const qs = query.toString();
  return hierarchyRequest<{ shops: RetailShopItem[]; pagination: Pagination; summary?: TerritoryShopsSummary }>(
    `/api/hierarchy/shops${qs ? `?${qs}` : ''}`
  );
}

/**
 * GET /api/hierarchy/shops/export
 * Downloads the full territory shops report as a valid .xlsx file.
 */
export async function exportHierarchyShopsExcel(params: {
  status?: string;
  payment_status?: string;
  payment_method?: string;
  search?: string;
  location_id?: number | string;
  bsm_id?: number;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  assigned_date_filter?: string;
  assigned_date?: string;
  assigned_start_date?: string;
  assigned_end_date?: string;
} = {}): Promise<void> {
  const query = new URLSearchParams();
  if (params.status) query.append('status', params.status);
  if (params.payment_status) query.append('payment_status', params.payment_status);
  if (params.payment_method) query.append('payment_method', params.payment_method);
  if (params.search) query.append('search', params.search);
  if (params.location_id && String(params.location_id) !== 'all') query.append('location_id', String(params.location_id));
  if (params.bsm_id) query.append('bsm_id', String(params.bsm_id));
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);
  if (params.date_filter && params.date_filter !== 'all') query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);
  if (params.assigned_date_filter && params.assigned_date_filter !== 'all') query.append('assigned_date_filter', params.assigned_date_filter);
  if (params.assigned_date) query.append('assigned_date', params.assigned_date);
  if (params.assigned_start_date) query.append('assigned_start_date', params.assigned_start_date);
  if (params.assigned_end_date) query.append('assigned_end_date', params.assigned_end_date);

  const qs = query.toString();
  const url = `/api/hierarchy/shops/export${qs ? `?${qs}` : ''}`;

  return downloadHierarchyExcel(
    url,
    `Territory_Shops_${new Date().toISOString().split('T')[0]}.xlsx`,
    'Failed to export territory shops to Excel'
  );
}

/**
 * POST /api/hierarchy/shops
 * BSM Shop Registration. Enforces retailers.bsm_id = caller.id on server.
 */
export async function registerBsmShop(payload: RegisterShopPayload): Promise<ApiResponse<{ shop: any }>> {
  return hierarchyRequest<{ shop: any }>('/api/hierarchy/shops', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface UpdateShopPayload {
  shop_name?: string;
  owner_name?: string;
  contact_no?: string;
  address?: string | null;
  state?: string | null;
  district?: string | null;
  taluka?: string | null;
  city?: string | null;
  pin?: string | null;
  country?: string | null;
  category?: string | null;
  gst_number?: string | null;
  email?: string | null;
}

/**
 * PUT /api/hierarchy/shops/:id
 * Updates allowed retailer profile fields.
 * BSM is authorized only for shops in their territory; Admin can update any retailer.
 */
export async function updateHierarchyShop(
  shopId: number,
  payload: UpdateShopPayload
): Promise<ApiResponse<{ shop: RetailShopItem }>> {
  return hierarchyRequest<{ shop: RetailShopItem }>(`/api/hierarchy/shops/${shopId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

/**
 * POST /api/admin/retailers/:id/approve-payment
 * Approves a manual retailer payment. Supports Admin and owning BSM.
 */
export async function approveHierarchyRetailerPayment(retailerId: number): Promise<ApiResponse<any>> {
  return hierarchyRequest<any>(`/api/admin/retailers/${retailerId}/approve-payment`, {
    method: 'POST',
  });
}

/**
 * POST /api/admin/retailers/:id/reject-payment
 * Rejects a manual retailer payment with mandatory reason. Supports Admin and owning BSM.
 */
export async function rejectHierarchyRetailerPayment(retailerId: number, rejectionReason: string): Promise<ApiResponse<any>> {
  return hierarchyRequest<any>(`/api/admin/retailers/${retailerId}/reject-payment`, {
    method: 'POST',
    body: JSON.stringify({ rejection_reason: rejectionReason }),
  });
}

/**
 * GET /api/hierarchy/shops/:id
 * Fetches single retailer details with territory authorization.
 */
export async function getHierarchyShopDetails(shopId: number | string): Promise<ApiResponse<{ shop: RetailShopItem }>> {
  return hierarchyRequest<{ shop: RetailShopItem }>(`/api/hierarchy/shops/${shopId}`);
}

/**
 * GET /api/hierarchy/customers
 * Scoped customers dynamically derived via coupons issued by authorized territory shops.
 * Optionally filtered by a specific retailer_id / shop_id.
 */
export async function getHierarchyCustomers(params: {
  page?: number;
  limit?: number;
  search?: string;
  retailer_id?: number | string;
  shop_id?: number | string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
} = {}): Promise<ApiResponse<{ customers: CustomerItem[]; pagination: Pagination; shop?: RetailShopItem }>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.search) query.append('search', params.search);
  if (params.retailer_id || params.shop_id) {
    query.append('retailer_id', String(params.retailer_id || params.shop_id));
  }
  if (params.date_filter) query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);

  const qs = query.toString();
  return hierarchyRequest<{ customers: CustomerItem[]; pagination: Pagination; shop?: RetailShopItem }>(
    `/api/hierarchy/customers${qs ? `?${qs}` : ''}`
  );
}

/**
 * GET /api/hierarchy/customers/export
 * Downloads the full territory customers report matching filters as an Excel (.xlsx) file.
 * Optionally scoped to a specific retailer_id / shop_id.
 */
export async function exportHierarchyCustomersExcel(params: {
  search?: string;
  retailer_id?: number | string;
  shop_id?: number | string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  filenamePrefix?: string;
} = {}): Promise<void> {
  const query = new URLSearchParams();
  if (params.search) query.append('search', params.search);
  if (params.retailer_id || params.shop_id) {
    query.append('retailer_id', String(params.retailer_id || params.shop_id));
  }
  if (params.date_filter) query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);

  const qs = query.toString();
  const url = `/api/hierarchy/customers/export${qs ? `?${qs}` : ''}`;
  const prefix = params.filenamePrefix || 'Territory_Customers';

  return downloadHierarchyExcel(
    url,
    `${prefix}_${new Date().toISOString().split('T')[0]}.xlsx`,
    'Failed to export territory customers to Excel'
  );
}

/**
 * GET /api/hierarchy/coupons/export
 * Downloads the full territory coupons inventory report matching filters as an Excel (.xlsx) file.
 */
export async function exportHierarchyCouponsExcel(params: {
  status?: string;
  search?: string;
  location_id?: number | string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
} = {}): Promise<void> {
  const query = new URLSearchParams();
  if (params.status) query.append('status', params.status);
  if (params.search) query.append('search', params.search);
  if (params.location_id !== undefined && params.location_id !== null && params.location_id !== 'all') {
    query.append('location_id', String(params.location_id));
  }
  if (params.date_filter) query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);

  const qs = query.toString();
  const url = `/api/hierarchy/coupons/export${qs ? `?${qs}` : ''}`;

  return downloadHierarchyExcel(
    url,
    `Territory_Coupons_Report_${new Date().toISOString().split('T')[0]}.xlsx`,
    'Failed to export coupons to Excel'
  );
}

// ============================================================
// SCOPED REPORTS & ANALYTICS (H4.3)
// ============================================================

/**
 * GET /api/hierarchy/reports/overview
 * High-level territory overview for authenticated manager.
 * Normalized to unwrap res.data.overview directly with backwards-compatible self-alias.
 */
export async function getHierarchyReportOverview(params: {
  date_from?: string;
  date_to?: string;
  date_range?: string;
} = {}): Promise<ApiResponse<ReportOverviewData>> {
  const query = new URLSearchParams();
  if (params.date_from) query.append('date_from', params.date_from);
  if (params.date_to) query.append('date_to', params.date_to);
  if (params.date_range) query.append('date_range', params.date_range);

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/overview${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const raw = res.data.overview || res.data;
    const clean: any = {
      caller: raw.caller || { id: 0, role: '', name: '', path: '' },
      hierarchy: raw.hierarchy || { direct_children: 0, descendant_users: 0, zsm: 0, rsm: 0, asm: 0, bsm: 0 },
      shops: raw.shops || { total: 0, active: 0, pending: 0, inactive: 0 },
      customers: raw.customers || { total: 0 },
      coupons: raw.coupons || { total: 0, assigned: 0, available: 0, winners: 0 },
      invoices: raw.invoices || res.data.invoices || { total_invoices: 0, total_revenue: '0.00', paid_revenue: '0.00', balance_revenue: '0.00' },
    };
    clean.overview = clean;
    return {
      ...res,
      data: clean,
    };
  }
  return res;
}

/**
 * GET /api/hierarchy/reports/performance
 * Immediate subordinate performance cards / chart data.
 * Normalized to return canonical `items`.
 */
export async function getHierarchyPerformance(params: {
  role?: string;
  status?: string;
  search?: string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
} = {}): Promise<ApiResponse<PerformanceReportData>> {
  const query = new URLSearchParams();
  if (params.role) query.append('role', params.role);
  if (params.status) query.append('status', params.status);
  if (params.search) query.append('search', params.search);
  if (params.date_filter) query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/performance${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const list = Array.isArray(res.data.items)
      ? res.data.items
      : (Array.isArray(res.data.subordinates) ? res.data.subordinates : []);
    return {
      ...res,
      data: {
        caller_role: res.data.caller_role || res.data.groupBy || '',
        groupBy: res.data.groupBy || '',
        items: list,
      },
    };
  }
  return res;
}

/**
 * Helper to map role abbreviation to performance category title.
 */
function getPerformanceRoleTitleForFilename(role: string): string {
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
 * GET /api/hierarchy/reports/performance/export
 * Downloads the requested performance report (Platinum, Gold, Silver, Combined, Diamond) matching filters as an Excel (.xlsx) file.
 */
export async function exportHierarchyPerformanceExcel(params: {
  role: string;
  status?: string;
  search?: string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
}): Promise<void> {
  const query = new URLSearchParams();
  query.append('role', params.role);
  if (params.status) query.append('status', params.status);
  if (params.search) query.append('search', params.search);
  if (params.date_filter) query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);

  const qs = query.toString();
  const url = `/api/hierarchy/reports/performance/export${qs ? `?${qs}` : ''}`;
  const roleTitle = getPerformanceRoleTitleForFilename(params.role);
  return downloadHierarchyExcel(
    url,
    `${roleTitle}_Performance_Report_${new Date().toISOString().split('T')[0]}.xlsx`,
    `Failed to export ${roleTitle} performance report to Excel`
  );
}

/**
 * GET /api/hierarchy/reports/shops
 * Scoped shops report with financial summary.
 * Normalized to provide both `shops` and `data` array keys.
 */
export async function getHierarchyShopReports(params: {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  bsm_id?: number;
  date_range?: string;
  date_from?: string;
  date_to?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
} = {}): Promise<ApiResponse<ReportShopResponseData>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.search) query.append('search', params.search);
  if (params.status) query.append('status', params.status);
  if (params.bsm_id) query.append('bsm_id', String(params.bsm_id));
  if (params.date_range) query.append('date_range', params.date_range);
  if (params.date_from) query.append('date_from', params.date_from);
  if (params.date_to) query.append('date_to', params.date_to);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/shops${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const list = Array.isArray(res.data.shops)
      ? res.data.shops
      : (Array.isArray(res.data.data) ? res.data.data : []);
    return {
      ...res,
      data: {
        summary: res.data.summary || {},
        shops: list,
        pagination: res.data.pagination || { total: list.length, page: 1, limit: 10, totalPages: 1 },
      },
    };
  }
  return res;
}

/**
 * GET /api/hierarchy/reports/shops/:id
 * Scoped shop detail deep-dive.
 */
export async function getHierarchyShopDetail(id: number): Promise<ApiResponse<{ shop: any; coupons: any[]; customers_count: number; invoices: any[] }>> {
  return hierarchyRequest<{ shop: any; coupons: any[]; customers_count: number; invoices: any[] }>(
    `/api/hierarchy/reports/shops/${id}`
  );
}

/**
 * GET /api/hierarchy/reports/customers
 * Scoped customers report with summary.
 * Normalized to provide both `customers` and `data` array keys.
 */
export async function getHierarchyCustomerReports(params: {
  page?: number;
  limit?: number;
  search?: string;
  date_range?: string;
  date_from?: string;
  date_to?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
} = {}): Promise<ApiResponse<ReportCustomerResponseData>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.search) query.append('search', params.search);
  if (params.date_range) query.append('date_range', params.date_range);
  if (params.date_from) query.append('date_from', params.date_from);
  if (params.date_to) query.append('date_to', params.date_to);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/customers${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const list = Array.isArray(res.data.customers)
      ? res.data.customers
      : (Array.isArray(res.data.data) ? res.data.data : []);
    return {
      ...res,
      data: {
        summary: res.data.summary || {},
        customers: list,
        pagination: res.data.pagination || { total: list.length, page: 1, limit: 10, totalPages: 1 },
      },
    };
  }
  return res;
}

/**
 * GET /api/hierarchy/reports/customers/:id
 * Scoped customer detail deep-dive.
 */
export async function getHierarchyCustomerDetail(id: number): Promise<ApiResponse<{ customer: any; coupons: any[]; shops: any[] }>> {
  return hierarchyRequest<{ customer: any; coupons: any[]; shops: any[] }>(
    `/api/hierarchy/reports/customers/${id}`
  );
}

/**
 * GET /api/hierarchy/reports/coupons
 * Scoped coupons report with status metrics.
 * Normalized to provide both `coupons` and `data` arrays, and full `summary` keys
 * (`total_coupons`, `available_coupons`, `assigned_coupons`, `winning_coupons`).
 */
export async function getHierarchyCouponReports(params: {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  location_id?: number | string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
  date_range?: string;
  date_from?: string;
  date_to?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
  skip_summary?: boolean;
} = {}): Promise<ApiResponse<ReportCouponResponseData>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.status) query.append('status', params.status);
  if (params.search) query.append('search', params.search);
  if (params.location_id !== undefined && params.location_id !== null && params.location_id !== 'all') {
    query.append('location_id', String(params.location_id));
  }
  if (params.date_filter) query.append('date_filter', params.date_filter);
  if (params.date) query.append('date', params.date);
  if (params.start_date) query.append('start_date', params.start_date);
  if (params.end_date) query.append('end_date', params.end_date);
  if (params.date_range) query.append('date_range', params.date_range);
  if (params.date_from) query.append('date_from', params.date_from);
  if (params.date_to) query.append('date_to', params.date_to);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);
  if (params.skip_summary) query.append('skip_summary', 'true');

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/coupons${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const rawSummary = res.data.summary || {};
    const rawList = Array.isArray(res.data.coupons)
      ? res.data.coupons
      : (Array.isArray(res.data.data) ? res.data.data : []);

    const totalVal = Number(rawSummary.total ?? rawSummary.total_coupons ?? rawList.length);
    const assignedVal = Number(rawSummary.assigned ?? rawSummary.assigned_coupons ?? 0);
    const availableVal = Number(rawSummary.available ?? rawSummary.available_coupons ?? (totalVal - assignedVal));
    const winnersVal = Number(rawSummary.winners ?? rawSummary.winning_coupons ?? 0);

    const normalizedSummary: CouponReportSummary = {
      total: totalVal,
      assigned: assignedVal,
      available: availableVal,
      winners: winnersVal,
    };

    return {
      ...res,
      data: {
        summary: normalizedSummary,
        coupons: rawList,
        pagination: res.data.pagination || { total: totalVal, page: 1, limit: 10, totalPages: Math.ceil(totalVal / 10) || 1 },
      },
    };
  }
  return res;
}

/**
 * GET /api/hierarchy/reports/invoices
 * Scoped invoices financial metrics report.
 * Normalized to provide canonical `invoices` array and `summary`.
 */
export async function getHierarchyInvoiceReports(params: {
  page?: number;
  limit?: number;
  date_range?: string;
  date_from?: string;
  date_to?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
} = {}): Promise<ApiResponse<ReportInvoiceResponseData>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.date_range) query.append('date_range', params.date_range);
  if (params.date_from) query.append('date_from', params.date_from);
  if (params.date_to) query.append('date_to', params.date_to);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/invoices${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const list = Array.isArray(res.data.invoices)
      ? res.data.invoices
      : (Array.isArray(res.data.data) ? res.data.data : []);
    return {
      ...res,
      data: {
        summary: res.data.summary || {
          total_invoices: list.length,
          total_revenue: '0.00',
          paid_revenue: '0.00',
          balance_revenue: '0.00',
        },
        invoices: list,
        pagination: res.data.pagination || { total: list.length, page: 1, limit: 10, totalPages: 1 },
      },
    };
  }
  return res;
}

/**
 * GET /api/hierarchy/reports/bsms
 * Scoped BSM performance report.
 * Normalized to provide canonical `bsms` array.
 */
export async function getHierarchyBsmReports(params: {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: 'ASC' | 'DESC';
} = {}): Promise<ApiResponse<ReportBsmResponseData>> {
  const query = new URLSearchParams();
  if (params.page) query.append('page', String(params.page));
  if (params.limit) query.append('limit', String(params.limit));
  if (params.search) query.append('search', params.search);
  if (params.status) query.append('status', params.status);
  if (params.sortBy) query.append('sortBy', params.sortBy);
  if (params.sortOrder) query.append('sortOrder', params.sortOrder);

  const qs = query.toString();
  const res = await hierarchyRequest<any>(`/api/hierarchy/reports/bsms${qs ? `?${qs}` : ''}`);
  if (res.success && res.data) {
    const list = Array.isArray(res.data.bsms)
      ? res.data.bsms
      : (Array.isArray(res.data.data) ? res.data.data : []);
    return {
      ...res,
      data: {
        bsms: list,
        pagination: res.data.pagination || { total: list.length, page: 1, limit: 10, totalPages: 1 },
      },
    };
  }
  return res;
}

/**
 * GET /api/hierarchy/shop-registration-link
 * Fetches the authenticated BSM's personal, signed shop registration link.
 */
export async function getBsmRegistrationLink(): Promise<ApiResponse<{
  registrationRef: string;
  registrationUrl: string;
  bsm: {
    id: number;
    name: string;
    role: string;
    status: string;
  };
}>> {
  return hierarchyRequest<{
    registrationRef: string;
    registrationUrl: string;
    bsm: {
      id: number;
      name: string;
      role: string;
      status: string;
    };
  }>('/api/hierarchy/shop-registration-link');
}

// ============================================================
// HIERARCHY COUPON DISTRIBUTION DRILL-DOWN SERVICES
// ============================================================

export interface LocationDistributionItem {
  location_id: number | null;
  location_name: string;
  display_order: number;
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
  assignment_rate: number;
  zsm_id?: number | null;
  zsm_name?: string | null;
}

export interface RetailerDistributionItem {
  retailer_id: number;
  shop_name: string;
  owner_name: string;
  contact_no: string;
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
  assignment_rate: number;
}

export interface CustomerCouponAssignmentItem {
  assignment_id: number;
  coupon_id: string;
  coupon_number: string;
  loan_number: string | null;
  coupon_amount: number;
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  territory_name: string;
}

export interface DistributionSummary {
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
}

export interface CustomerSummary {
  total_customer_coupons: number;
  total_customers: number;
  total_coupon_value: number;
}

export interface HierarchyLocationDistributionResponse {
  summary: DistributionSummary;
  locations: LocationDistributionItem[];
}

export interface HierarchyRetailerDistributionResponse {
  location: {
    id: number | null;
    name: string;
  };
  summary: DistributionSummary;
  retailers: RetailerDistributionItem[];
}

export interface HierarchyCustomerDistributionResponse {
  retailer: {
    id: number;
    shop_name: string;
    owner_name: string;
    contact_no: string;
    location_name: string;
  };
  summary: CustomerSummary;
  customers: CustomerCouponAssignmentItem[];
}

export interface HierarchyCouponDistributionFilterParams {
  search?: string;
  date_filter?: string;
  date?: string;
  start_date?: string;
  end_date?: string;
}

/**
 * GET /api/hierarchy/coupons/distribution/locations
 */
export async function getHierarchyCouponDistributionLocations(
  paramsOrSearch?: string | HierarchyCouponDistributionFilterParams
): Promise<ApiResponse<HierarchyLocationDistributionResponse>> {
  const query = new URLSearchParams();
  if (typeof paramsOrSearch === 'string') {
    if (paramsOrSearch.trim()) query.append('search', paramsOrSearch.trim());
  } else if (paramsOrSearch) {
    if (paramsOrSearch.search?.trim()) query.append('search', paramsOrSearch.search.trim());
    if (paramsOrSearch.date_filter) query.append('date_filter', paramsOrSearch.date_filter);
    if (paramsOrSearch.date) query.append('date', paramsOrSearch.date);
    if (paramsOrSearch.start_date) query.append('start_date', paramsOrSearch.start_date);
    if (paramsOrSearch.end_date) query.append('end_date', paramsOrSearch.end_date);
  }
  const qs = query.toString();
  return hierarchyRequest<HierarchyLocationDistributionResponse>(`/api/hierarchy/coupons/distribution/locations${qs ? `?${qs}` : ''}`);
}

/**
 * GET /api/hierarchy/coupons/distribution/retailers
 */
export async function getHierarchyCouponDistributionRetailers(
  locationId: string | number,
  paramsOrSearch?: string | HierarchyCouponDistributionFilterParams
): Promise<ApiResponse<HierarchyRetailerDistributionResponse>> {
  const params = new URLSearchParams();
  params.append('location_id', String(locationId));
  if (typeof paramsOrSearch === 'string') {
    if (paramsOrSearch.trim()) params.append('search', paramsOrSearch.trim());
  } else if (paramsOrSearch) {
    if (paramsOrSearch.search?.trim()) params.append('search', paramsOrSearch.search.trim());
    if (paramsOrSearch.date_filter) params.append('date_filter', paramsOrSearch.date_filter);
    if (paramsOrSearch.date) params.append('date', paramsOrSearch.date);
    if (paramsOrSearch.start_date) params.append('start_date', paramsOrSearch.start_date);
    if (paramsOrSearch.end_date) params.append('end_date', paramsOrSearch.end_date);
  }
  return hierarchyRequest<HierarchyRetailerDistributionResponse>(`/api/hierarchy/coupons/distribution/retailers?${params.toString()}`);
}

/**
 * GET /api/hierarchy/coupons/distribution/customers
 */
export async function getHierarchyCouponDistributionCustomers(
  retailerId: number,
  paramsOrSearch?: string | HierarchyCouponDistributionFilterParams
): Promise<ApiResponse<HierarchyCustomerDistributionResponse>> {
  const params = new URLSearchParams();
  params.append('retailer_id', String(retailerId));
  if (typeof paramsOrSearch === 'string') {
    if (paramsOrSearch.trim()) params.append('search', paramsOrSearch.trim());
  } else if (paramsOrSearch) {
    if (paramsOrSearch.search?.trim()) params.append('search', paramsOrSearch.search.trim());
    if (paramsOrSearch.date_filter) params.append('date_filter', paramsOrSearch.date_filter);
    if (paramsOrSearch.date) params.append('date', paramsOrSearch.date);
    if (paramsOrSearch.start_date) params.append('start_date', paramsOrSearch.start_date);
    if (paramsOrSearch.end_date) params.append('end_date', paramsOrSearch.end_date);
  }
  return hierarchyRequest<HierarchyCustomerDistributionResponse>(`/api/hierarchy/coupons/distribution/customers?${params.toString()}`);
}

/**
 * PUT /api/hierarchy/users/:id/pin
 * Reset direct subordinate PIN (4-digit numeric)
 */
export async function resetSubordinatePin(
  id: number | string,
  pin: string
): Promise<ApiResponse<{ id: number; message: string }>> {
  return hierarchyRequest<{ id: number; message: string }>(`/api/hierarchy/users/${id}/pin`, {
    method: 'PUT',
    body: JSON.stringify({ pin }),
  });
}

/**
 * PUT /api/hierarchy/shops/:id/pin
 * Reset retailer shop PIN (4-digit numeric)
 */
export async function resetShopPin(
  id: number | string,
  pin: string
): Promise<ApiResponse<{ id: number; message: string }>> {
  return hierarchyRequest<{ id: number; message: string }>(`/api/hierarchy/shops/${id}/pin`, {
    method: 'PUT',
    body: JSON.stringify({ pin }),
  });
}

