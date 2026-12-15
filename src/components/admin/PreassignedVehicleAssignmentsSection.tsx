import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Calendar,
  Car,
  CheckCircle2,
  Eye,
  History,
  Lock,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Ticket,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { levelLabel } from '../../utils/levelLabels';
import { formatISTDateTime } from '../../utils/timezone';

type PrizeKey = 'ALTO' | 'THAR';
type SlotStatus = 'UNASSIGNED' | 'RESERVED' | 'AWARDED' | 'CANCELLED';

export interface LoanCouponDetail {
  coupon_id: string;
  serial_no: string | null;
  status: string | null;
  assigned_at: string | null;
  amount: number;
}

export interface OtherCustomerLoanSummary {
  loan_number: string;
  coupon_count: number;
  coupon_ids: string[];
  retailer_id: number | null;
  shop_name: string | null;
  rsm_id: number | null;
  zsm_id: number | null;
}

export interface PreassignedSlotView {
  id: number;
  prize_key: PrizeKey;
  prize_id: number;
  prize_name: string;
  prize_tier: number;
  prize_image_url: string | null;
  slot_number: number;
  draw_level: 'RSM' | 'ZSM';
  sub_draw: string;
  status: SlotStatus;
  loan_number: string | null;
  customer_id: number | null;
  customer_name: string | null;
  customer_mobile: string | null;
  retailer_id: number | null;
  retailer_ref_id: string | null;
  shop_name: string | null;
  reference_coupon_id: string | null;
  coupon_count: number;
  location_id: number | null;
  location_name: string | null;
  bsm_id: number | null;
  bsm_name: string | null;
  asm_id: number | null;
  asm_name: string | null;
  rsm_id: number | null;
  rsm_name: string | null;
  zsm_id: number | null;
  zsm_name: string | null;
  target_scope_id: number | null;
  target_scope_name: string | null;
  assigned_by_admin_id: number | null;
  assigned_by_name: string | null;
  assigned_at: string | null;
  awarded_batch_id: string | null;
  awarded_winner_id: number | null;
  awarded_at: string | null;
  updated_at: string | null;
  notes: string | null;
  coupons: LoanCouponDetail[];
  other_customer_loans: OtherCustomerLoanSummary[];
}

interface ResolvedValidationLoan {
  loan_number: string;
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  retailer_id: number;
  retailer_ref_id: string | null;
  shop_name: string;
  reference_coupon_id: string;
  coupon_count: number;
  coupon_ids: string[];
  coupons: LoanCouponDetail[];
  other_customer_loans: OtherCustomerLoanSummary[];
  location_name: string | null;
  bsm_name: string | null;
  asm_name: string | null;
  rsm_id: number;
  rsm_name: string;
  zsm_id: number;
  zsm_name: string;
  target_scope_id: number;
  target_scope_name: string;
}

interface ReplacementWinnerInfo {
  winner_id: number;
  customer_id: number;
  customer_name: string;
  loan_number: string;
  coupon_id: string | null;
  shop_name: string | null;
  prize_name: string;
}

interface ReplacementTargetInfo {
  batch_id: string;
  draw_level: 'RSM' | 'ZSM';
  scope_id: number;
  scope_name: string;
  old_winner: ReplacementWinnerInfo | null;
}

interface ValidationResponse {
  eligible: boolean;
  code: string;
  reason: string | null;
  resolved: ResolvedValidationLoan | null;
  replacement_required?: ReplacementTargetInfo | null;
}

interface SearchLoanItem {
  loan_number: string;
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  retailer_id: number;
  shop_name: string;
  rsm_id: number | null;
  rsm_name: string | null;
  zsm_id: number | null;
  zsm_name: string | null;
  coupon_count: number;
  already_won: boolean;
  already_reserved_slot: string | null;
}

interface AuditEntry {
  id: number;
  slot_id: number;
  prize_key: PrizeKey;
  slot_number: number;
  action: string;
  old_status: string | null;
  new_status: string | null;
  old_loan_number: string | null;
  new_loan_number: string | null;
  batch_id: string | null;
  reason: string | null;
  admin_name: string | null;
  created_at: string;
}

export interface PreassignedVehicleAssignmentsSectionProps {
  title?: string;
  subtitle?: string;
  refreshSignal?: number;
  compactHeader?: boolean;
  onSlotUpdated?: () => void | Promise<void>;
}

const getAdminToken = () =>
  sessionStorage.getItem('admin_token') ||
  localStorage.getItem('admin_token') ||
  localStorage.getItem('token') ||
  localStorage.getItem('adminToken') ||
  '';

function statusBadge(status: SlotStatus) {
  switch (status) {
    case 'RESERVED':
      return {
        label: 'RESERVED',
        cls: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'AWARDED':
      return {
        label: 'AWARDED',
        cls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'CANCELLED':
      return {
        label: 'CANCELLED',
        cls: 'bg-slate-100 text-slate-700 border-slate-200',
      };
    default:
      return {
        label: 'UNASSIGNED',
        cls: 'bg-slate-100 text-slate-600 border-slate-200',
      };
  }
}

export function PreassignedVehicleAssignmentsSection({
  title = 'Preassigned Vehicle Assignments',
  subtitle,
  refreshSignal = 0,
  compactHeader = false,
  onSlotUpdated,
}: PreassignedVehicleAssignmentsSectionProps) {
  const [slots, setSlots] = useState<PreassignedSlotView[]>([]);
  const [audits, setAudits] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [bannerSuccess, setBannerSuccess] = useState('');
  const [bannerError, setBannerError] = useState('');

  // Edit / Assign Modal State
  const [editingSlot, setEditingSlot] = useState<PreassignedSlotView | null>(null);
  const [loanInput, setLoanInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchLoanItem[]>([]);
  const [searchCouponHint, setSearchCouponHint] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [confirmingSave, setConfirmingSave] = useState(false);
  const [confirmReplaceChecked, setConfirmReplaceChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState('');

  // Details, History & Clear State
  const [detailSlot, setDetailSlot] = useState<PreassignedSlotView | null>(null);
  const [historySlot, setHistorySlot] = useState<PreassignedSlotView | null>(null);
  const [slotHistory, setSlotHistory] = useState<AuditEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [clearConfirmSlot, setClearConfirmSlot] = useState<PreassignedSlotView | null>(null);
  const [clearing, setClearing] = useState(false);

  const authHeaders = useCallback((): Record<string, string> => {
    const token = getAdminToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [slotsRes, auditsRes] = await Promise.all([
        fetch('/api/admin/preassigned-prizes', { headers: authHeaders() }),
        fetch('/api/admin/preassigned-prizes/audits?limit=30', { headers: authHeaders() }),
      ]);
      if (slotsRes.status === 403 || slotsRes.status === 401) {
        setForbidden(true);
        setSlots([]);
        setAudits([]);
        return;
      }
      const slotsJson = await slotsRes.json().catch(() => ({}));
      if (!slotsRes.ok || !slotsJson.success) {
        throw new Error(slotsJson.message || `Failed to load preassigned slots (${slotsRes.status})`);
      }
      setForbidden(false);
      setSlots(slotsJson.slots || []);

      const auditsJson = await auditsRes.json().catch(() => ({}));
      if (auditsRes.ok && auditsJson.success) {
        setAudits(auditsJson.audits || []);
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Failed to load preassigned vehicle assignments.');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshSignal]);

  const runSearch = useCallback(
    async (slotId: number, query: string) => {
      setSearching(true);
      try {
        const res = await fetch(
          `/api/admin/preassigned-prizes/search-loans?slotId=${encodeURIComponent(slotId)}&q=${encodeURIComponent(query)}&limit=12`,
          { headers: authHeaders() }
        );
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          setSearchResults(data.items || []);
          setSearchCouponHint(data.couponHint || null);
        }
      } catch {
        // Non-blocking
      } finally {
        setSearching(false);
      }
    },
    [authHeaders]
  );

  const runValidate = useCallback(
    async (slotId: number, rawLoan: string): Promise<ValidationResponse | null> => {
      const trimmed = rawLoan.trim();
      if (!trimmed) {
        setValidation(null);
        return null;
      }
      setValidating(true);
      setModalError('');
      setConfirmingSave(false);
      setConfirmReplaceChecked(false);
      try {
        const res = await fetch('/api/admin/preassigned-prizes/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders() },
          body: JSON.stringify({ slotId, loanNumber: trimmed }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok && !data.validation) {
          throw new Error(data.message || 'Validation failed');
        }
        const v: ValidationResponse = data.validation;
        setValidation(v);
        return v;
      } catch (err: any) {
        setModalError(err?.message || 'Failed to validate loan number.');
        setValidation(null);
        return null;
      } finally {
        setValidating(false);
      }
    },
    [authHeaders]
  );

  const openEditModal = (slot: PreassignedSlotView) => {
    setEditingSlot(slot);
    setLoanInput(slot.loan_number || '');
    setNotesInput(slot.notes || '');
    setSearchQuery('');
    setSearchResults([]);
    setSearchCouponHint(null);
    setValidation(null);
    setConfirmingSave(false);
    setConfirmReplaceChecked(false);
    setModalError('');
    void runSearch(slot.id, '');
    if (slot.loan_number) {
      void runValidate(slot.id, slot.loan_number);
    }
  };

  const openHistoryModal = async (slot: PreassignedSlotView) => {
    setHistorySlot(slot);
    setSlotHistory([]);
    setHistoryLoading(true);
    try {
      const res = await fetch(
        `/api/admin/preassigned-prizes/audits?slotId=${encodeURIComponent(slot.id)}&limit=50`,
        { headers: authHeaders() }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setSlotHistory(data.audits || []);
      }
    } catch {
      setSlotHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (!editingSlot) return;
    const handle = window.setTimeout(() => {
      void runSearch(editingSlot.id, searchQuery);
    }, 220);
    return () => window.clearTimeout(handle);
  }, [editingSlot, searchQuery, runSearch]);

  const handleRequestConfirmSave = async () => {
    if (!editingSlot) return;
    const trimmed = loanInput.trim().toUpperCase();
    if (!trimmed) {
      setModalError('Enter a customer loan number first.');
      return;
    }
    setModalError('');
    // Validate strictly before entering confirmation state
    let currentValidation = validation;
    if (!currentValidation || currentValidation.resolved?.loan_number !== trimmed) {
      currentValidation = await runValidate(editingSlot.id, trimmed);
    }
    const canProceed =
      Boolean(currentValidation?.eligible) ||
      (currentValidation?.code === 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT' &&
        Boolean(currentValidation?.replacement_required) &&
        Boolean(currentValidation?.resolved));
    if (!canProceed) {
      return;
    }
    setConfirmReplaceChecked(false);
    setConfirmingSave(true);
  };

  const handleConfirmAndSaveSlot = async () => {
    if (!editingSlot) return;
    const trimmed = loanInput.trim().toUpperCase();
    const requiresReplacementConfirm = Boolean(validation?.replacement_required);
    if (requiresReplacementConfirm && !confirmReplaceChecked) {
      setModalError(
        'Check the confirmation box to explicitly confirm reverting the completed random draw before saving.'
      );
      return;
    }
    setSaving(true);
    setModalError('');
    try {
      const res = await fetch('/api/admin/preassigned-prizes/slot', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          slotId: editingSlot.id,
          loanNumber: trimmed,
          notes: notesInput.trim() || null,
          confirmReplaceCompletedDraw: requiresReplacementConfirm && confirmReplaceChecked,
          expectedCompletedBatchId: validation?.replacement_required?.batch_id || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        if (data.validation) setValidation(data.validation);
        setConfirmingSave(false);
        setConfirmReplaceChecked(false);
        throw new Error(data.message || 'Failed to save preassigned slot.');
      }
      setBannerError('');
      setBannerSuccess(data.message || 'Preassigned slot assignment saved.');
      setEditingSlot(null);
      setConfirmingSave(false);
      setConfirmReplaceChecked(false);
      await loadAll();
      await onSlotUpdated?.();
    } catch (err: any) {
      setModalError(err?.message || 'Failed to save assignment.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmClear = async () => {
    if (!clearConfirmSlot) return;
    setClearing(true);
    setBannerError('');
    setBannerSuccess('');
    try {
      const res = await fetch('/api/admin/preassigned-prizes/slot/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          slotId: clearConfirmSlot.id,
          reason: 'Cleared from Admin Preassigned Vehicle Assignments',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to clear slot.');
      }
      setBannerSuccess(data.message || 'Preassigned slot cleared.');
      setClearConfirmSlot(null);
      await loadAll();
      await onSlotUpdated?.();
    } catch (err: any) {
      setBannerError(err?.message || 'Failed to clear slot.');
    } finally {
      setClearing(false);
    }
  };

  const altoSlots = slots.filter((s) => s.prize_key === 'ALTO');
  const tharSlots = slots.filter((s) => s.prize_key === 'THAR');
  const reservedCount = slots.filter((s) => s.status === 'RESERVED').length;
  const awardedCount = slots.filter((s) => s.status === 'AWARDED').length;
  const unassignedCount = slots.filter((s) => s.status === 'UNASSIGNED').length;

  const renderSlotCard = (slot: PreassignedSlotView) => {
    const badge = statusBadge(slot.status);
    const isAwarded = slot.status === 'AWARDED';
    const isUnassigned = slot.status === 'UNASSIGNED';
    const lastUpdated = slot.updated_at || slot.assigned_at || slot.awarded_at;

    return (
      <div
        key={slot.id}
        data-testid={`preassigned-slot-card-${slot.prize_key}-${slot.slot_number}`}
        className="bg-white rounded-2xl border border-slate-200 shadow-xs hover:shadow-md transition-shadow overflow-hidden flex flex-col justify-between"
      >
        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  slot.prize_key === 'THAR'
                    ? 'bg-amber-50 text-amber-700 border border-amber-200'
                    : 'bg-[#0B1F3A]/5 text-[#0B1F3A] border border-slate-200'
                }`}
              >
                <Car className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-extrabold text-[#0B1F3A]">
                    {slot.prize_name} · Slot {slot.slot_number}
                  </h3>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                    <ShieldCheck className="w-3 h-3" />
                    Preassigned
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  {levelLabel(slot.draw_level)} Draw Scope
                  {slot.sub_draw === 'THAR' ? ' · Thar Special Draw' : ''}
                </p>
              </div>
            </div>

            <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border shrink-0 ${badge.cls}`}>
              {badge.label}
            </span>
          </div>

          {isUnassigned ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center">
              <p className="text-sm font-semibold text-slate-600">No loan number assigned</p>
              <p className="text-xs text-slate-400 mt-1">
                Use Assign Loan to reserve an eligible customer loan number for this slot.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                    Assigned Loan Number
                  </div>
                  <div className="text-base font-mono font-bold text-[#0B1F3A] mt-0.5">
                    {slot.loan_number}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                    Linked Coupons
                  </div>
                  <div className="inline-flex items-center gap-1 text-sm font-bold text-red-700 mt-0.5">
                    <Ticket className="w-3.5 h-3.5" />
                    {slot.coupon_count}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="bg-white border border-slate-100 rounded-lg p-2.5">
                  <div className="text-slate-400 font-medium">Customer</div>
                  <div className="font-semibold text-slate-900 truncate mt-0.5">
                    {slot.customer_name || '—'}
                  </div>
                  <div className="text-slate-600 font-mono mt-0.5">
                    {slot.customer_mobile || '—'}
                  </div>
                </div>

                <div className="bg-white border border-slate-100 rounded-lg p-2.5">
                  <div className="text-slate-400 font-medium">Retailer / Shop</div>
                  <div className="font-semibold text-slate-900 truncate mt-0.5">
                    {slot.shop_name || '—'}
                  </div>
                  <div className="text-slate-500 truncate mt-0.5">
                    {slot.location_name || '—'}
                  </div>
                </div>

                <div className="bg-white border border-slate-100 rounded-lg p-2.5">
                  <div className="text-slate-400 font-medium">{levelLabel('RSM')}</div>
                  <div className="font-semibold text-slate-900 truncate mt-0.5">
                    {slot.rsm_name || '—'}
                  </div>
                </div>

                <div className="bg-white border border-slate-100 rounded-lg p-2.5">
                  <div className="text-slate-400 font-medium">{levelLabel('ZSM')}</div>
                  <div className="font-semibold text-slate-900 truncate mt-0.5">
                    {slot.zsm_name || '—'}
                  </div>
                </div>
              </div>

              {slot.other_customer_loans.length > 0 && (
                <div className="rounded-lg bg-amber-50/70 border border-amber-200 px-3 py-2 text-[11px] text-amber-800">
                  Customer also holds {slot.other_customer_loans.length} other loan(s) (
                  {slot.other_customer_loans.map((o) => o.loan_number).join(', ')}). All loans of this customer stay
                  excluded from normal draws.
                </div>
              )}

              {isAwarded && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2.5 text-[11px] text-emerald-900 space-y-1">
                  <div className="flex items-center justify-between gap-2 font-bold">
                    <span>
                      Awarded in batch <span className="font-mono">{slot.awarded_batch_id || '—'}</span>
                    </span>
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                  </div>
                  <p className="text-emerald-800">
                    This slot is locked because its draw has completed. Revert the associated {levelLabel(slot.draw_level)} draw
                    before editing or clearing this slot.
                  </p>
                </div>
              )}
            </div>
          )}

          {lastUpdated && (
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 pt-1">
              <Calendar className="w-3 h-3 shrink-0" />
              <span>Last updated: {formatISTDateTime(lastUpdated)}</span>
            </div>
          )}
        </div>

        <div className="px-4 sm:px-5 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => openEditModal(slot)}
              disabled={isAwarded || forbidden}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-[#0B1F3A] text-[#E2C47E] hover:bg-[#13305a] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
              {isUnassigned ? 'Assign Loan' : 'Change Assignment'}
            </button>

            <button
              type="button"
              onClick={() => setClearConfirmSlot(slot)}
              disabled={isAwarded || isUnassigned || forbidden}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Assignment
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDetailSlot(slot)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              View Details
            </button>
            <button
              type="button"
              onClick={() => void openHistoryModal(slot)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-200/70 transition-colors cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              History
            </button>
          </div>
        </div>
      </div>
    );
  };

  if (forbidden) {
    return (
      <section
        data-testid="preassigned-vehicle-management-section"
        className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-6"
      >
        <div
          data-testid="preassigned-forbidden-banner"
          className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2"
        >
          <Lock className="w-4 h-4 shrink-0" />
          <span>Only authorized Super Admin users can view or modify preassigned vehicle slots.</span>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="preassigned-vehicle-management-section"
      className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-6 space-y-6"
    >
      {/* Section Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-slate-100 pb-5">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
            <Award className="w-3.5 h-3.5" />
            Super Admin Prize Slot Controls
          </div>
          <h2 className={compactHeader ? 'text-xl sm:text-2xl font-extrabold text-[#0B1F3A]' : 'text-2xl font-extrabold text-[#0B1F3A]'}>
            {title}
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 max-w-3xl">
            {subtitle ||
              `Manage the ${slots.length} preassigned vehicle slots (${altoSlots.length} Alto slots at ${levelLabel('RSM')} level replacing ${altoSlots.length} of 11 Alto draws, and ${tharSlots.length} Thar slots at ${levelLabel('ZSM')} Thar draw replacing both random Thar draws). Assigned loans and their entire customer accounts remain excluded from normal draw pools until awarded or cleared.`}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="self-start md:self-center inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Slots
        </button>
      </div>

      {/* Summary Tiles */}
      <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3">
              <div className="text-xs font-semibold text-amber-800">Reserved</div>
              <div className="text-xl sm:text-2xl font-extrabold text-amber-950 mt-0.5">{reservedCount} / {slots.length}</div>
            </div>
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3">
              <div className="text-xs font-semibold text-emerald-800">Awarded</div>
              <div className="text-xl sm:text-2xl font-extrabold text-emerald-950 mt-0.5">{awardedCount} / {slots.length}</div>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
              <div className="text-xs font-semibold text-slate-600">Unassigned</div>
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900 mt-0.5">{unassignedCount} / {slots.length}</div>
            </div>
          </div>

          {loadError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                {loadError}
              </span>
              <button type="button" onClick={() => void loadAll()} className="font-bold underline cursor-pointer">
                Retry
              </button>
            </div>
          )}

          {bannerSuccess && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{bannerSuccess}</span>
              </div>
              <button type="button" onClick={() => setBannerSuccess('')} className="text-emerald-700 hover:text-emerald-900 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {bannerError && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{bannerError}</span>
              </div>
              <button type="button" onClick={() => setBannerError('')} className="text-rose-700 hover:text-rose-900 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {loading && slots.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-xl">
              Loading preassigned vehicle slots...
            </div>
          ) : (
            <>
              {/* Alto Slots */}
              <div className="space-y-3">
                <div>
                  <h3 className="text-base sm:text-lg font-extrabold text-[#0B1F3A]">
                    Alto Slots ({altoSlots.length} of 11 {levelLabel('RSM')} Draws)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Each Alto slot must belong to a distinct active {levelLabel('RSM')}. The remaining{' '}
                    {Math.max(0, 11 - altoSlots.length)} {levelLabel('RSM')} draws stay random.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">{altoSlots.map(renderSlotCard)}</div>
              </div>

              {/* Thar Slots */}
              <div className="space-y-3">
                <div>
                  <h3 className="text-base sm:text-lg font-extrabold text-[#0B1F3A]">
                    Thar Slots (Both {levelLabel('ZSM')} Thar Draws)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Each Thar slot must belong to a distinct active {levelLabel('ZSM')} (replaces both random Thar selections).
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">{tharSlots.map(renderSlotCard)}</div>
              </div>

              {/* Combined Audit History */}
              <div className="rounded-2xl border border-slate-200 overflow-hidden">
                <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <History className="w-4 h-4 text-slate-600" />
                    <h3 className="text-sm font-extrabold text-[#0B1F3A]">Assignment & Award Audit History</h3>
                  </div>
                  <span className="text-[11px] font-semibold text-slate-500">Latest {audits.length} events</span>
                </div>
                {audits.length === 0 ? (
                  <div className="p-5 text-sm text-slate-500 text-center">No preassigned slot changes recorded yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50/70 text-slate-500 uppercase tracking-wider border-b border-slate-100">
                        <tr>
                          <th className="px-4 py-2.5 font-semibold">Time</th>
                          <th className="px-4 py-2.5 font-semibold">Slot</th>
                          <th className="px-4 py-2.5 font-semibold">Action</th>
                          <th className="px-4 py-2.5 font-semibold">Loan Change</th>
                          <th className="px-4 py-2.5 font-semibold">Status</th>
                          <th className="px-4 py-2.5 font-semibold">Reason / Batch</th>
                          <th className="px-4 py-2.5 font-semibold">Admin</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {audits.map((a) => (
                          <tr key={a.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">
                              {formatISTDateTime(a.created_at)}
                            </td>
                            <td className="px-4 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                              {a.prize_key === 'ALTO' ? 'Alto' : 'Thar'} Slot {a.slot_number}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap">
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-semibold">
                                {a.action}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                              {a.old_loan_number || '—'} {'->'} {a.new_loan_number || '—'}
                            </td>
                            <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                              {a.old_status || '—'} {'->'} {a.new_status || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 max-w-xs truncate">
                              {a.batch_id ? `Batch: ${a.batch_id}` : a.reason || '—'}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">{a.admin_name || 'System'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

      {/* Assign / Change Loan Modal */}
      {editingSlot && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold text-[#0B1F3A]">
                  {editingSlot.status === 'UNASSIGNED' ? 'Assign Loan' : 'Change Assignment'} —{' '}
                  {editingSlot.prize_name} Slot {editingSlot.slot_number}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Requires an eligible customer loan number ({levelLabel(editingSlot.draw_level)} scope). Coupon serials
                  are rejected.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingSlot(null);
                  setConfirmingSave(false);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              {/* Direct Loan Number Input */}
              <div className="space-y-2">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Customer Loan Number
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={loanInput}
                    onChange={(e) => {
                      setLoanInput(e.target.value.toUpperCase());
                      setValidation(null);
                      setConfirmingSave(false);
                      setModalError('');
                    }}
                    placeholder="Enter loan number (e.g. BR193225798)"
                    className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0B1F3A]"
                  />
                  <button
                    type="button"
                    onClick={() => void runValidate(editingSlot.id, loanInput)}
                    disabled={validating || !loanInput.trim()}
                    className="px-4 py-2.5 rounded-xl bg-[#0B1F3A] text-white text-sm font-bold hover:bg-[#13305a] disabled:opacity-50 cursor-pointer"
                  >
                    {validating ? 'Validating...' : 'Validate'}
                  </button>
                </div>
              </div>

              {modalError && (
                <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-800 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{modalError}</span>
                </div>
              )}

              {validation &&
                !validation.eligible &&
                validation.code !== 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT' && (
                  <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 text-sm text-rose-800 space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Ineligible Loan ({validation.code})
                    </div>
                    <p>{validation.reason}</p>
                  </div>
                )}

              {validation && validation.replacement_required && (
                <div
                  data-testid="replacement-confirmation-warning"
                  className="rounded-xl bg-amber-50 border border-amber-300 p-4 text-xs text-amber-950 space-y-2"
                >
                  <div className="text-sm font-extrabold text-amber-950 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    Completed Random Draw Replacement Required
                  </div>
                  <p className="text-amber-900">
                    {levelLabel('RSM')} <strong>{validation.replacement_required.scope_name}</strong> already has a{' '}
                    <strong>COMPLETED</strong> random Alto draw (Batch{' '}
                    <span className="font-mono font-semibold">{validation.replacement_required.batch_id}</span>).
                    Confirming this assignment will safely revert ONLY that single random batch (preserving all
                    existing slots, Thar draws, and audit history) so this loan can be reserved as{' '}
                    <strong>
                      {editingSlot.prize_name} Slot {editingSlot.slot_number}
                    </strong>
                    .
                  </p>
                  {validation.replacement_required.old_winner && (
                    <div className="rounded-lg bg-white/90 border border-amber-200 p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      <div>
                        <span className="text-amber-700">Old Random Winner:</span>{' '}
                        <strong>{validation.replacement_required.old_winner.customer_name}</strong>
                      </div>
                      <div>
                        <span className="text-amber-700">Old Loan:</span>{' '}
                        <strong className="font-mono">{validation.replacement_required.old_winner.loan_number}</strong>
                      </div>
                      <div>
                        <span className="text-amber-700">Coupon:</span>{' '}
                        <strong className="font-mono">
                          {validation.replacement_required.old_winner.coupon_id || '—'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-amber-700">Shop:</span>{' '}
                        <strong>{validation.replacement_required.old_winner.shop_name || '—'}</strong>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {validation &&
                (validation.eligible || validation.code === 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT') &&
                validation.resolved && (
                  <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 space-y-3">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-900">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                        {validation.replacement_required
                          ? `Loan Validated (Pending Batch Replacement) — ${validation.resolved.loan_number}`
                          : `Eligible — ${validation.resolved.loan_number}`}
                      </span>
                      <span className="text-xs font-semibold text-emerald-800">
                        Target: {levelLabel(editingSlot.draw_level)} {validation.resolved.target_scope_name}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-emerald-950">
                      <div>
                        <span className="text-emerald-700">Customer:</span>{' '}
                        <strong>{validation.resolved.customer_name}</strong> ({validation.resolved.customer_mobile})
                      </div>
                      <div>
                        <span className="text-emerald-700">Shop:</span>{' '}
                        <strong>{validation.resolved.shop_name}</strong>
                      </div>
                      <div>
                        <span className="text-emerald-700">{levelLabel('RSM')}:</span>{' '}
                        <strong>{validation.resolved.rsm_name}</strong>
                      </div>
                      <div>
                        <span className="text-emerald-700">{levelLabel('ZSM')}:</span>{' '}
                        <strong>{validation.resolved.zsm_name}</strong>
                      </div>
                    </div>

                    <div className="text-xs text-emerald-900">
                      <span className="font-semibold">
                        Linked Coupons ({validation.resolved.coupon_count}):
                      </span>{' '}
                      <span className="font-mono">
                        {validation.resolved.coupon_ids.slice(0, 8).join(', ')}
                        {validation.resolved.coupon_ids.length > 8
                          ? ` +${validation.resolved.coupon_ids.length - 8} more`
                          : ''}
                      </span>
                    </div>

                    {validation.resolved.other_customer_loans.length > 0 && (
                      <div className="rounded-lg bg-white/80 border border-emerald-200 px-3 py-2 text-xs text-amber-900">
                        This customer also holds {validation.resolved.other_customer_loans.length} other loan(s) (
                        {validation.resolved.other_customer_loans.map((l) => l.loan_number).join(', ')}). All loans of
                        this customer will be excluded from normal draws.
                      </div>
                    )}
                  </div>
                )}

              {/* Search Helper */}
              <div className="border-t border-slate-100 pt-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Search Customer / Loan / Shop / {levelLabel('RSM')}
                  </label>
                  {searching && <span className="text-xs text-slate-400">Searching...</span>}
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={`Search loan number, customer name, mobile, shop, or ${levelLabel('RSM')}...`}
                    className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B1F3A]"
                  />
                </div>

                {searchCouponHint && (
                  <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
                    {searchCouponHint}
                  </div>
                )}

                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {searchResults.length === 0 ? (
                    <div className="p-3 text-xs text-slate-500 text-center">No matching loans found.</div>
                  ) : (
                    searchResults.map((item) => {
                      const blocked = item.already_won || Boolean(item.already_reserved_slot);
                      return (
                        <button
                          key={item.loan_number}
                          type="button"
                          onClick={() => {
                            setLoanInput(item.loan_number);
                            void runValidate(editingSlot.id, item.loan_number);
                          }}
                          className="w-full px-3 py-2.5 text-left hover:bg-slate-50 flex items-center justify-between gap-3 text-xs transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-slate-900">{item.loan_number}</span>
                              <span className="text-slate-500">({item.coupon_count} coupons)</span>
                              {item.already_won && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-semibold">
                                  Already Won
                                </span>
                              )}
                              {item.already_reserved_slot && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                                  {item.already_reserved_slot}
                                </span>
                              )}
                            </div>
                            <div className="text-slate-600 truncate mt-0.5">
                              {item.customer_name} · {item.customer_mobile} · {item.shop_name}
                            </div>
                          </div>
                          <div className="text-right shrink-0 text-slate-500">
                            <div>{item.rsm_name || '—'}</div>
                            <div className="text-[11px]">{item.zsm_name || '—'}</div>
                            {blocked && <span className="text-[10px] text-rose-600">Select to inspect</span>}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Admin Notes */}
              <div className="space-y-1.5">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Admin Notes (Optional)
                </label>
                <input
                  type="text"
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  maxLength={500}
                  placeholder="Optional internal audit note..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B1F3A]"
                />
              </div>

              {/* Explicit Confirmation Step */}
              {confirmingSave &&
                (validation?.eligible || validation?.code === 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT') &&
                validation.resolved && (
                  <div className="rounded-xl bg-amber-50 border border-amber-300 p-4 space-y-3">
                    <div className="text-sm font-extrabold text-amber-950 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                      Confirm Slot Assignment
                    </div>
                    <p className="text-xs text-amber-900">
                      {editingSlot.loan_number
                        ? `Replace existing loan ${editingSlot.loan_number} with ${validation.resolved.loan_number}`
                        : `Reserve loan ${validation.resolved.loan_number}`}{' '}
                      ({validation.resolved.customer_name}, {validation.resolved.coupon_count} linked coupon(s)) for{' '}
                      <strong>
                        {editingSlot.prize_name} Slot {editingSlot.slot_number}
                      </strong>
                      ? This customer and all of their loans will be excluded from all normal draw pools.
                    </p>
                    {validation.replacement_required && (
                      <label className="flex items-start gap-2.5 rounded-lg bg-white border border-amber-300 p-3 text-xs text-amber-950 cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="confirm-replace-completed-draw-checkbox"
                          checked={confirmReplaceChecked}
                          onChange={(e) => setConfirmReplaceChecked(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-amber-400 text-[#0B1F3A]"
                        />
                        <span>
                          I explicitly confirm reverting completed random {levelLabel('RSM')} batch{' '}
                          <strong className="font-mono">{validation.replacement_required.batch_id}</strong> (
                          {validation.replacement_required.old_winner?.customer_name ||
                            validation.replacement_required.old_winner?.loan_number ||
                            'previous winner'}
                          ) and reserving <strong>{validation.resolved.loan_number}</strong> in{' '}
                          <strong>
                            {editingSlot.prize_name} Slot {editingSlot.slot_number}
                          </strong>
                          .
                        </span>
                      </label>
                    )}
                  </div>
                )}
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => {
                  if (confirmingSave) {
                    setConfirmingSave(false);
                    setConfirmReplaceChecked(false);
                  } else {
                    setEditingSlot(null);
                  }
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                {confirmingSave ? 'Back' : 'Cancel'}
              </button>
              {!confirmingSave ? (
                <button
                  type="button"
                  onClick={() => void handleRequestConfirmSave()}
                  disabled={validating || !loanInput.trim()}
                  className="px-5 py-2 rounded-xl bg-[#0B1F3A] text-[#E2C47E] text-sm font-bold hover:bg-[#13305a] disabled:opacity-50 cursor-pointer"
                >
                  {validating ? 'Validating...' : 'Review & Confirm'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleConfirmAndSaveSlot()}
                  disabled={
                    saving || (Boolean(validation?.replacement_required) && !confirmReplaceChecked)
                  }
                  className="px-5 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Confirm & Save Assignment'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* View Details Modal */}
      {detailSlot && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold text-[#0B1F3A]">
                  {detailSlot.prize_name} Slot {detailSlot.slot_number} Details
                </h3>
                <p className="text-xs text-slate-500">
                  Status: {statusBadge(detailSlot.status).label} · {levelLabel(detailSlot.draw_level)} Draw Scope
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailSlot(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 text-sm">
              {detailSlot.status === 'UNASSIGNED' ? (
                <p className="text-slate-500">This slot has not been assigned to any loan number yet.</p>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-slate-400">Loan Number</div>
                      <div className="font-mono font-bold text-slate-900 mt-0.5">{detailSlot.loan_number}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-slate-400">Customer</div>
                      <div className="font-semibold text-slate-900 mt-0.5 flex items-center gap-1">
                        <User className="w-3.5 h-3.5 text-slate-400" />
                        {detailSlot.customer_name}
                      </div>
                      <div className="text-slate-500 font-mono">{detailSlot.customer_mobile}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-slate-400">Retailer / Location</div>
                      <div className="font-semibold text-slate-900 mt-0.5">{detailSlot.shop_name || '—'}</div>
                      <div className="text-slate-500">{detailSlot.location_name || '—'}</div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-slate-400">Hierarchy</div>
                      <div className="text-slate-800 mt-0.5">
                        {levelLabel('BSM')}: <strong>{detailSlot.bsm_name || '—'}</strong>
                      </div>
                      <div className="text-slate-800">
                        {levelLabel('ASM')}: <strong>{detailSlot.asm_name || '—'}</strong>
                      </div>
                      <div className="text-slate-800">
                        {levelLabel('RSM')}: <strong>{detailSlot.rsm_name || '—'}</strong>
                      </div>
                      <div className="text-slate-800">
                        {levelLabel('ZSM')}: <strong>{detailSlot.zsm_name || '—'}</strong>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                      Coupons Linked to Loan ({detailSlot.coupons.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {detailSlot.coupons.map((c) => (
                        <span
                          key={c.coupon_id}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-800 font-mono text-xs font-semibold"
                        >
                          {c.coupon_id}
                        </span>
                      ))}
                    </div>
                  </div>

                  {detailSlot.other_customer_loans.length > 0 && (
                    <div>
                      <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                        Other Loans Held by Customer (Also Excluded From Normal Draws)
                      </div>
                      <div className="space-y-1.5">
                        {detailSlot.other_customer_loans.map((ol) => (
                          <div
                            key={ol.loan_number}
                            className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs flex items-center justify-between"
                          >
                            <span className="font-mono font-bold text-amber-900">{ol.loan_number}</span>
                            <span className="text-amber-800">
                              {ol.coupon_count} coupon(s) · {ol.shop_name || '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="text-xs text-slate-500 space-y-1 border-t border-slate-100 pt-3">
                    {detailSlot.assigned_at && (
                      <div>
                        Reserved: {formatISTDateTime(detailSlot.assigned_at)} by{' '}
                        {detailSlot.assigned_by_name || 'Admin'}
                      </div>
                    )}
                    {detailSlot.updated_at && (
                      <div>Last Updated: {formatISTDateTime(detailSlot.updated_at)}</div>
                    )}
                    {detailSlot.awarded_batch_id && (
                      <div>
                        Awarded Batch: <span className="font-mono font-semibold">{detailSlot.awarded_batch_id}</span>
                        {detailSlot.awarded_at ? ` at ${formatISTDateTime(detailSlot.awarded_at)}` : ''}
                      </div>
                    )}
                    {detailSlot.notes && <div>Notes: {detailSlot.notes}</div>}
                  </div>
                </>
              )}
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setDetailSlot(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Per-Slot Assignment History Modal */}
      {historySlot && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-extrabold text-[#0B1F3A]">
                  Assignment History — {historySlot.prize_name} Slot {historySlot.slot_number}
                </h3>
                <p className="text-xs text-slate-500">
                  Audit trail of assignments, changes, clears, awards, and reverts for this slot.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistorySlot(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto">
              {historyLoading ? (
                <div className="p-6 text-center text-sm text-slate-500">Loading history...</div>
              ) : slotHistory.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-500">No history recorded for this slot yet.</div>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                  {slotHistory.map((h) => (
                    <div key={h.id} className="p-3.5 text-xs space-y-1 bg-white">
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded bg-slate-100 font-bold text-slate-800">{h.action}</span>
                        <span className="text-slate-400">{formatISTDateTime(h.created_at)}</span>
                      </div>
                      <div className="text-slate-700 font-mono">
                        Loan: {h.old_loan_number || '—'} {'->'} {h.new_loan_number || '—'}
                      </div>
                      <div className="text-slate-500">
                        Status: {h.old_status || '—'} {'->'} {h.new_status || '—'} · Admin: {h.admin_name || 'System'}
                      </div>
                      {(h.batch_id || h.reason) && (
                        <div className="text-slate-500">
                          {h.batch_id ? `Batch: ${h.batch_id}` : h.reason}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setHistorySlot(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clear Confirmation Modal */}
      {clearConfirmSlot && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="p-6 space-y-3">
              <div className="w-11 h-11 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h3 className="text-lg font-extrabold text-[#0B1F3A]">
                Clear {clearConfirmSlot.prize_name} Slot {clearConfirmSlot.slot_number}?
              </h3>
              <p className="text-sm text-slate-600">
                Loan <span className="font-mono font-bold">{clearConfirmSlot.loan_number}</span> (
                {clearConfirmSlot.customer_name}) will be released from this preassigned slot and become eligible again
                in normal draws.
              </p>
            </div>
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setClearConfirmSlot(null)}
                disabled={clearing}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmClear()}
                disabled={clearing}
                className="px-4 py-2 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {clearing ? 'Clearing...' : 'Confirm Clear'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
export default PreassignedVehicleAssignmentsSection;
